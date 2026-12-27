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
const HTML_EXTS = new Set(["html", "htm", "xhtml"]);

const normPath = (p: string) => {
  const s = p.startsWith("/") ? p : `/${p}`;
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
};
const mediaType = (h: string | null | undefined) =>
  h?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
const isHtml = (m: string) =>
  m === "text/html" || m === "application/xhtml+xml";

function resolveLoopbackOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    return h === "localhost" ||
      h === "[::1]" ||
      h === "::1" ||
      LOOPBACK_IPV4_RE.test(h)
      ? u.origin
      : null;
  } catch {
    return null;
  }
}

function getExtraLocalePagePaths(
  locales: readonly (typeof LOCALES_CONFIG.locales)[number][],
  defaultLocale: (typeof LOCALES_CONFIG.locales)[number],
  defs: readonly { readonly path: string }[],
): string[] {
  return locales
    .filter((l) => l !== defaultLocale)
    .flatMap((l) => defs.map(({ path }) => getLocalePath(l, path)));
}

const EXTRA_LOCALE_PAGE_PATHS = getExtraLocalePagePaths(
  LOCALES_CONFIG.locales,
  DEFAULT_LOCALE,
  PUBLIC_STATIC_PAGE_DEFINITIONS,
);
const REGISTERED_PATHS: ReadonlySet<string> = new Set(
  LOCALES_CONFIG.locales.flatMap((l) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) =>
      normPath(getLocalePath(l, path)),
    ),
  ),
);

function decodeSegment(pathname: string): string {
  if (pathname.endsWith("/")) return "";
  const raw = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

type RenderedLink = { href: string | null; hasDownload: boolean };
type ProbeRes = {
  status: number;
  location?: string | null;
  contentType?: string | null;
  contentDisposition?: string | null;
  html?: string;
};
type ProbeFn = (url: string, method: "HEAD" | "GET") => Promise<ProbeRes>;
type DocFetchFn = (url: string) => Promise<ProbeRes>;
type Candidate = { href: string; probeUrl: string; isNonHtml: boolean };

function resolveCandidate(
  link: RenderedLink,
  pageUrl: URL,
  origin: string,
  reg: ReadonlySet<string>,
): Candidate | null {
  const raw = link.href?.trim() ?? "";
  if (!raw || raw.startsWith("#") || raw.startsWith("//")) return null;
  let u: URL;
  try {
    u = URI_SCHEME_RE.test(raw) ? new URL(raw) : new URL(raw, pageUrl);
  } catch {
    return null;
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    u.origin !== origin
  ) {
    return null;
  }
  const norm = normPath(u.pathname);
  if (reg.has(norm)) return null;
  const seg = decodeSegment(u.pathname);
  if (
    !link.hasDownload &&
    !norm.startsWith("/downloads/") &&
    !(seg && DOWNLOAD_SUFFIX_RE.test(seg))
  ) {
    return null;
  }
  const ext = FILE_EXTENSION_RE.exec(seg)?.[1]?.toLowerCase();
  return {
    href: raw,
    probeUrl: `${u.origin}${u.pathname}${u.search}`,
    isNonHtml: ext !== undefined && !HTML_EXTS.has(ext),
  };
}

function stepRedirect(
  res: ProbeRes,
  cur: string,
  origin: string,
  visited: Set<string>,
  hop: number,
  label: string,
  mode: "stop" | "refuse",
): { nextUrl?: string; stop?: boolean; error?: string } {
  const loc = res.location?.trim() ?? "";
  if (!loc) {
    return { error: `${label} returned HTTP ${res.status} without Location` };
  }
  let next: URL;
  try {
    next = new URL(loc, cur);
  } catch {
    return {
      error: `${label} returned HTTP ${res.status} with invalid Location "${loc}"`,
    };
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") {
    return {
      error: `${label} redirected to unsupported protocol "${next.protocol}"`,
    };
  }
  if (next.origin !== origin) {
    return mode === "stop"
      ? { stop: true }
      : {
          error: `Refused cross-origin document redirect: ${label} -> "${next.href}" (expected "${origin}")`,
        };
  }
  const nextUrl = `${next.origin}${next.pathname}${next.search}`;
  if (visited.has(nextUrl)) {
    return { error: `${label} hit redirect loop at "${nextUrl}"` };
  }
  if (hop === MAX_REDIRECT_HOPS) {
    return {
      error: `${label} exceeded maxRedirects (${MAX_REDIRECT_HOPS}) at "${nextUrl}"`,
    };
  }
  visited.add(nextUrl);
  return { nextUrl };
}

async function probeCandidate(
  cand: Candidate,
  sourcePage: string,
  origin: string,
  probe: ProbeFn,
  reg: ReadonlySet<string>,
): Promise<string | null> {
  const tag = `sourcePage="${sourcePage}" href="${cand.href}"`;
  const visited = new Set([cand.probeUrl]);
  let cur = cand.probeUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (resolveLoopbackOrigin(cur) !== origin) {
      throw new Error(
        `Refused non-loopback or cross-origin probe "${cur}" (expected "${origin}")`,
      );
    }
    let res = await probe(cur, "HEAD");
    if (res.status === 405 || res.status === 501) res = await probe(cur, "GET");
    if (res.status === 200 || res.status === 206) {
      const mt = mediaType(res.contentType);
      const toReg =
        cur !== cand.probeUrl && reg.has(normPath(new URL(cur).pathname));
      return isHtml(mt) &&
        mediaType(res.contentDisposition) !== "attachment" &&
        (cand.isNonHtml || toReg)
        ? `${tag} probeUrl="${cur}" returned HTTP ${res.status} with unexpected content-type "${mt}"`
        : null;
    }
    if (res.status >= 300 && res.status <= 399) {
      const s = stepRedirect(
        res,
        cur,
        origin,
        visited,
        hop,
        `${tag} probeUrl="${cur}"`,
        "stop",
      );
      if (s.error) return s.error;
      if (s.stop || !s.nextUrl) return null;
      cur = s.nextUrl;
      continue;
    }
    return `${tag} probeUrl="${cur}" returned HTTP ${res.status}`;
  }
  return `${tag} exceeded maxRedirects (${MAX_REDIRECT_HOPS})`;
}

