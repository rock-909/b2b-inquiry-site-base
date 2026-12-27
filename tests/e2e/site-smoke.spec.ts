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
const EXT_RE = /^[^/.][^/]*\.[a-z0-9]{1,10}$/iu;
const HTML_EXT_RE = /\.(?:html?|xhtml)$/iu;
const norm = (p: string) =>
  (p.startsWith("/") ? p : `/${p}`).replace(/(?<=.)\/$/u, "");
const mime = (h?: string | null) =>
  h?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
const isHtml = (m: string) =>
  m === "text/html" || m === "application/xhtml+xml";
const isHttp = (u: URL) => u.protocol === "http:" || u.protocol === "https:";
const stripHash = (u: URL) => `${u.origin}${u.pathname}${u.search}`;

function resolveLoopbackOrigin(raw?: string): string | null {
  try {
    const u = new URL(raw ?? "");
    const h = u.hostname.toLowerCase();
    return isHttp(u) &&
      (h === "localhost" || h === "[::1]" || h === "::1" || LOOPBACK_V4.test(h))
      ? u.origin
      : null;
  } catch {
    return null;
  }
}

const { locales } = LOCALES_CONFIG;
const localePaths = (ls: readonly (typeof locales)[number][]) =>
  ls.flatMap((l) =>
    PUBLIC_STATIC_PAGE_DEFINITIONS.map(({ path }) => getLocalePath(l, path)),
  );
const EXTRA_LOCALE_PATHS = localePaths(
  locales.filter((l) => l !== DEFAULT_LOCALE),
);
const REGISTERED_PATHS: ReadonlySet<string> = new Set(
  localePaths(locales).map(norm),
);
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
  let u: URL;
  try {
    u = SCHEME_RE.test(raw) ? new URL(raw) : new URL(raw, pageUrl);
  } catch {
    return null;
  }
  const n = norm(u.pathname);
  if (!isHttp(u) || u.origin !== pageUrl.origin || reg.has(n)) return null;
  let seg = u.pathname.slice(u.pathname.lastIndexOf("/") + 1);
  try {
    seg = decodeURIComponent(seg);
  } catch {
    /* 保留原始片段 */
  }
  if (!hasDownload && !n.startsWith("/downloads/") && !DL_EXT_RE.test(seg))
    return null;
  return {
    href: raw,
    probeUrl: stripHash(u),
    isNonHtml: EXT_RE.test(seg) && !HTML_EXT_RE.test(seg),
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
  const fail = (error: string) => ({ url: cur, error });
  for (let hop = 0; ; hop += 1) {
    if (resolveLoopbackOrigin(cur) !== origin)
      throw new Error(`Refused non-loopback or cross-origin fetch "${cur}"`);
    const res = await fetchHop(cur);
    if (res.status < 300 || res.status > 399) return { url: cur, res };
    const loc = res.location?.trim() ?? "";
    let next: URL;
    try {
      if (!loc) return fail(`HTTP ${res.status} without Location`);
      next = new URL(loc, cur);
    } catch {
      return fail(`HTTP ${res.status} invalid Location "${loc}"`);
    }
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

// 仅允许回环请求；探针仅读响应头后取消流并中止连接，主文档 GET 仅在 200 HTML 时有界读取正文。
async function fetchLoopback(
  url: string,
  method: "HEAD" | "GET",
  readHtml = false,
): Promise<ProbeRes> {
  if (resolveLoopbackOrigin(url) === null)
    throw new Error(`Refused non-loopback probe "${url}"`);
  const ctrl = new AbortController();
  const { signal } = ctrl;
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method, redirect: "manual", signal });
    const h = res.headers;
    const out: ProbeRes = {
      status: res.status,
      location: h.get("location"),
      contentType: h.get("content-type"),
      contentDisposition: h.get("content-disposition"),
    };
    if (!readHtml || out.status !== 200 || !isHtml(mime(out.contentType))) {
      await res.body?.cancel().catch(() => undefined);
      ctrl.abort();
      return out;
    }
    const reader = res.body?.getReader();
    if (!reader) return { ...out, html: "" };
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
    const cand = resolveCandidate(link, parsed, reg);
    if (!cand || seen.has(cand.probeUrl)) continue;
    seen.add(cand.probeUrl);
    const out = await followLoopback(cand.probeUrl, origin, headOrGet, "stop");
    const tag = `sourcePage="${src}" href="${cand.href}" probeUrl="${out.url}"`;
    if (out.error) fails.push(`${tag} ${out.error}`);
    else if (out.res) {
      const { status: s, contentType: ct, contentDisposition: cd } = out.res;
      const mt = mime(ct);
      const toReg =
        out.url !== cand.probeUrl && reg.has(norm(new URL(out.url).pathname));
      if (s !== 200 && s !== 206) fails.push(`${tag} returned HTTP ${s}`);
      else if (
        isHtml(mt) &&
        mime(cd) !== "attachment" &&
        (cand.isNonHtml || toReg)
      )
        fails.push(
          `${tag} returned HTTP ${s} with unexpected content-type "${mt}"`,
        );
    }
  }
  if (fails.length > 0)
    throw new Error(`Broken local download link(s):\n- ${fails.join("\n- ")}`);
}

