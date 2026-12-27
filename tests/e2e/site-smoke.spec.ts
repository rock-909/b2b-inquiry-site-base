import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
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
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const DOWNLOAD_SUFFIX_RE =
  /\.(?:pdf|zip|csv|xlsx?|docx?|pptx?|txt|tar|gz|7z|rar|st(?:p|ep)|dxf|dwg)$/iu;
const FILE_EXTENSION_RE = /^[^/.][^/]*\.([a-z0-9]{1,10})$/iu;
const HTML_EXTENSIONS = new Set(["html", "htm", "xhtml"]);

function normalizePathname(pathname: string): string {
  const withSlash = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return withSlash.length > 1 && withSlash.endsWith("/")
    ? withSlash.slice(0, -1)
    : withSlash;
}

const REGISTERED_PATHS: ReadonlySet<string> = new Set(
  LOCALES_CONFIG.locales.flatMap((locale) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) =>
      normalizePathname(getLocalePath(locale, path)),
    ),
  ),
);

function extractDecodedSegment(pathname: string): string {
  if (pathname.endsWith("/")) return "";
  const rawSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!rawSegment) return "";
  try {
    return decodeURIComponent(rawSegment);
  } catch {
    return rawSegment;
  }
}

function hasDownloadSuffix(pathname: string): boolean {
  const segment = extractDecodedSegment(pathname);
  return segment.length > 0 && DOWNLOAD_SUFFIX_RE.test(segment);
}

function hasNonHtmlDownloadSuffix(pathname: string): boolean {
  const segment = extractDecodedSegment(pathname);
  const match = FILE_EXTENSION_RE.exec(segment);
  const ext = match?.[1]?.toLowerCase();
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
  if (registeredPaths.has(normalizedPath)) {
    return null;
  }

  if (
    !link.hasDownload &&
    !normalizedPath.startsWith("/downloads/") &&
    !hasDownloadSuffix(resolved.pathname)
  ) {
    return null;
  }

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
  sourcePage: string,
  href: string,
): { nextUrl?: string; stop?: boolean; error?: string } {
  const location = res.location?.trim() ?? "";
  if (!location) {
    return {
      error: `sourcePage="${sourcePage}" href="${href}" probeUrl="${currentUrl}" returned HTTP ${res.status} without Location`,
    };
  }
  let next: URL;
  try {
    next = new URL(location, currentUrl);
  } catch {
    return {
      error: `sourcePage="${sourcePage}" href="${href}" probeUrl="${currentUrl}" returned HTTP ${res.status} with invalid Location "${location}"`,
    };
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") {
    return {
      error: `sourcePage="${sourcePage}" href="${href}" probeUrl="${currentUrl}" redirected to unsupported protocol "${next.protocol}"`,
    };
  }
  // 同源链接跳转到外部源时立即停止，不请求外部源也不判失败。
  if (next.origin !== baseOrigin) {
    return { stop: true };
  }
  return { nextUrl: `${next.origin}${next.pathname}${next.search}` };
}

async function probeDownloadCandidate(
  candidate: DownloadCandidate,
  sourcePage: string,
  baseOrigin: string,
  probe: ProbeFn,
  registeredPaths: ReadonlySet<string>,
): Promise<string | null> {
  const visited = new Set<string>([candidate.probeUrl]);
  let currentUrl = candidate.probeUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (new URL(currentUrl).origin !== baseOrigin) {
      throw new Error(
        `Refused cross-origin probe "${currentUrl}" (expected "${baseOrigin}")`,
      );
    }

    let res = await probe(currentUrl, "HEAD");
    if (res.status === 405 || res.status === 501) {
      res = await probe(currentUrl, "GET");
    }

    if (res.status === 200 || res.status === 206) {
      const badHtmlType = isUnexpectedHtmlDownload(
        res,
        candidate,
        currentUrl,
        registeredPaths,
      );
      return badHtmlType
        ? `sourcePage="${sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" returned HTTP ${res.status} with unexpected content-type "${badHtmlType}"`
        : null;
    }

    if (res.status >= 300 && res.status <= 399) {
      const next = resolveNextRedirectHop(
        res,
        currentUrl,
        baseOrigin,
        sourcePage,
        candidate.href,
      );
      if (next.error) return next.error;
      if (next.stop || !next.nextUrl) return null;
      if (visited.has(next.nextUrl)) {
        return `sourcePage="${sourcePage}" href="${candidate.href}" hit redirect loop at "${next.nextUrl}"`;
      }
      if (hop === MAX_REDIRECT_HOPS) {
        return `sourcePage="${sourcePage}" href="${candidate.href}" exceeded maxRedirects (${MAX_REDIRECT_HOPS}) at "${next.nextUrl}"`;
      }
      visited.add(next.nextUrl);
      currentUrl = next.nextUrl;
      continue;
    }

    return `sourcePage="${sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" returned HTTP ${res.status}`;
  }

  return `sourcePage="${sourcePage}" href="${candidate.href}" exceeded maxRedirects (${MAX_REDIRECT_HOPS})`;
}

