import { expect, test } from "@playwright/test";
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

const MAX_HOPS = 5;
const TIMEOUT_MS = 10_000;
const MAX_DOC_BYTES = 2 * 1024 * 1024;
const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const DL_EXT_RE =
  /\.(?:pdf|zip|csv|xlsx?|docx?|pptx?|txt|tar|gz|7z|rar|st(?:p|ep)|dxf|dwg)$/iu;
const EXT_RE = /^[^/.][^/]*\.([a-z0-9]{1,10})$/iu;
const HTML_EXTS = new Set(["html", "htm", "xhtml"]);

const norm = (p: string) => {
  const s = p.startsWith("/") ? p : `/${p}`;
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
};
const mime = (h?: string | null) =>
  h?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
const isHtml = (m: string) =>
  m === "text/html" || m === "application/xhtml+xml";
const isHttp = (u: URL) => u.protocol === "http:" || u.protocol === "https:";
const stripHash = (u: URL) => `${u.origin}${u.pathname}${u.search}`;

function resolveLoopbackOrigin(raw?: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    return isHttp(u) &&
      (h === "localhost" || h === "[::1]" || h === "::1" || LOOPBACK_V4.test(h))
      ? u.origin
      : null;
  } catch {
    return null;
  }
}

type Locale = (typeof LOCALES_CONFIG.locales)[number];
const localePaths = (ls: readonly Locale[]) =>
  ls.flatMap((l) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) => getLocalePath(l, path)),
  );
const EXTRA_LOCALE_PATHS = localePaths(
  LOCALES_CONFIG.locales.filter((l) => l !== DEFAULT_LOCALE),
);
const REGISTERED_PATHS: ReadonlySet<string> = new Set(
  localePaths(LOCALES_CONFIG.locales).map(norm),
);

type RenderedLink = { href: string | null; hasDownload: boolean };
type ProbeRes = {
  status: number;
  location?: string | null | undefined;
  contentType?: string | null | undefined;
  contentDisposition?: string | null | undefined;
  html?: string | undefined;
};
type ProbeFn = (url: string, method: "HEAD" | "GET") => Promise<ProbeRes>;

function decodeSeg(pathname: string): string {
  const raw = pathname.endsWith("/")
    ? ""
    : pathname.slice(pathname.lastIndexOf("/") + 1);
  try {
    return raw ? decodeURIComponent(raw) : "";
  } catch {
    return raw;
  }
}

function resolveCandidate(
  link: RenderedLink,
  pageUrl: URL,
  origin: string,
  reg: ReadonlySet<string>,
) {
  const raw = link.href?.trim() ?? "";
  if (!raw || raw.startsWith("#") || raw.startsWith("//")) return null;
  let u: URL;
  try {
    u = SCHEME_RE.test(raw) ? new URL(raw) : new URL(raw, pageUrl);
  } catch {
    return null;
  }
  const n = norm(u.pathname);
  if (!isHttp(u) || u.origin !== origin || reg.has(n)) return null;
  const seg = decodeSeg(u.pathname);
  if (
    !link.hasDownload &&
    !n.startsWith("/downloads/") &&
    !(seg && DL_EXT_RE.test(seg))
  ) {
    return null;
  }
  const ext = EXT_RE.exec(seg)?.[1]?.toLowerCase();
  return {
    href: raw,
    probeUrl: stripHash(u),
    isNonHtml: ext !== undefined && !HTML_EXTS.has(ext),
  };
}

