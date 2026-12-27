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
const LOOPBACK_RE =
  /^(?:localhost|\[::1\]|::1|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/iu;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const DL_EXT_RE =
  /\.(?:pdf|zip|csv|xlsx?|docx?|pptx?|txt|tar|gz|7z|rar|st(?:p|ep)|dxf|dwg)$/iu;
const EXT_RE = /^[^/.][^/]*\.[a-z0-9]{1,10}$/iu;
const HTML_EXT_RE = /\.(?:html?|xhtml)$/iu;
const norm = (p: string) =>
  new URL(`http://localhost${p.startsWith("/") ? p : `/${p}`}`).pathname
    .replace(/(?<=.)\/$/u, "")
    .replace(/%[0-9a-f]{2}/giu, (m) => m.toUpperCase());
const mime = (h?: string | null) =>
  h?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
const isHtml = (m: string) =>
  m === "text/html" || m === "application/xhtml+xml";
const isHttp = (u: URL) => u.protocol === "http:" || u.protocol === "https:";
const stripHash = (u: URL) => `${u.origin}${u.pathname}${u.search}`;
const parseUrl = (raw?: string, base?: string | URL) => {
  try {
    return new URL(raw ?? "", base);
  } catch {
    return null;
  }
};
const resolveLoopbackOrigin = (raw?: string) => {
  const u = parseUrl(raw);
  return u && isHttp(u) && LOOPBACK_RE.test(u.hostname) ? u.origin : null;
};

const { locales } = LOCALES_CONFIG;
const localePaths = (ls: readonly (typeof locales)[number][]) =>
  ls.flatMap((l) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) => getLocalePath(l, path)),
  );
const EXTRA_LOCALE_PATHS = localePaths(
  locales.filter((l) => l !== DEFAULT_LOCALE),
);
const REGISTERED_PATHS = new Set(localePaths(locales).map(norm));
type RenderedLink = { href: string | null; hasDownload: boolean };
type ProbeKey = "location" | "contentType" | "contentDisposition" | "html";
type ProbeRes = { status: number } & Partial<Record<ProbeKey, string | null>>;
type ProbeFn = (url: string, method: "HEAD" | "GET") => Promise<ProbeRes>;

function resolveCandidate(
  { href, hasDownload }: RenderedLink,
  pageUrl: URL,
  reg: ReadonlySet<string>,
) {
  const raw = href?.trim() ?? "";
  if (!raw || raw.startsWith("#") || raw.startsWith("//")) return null;
  const u = parseUrl(raw, SCHEME_RE.test(raw) ? undefined : pageUrl);
  if (!u || !isHttp(u) || u.origin !== pageUrl.origin) return null;
  const n = norm(u.pathname);
  if (reg.has(n)) return null;
  let seg = u.pathname.slice(u.pathname.lastIndexOf("/") + 1);
  try {
    seg = decodeURIComponent(seg);
  } catch {
    /* 保留原始片段 */
  }
  if (!hasDownload && !n.startsWith("/downloads/") && !DL_EXT_RE.test(seg))
    return null;
  const isNonHtml = EXT_RE.test(seg) && !HTML_EXT_RE.test(seg);
  return { href: raw, probeUrl: stripHash(u), isNonHtml };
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
  const fail = (error: string) => ({ url: cur, error });
  for (let hop = 0; ; hop += 1) {
    if (resolveLoopbackOrigin(cur) !== origin)
      throw new Error(`Refused non-loopback or cross-origin fetch "${cur}"`);
    const res = await fetchHop(cur);
    if (res.status < 300 || res.status > 399) return { url: cur, res };
    const loc = res.location?.trim() ?? "";
    const next = loc ? parseUrl(loc, cur) : null;
    if (!next) return fail(`HTTP ${res.status} invalid Location "${loc}"`);
    if (!isHttp(next)) return fail(`unsupported protocol "${next.protocol}"`);
    if (next.origin !== origin)
      return mode === "stop"
        ? { url: cur }
        : fail(`Refused cross-origin document redirect -> "${next.href}"`);
    const nextUrl = stripHash(next);
    if (seen.has(nextUrl)) return fail(`redirect loop at "${nextUrl}"`);
    if (hop === MAX_HOPS) return fail(`exceeded maxRedirects (${MAX_HOPS})`);
    seen.add(nextUrl);
    cur = nextUrl;
  }
}

