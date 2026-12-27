import { expect, test, type Page } from "@playwright/test";
import { JSDOM } from "jsdom";
import { createTranslator, type Messages } from "next-intl";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getLocalePath } from "@/config/paths/utils";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  SITE_PAGE_CASES,
} from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const t = createTranslator({
  locale: DEFAULT_LOCALE,
  messages: getLocaleMessages(DEFAULT_LOCALE) as Messages,
  namespace: "theme",
  onError: (error) => {
    throw error;
  },
});
const switchToSystemLabel = t("switchToSystem");

const MAX_REDIRECT_HOPS = 5;
const PROBE_TIMEOUT_MS = 10_000;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const LOOPBACK_IPV4_RE = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const DOWNLOAD_SUFFIX_RE =
  /\.(?:pdf|zip|csv|xlsx?|docx?|pptx?|txt|tar|gz|7z|rar|st(?:p|ep)|dxf|dwg)$/iu;
const FILE_EXTENSION_RE = /^[^/.][^/]*\.([a-z0-9]{1,10})$/iu;
const HTML_EXTENSIONS = new Set(["html", "htm", "xhtml"]);

function resolveLoopbackOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    LOOPBACK_IPV4_RE.test(hostname);
  return isLoopback ? parsed.origin : null;
}

function normalizePathname(pathname: string): string {
  const withSlash = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return withSlash.length > 1 && withSlash.endsWith("/")
    ? withSlash.slice(0, -1)
    : withSlash;
}

function getExtraLocalePagePaths(
  locales: readonly (typeof LOCALES_CONFIG.locales)[number][],
  defaultLocale: (typeof LOCALES_CONFIG.locales)[number],
  definitions: readonly { readonly path: string }[],
): string[] {
  return locales
    .filter((locale) => locale !== defaultLocale)
    .flatMap((locale) =>
      definitions.map(({ path }) => getLocalePath(locale, path)),
    );
}

const EXTRA_LOCALE_PAGE_PATHS = getExtraLocalePagePaths(
  LOCALES_CONFIG.locales,
  DEFAULT_LOCALE,
  PUBLIC_STATIC_PAGE_DEFINITIONS,
);

const REGISTERED_PATHS: ReadonlySet<string> = new Set(
  LOCALES_CONFIG.locales.flatMap((locale) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) =>
      normalizePathname(getLocalePath(locale, path)),
    ),
  ),
);