// 仅校验主内容区内明确的本地下载链接：显式 download 属性、/downloads/... 或常见文档/压缩包/CAD 后缀。
async function verifyLocalDownloadLinks(
  links: readonly RenderedLink[],
  pageUrl: string,
  baseOrigin: string,
  probe: ProbeFn,
  reg: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const origin = resolveLoopbackOrigin(baseOrigin);
  if (origin === null) return;
  const parsed = new URL(pageUrl);
  if (parsed.origin !== origin) return;
  const sourcePage = `${parsed.pathname}${parsed.search}`;
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const link of links) {
    const cand = resolveCandidate(link, parsed, origin, reg);
    if (!cand || seen.has(cand.probeUrl)) continue;
    seen.add(cand.probeUrl);
    const err = await probeCandidate(cand, sourcePage, origin, probe, reg);
    if (err) failures.push(err);
  }
  if (failures.length > 0) {
    throw new Error(
      `Broken local download link(s):\n- ${failures.join("\n- ")}`,
    );
  }
}

async function readBoundedHtml(
  body: ReadableStream<Uint8Array> | null,
  url: string,
  ctrl: AbortController,
): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const dec = new TextDecoder();
  let html = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_DOCUMENT_BYTES) {
        await reader.cancel();
        ctrl.abort();
        throw new Error(
          `Document "${url}" exceeded max size (${MAX_DOCUMENT_BYTES} bytes)`,
        );
      }
      html += dec.decode(value, { stream: true });
    }
    return html + dec.decode();
  } finally {
    reader.releaseLock();
  }
}