// 仅校验主内容区内明确的本地下载链接：显式 download 属性、/downloads/... 或常见文档/压缩包/CAD 后缀。
async function verifyLocalDownloadLinks(
  links: readonly RenderedLink[],
  pageUrl: string,
  baseOrigin: string,
  probe: ProbeFn,
  registeredPaths: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const parsedPage = new URL(pageUrl);
  const sourcePage = `${parsedPage.pathname}${parsedPage.search}`;
  const seen = new Set<string>();
  const failures: string[] = [];

  for (const link of links) {
    const candidate = resolveDownloadCandidate(
      link,
      parsedPage,
      baseOrigin,
      registeredPaths,
    );
    if (!candidate || seen.has(candidate.probeUrl)) continue;
    seen.add(candidate.probeUrl);

    const failure = await probeDownloadCandidate(
      candidate,
      sourcePage,
      baseOrigin,
      probe,
      registeredPaths,
    );
    if (failure) failures.push(failure);
  }

  if (failures.length > 0) {
    throw new Error(
      `Broken local download link(s):\n- ${failures.join("\n- ")}`,
    );
  }
}

async function verifyPageLocalDownloadLinks(
  page: Page,
  request: APIRequestContext,
  baseURL: string | undefined,
): Promise<void> {
  const baseOrigin = new URL(baseURL ?? "http://localhost:3000").origin;
  const links = await page
    .locator("#main-content a[href]")
    .evaluateAll((elements) =>
      elements.map((el) => ({
        href: el.getAttribute("href"),
        hasDownload: el.hasAttribute("download"),
      })),
    );

  await verifyLocalDownloadLinks(
    links,
    page.url(),
    baseOrigin,
    async (url, method) => {
      const res = await request.fetch(url, { method, maxRedirects: 0 });
      const headers = res.headers();
      const result: ProbeResponse = {
        status: res.status(),
        location: headers.location ?? null,
        contentType: headers["content-type"] ?? null,
        contentDisposition: headers["content-disposition"] ?? null,
      };
      await res.dispose();
      return result;
    },
  );
}