// 逐跳手动跟随回环重定向并在连接前校验 origin：下载探针跨源静默停止，主文档跨源可见拒绝。
async function followLoopback(
  startUrl: string,
  origin: string,
  fetchHop: (url: string) => Promise<ProbeRes>,
  mode: "stop" | "refuse",
): Promise<{ url: string; res?: ProbeRes; error?: string }> {
  const seen = new Set([startUrl]);
  let cur = startUrl;
  const err = (error: string) => ({ url: cur, error });
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    if (resolveLoopbackOrigin(cur) !== origin) {
      throw new Error(`Refused non-loopback or cross-origin fetch "${cur}"`);
    }
    const res = await fetchHop(cur);
    if (res.status < 300 || res.status > 399) return { url: cur, res };
    const loc = res.location?.trim() ?? "";
    let next: URL;
    try {
      if (!loc) return err(`HTTP ${res.status} without Location`);
      next = new URL(loc, cur);
    } catch {
      return err(`HTTP ${res.status} invalid Location "${loc}"`);
    }
    if (!isHttp(next)) return err(`unsupported protocol "${next.protocol}"`);
    if (next.origin !== origin) {
      return mode === "stop"
        ? { url: cur }
        : err(`Refused cross-origin document redirect -> "${next.href}"`);
    }
    const nextUrl = stripHash(next);
    if (seen.has(nextUrl)) return err(`redirect loop at "${nextUrl}"`);
    if (hop === MAX_HOPS) return err(`exceeded maxRedirects (${MAX_HOPS})`);
    seen.add(nextUrl);
    cur = nextUrl;
  }
  return err(`exceeded maxRedirects (${MAX_HOPS})`);
}