// 仅允许回环请求；探针仅读响应头后取消流并中止连接，主文档 GET 仅在 200 HTML 时有界读取正文。
async function fetchLoopback(
  url: string,
  method: "HEAD" | "GET",
  readHtml = false,
): Promise<ProbeRes> {
  if (resolveLoopbackOrigin(url) === null) {
    throw new Error(
      `Refused non-loopback ${readHtml ? "document fetch" : "probe"} "${url}"`,
    );
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      redirect: "manual",
      signal: ctrl.signal,
    });
    const out: ProbeRes = {
      status: res.status,
      location: res.headers.get("location"),
      contentType: res.headers.get("content-type"),
      contentDisposition: res.headers.get("content-disposition"),
    };
    if (readHtml && out.status === 200 && isHtml(mediaType(out.contentType))) {
      return { ...out, html: await readBoundedHtml(res.body, url, ctrl) };
    }
    try {
      await res.body?.cancel();
    } catch {
      // 忽略取消流时的传输中止错误
    }
    ctrl.abort();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

const probeLoopbackUrl: ProbeFn = (url, method) => fetchLoopback(url, method);
const fetchLoopbackDoc: DocFetchFn = (url) => fetchLoopback(url, "GET", true);

async function scanLoopbackLocalePage(
  path: string,
  origin: string,
  fetchDoc: DocFetchFn = fetchLoopbackDoc,
  probe: ProbeFn = probeLoopbackUrl,
): Promise<void> {
  if (resolveLoopbackOrigin(origin) !== origin) {
    throw new Error(`Refused non-loopback document origin "${origin}"`);
  }
  const init = new URL(path, origin);
  if (init.origin !== origin) {
    throw new Error(
      `Refused cross-origin document redirect: sourcePage="${path}" -> "${init.href}" (expected "${origin}")`,
    );
  }
  let cur = `${init.origin}${init.pathname}${init.search}`;
  const visited = new Set([cur]);
  let html = "";

  // 逐跳手动跟随主文档重定向并在连接前校验 origin，避免跨源外访或静默漏检；用默认惰性 JSDOM 解析链接（不执行脚本、不抓取子资源）。
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (resolveLoopbackOrigin(cur) !== origin) {
      throw new Error(
        `Refused non-loopback or cross-origin document fetch "${cur}" (expected "${origin}")`,
      );
    }
    const res = await fetchDoc(cur);
    if (res.status >= 300 && res.status <= 399) {
      const s = stepRedirect(
        res,
        cur,
        origin,
        visited,
        hop,
        `sourcePage="${path}" (${cur})`,
        "refuse",
      );
      if (s.error || !s.nextUrl) {
        throw new Error(s.error ?? `Invalid redirect on ${path}`);
      }
      cur = s.nextUrl;
      continue;
    }
    if (res.status !== 200) {
      throw new Error(
        `sourcePage="${path}" (${cur}) returned HTTP ${res.status}`,
      );
    }
    const mt = mediaType(res.contentType);
    if (!isHtml(mt)) {
      throw new Error(
        `sourcePage="${path}" (${cur}) returned HTTP 200 with unexpected content-type "${mt || "(missing)"}"`,
      );
    }
    html = res.html ?? "";
    break;
  }
  const dom = new JSDOM(html, { url: cur });
  let links: RenderedLink[];
  try {
    links = Array.from(
      dom.window.document.querySelectorAll("#main-content a[href]"),
      (el) => ({
        href: el.getAttribute("href"),
        hasDownload: el.hasAttribute("download"),
      }),
    );
  } finally {
    dom.window.close();
  }
  await verifyLocalDownloadLinks(links, cur, origin, probe);
}