test.describe("site smoke", () => {
  for (const [path, heading] of SITE_PAGE_CASES) {
    test(`${path} renders current site content`, async ({
      page,
      request,
      baseURL,
    }) => {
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

      await verifyPageLocalDownloadLinks(page, request, baseURL);
    });
  }

  test("local download link check handles valid downloads, non-downloads, redirects, and broken targets", async () => {
    const origin = "http://localhost:3000";
    const registered = new Set([...REGISTERED_PATHS, "/docs/release.2026.1"]);
    const probed: string[] = [];

    const stubProbe: ProbeFn = async (url, method) => {
      probed.push(`${method} ${url}`);
      const { pathname, search } = new URL(url);
      if (pathname === "/downloads/product%20spec.pdf" && search === "?v=2") {
        return method === "HEAD"
          ? { status: 405 }
          : { status: 200, contentType: "application/pdf" };
      }
      if (pathname === "/downloads/cat%C3%A1logo.pdf" && search === "?v=1") {
        return { status: 200, contentType: "application/octet-stream" };
      }
      if (pathname === "/downloads/raw-spec.pdf") {
        return { status: 200 };
      }
      if (pathname === "/old-spec.pdf") {
        return {
          status: 308,
          location: "/downloads/product%20spec.pdf?v=2#ignored",
        };
      }
      if (pathname === "/old-catalog.zip") {
        return {
          status: 308,
          location: "/downloads/cat%C3%A1logo.pdf?v=1",
        };
      }
      if (
        pathname === "/exports/printable" ||
        pathname === "/downloads/guide.html"
      ) {
        return { status: 200, contentType: "text/html; charset=utf-8" };
      }
      if (pathname === "/external-redirect.pdf") {
        return { status: 302, location: "https://cdn.example.com/spec.pdf" };
      }
      if (pathname === "/downloads/to-contact.pdf") {
        return { status: 308, location: "/contact" };
      }
      if (pathname === "/downloads/soft-404.zip") {
        return { status: 200, contentType: "application/xhtml+xml" };
      }
      if (pathname === "/contact") {
        return { status: 200, contentType: "text/html; charset=utf-8" };
      }
      if (pathname === "/downloads/empty.pdf") {
        return { status: 204 };
      }
      if (pathname === "/downloads/reset.pdf") {
        return { status: 205 };
      }
      if (pathname === "/downloads/loop.pdf") {
        return { status: 302, location: "/downloads/loop.pdf" };
      }
      return { status: 404 };
    };

    // 绿例：无下载链接的普通页面零请求通过
    await verifyLocalDownloadLinks(
      [],
      `${origin}/`,
      origin,
      stubProbe,
      registered,
    );
    expect(probed).toStrictEqual([]);

    // 绿例：空格/Unicode+query（剥离 #fragment）、本地重定向（含 octet-stream 与缺省 content-type）、合法 HTML 下载、HEAD 405->GET、跨源跳转停止、跳过注册含点路由与普通/外链
    await verifyLocalDownloadLinks(
      [
        {
          href: "/downloads/product%20spec.pdf?v=2#page=1",
          hasDownload: false,
        },
        { href: "/downloads/catálogo.pdf?v=1#top", hasDownload: false },
        { href: "/downloads/raw-spec.pdf", hasDownload: false },
        { href: "/old-spec.pdf", hasDownload: true },
        { href: "/old-catalog.zip", hasDownload: false },
        { href: "/exports/printable", hasDownload: true },
        { href: "/downloads/guide.html", hasDownload: false },
        { href: "/external-redirect.pdf", hasDownload: false },
        { href: "/docs/release.2026.1?tab=1", hasDownload: false },
        { href: "/products/sample.v2", hasDownload: false },
        { href: "/contact", hasDownload: false },
        { href: "#faq", hasDownload: false },
        { href: "https://example.com/spec.pdf", hasDownload: true },
        { href: "//cdn.example.com/spec.pdf", hasDownload: false },
        { href: "mailto:sales@example.com", hasDownload: false },
        { href: "tel:+123456789", hasDownload: false },
        { href: "javascript:void(0)", hasDownload: false },
        { href: "data:text/plain,hello", hasDownload: false },
      ],
      `${origin}/products`,
      origin,
      stubProbe,
      registered,
    );
    expect(probed.some((entry) => entry.includes("example.com"))).toBe(false);
    expect(probed).toContain(`GET ${origin}/downloads/product%20spec.pdf?v=2`);
    expect(probed).toContain(`HEAD ${origin}/downloads/cat%C3%A1logo.pdf?v=1`);

    // 红例：缺失文件、204/205 无内容、非 HTML 下载重定向/直出 HTML 与重定向环路均报告 sourcePage、href、状态码与 content-type
    await expect(
      verifyLocalDownloadLinks(
        [
          { href: "/downloads/missing.pdf", hasDownload: false },
          { href: "/downloads/empty.pdf", hasDownload: false },
          { href: "/downloads/reset.pdf", hasDownload: false },
          { href: "/downloads/to-contact.pdf", hasDownload: false },
          { href: "/downloads/soft-404.zip", hasDownload: false },
          { href: "/downloads/loop.pdf", hasDownload: false },
        ],
        `${origin}/privacy`,
        origin,
        stubProbe,
        registered,
      ),
    ).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*href="\/downloads\/empty\.pdf".*HTTP 204[\s\S]*href="\/downloads\/reset\.pdf".*HTTP 205[\s\S]*href="\/downloads\/to-contact\.pdf".*HTTP 200 with unexpected content-type "text\/html"[\s\S]*href="\/downloads\/soft-404\.zip".*HTTP 200 with unexpected content-type "application\/xhtml\+xml"[\s\S]*href="\/downloads\/loop\.pdf".*redirect loop/u,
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