// 仅允许回环请求；探针仅读响应头后取消流并中止连接，主文档 GET 仅在 200 HTML 时有界读取正文。
async function fetchLoopback(
  url: string,
  method: "HEAD" | "GET",
  readHtml = false,
): Promise<ProbeRes> {
  if (resolveLoopbackOrigin(url) === null) {
    throw new Error(`Refused non-loopback probe "${url}"`);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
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
    if (readHtml && out.status === 200 && isHtml(mime(out.contentType))) {
      if (!res.body) return { ...out, html: "" };
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let html = "";
      let bytes = 0;
      try {
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
          bytes += r.value.byteLength;
          if (bytes > MAX_DOC_BYTES) {
            await reader.cancel();
            ctrl.abort();
            throw new Error(`Document "${url}" exceeded ${MAX_DOC_BYTES}B`);
          }
          html += dec.decode(r.value, { stream: true });
        }
        return { ...out, html: html + dec.decode() };
      } finally {
        reader.releaseLock();
      }
    }
    await res.body?.cancel().catch(() => undefined);
    ctrl.abort();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// 仅校验主内容区内明确的本地下载链接：显式 download 属性、/downloads/... 或常见文档/压缩包/CAD 后缀。
async function verifyLocalDownloadLinks(
  links: readonly RenderedLink[],
  pageUrl: string,
  baseOrigin: string,
  probe: ProbeFn = (u, m) => fetchLoopback(u, m),
  reg: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const origin = resolveLoopbackOrigin(baseOrigin);
  if (origin === null) return;
  const parsed = new URL(pageUrl);
  if (parsed.origin !== origin) return;
  const src = `${parsed.pathname}${parsed.search}`;
  const seen = new Set<string>();
  const fails: string[] = [];
  for (const link of links) {
    const cand = resolveCandidate(link, parsed, origin, reg);
    if (!cand || seen.has(cand.probeUrl)) continue;
    seen.add(cand.probeUrl);
    const out = await followLoopback(
      cand.probeUrl,
      origin,
      async (u) => {
        const r = await probe(u, "HEAD");
        return r.status === 405 || r.status === 501 ? probe(u, "GET") : r;
      },
      "stop",
    );
    const tag = `sourcePage="${src}" href="${cand.href}" probeUrl="${out.url}"`;
    if (out.error) fails.push(`${tag} ${out.error}`);
    else if (out.res) {
      const { status, contentType, contentDisposition } = out.res;
      const mt = mime(contentType);
      const toReg =
        out.url !== cand.probeUrl && reg.has(norm(new URL(out.url).pathname));
      if (status !== 200 && status !== 206) {
        fails.push(`${tag} returned HTTP ${status}`);
      } else if (
        isHtml(mt) &&
        mime(contentDisposition) !== "attachment" &&
        (cand.isNonHtml || toReg)
      ) {
        fails.push(
          `${tag} returned HTTP ${status} with unexpected content-type "${mt}"`,
        );
      }
    }
  }
  if (fails.length > 0) {
    throw new Error(`Broken local download link(s):\n- ${fails.join("\n- ")}`);
  }
}

async function scanLoopbackLocalePage(
  path: string,
  origin: string,
  fetchDoc: (url: string) => Promise<ProbeRes> = (u) =>
    fetchLoopback(u, "GET", true),
  probe?: ProbeFn,
): Promise<void> {
  const init = new URL(path, origin);
  if (resolveLoopbackOrigin(origin) !== origin || init.origin !== origin) {
    throw new Error(
      `Refused cross-origin document redirect: sourcePage="${path}" -> "${init.href}"`,
    );
  }
  const out = await followLoopback(stripHash(init), origin, fetchDoc, "refuse");
  const ctx = `sourcePage="${path}" (${out.url})`;
  if (out.error || !out.res) {
    throw new Error(`${ctx}: ${out.error ?? "invalid redirect"}`);
  }
  const mt = mime(out.res.contentType);
  if (out.res.status !== 200 || !isHtml(mt)) {
    throw new Error(
      out.res.status !== 200
        ? `${ctx} returned HTTP ${out.res.status}`
        : `${ctx} returned HTTP 200 with unexpected content-type "${mt || "(missing)"}"`,
    );
  }
  // 用默认惰性 JSDOM 解析链接（不执行脚本、不抓取子资源）。
  const dom = new JSDOM(out.res.html ?? "", { url: out.url });
  try {
    const links = Array.from(
      dom.window.document.querySelectorAll("#main-content a[href]"),
      (el) => ({
        href: el.getAttribute("href"),
        hasDownload: el.hasAttribute("download"),
      }),
    );
    await verifyLocalDownloadLinks(links, out.url, origin, probe);
  } finally {
    dom.window.close();
  }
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

      const origin = resolveLoopbackOrigin(baseURL);
      if (origin !== null && resolveLoopbackOrigin(page.url()) === origin) {
        const links = await page
          .locator("#main-content a[href]")
          .evaluateAll((els) =>
            els.map((el) => ({
              href: el.getAttribute("href"),
              hasDownload: el.hasAttribute("download"),
            })),
          );
        await verifyLocalDownloadLinks(links, page.url(), origin);
      }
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
    for (const path of EXTRA_LOCALE_PATHS) {
      await scanLoopbackLocalePage(path, loopbackOrigin);
    }
  });

  test("local download link check handles valid downloads, non-downloads, redirects, and broken targets", async () => {
    const origin = "http://localhost:3000";
    const reg = new Set([...REGISTERED_PATHS, "/docs/release.2026.1"]);
    const stubs: Record<string, [number, string?, string?]> = {
      "/downloads/a%20b.pdf?v=2": [200, "application/pdf"],
      "/downloads/cat%C3%A1logo.pdf?v=1": [200, "application/octet-stream"],
      "/downloads/raw.pdf": [200],
      "/old.pdf": [308, "/downloads/a%20b.pdf?v=2#ignored"],
      "/old.zip": [308, "/downloads/cat%C3%A1logo.pdf?v=1"],
      "/exports/printable": [200, "text/html; charset=utf-8"],
      "/downloads/guide.html": [200, "text/html; charset=utf-8"],
      "/ext.pdf": [302, "https://cdn.example.com/spec.pdf"],
      "/downloads/to-contact.pdf": [308, "/contact"],
      "/downloads/soft-404.zip": [200, "application/xhtml+xml"],
      "/contact": [200, "text/html"],
      "/downloads/empty.pdf": [204],
      "/downloads/reset.pdf": [205],
      "/downloads/loop.pdf": [302, "/downloads/loop.pdf"],
      "/es/x": [302, "http://127.0.0.1:4999/landing"],
      "/es/p": [302, "/es/p2"],
      "/es/p2": [
        200,
        "text/html",
        '<nav><a href="/downloads/nav.pdf">N</a></nav><main id="main-content"><a href="/downloads/raw.pdf">S</a></main>',
      ],
      "/es/json": [200, "application/json", "{}"],
      "/es/bad": [
        200,
        "text/html",
        '<main id="main-content"><a href="/downloads/missing.pdf">X</a></main>',
      ],
      "/es/loop": [302, "/es/loop"],
    };
    const toRes = (url: string): ProbeRes => {
      const u = new URL(url);
      const entry = stubs[`${u.pathname}${u.search}`];
      if (!entry) return { status: 404 };
      const [status, b, html] = entry;
      return status >= 300 && status <= 399
        ? { status, location: b }
        : { status, contentType: b, html };
    };
    const probed: string[] = [];
    const stubProbe: ProbeFn = async (url, method) => {
      probed.push(`${method} ${url}`);
      return method === "HEAD" && url.endsWith("/downloads/a%20b.pdf?v=2")
        ? { status: 405 }
        : toRes(url);
    };
    const check = (xs: (string | [string, true])[], p = "/", o = origin) =>
      verifyLocalDownloadLinks(
        xs.map((x) =>
          typeof x === "string"
            ? { href: x, hasDownload: false }
            : { href: x[0], hasDownload: x[1] },
        ),
        `${o}${p}`,
        o,
        stubProbe,
        reg,
      );

    // 1. 回环限制、外部 staging 零探测、单语种零额外路径与无下载页零请求
    for (const [raw, want] of [
      ["http://localhost:3000", "http://localhost:3000"],
      ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
      ["http://[::1]:3000", "http://[::1]:3000"],
      ["https://staging.example.com", null],
      ["http://localhost.example.com", null],
      ["http://0.0.0.0:3000", null],
      [undefined, null],
    ] as const) {
      expect(resolveLoopbackOrigin(raw)).toBe(want);
    }
    await check(["/downloads/raw.pdf"], "/", "https://staging.example.com");
    await expect(
      fetchLoopback("https://staging.example.com/downloads/a.pdf", "HEAD"),
    ).rejects.toThrow(/Refused non-loopback probe/u);
    expect(localePaths([])).toStrictEqual([]);
    await check(["/contact"]);
    expect(probed).toStrictEqual([]);

    // 2. 绿例与红例（空格/Unicode+query、本地重定向、合法 HTML、HEAD 405->GET、跨源停止、跳过非下载/外链、各类失败）
    await check(
      [
        ...`/downloads/a%20b.pdf?v=2#p /downloads/catálogo.pdf?v=1#t /downloads/raw.pdf /old.zip /downloads/guide.html /ext.pdf /docs/release.2026.1?tab=1 /products/sample.v2 /contact #faq //cdn.example.com/a.pdf mailto:a@b.com tel:+1 javascript:void(0) data:text/plain,x`.split(
          " ",
        ),
        ["/old.pdf", true],
        ["/exports/printable", true],
        ["https://example.com/spec.pdf", true],
      ],
      "/products",
    );
    expect(probed.some((e) => e.includes("example.com"))).toBe(false);
    expect(probed).toContain(`GET ${origin}/downloads/a%20b.pdf?v=2`);
    expect(probed).toContain(`HEAD ${origin}/downloads/cat%C3%A1logo.pdf?v=1`);
    await expect(
      check(
        "/downloads/missing.pdf /downloads/empty.pdf /downloads/reset.pdf /downloads/to-contact.pdf /downloads/soft-404.zip /downloads/loop.pdf".split(
          " ",
        ),
        "/privacy",
      ),
    ).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*empty\.pdf".*HTTP 204[\s\S]*reset\.pdf".*HTTP 205[\s\S]*to-contact\.pdf".*unexpected content-type "text\/html"[\s\S]*soft-404\.zip".*unexpected content-type "application\/xhtml\+xml"[\s\S]*loop\.pdf".*redirect loop/u,
    );

    // 3. 非默认语种惰性扫描：跨源 302 拒绝且零外访、同源 302 跟随、非 HTML 200 拒绝、坏链与环路失败
    const docFetched: string[] = [];
    const scan = (p: string) =>
      scanLoopbackLocalePage(
        p,
        origin,
        async (url) => {
          docFetched.push(url);
          return toRes(url);
        },
        stubProbe,
      );
    await scan("/es/p");
    expect(probed).toContain(`HEAD ${origin}/downloads/raw.pdf`);
    expect(probed.some((u) => u.includes("nav.pdf"))).toBe(false);
    for (const [p, re] of [
      ["/es/x", /Refused cross-origin document redirect.*4999/u],
      ["/es/json", /unexpected content-type "application\/json"/u],
      ["/es/bad", /sourcePage="\/es\/bad".*missing\.pdf".*HTTP 404/u],
      ["/es/loop", /sourcePage="\/es\/loop".*redirect loop/u],
    ] as const) {
      await expect(scan(p)).rejects.toThrow(re);
    }
    expect(docFetched.some((u) => u.includes("4999"))).toBe(false);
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