async function verifyPageLocalDownloadLinks(
  page: Page,
  baseURL: string | undefined,
): Promise<void> {
  const origin = resolveLoopbackOrigin(baseURL);
  if (origin === null || resolveLoopbackOrigin(page.url()) !== origin) return;
  const links = await page.locator("#main-content a[href]").evaluateAll((els) =>
    els.map((el) => ({
      href: el.getAttribute("href"),
      hasDownload: el.hasAttribute("download"),
    })),
  );
  await verifyLocalDownloadLinks(links, page.url(), origin, probeLoopbackUrl);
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
    const reg = new Set([...REGISTERED_PATHS, "/docs/release.2026.1"]);
    const toLinks = (items: (string | [string, true])[]): RenderedLink[] =>
      items.map((x) =>
        typeof x === "string"
          ? { href: x, hasDownload: false }
          : { href: x[0], hasDownload: x[1] },
      );
    const probed: string[] = [];
    const ok = (contentType?: string): ProbeRes =>
      contentType === undefined
        ? { status: 200 }
        : { status: 200, contentType };
    const redir = (status: number, location: string): ProbeRes => ({
      status,
      location,
    });
    const html200 = ok("text/html; charset=utf-8");
    const stubs: Record<string, ProbeRes> = {
      "/downloads/product%20spec.pdf?v=2": ok("application/pdf"),
      "/downloads/cat%C3%A1logo.pdf?v=1": ok("application/octet-stream"),
      "/downloads/raw-spec.pdf": ok(),
      "/old-spec.pdf": redir(308, "/downloads/product%20spec.pdf?v=2#ignored"),
      "/old-catalog.zip": redir(308, "/downloads/cat%C3%A1logo.pdf?v=1"),
      "/exports/printable": html200,
      "/downloads/guide.html": html200,
      "/external-redirect.pdf": redir(302, "https://cdn.example.com/spec.pdf"),
      "/downloads/to-contact.pdf": redir(308, "/contact"),
      "/downloads/soft-404.zip": ok("application/xhtml+xml"),
      "/contact": html200,
      "/downloads/empty.pdf": { status: 204 },
      "/downloads/reset.pdf": { status: 205 },
      "/downloads/loop.pdf": redir(302, "/downloads/loop.pdf"),
    };
    const stubProbe: ProbeFn = async (url, method) => {
      probed.push(`${method} ${url}`);
      const u = new URL(url);
      const key = `${u.pathname}${u.search}`;
      if (method === "HEAD" && key === "/downloads/product%20spec.pdf?v=2") {
        return { status: 405 };
      }
      return stubs[key] ?? { status: 404 };
    };
    const run = (
      items: (string | [string, true])[],
      path = "/",
      r: ReadonlySet<string> = reg,
    ) =>
      verifyLocalDownloadLinks(
        toLinks(items),
        `${origin}${path}`,
        origin,
        stubProbe,
        r,
      );

    // 严格回环限制：外部 staging 零探测，非回环 URL 拒绝
    const validLoopbacks = [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://[::1]:3000",
    ];
    expect(validLoopbacks.map(resolveLoopbackOrigin)).toStrictEqual(
      validLoopbacks,
    );
    expect(
      [
        "https://staging.example.com",
        "http://localhost.example.com",
        "http://0.0.0.0:3000",
        undefined,
      ].map(resolveLoopbackOrigin),
    ).toStrictEqual([null, null, null, null]);
    const extProbes: string[] = [];
    await verifyLocalDownloadLinks(
      toLinks(["/downloads/product%20spec.pdf?v=2"]),
      "https://staging.example.com/",
      "https://staging.example.com",
      async (u, m) => {
        extProbes.push(`${m} ${u}`);
        return ok("application/pdf");
      },
      reg,
    );
    expect(extProbes).toStrictEqual([]);
    await expect(
      probeLoopbackUrl(
        "https://staging.example.com/downloads/spec.pdf",
        "HEAD",
      ),
    ).rejects.toThrow(/Refused non-loopback probe/u);

    // 单语种无额外语种路径，无下载链接页面零请求通过
    expect(
      getExtraLocalePagePaths(
        [DEFAULT_LOCALE],
        DEFAULT_LOCALE,
        PUBLIC_STATIC_PAGE_DEFINITIONS,
      ),
    ).toStrictEqual([]);
    await run(
      ["/contact"],
      "/",
      new Set(
        PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) =>
          normPath(getLocalePath(DEFAULT_LOCALE, path)),
        ),
      ),
    );
    expect(probed).toStrictEqual([]);

    // 绿例：空格/Unicode+query、本地重定向、合法 HTML 下载、HEAD 405->GET、跨源跳转停止、跳过普通/外链
    await run(
      [
        "/downloads/product%20spec.pdf?v=2#page=1",
        "/downloads/catálogo.pdf?v=1#top",
        "/downloads/raw-spec.pdf",
        ["/old-spec.pdf", true],
        "/old-catalog.zip",
        ["/exports/printable", true],
        "/downloads/guide.html",
        "/external-redirect.pdf",
        "/docs/release.2026.1?tab=1",
        "/products/sample.v2",
        "/contact",
        "#faq",
        ["https://example.com/spec.pdf", true],
        "//cdn.example.com/spec.pdf",
        "mailto:sales@example.com",
        "tel:+123456789",
        "javascript:void(0)",
        "data:text/plain,hello",
      ],
      "/products",
    );
    expect(probed.some((e) => e.includes("example.com"))).toBe(false);
    expect(probed).toContain(`GET ${origin}/downloads/product%20spec.pdf?v=2`);
    expect(probed).toContain(`HEAD ${origin}/downloads/cat%C3%A1logo.pdf?v=1`);

    // 红例：缺失文件、204/205、非 HTML 下载返回 HTML 与重定向环路
    await expect(
      run(
        [
          "/downloads/missing.pdf",
          "/downloads/empty.pdf",
          "/downloads/reset.pdf",
          "/downloads/to-contact.pdf",
          "/downloads/soft-404.zip",
          "/downloads/loop.pdf",
        ],
        "/privacy",
      ),
    ).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*href="\/downloads\/empty\.pdf".*HTTP 204[\s\S]*href="\/downloads\/reset\.pdf".*HTTP 205[\s\S]*href="\/downloads\/to-contact\.pdf".*HTTP 200 with unexpected content-type "text\/html"[\s\S]*href="\/downloads\/soft-404\.zip".*HTTP 200 with unexpected content-type "application\/xhtml\+xml"[\s\S]*href="\/downloads\/loop\.pdf".*redirect loop/u,
    );

    // 非默认语种主文档惰性扫描：跨源 302 拒绝且零外访、同源 302 跟随、非 HTML 200 拒绝、坏链与环路失败
    const docFetched: string[] = [];
    const htmlDoc = (b: string): ProbeRes => ({
      ...html200,
      html: `<html><body>${b}</body></html>`,
    });
    const docStubs: Record<string, ProbeRes> = {
      "/es/cross-origin": redir(302, "http://127.0.0.1:4999/landing"),
      "/es/privacy": redir(302, "/es/privacy-v2"),
      "/es/privacy-v2": htmlDoc(
        '<nav><a href="/downloads/ignored.pdf">N</a></nav><main id="main-content"><a href="/downloads/raw-spec.pdf">S</a></main>',
      ),
      "/es/non-html": {
        status: 200,
        contentType: "application/json",
        html: "{}",
      },
      "/es/broken": htmlDoc(
        '<main id="main-content"><a href="/downloads/missing.pdf">X</a></main>',
      ),
      "/es/loop": redir(302, "/es/loop"),
    };
    const scan = (p: string) =>
      scanLoopbackLocalePage(
        p,
        origin,
        async (url) => {
          docFetched.push(url);
          const u = new URL(url);
          return docStubs[`${u.pathname}${u.search}`] ?? { status: 404 };
        },
        stubProbe,
      );
    await expect(scan("/es/cross-origin")).rejects.toThrow(
      /Refused cross-origin document redirect: sourcePage="\/es\/cross-origin".*http:\/\/127\.0\.0\.1:4999\/landing/u,
    );
    expect(docFetched.some((u) => u.includes("4999"))).toBe(false);
    await scan("/es/privacy");
    expect(probed).toContain(`HEAD ${origin}/downloads/raw-spec.pdf`);
    expect(probed.some((u) => u.includes("ignored.pdf"))).toBe(false);
    await expect(scan("/es/non-html")).rejects.toThrow(
      /unexpected content-type "application\/json"/u,
    );
    await expect(scan("/es/broken")).rejects.toThrow(
      /sourcePage="\/es\/broken" href="\/downloads\/missing\.pdf".*HTTP 404/u,
    );
    await expect(scan("/es/loop")).rejects.toThrow(
      /sourcePage="\/es\/loop".*redirect loop/u,
    );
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