function extractDecodedSegment(pathname: string): string {
  if (pathname.endsWith("/")) return "";
  const raw = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function hasNonHtmlDownloadSuffix(pathname: string): boolean {
  const ext = FILE_EXTENSION_RE.exec(
    extractDecodedSegment(pathname),
  )?.[1]?.toLowerCase();
  return ext !== undefined && !HTML_EXTENSIONS.has(ext);
}

type RenderedLink = { href: string | null; hasDownload: boolean };
type ProbeResponse = {
  status: number;
  location?: string | null;
  contentType?: string | null;
  contentDisposition?: string | null;
};
type ProbeFn = (url: string, method: "HEAD" | "GET") => Promise<ProbeResponse>;
type DownloadCandidate = {
  href: string;
  probeUrl: string;
  isNonHtmlSuffix: boolean;
};

function resolveDownloadCandidate(
  link: RenderedLink,
  parsedPage: URL,
  baseOrigin: string,
  registeredPaths: ReadonlySet<string>,
): DownloadCandidate | null {
  const trimmed = link.href?.trim() ?? "";
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) {
    return null;
  }
  let resolved: URL;
  try {
    resolved = URI_SCHEME_RE.test(trimmed)
      ? new URL(trimmed)
      : new URL(trimmed, parsedPage);
  } catch {
    return null;
  }
  if (
    (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
    resolved.origin !== baseOrigin
  ) {
    return null;
  }
  const normalizedPath = normalizePathname(resolved.pathname);
  if (registeredPaths.has(normalizedPath)) return null;
  const segment = extractDecodedSegment(resolved.pathname);
  const isDownload =
    link.hasDownload ||
    normalizedPath.startsWith("/downloads/") ||
    (segment.length > 0 && DOWNLOAD_SUFFIX_RE.test(segment));
  if (!isDownload) return null;
  return {
    href: trimmed,
    probeUrl: `${resolved.origin}${resolved.pathname}${resolved.search}`,
    isNonHtmlSuffix: hasNonHtmlDownloadSuffix(resolved.pathname),
  };
}

function isUnexpectedHtmlDownload(
  res: ProbeResponse,
  candidate: DownloadCandidate,
  currentUrl: string,
  registeredPaths: ReadonlySet<string>,
): string | null {
  const mediaType =
    res.contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const isAttachment =
    res.contentDisposition?.split(";", 1)[0]?.trim().toLowerCase() ===
    "attachment";
  const isOrdinaryHtml =
    (mediaType === "text/html" || mediaType === "application/xhtml+xml") &&
    !isAttachment;
  const redirectedToRegistered =
    currentUrl !== candidate.probeUrl &&
    registeredPaths.has(normalizePathname(new URL(currentUrl).pathname));
  return isOrdinaryHtml && (candidate.isNonHtmlSuffix || redirectedToRegistered)
    ? mediaType
    : null;
}

function resolveNextRedirectHop(
  res: ProbeResponse,
  currentUrl: string,
  baseOrigin: string,
  tag: string,
): { nextUrl?: string; stop?: boolean; error?: string } {
  const location = res.location?.trim() ?? "";
  if (!location) {
    return {
      error: `${tag} probeUrl="${currentUrl}" returned HTTP ${res.status} without Location`,
    };
  }
  let next: URL;
  try {
    next = new URL(location, currentUrl);
  } catch {
    return {
      error: `${tag} probeUrl="${currentUrl}" returned HTTP ${res.status} with invalid Location "${location}"`,
    };
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") {
    return {
      error: `${tag} probeUrl="${currentUrl}" redirected to unsupported protocol "${next.protocol}"`,
    };
  }
  // 同源链接跳转到外部源时立即停止，不请求外部源也不判失败。
  if (next.origin !== baseOrigin) return { stop: true };
  return { nextUrl: `${next.origin}${next.pathname}${next.search}` };
}

async function probeDownloadCandidate(
  candidate: DownloadCandidate,
  sourcePage: string,
  baseOrigin: string,
  probe: ProbeFn,
  registeredPaths: ReadonlySet<string>,
): Promise<string | null> {
  const tag = `sourcePage="${sourcePage}" href="${candidate.href}"`;
  const visited = new Set<string>([candidate.probeUrl]);
  let currentUrl = candidate.probeUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (resolveLoopbackOrigin(currentUrl) !== baseOrigin) {
      throw new Error(
        `Refused non-loopback or cross-origin probe "${currentUrl}" (expected "${baseOrigin}")`,
      );
    }
    let res = await probe(currentUrl, "HEAD");
    if (res.status === 405 || res.status === 501) {
      res = await probe(currentUrl, "GET");
    }
    if (res.status === 200 || res.status === 206) {
      const badHtml = isUnexpectedHtmlDownload(
        res,
        candidate,
        currentUrl,
        registeredPaths,
      );
      return badHtml
        ? `${tag} probeUrl="${currentUrl}" returned HTTP ${res.status} with unexpected content-type "${badHtml}"`
        : null;
    }
    if (res.status >= 300 && res.status <= 399) {
      const next = resolveNextRedirectHop(res, currentUrl, baseOrigin, tag);
      if (next.error) return next.error;
      if (next.stop || !next.nextUrl) return null;
      if (visited.has(next.nextUrl)) {
        return `${tag} hit redirect loop at "${next.nextUrl}"`;
      }
      if (hop === MAX_REDIRECT_HOPS) {
        return `${tag} exceeded maxRedirects (${MAX_REDIRECT_HOPS}) at "${next.nextUrl}"`;
      }
      visited.add(next.nextUrl);
      currentUrl = next.nextUrl;
      continue;
    }
    return `${tag} probeUrl="${currentUrl}" returned HTTP ${res.status}`;
  }
  return `${tag} exceeded maxRedirects (${MAX_REDIRECT_HOPS})`;
}