async function scanLoopbackLocalePage(
  path: string,
  origin: string,
  fetchDoc?: (url: string) => Promise<ProbeRes>,
  probe?: ProbeFn,
): Promise<void> {
  const init = new URL(path, origin);
  if (resolveLoopbackOrigin(origin) !== origin || init.origin !== origin)
    throw new Error(`Refused cross-origin document redirect: "${init.href}"`);
  const getDoc = fetchDoc ?? ((u: string) => fetchLoopback(u, "GET", true));
  const out = await followLoopback(stripHash(init), origin, getDoc, "refuse");
  const mt = mime(out.res?.contentType);
  const st = out.res?.status;
  if (out.error || st !== 200 || !isHtml(mt)) {
    const why =
      out.error ??
      (st !== 200
        ? `HTTP ${st ?? "invalid"}`
        : `HTTP 200 unexpected content-type "${mt || "(missing)"}"`);
    throw new Error(`sourcePage="${path}" (${out.url}): ${why}`);
  }
  // 用默认惰性 JSDOM 解析链接（不执行脚本、不抓取子资源）。
  const dom = new JSDOM(out.res?.html ?? "", { url: out.url });
  try {
    const q = dom.window.document.querySelectorAll("#main-content a[href]");
    const links = Array.from(q, (e) => ({
      href: e.getAttribute("href"),
      hasDownload: e.hasAttribute("download"),
    }));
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
      if (origin && resolveLoopbackOrigin(page.url()) === origin) {
        const links = await page
          .locator("#main-content a[href]")
          .evaluateAll((es) =>
            es.map((e) => ({
              href: e.getAttribute("href"),
              hasDownload: e.hasAttribute("download"),
            })),
          );
        await verifyLocalDownloadLinks(links, page.url(), origin);
      }
    });
  }

  test("non-default locale pages have valid local download links", async ({
    baseURL,
  }) => {
    const origin = resolveLoopbackOrigin(baseURL);
    test.skip(!origin, "非回环 baseURL 跳过额外语种本地下载链接扫描");
    if (origin)
      for (const p of EXTRA_LOCALE_PATHS)
        await scanLoopbackLocalePage(p, origin);
  });

  test("local download link check handles valid downloads, non-downloads, redirects, and broken targets", async () => {
    const origin = "http://localhost:3000";
    const ext = "https://staging.example.com";
    const reg = new Set([...REGISTERED_PATHS, "/docs/release.2026.1"]);
    const stubs: Record<string, [number, string?]> = {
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
      "/es/p": [308, "/es/p2"],
      "/es/p2": [
        200,
        '<nav><a href="/downloads/nav.pdf">N</a></nav><main id="main-content"><a href="/downloads/raw.pdf">S</a></main>',
      ],
      "/es/json": [200, "application/json"],
      "/es/bad": [
        200,
        '<main id="main-content"><a href="/downloads/missing.pdf">X</a></main>',
      ],
      "/es/loop": [302, "/es/loop"],
    };
    const toRes = (url: string): ProbeRes => {
      const u = new URL(url);
      const [status, b] = stubs[`${u.pathname}${u.search}`] ?? [404];
      if (status >= 300 && status <= 399)
        return { status, location: b ?? null };
      return b?.startsWith("<")
        ? { status, contentType: "text/html", html: b }
        : { status, contentType: b ?? null };
    };
    const probed: string[] = [];
    const stubProbe: ProbeFn = async (u, m) => {
      probed.push(`${m} ${u}`);
      return m === "HEAD" && u.endsWith("a%20b.pdf?v=2")
        ? { status: 405 }
        : toRes(u);
    };
    const check = (s: string, p = "/", o = origin) => {
      const links = s.split(" ").map((x) => ({
        href: x.replace(/^@/u, ""),
        hasDownload: x.startsWith("@"),
      }));
      return verifyLocalDownloadLinks(links, `${o}${p}`, o, stubProbe, reg);
    };

    // 1. 回环限制、外部 staging 零探测、单语种零额外路径与无下载页零请求
    for (const u of [origin, "http://127.0.0.1:3000", "http://[::1]:3000"])
      expect(resolveLoopbackOrigin(u)).toBe(u);
    for (const u of [
      ext,
      "http://localhost.example.com",
      "http://0.0.0.0:3000",
    ])
      expect(resolveLoopbackOrigin(u)).toBeNull();
    expect(resolveLoopbackOrigin()).toBeNull();
    await check("/downloads/raw.pdf", "/", ext);
    await expect(fetchLoopback(`${ext}/a.pdf`, "HEAD")).rejects.toThrow(
      /Refused non-loopback probe/u,
    );
    expect(localePaths([])).toStrictEqual([]);
    await check("/contact");
    expect(probed).toStrictEqual([]);

    // 2. 绿例与红例（空格/Unicode+query、本地重定向、合法 HTML、HEAD 405->GET、跨源停止、跳过非下载/外链、各类失败）
    await check(
      "/downloads/a%20b.pdf?v=2#p /downloads/catálogo.pdf?v=1#t /downloads/raw.pdf /old.zip /downloads/guide.html /ext.pdf /docs/release.2026.1?tab=1 /products/sample.v2 /contact #faq //cdn.example.com/a.pdf mailto:a@b.com tel:+1 javascript:void(0) data:text/plain,x @/old.pdf @/exports/printable @https://example.com/spec.pdf",
      "/products",
    );
    expect(probed.some((e) => e.includes("example.com"))).toBe(false);
    expect(probed).toContain(`GET ${origin}/downloads/a%20b.pdf?v=2`);
    expect(probed).toContain(`HEAD ${origin}/downloads/cat%C3%A1logo.pdf?v=1`);
    const badDl =
      "/downloads/missing.pdf /downloads/empty.pdf /downloads/reset.pdf /downloads/to-contact.pdf /downloads/soft-404.zip /downloads/loop.pdf";
    await expect(check(badDl, "/privacy")).rejects.toThrow(
      /sourcePage="\/privacy" href="\/downloads\/missing\.pdf".*HTTP 404[\s\S]*empty\.pdf".*HTTP 204[\s\S]*reset\.pdf".*HTTP 205[\s\S]*to-contact\.pdf".*unexpected content-type "text\/html"[\s\S]*soft-404\.zip".*unexpected content-type "application\/xhtml\+xml"[\s\S]*loop\.pdf".*redirect loop/u,
    );

    // 3. 非默认语种惰性扫描：跨源 302 拒绝且零外访、同源 308 跟随、非 HTML 200 拒绝、坏链与环路失败
    const docs: string[] = [];
    const fetchDoc = async (u: string) => {
      docs.push(u);
      return toRes(u);
    };
    const scan = (p: string) =>
      scanLoopbackLocalePage(p, origin, fetchDoc, stubProbe);
    await scan("/es/p");
    expect(probed).toContain(`HEAD ${origin}/downloads/raw.pdf`);
    expect(probed.some((u) => u.includes("nav.pdf"))).toBe(false);
    for (const [p, re] of [
      ["/es/x", /Refused cross-origin document redirect.*4999/u],
      ["/es/json", /unexpected content-type "application\/json"/u],
      ["/es/bad", /sourcePage="\/es\/bad".*missing\.pdf".*HTTP 404/u],
      ["/es/loop", /sourcePage="\/es\/loop".*redirect loop/u],
    ] as const)
      await expect(scan(p)).rejects.toThrow(re);
    expect(docs.some((u) => u.includes("4999"))).toBe(false);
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