// 仅允许回环请求；探针读头后立即取消流并中止，主文档仅在 200 HTML 时读正文。
async function fetchLoopback(
  url: string,
  method: "HEAD" | "GET",
  readHtml = false,
): Promise<ProbeRes> {
  if (!resolveLoopbackOrigin(url))
    throw new Error(`Refused non-loopback probe "${url}"`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const opts = { method, redirect: "manual" as const, signal: ctrl.signal };
    const res = await fetch(url, opts);
    const out: ProbeRes = {
      status: res.status,
      location: res.headers.get("location"),
      contentType: res.headers.get("content-type"),
      contentDisposition: res.headers.get("content-disposition"),
    };
    if (readHtml && out.status === 200 && isHtml(mime(out.contentType)))
      return { ...out, html: await res.text() };
    await res.body?.cancel().catch(() => undefined);
    ctrl.abort();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// 仅校验主内容区内明确的本地下载链接：download 属性、/downloads/... 或常见文档/压缩包/CAD 后缀。
async function verifyLocalDownloadLinks(
  links: readonly RenderedLink[],
  pageUrl: string,
  baseOrigin: string,
  probe: ProbeFn = fetchLoopback,
  reg: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const origin = resolveLoopbackOrigin(baseOrigin);
  const parsed = origin ? new URL(pageUrl) : null;
  if (!origin || !parsed || parsed.origin !== origin) return;
  const src = `${parsed.pathname}${parsed.search}`;
  const seen = new Set<string>();
  const fails: string[] = [];
  const headOrGet = async (u: string) => {
    const r = await probe(u, "HEAD");
    return r.status === 405 || r.status === 501 ? probe(u, "GET") : r;
  };
  for (const link of links) {
    const c = resolveCandidate(link, parsed, reg);
    if (!c || seen.has(c.probeUrl)) continue;
    seen.add(c.probeUrl);
    const out = await followLoopback(c.probeUrl, origin, headOrGet, "stop");
    const tag = `sourcePage="${src}" href="${c.href}" probeUrl="${out.url}"`;
    if (out.error) fails.push(`${tag} ${out.error}`);
    else if (out.res) {
      const { status: s, contentType: ct, contentDisposition: cd } = out.res;
      const mt = mime(ct);
      const toReg =
        out.url !== c.probeUrl && reg.has(norm(new URL(out.url).pathname));
      const badHtml =
        isHtml(mt) && mime(cd) !== "attachment" && (c.isNonHtml || toReg);
      if (s !== 200 && s !== 206) fails.push(`${tag} returned HTTP ${s}`);
      else if (badHtml)
        fails.push(`${tag} returned HTTP ${s} unexpected content-type "${mt}"`);
    }
  }
  if (fails.length > 0)
    throw new Error(`Broken local download link(s):\n- ${fails.join("\n- ")}`);
}

async function scanLoopbackLocalePage(
  path: string,
  origin: string,
  fetchDoc: (url: string) => Promise<ProbeRes> = (u) =>
    fetchLoopback(u, "GET", true),
  probe?: ProbeFn,
  reg: ReadonlySet<string> = REGISTERED_PATHS,
): Promise<void> {
  const init = new URL(path, origin);
  if (resolveLoopbackOrigin(origin) !== origin || init.origin !== origin)
    throw new Error(`Refused cross-origin document redirect: "${init.href}"`);
  const out = await followLoopback(stripHash(init), origin, fetchDoc, "refuse");
  const mt = mime(out.res?.contentType);
  const st = out.res?.status;
  if (out.error || st !== 200 || !isHtml(mt))
    throw new Error(
      `sourcePage="${path}" (${out.url}): ${out.error ?? (st !== 200 ? `HTTP ${st ?? "invalid"}` : `HTTP 200 unexpected content-type "${mt || "(missing)"}"`)}`,
    );
  // 用默认惰性 JSDOM 解析链接（不执行脚本、不抓取子资源）。
  const dom = new JSDOM(out.res?.html ?? "", { url: out.url });
  try {
    const q = dom.window.document.querySelectorAll("#main-content a[href]");
    const links = Array.from(q, (e) => ({
      href: e.getAttribute("href"),
      hasDownload: e.hasAttribute("download"),
    }));
    await verifyLocalDownloadLinks(links, out.url, origin, probe, reg);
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
      if (origin && resolveLoopbackOrigin(page.url()) === origin) {
        const links = await page.$$eval("#main-content a[href]", (es) =>
          es.map((e) => ({
            href: e.getAttribute("href"),
            hasDownload: e.hasAttribute("download"),
          })),
        );
        await verifyLocalDownloadLinks(links, page.url(), origin);
      }
    });
  }

  for (const path of EXTRA_LOCALE_PATHS) {
    test(`${path} has valid local download links`, async ({ baseURL }) => {
      const origin = resolveLoopbackOrigin(baseURL);
      test.skip(!origin, "非回环 baseURL 跳过额外语种本地下载链接扫描");
      if (origin) await scanLoopbackLocalePage(path, origin);
    });
  }

  test("local download link check handles valid downloads, non-downloads, redirects, and broken targets", async () => {
    const o = "http://localhost:3000";
    const ext = "https://staging.example.com";
    const reg = new Set(
      [
        "/contact",
        "/docs/release.2026.1",
        "/es/catálogo.pdf",
        "/es/cat/logo.pdf",
      ].map(norm),
    );
    const doc = (href: string, nav = false) =>
      `${nav ? '<nav><a href="/downloads/nav.pdf">N</a></nav>' : ""}<main id="main-content"><a href="${href}">X</a></main>`;
    const stubs: Record<string, [number, string?, string?]> = {
      "/downloads/a%20b.pdf?v=2": [200, "application/pdf"],
      "/downloads/cat%C3%A1logo.pdf?v=1": [200, "application/octet-stream"],
      "/downloads/raw.pdf": [200],
      "/downloads/part.zip": [206, "application/zip"],
      "/downloads/att.pdf": [200, "text/html", 'attachment; filename="a.html"'],
      "/old.pdf": [308, "/downloads/a%20b.pdf?v=2#ignored"],
      "/exports/printable": [200, "text/html; charset=utf-8"],
      "/downloads/guide.html": [200, "text/html; charset=utf-8"],
      "/ext.pdf": [302, "https://cdn.example.com/spec.pdf"],
      "/downloads/to-contact.pdf": [308, "/contact"],
      "/downloads/soft-404.zip": [200, "application/xhtml+xml"],
      "/contact": [200, "text/html"],
      "/downloads/gone.pdf": [410],
      "/downloads/err.pdf": [500],
      "/downloads/empty.pdf": [204],
      "/downloads/reset.pdf": [205],
      "/downloads/loop.pdf": [302, "/downloads/loop.pdf"],
      "/es/x": [302, "http://127.0.0.1:4999/landing"],
      "/es/p": [308, "/es/p2"],
      "/es/p2": [200, doc("/downloads/raw.pdf", true)],
      "/es/json": [200, "application/json"],
      "/es/bad": [200, doc("/downloads/missing.pdf")],
      "/es/loop": [302, "/es/loop"],
    };
    const log: string[] = [];
    const req = async (url: string, m?: "HEAD" | "GET"): Promise<ProbeRes> => {
      log.push(`${m ?? "DOC"} ${url}`);
      if (m === "HEAD" && url.endsWith("a%20b.pdf?v=2")) return { status: 405 };
      if (m === "HEAD" && url.includes("cat%C3%A1logo")) return { status: 501 };
      const u = new URL(url);
      const [status, b, cd] = stubs[`${u.pathname}${u.search}`] ?? [404];
      if (status >= 300 && status <= 399)
        return { status, location: b ?? null };
      return b?.startsWith("<")
        ? { status, contentType: "text/html", html: b }
        : { status, contentType: b ?? null, contentDisposition: cd ?? null };
    };
    const toLinks = (s: string) =>
      s.split(" ").map((x) => ({
        href: x.replace(/^@/u, ""),
        hasDownload: x.startsWith("@"),
      }));
    const check = (s: string, p = "/", b = o) =>
      verifyLocalDownloadLinks(toLinks(s), `${b}${p}`, b, req, reg);

    // 1. 回环限制、外部 staging 零探测、单语种零额外路径与无下载页零请求
    for (const u of [o, "http://127.0.0.1:3000", "http://[::1]:3000"])
      expect(resolveLoopbackOrigin(u)).toBe(u);
    for (const u of [ext, "http://localhost.example.com", "http://0.0.0.0"])
      expect(resolveLoopbackOrigin(u)).toBeNull();
    expect(resolveLoopbackOrigin()).toBeNull();
    await check("/downloads/raw.pdf", "/", ext);
    await expect(fetchLoopback(`${ext}/a.pdf`, "HEAD")).rejects.toThrow(
      /Refused non-loopback/u,
    );
    expect(localePaths([])).toStrictEqual([]);
    expect(norm("/es/Cat%2f%c3%a1logo.pdf/")).toBe("/es/Cat%2F%C3%A1logo.pdf");
    await check(
      "/contact /es/catálogo.pdf?a=1 /es/cat%C3%A1logo.pdf?b=2 /es/cat%c3%a1logo.pdf?c=3#part /es/cat/logo.pdf",
    );
    expect(log).toStrictEqual([]);

    // 2. 绿例与红例（206/octet-stream/缺省 CT/attachment/HEAD 405&501->GET/跨源静默停止/各类失败）
    await check(
      "/downloads/a%20b.pdf?v=2#p /downloads/catálogo.pdf?v=1#t /downloads/raw.pdf /downloads/part.zip /downloads/att.pdf /downloads/guide.html /ext.pdf /docs/release.2026.1?tab=1 /products/sample.v2 /contact #faq //cdn.example.com/a.pdf mailto:a@b.com tel:+1 javascript:void(0) data:text/plain,x @/old.pdf @/exports/printable @https://example.com/spec.pdf",
      "/products",
    );
    expect(log.some((e) => e.includes("example.com"))).toBe(false);
    expect(log).toContain(`GET ${o}/downloads/a%20b.pdf?v=2`);
    expect(log).toContain(`GET ${o}/downloads/cat%C3%A1logo.pdf?v=1`);
    const bad =
      "/downloads/missing.pdf /es/cat%2Flogo.pdf /es/cat%2flogo.pdf /es/Cat%C3%A1logo.pdf /downloads/gone.pdf /downloads/err.pdf /downloads/empty.pdf /downloads/reset.pdf /downloads/to-contact.pdf /downloads/soft-404.zip /downloads/loop.pdf";
    await expect(check(bad, "/privacy")).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*cat%2Flogo\.pdf".*HTTP 404[\s\S]*cat%2flogo\.pdf".*HTTP 404[\s\S]*Cat%C3%A1logo\.pdf".*HTTP 404[\s\S]*gone\.pdf".*HTTP 410[\s\S]*err\.pdf".*HTTP 500[\s\S]*empty\.pdf".*HTTP 204[\s\S]*reset\.pdf".*HTTP 205[\s\S]*to-contact\.pdf".*unexpected content-type "text\/html"[\s\S]*soft-404\.zip".*unexpected content-type "application\/xhtml\+xml"[\s\S]*loop\.pdf".*redirect loop/u,
    );

    // 3. 非默认语种惰性扫描：跨源 302 拒绝且零外访、同源 308 跟随、非 HTML 200 拒绝、坏链与环路失败
    const scan = (p: string) =>
      scanLoopbackLocalePage(p, o, (u) => req(u), req, reg);
    await scan("/es/p");
    expect(log).toContain(`HEAD ${o}/downloads/raw.pdf`);
    expect(log.some((u) => u.includes("nav.pdf"))).toBe(false);
    for (const [p, re] of [
      ["/es/x", /Refused cross-origin document redirect.*4999/u],
      ["/es/json", /unexpected content-type "application\/json"/u],
      ["/es/bad", /sourcePage="\/es\/bad".*missing\.pdf".*HTTP 404/u],
      ["/es/loop", /sourcePage="\/es\/loop".*redirect loop/u],
    ] as const)
      await expect(scan(p)).rejects.toThrow(re);
    expect(log.some((u) => u.includes("4999"))).toBe(false);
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