// 仅校验主内容区内明确的本地下载链接：显式 download 属性、/downloads/... 或常见文档/压缩包/CAD 后缀。
async function verifyLocalDownloadLinks(
  links: readonly RenderedLink[],
  pageUrl: string,
  baseOrigin: string,
  probe: ProbeFn,
  registered: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const loopbackOrigin = resolveLoopbackOrigin(baseOrigin);
  if (loopbackOrigin === null) return;
  const parsedPage = new URL(pageUrl);
  if (parsedPage.origin !== loopbackOrigin) return;
  const sourcePage = `${parsedPage.pathname}${parsedPage.search}`;
  const seen = new Set<string>();
  const failures: string[] = [];

  for (const link of links) {
    const candidate = resolveDownloadCandidate(
      link,
      parsedPage,
      loopbackOrigin,
      registered,
    );
    if (!candidate || seen.has(candidate.probeUrl)) continue;
    seen.add(candidate.probeUrl);
    const err = await probeDownloadCandidate(
      candidate,
      sourcePage,
      loopbackOrigin,
      probe,
      registered,
    );
    if (err) failures.push(err);
  }

  if (failures.length > 0) {
    throw new Error(
      `Broken local download link(s):\n- ${failures.join("\n- ")}`,
    );
  }
}

async function probeLoopbackDownloadUrl(
  url: string,
  method: "HEAD" | "GET",
): Promise<ProbeResponse> {
  if (resolveLoopbackOrigin(url) === null) {
    throw new Error(`Refused non-loopback probe "${url}"`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method,
      redirect: "manual",
      signal: controller.signal,
    });
    const result: ProbeResponse = {
      status: res.status,
      location: res.headers.get("location"),
      contentType: res.headers.get("content-type"),
      contentDisposition: res.headers.get("content-disposition"),
    };
    // 仅读取响应头后立即取消流并中止连接，避免 GET 回退下载完整响应体。
    try {
      await res.body?.cancel();
    } catch {
      // 忽略取消流时的传输中止错误
    }
    controller.abort();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

type DocumentFetchResponse = {
  status: number;
  location?: string | null;
  html?: string;
};
type DocumentFetchFn = (url: string) => Promise<DocumentFetchResponse>;

async function readBoundedText(
  body: ReadableStream<Uint8Array> | null,
  url: string,
  controller: AbortController,
): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_DOCUMENT_BYTES) {
        await reader.cancel();
        controller.abort();
        throw new Error(
          `Document "${url}" exceeded max size (${MAX_DOCUMENT_BYTES} bytes)`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function fetchLoopbackDocumentHtml(
  url: string,
): Promise<DocumentFetchResponse> {
  if (resolveLoopbackOrigin(url) === null) {
    throw new Error(`Refused non-loopback document fetch "${url}"`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    const status = res.status;
    const location = res.headers.get("location");
    if (status !== 200) {
      try {
        await res.body?.cancel();
      } catch {
        // 忽略取消流时的传输中止错误
      }
      controller.abort();
      return { status, location };
    }
    const html = await readBoundedText(res.body, url, controller);
    return { status, location, html };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSameOriginLoopbackDocument(
  path: string,
  loopbackOrigin: string,
  fetchDoc: DocumentFetchFn = fetchLoopbackDocumentHtml,
): Promise<{ finalUrl: string; html: string }> {
  if (resolveLoopbackOrigin(loopbackOrigin) !== loopbackOrigin) {
    throw new Error(`Refused non-loopback document origin "${loopbackOrigin}"`);
  }
  const initial = new URL(path, loopbackOrigin);
  if (initial.origin !== loopbackOrigin) {
    throw new Error(
      `Refused cross-origin document redirect: sourcePage="${path}" -> "${initial.href}" (expected "${loopbackOrigin}")`,
    );
  }
  let currentUrl = `${initial.origin}${initial.pathname}${initial.search}`;
  const visited = new Set<string>([currentUrl]);

  // 逐跳手动跟随主文档重定向，在连接下一跳前校验 origin，防止跨源外访或静默跳过扫描。
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (resolveLoopbackOrigin(currentUrl) !== loopbackOrigin) {
      throw new Error(
        `Refused non-loopback or cross-origin document fetch "${currentUrl}" (expected "${loopbackOrigin}")`,
      );
    }
    const res = await fetchDoc(currentUrl);
    if (res.status >= 300 && res.status <= 399) {
      const location = res.location?.trim() ?? "";
      if (!location) {
        throw new Error(
          `sourcePage="${path}" (${currentUrl}) returned HTTP ${res.status} without Location`,
        );
      }
      let next: URL;
      try {
        next = new URL(location, currentUrl);
      } catch {
        throw new Error(
          `sourcePage="${path}" (${currentUrl}) returned HTTP ${res.status} with invalid Location "${location}"`,
        );
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        throw new Error(
          `sourcePage="${path}" (${currentUrl}) redirected to unsupported protocol "${next.protocol}"`,
        );
      }
      if (next.origin !== loopbackOrigin) {
        throw new Error(
          `Refused cross-origin document redirect: sourcePage="${path}" (${currentUrl}) -> "${next.href}" (expected "${loopbackOrigin}")`,
        );
      }
      const nextUrl = `${next.origin}${next.pathname}${next.search}`;
      if (visited.has(nextUrl)) {
        throw new Error(
          `sourcePage="${path}" hit document redirect loop at "${nextUrl}"`,
        );
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(
          `sourcePage="${path}" exceeded maxRedirects (${MAX_REDIRECT_HOPS}) at "${nextUrl}"`,
        );
      }
      visited.add(nextUrl);
      currentUrl = nextUrl;
      continue;
    }
    if (res.status !== 200) {
      throw new Error(
        `sourcePage="${path}" (${currentUrl}) returned HTTP ${res.status}`,
      );
    }
    return { finalUrl: currentUrl, html: res.html ?? "" };
  }
  throw new Error(
    `sourcePage="${path}" exceeded maxRedirects (${MAX_REDIRECT_HOPS})`,
  );
}

// 使用默认惰性 JSDOM 提取 #main-content 内链接，不执行脚本也不抓取任何子资源。
function extractMainContentLinksFromHtml(
  html: string,
  documentUrl: string,
): RenderedLink[] {
  const dom = new JSDOM(html, { url: documentUrl });
  try {
    return Array.from(
      dom.window.document.querySelectorAll("#main-content a[href]"),
      (el) => ({
        href: el.getAttribute("href"),
        hasDownload: el.hasAttribute("download"),
      }),
    );
  } finally {
    dom.window.close();
  }
}

async function scanLoopbackLocalePage(
  path: string,
  loopbackOrigin: string,
  fetchDoc: DocumentFetchFn = fetchLoopbackDocumentHtml,
  probe: ProbeFn = probeLoopbackDownloadUrl,
): Promise<void> {
  const { finalUrl, html } = await fetchSameOriginLoopbackDocument(
    path,
    loopbackOrigin,
    fetchDoc,
  );
  const links = extractMainContentLinksFromHtml(html, finalUrl);
  await verifyLocalDownloadLinks(links, finalUrl, loopbackOrigin, probe);
}

async function verifyPageLocalDownloadLinks(
  page: Page,
  baseURL: string | undefined,
): Promise<void> {
  const loopbackOrigin = resolveLoopbackOrigin(baseURL);
  if (loopbackOrigin === null) return;
  if (resolveLoopbackOrigin(page.url()) !== loopbackOrigin) return;
  const links = await page.locator("#main-content a[href]").evaluateAll((els) =>
    els.map((el) => ({
      href: el.getAttribute("href"),
      hasDownload: el.hasAttribute("download"),
    })),
  );
  await verifyLocalDownloadLinks(
    links,
    page.url(),
    loopbackOrigin,
    probeLoopbackDownloadUrl,
  );
}

test.describe("site smoke", () => {
  for (const [path, heading] of SITE_PAGE_CASES) {
    test(`${path} renders current site content`, async ({ page, baseURL }) => {
      const pageErrors = collectBrowserErrors(page);

      const response = await page.goto(path, { waitUntil: "domcontentloaded" });

      expect(response?.status(), `${path} should return HTTP 200`).toBe(200);
      if (heading !== undefined) {
        await expect(
          page.getByRole("heading", { level: 1, name: heading }),
        ).toBeVisible();
      }
      // domcontentloaded 和 load 都不能保证 hydration 已完成；等待页脚主题按钮
      // 在自身 hydration 后启用，再检查截至此时收集到的客户端错误。
      await expect(
        page.getByRole("button", {
          name: switchToSystemLabel,
          exact: true,
        }),
      ).toBeEnabled();
      expect(
        pageErrors,
        `${path} should not throw in the browser`,
      ).toStrictEqual([]);

      await verifyPageLocalDownloadLinks(page, baseURL);
    });
  }

  test("non-default locale pages have valid local download links", async ({
    baseURL,
  }) => {
    const loopbackOrigin = resolveLoopbackOrigin(baseURL);
    test.skip(
      loopbackOrigin === null,
      "非回环 baseURL 跳过额外语种本地下载链接扫描",
    );
    if (loopbackOrigin === null) return;
    for (const path of EXTRA_LOCALE_PAGE_PATHS) {
      await scanLoopbackLocalePage(path, loopbackOrigin);
    }
  });

  test("local download link check handles valid downloads, non-downloads, redirects, and broken targets", async () => {
    const origin = "http://localhost:3000";
    const registered = new Set([...REGISTERED_PATHS, "/docs/release.2026.1"]);
    const link = (href: string, hasDownload = false): RenderedLink => ({
      href,
      hasDownload,
    });
    const probed: string[] = [];
    const ok = (contentType?: string): ProbeResponse =>
      contentType === undefined
        ? { status: 200 }
        : { status: 200, contentType };
    const redir = (status: number, location: string): ProbeResponse => ({
      status,
      location,
    });
    const html200 = ok("text/html; charset=utf-8");
    const stubResponses = new Map<string, ProbeResponse>([
      ["/downloads/product%20spec.pdf?v=2", ok("application/pdf")],
      ["/downloads/cat%C3%A1logo.pdf?v=1", ok("application/octet-stream")],
      ["/downloads/raw-spec.pdf", ok()],
      [
        "/old-spec.pdf",
        redir(308, "/downloads/product%20spec.pdf?v=2#ignored"),
      ],
      ["/old-catalog.zip", redir(308, "/downloads/cat%C3%A1logo.pdf?v=1")],
      ["/exports/printable", html200],
      ["/downloads/guide.html", html200],
      [
        "/external-redirect.pdf",
        redir(302, "https://cdn.example.com/spec.pdf"),
      ],
      ["/downloads/to-contact.pdf", redir(308, "/contact")],
      ["/downloads/soft-404.zip", ok("application/xhtml+xml")],
      ["/contact", html200],
      ["/downloads/empty.pdf", { status: 204 }],
      ["/downloads/reset.pdf", { status: 205 }],
      ["/downloads/loop.pdf", redir(302, "/downloads/loop.pdf")],
    ]);

    const stubProbe: ProbeFn = async (url, method) => {
      probed.push(`${method} ${url}`);
      const { pathname, search } = new URL(url);
      const key = `${pathname}${search}`;
      if (method === "HEAD" && key === "/downloads/product%20spec.pdf?v=2") {
        return { status: 405 };
      }
      return stubResponses.get(key) ?? { status: 404 };
    };

    const run = (
      links: readonly RenderedLink[],
      path = "/",
      reg: ReadonlySet<string> = registered,
    ) =>
      verifyLocalDownloadLinks(
        links,
        `${origin}${path}`,
        origin,
        stubProbe,
        reg,
      );

    // 严格回环限制：外部 staging baseURL 零探测，且直接探测非回环 URL 会被拒绝
    expect(resolveLoopbackOrigin("http://localhost:3000")).toBe(
      "http://localhost:3000",
    );
    expect(resolveLoopbackOrigin("http://127.0.0.1:3000")).toBe(
      "http://127.0.0.1:3000",
    );
    expect(resolveLoopbackOrigin("http://[::1]:3000")).toBe(
      "http://[::1]:3000",
    );
    expect(resolveLoopbackOrigin("https://staging.example.com")).toBeNull();
    expect(resolveLoopbackOrigin("http://localhost.example.com")).toBeNull();
    expect(resolveLoopbackOrigin("http://0.0.0.0:3000")).toBeNull();
    expect(resolveLoopbackOrigin(undefined)).toBeNull();

    const stagingProbes: string[] = [];
    await verifyLocalDownloadLinks(
      [link("/downloads/product%20spec.pdf?v=2")],
      "https://staging.example.com/",
      "https://staging.example.com",
      async (url, method) => {
        stagingProbes.push(`${method} ${url}`);
        return ok("application/pdf");
      },
      registered,
    );
    expect(stagingProbes).toStrictEqual([]);
    await expect(
      probeLoopbackDownloadUrl(
        "https://staging.example.com/downloads/spec.pdf",
        "HEAD",
      ),
    ).rejects.toThrow(/Refused non-loopback probe/u);

    // 绿例：单语种站点无额外语种路径，且单语种注册路由与无下载链接页面零请求通过
    expect(
      getExtraLocalePagePaths(
        [DEFAULT_LOCALE],
        DEFAULT_LOCALE,
        PUBLIC_STATIC_PAGE_DEFINITIONS,
      ),
    ).toStrictEqual([]);
    const singleLocaleRegistered = new Set(
      PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) =>
        normalizePathname(getLocalePath(DEFAULT_LOCALE, path)),
      ),
    );
    await run([link("/contact")], "/", singleLocaleRegistered);
    expect(probed).toStrictEqual([]);

    // 绿例：空格/Unicode+query（剥离 #fragment）、本地重定向（含 octet-stream 与缺省 content-type）、合法 HTML 下载、HEAD 405->GET、跨源跳转停止、跳过注册含点路由与普通/外链
    await run(
      [
        link("/downloads/product%20spec.pdf?v=2#page=1"),
        link("/downloads/catálogo.pdf?v=1#top"),
        link("/downloads/raw-spec.pdf"),
        link("/old-spec.pdf", true),
        link("/old-catalog.zip"),
        link("/exports/printable", true),
        link("/downloads/guide.html"),
        link("/external-redirect.pdf"),
        link("/docs/release.2026.1?tab=1"),
        link("/products/sample.v2"),
        link("/contact"),
        link("#faq"),
        link("https://example.com/spec.pdf", true),
        link("//cdn.example.com/spec.pdf"),
        link("mailto:sales@example.com"),
        link("tel:+123456789"),
        link("javascript:void(0)"),
        link("data:text/plain,hello"),
      ],
      "/products",
    );
    expect(probed.some((entry) => entry.includes("example.com"))).toBe(false);
    expect(probed).toContain(`GET ${origin}/downloads/product%20spec.pdf?v=2`);
    expect(probed).toContain(`HEAD ${origin}/downloads/cat%C3%A1logo.pdf?v=1`);

    // 红例：缺失文件、204/205 无内容、非 HTML 下载重定向/直出 HTML 与重定向环路均报告 sourcePage、href、状态码与 content-type
    await expect(
      run(
        [
          link("/downloads/missing.pdf"),
          link("/downloads/empty.pdf"),
          link("/downloads/reset.pdf"),
          link("/downloads/to-contact.pdf"),
          link("/downloads/soft-404.zip"),
          link("/downloads/loop.pdf"),
        ],
        "/privacy",
      ),
    ).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*href="\/downloads\/empty\.pdf".*HTTP 204[\s\S]*href="\/downloads\/reset\.pdf".*HTTP 205[\s\S]*href="\/downloads\/to-contact\.pdf".*HTTP 200 with unexpected content-type "text\/html"[\s\S]*href="\/downloads\/soft-404\.zip".*HTTP 200 with unexpected content-type "application\/xhtml\+xml"[\s\S]*href="\/downloads\/loop\.pdf".*redirect loop/u,
    );

    // 非默认语种主文档惰性扫描：跨源 302 拒绝且零外访，同源 308 跟随并扫描 #main-content 下载链接
    const docFetched: string[] = [];
    const docStubs = new Map<string, DocumentFetchResponse>([
      [
        "/es/cross-origin",
        { status: 302, location: "http://127.0.0.1:4999/landing" },
      ],
      ["/es/privacy", { status: 308, location: "/es/privacy-v2" }],
      [
        "/es/privacy-v2",
        {
          status: 200,
          html: '<html><body><nav><a href="/downloads/ignored.pdf">Nav</a></nav><main id="main-content"><a href="/downloads/raw-spec.pdf">Spec</a></main></body></html>',
        },
      ],
      ["/es/broken-redirect", { status: 308, location: "/es/broken-v2" }],
      [
        "/es/broken-v2",
        {
          status: 200,
          html: '<html><body><main id="main-content"><a href="/downloads/missing.pdf">Missing</a></main></body></html>',
        },
      ],
      ["/es/loop", { status: 302, location: "/es/loop" }],
    ]);
    const stubDocFetch: DocumentFetchFn = async (url) => {
      docFetched.push(url);
      const { pathname, search } = new URL(url);
      return docStubs.get(`${pathname}${search}`) ?? { status: 404 };
    };
    await expect(
      scanLoopbackLocalePage(
        "/es/cross-origin",
        origin,
        stubDocFetch,
        stubProbe,
      ),
    ).rejects.toThrow(
      /Refused cross-origin document redirect: sourcePage="\/es\/cross-origin".*http:\/\/127\.0\.0\.1:4999\/landing/u,
    );
    expect(docFetched.some((u) => u.includes("4999"))).toBe(false);
    await scanLoopbackLocalePage(
      "/es/privacy",
      origin,
      stubDocFetch,
      stubProbe,
    );
    expect(probed).toContain(`HEAD ${origin}/downloads/raw-spec.pdf`);
    expect(probed.some((u) => u.includes("ignored.pdf"))).toBe(false);
    await expect(
      scanLoopbackLocalePage(
        "/es/broken-redirect",
        origin,
        stubDocFetch,
        stubProbe,
      ),
    ).rejects.toThrow(
      /sourcePage="\/es\/broken-v2" href="\/downloads\/missing\.pdf".*HTTP 404/u,
    );
    await expect(
      scanLoopbackLocalePage("/es/loop", origin, stubDocFetch, stubProbe),
    ).rejects.toThrow(/sourcePage="\/es\/loop" hit document redirect loop/u);
  });
});

// 全站 Link 都关了预取：页面打开后不应再向 Worker 请求 RSC 数据（`?_rsc=`）。
test.describe("router prefetch", () => {
  for (const [path] of SITE_PAGE_CASES) {
    test(`${path} makes no RSC prefetch requests after load`, async ({
      page,
    }) => {
      const rscRequests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).searchParams.has("_rsc")) {
          rscRequests.push(request.url());
        }
      });

      await page.goto(path, { waitUntil: "domcontentloaded" });
      // 预取在 hydration 后、链接进入视口时发出；等主题按钮启用，再滚到底让所有链接进入视口。
      await expect(
        page.getByRole("button", {
          name: switchToSystemLabel,
          exact: true,
        }),
      ).toBeEnabled();
      await page.keyboard.press("End");
      await page.waitForLoadState("networkidle");

      expect(rscRequests).toStrictEqual([]);
    });
  }
});
