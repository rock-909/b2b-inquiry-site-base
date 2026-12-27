import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  collectLocalDownloadLinkCandidates,
  verifyLocalDownloadLinks,
  type LocalDownloadProbeResponse,
} from "../e2e/helpers/local-download-links";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
}

let server: Server;
let baseOrigin = "";
const recordedRequests: RecordedRequest[] = [];

interface StubRouteDefinition {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

const STUB_ROUTES = new Map<string, StubRouteDefinition>([
  // 带转义空格与 query string 的现存本地文件。
  [
    "/downloads/product%20spec.pdf?v=2",
    {
      status: 200,
      headers: { "content-type": "application/pdf" },
      body: "%PDF-1.4\n",
    },
  ],
  // Unicode 文件名（西班牙语重音与中文字符）且保留 query string。
  [
    "/downloads/cat%C3%A1logo.pdf?v=1",
    {
      status: 200,
      headers: { "content-type": "application/pdf" },
      body: "%PDF-1.4\n",
    },
  ],
  [
    "/downloads/%E4%BA%A7%E5%93%81%E6%89%8B%E5%86%8C.pdf",
    {
      status: 200,
      headers: { "content-type": "application/pdf" },
      body: "%PDF-1.4\n",
    },
  ],
  // 合法同源 308 重定向到现存本地文件。
  [
    "/old-spec.pdf",
    { status: 308, headers: { location: "/downloads/product%20spec.pdf?v=2" } },
  ],
  // 同源 302 重定向到缺失本地文件。
  [
    "/legacy.pdf",
    { status: 302, headers: { location: "/downloads/missing.pdf" } },
  ],
  // 同源 302 重定向到外部源：探测应立即停止且不访问外部源。
  [
    "/external-redirect.pdf",
    { status: 302, headers: { location: "https://cdn.example.com/file.pdf" } },
  ],
  // 同源重定向环路。
  ["/loop-a.pdf", { status: 302, headers: { location: "/loop-b.pdf" } }],
  ["/loop-b.pdf", { status: 302, headers: { location: "/loop-a.pdf" } }],
  // 302 缺少 Location 响应头。
  ["/missing-location.pdf", { status: 302 }],
  // 合法同源 308 重定向到通用 octet-stream 实际文档（不强制固定 MIME 或文件名）。
  [
    "/migrated-spec.pdf",
    { status: 308, headers: { location: "/assets/v2/spec-binary" } },
  ],
  [
    "/assets/v2/spec-binary",
    {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
      body: "binary-content",
    },
  ],
  // 合法同源 308 重定向到未声明 Content-Type 的实际文档。
  [
    "/migrated-raw.pdf",
    { status: 308, headers: { location: "/assets/v2/raw-blob" } },
  ],
  ["/assets/v2/raw-blob", { status: 200, body: "raw-content" }],
  // 合法 206 Partial Content 下载响应。
  [
    "/downloads/partial-manual.pdf",
    {
      status: 206,
      headers: { "content-type": "application/pdf" },
      body: "%PDF-1.4\n",
    },
  ],
  // 误重定向到普通联系页（308 -> 200 text/html）的非 HTML 文档与无后缀下载链接。
  [
    "/downloads/spec-to-contact.pdf",
    { status: 308, headers: { location: "/contact" } },
  ],
  [
    "/downloads/brochure-to-contact",
    { status: 308, headers: { location: "/contact" } },
  ],
  [
    "/contact",
    {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<html><body>Contact</body></html>",
    },
  ],
  // 非 HTML 文档直接返回普通 text/html（软 404 / rewrite 兜底）。
  [
    "/downloads/soft-404.pdf",
    {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<html><body>Not Found</body></html>",
    },
  ],
  // 204 No Content 无内容终点（直接返回与经 308 跳转到达）。
  ["/downloads/empty-204.pdf", { status: 204 }],
  [
    "/downloads/redirect-to-204.pdf",
    { status: 308, headers: { location: "/downloads/empty-204.pdf" } },
  ],
  // 合法 HTML 下载：显式 .html 文件以及带 Content-Disposition: attachment 的无后缀导出。
  [
    "/downloads/catalog.html",
    {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<html><body>Catalog</body></html>",
    },
  ],
  [
    "/downloads/export-html",
    {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-disposition": 'attachment; filename="export.html"',
      },
      body: "<html><body>Export</body></html>",
    },
  ],
]);

function handleStubRequest(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? "GET";
  const requestUrl = req.url ?? "/";
  recordedRequests.push({ method, url: requestUrl });

  const parsed = new URL(requestUrl, baseOrigin);
  const routeKey = `${parsed.pathname}${parsed.search}`;

  // 仅允许 GET（HEAD 返回 405）的本地下载文件。
  if (parsed.pathname === "/downloads/head-not-allowed.pdf") {
    if (method === "HEAD") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4\n");
    return;
  }

  const route = STUB_ROUTES.get(routeKey);
  if (route !== undefined) {
    res.writeHead(route.status, route.headers);
    res.end(method === "HEAD" ? undefined : route.body);
    return;
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not Found");
}

async function loopbackProbe(
  url: string,
  method: "HEAD" | "GET",
): Promise<LocalDownloadProbeResponse> {
  const response = await fetch(url, { method, redirect: "manual" });
  // 取消未读取响应体以释放连接，不读取大文件全文。
  await response.body?.cancel();
  return {
    status: response.status,
    location: response.headers.get("location"),
    contentType: response.headers.get("content-type"),
    contentDisposition: response.headers.get("content-disposition"),
  };
}

const REGISTERED_PATHS = ["/", "/contact", "/docs/release.2026.1"] as const;
const LOCALES = ["en", "es"] as const;

describe("local-download-links helper", () => {
  beforeAll(async () => {
    server = createServer(handleStubRequest);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseOrigin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  });

  beforeEach(() => {
    recordedRequests.length = 0;
  });

  describe("red cases (broken local downloads fail with traceable errors)", () => {
    it("fails when a local download returns 404 with source page and broken href", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [
            {
              href: "/downloads/nonexistent-spec.pdf",
              hasDownloadAttribute: false,
            },
          ],
          pageUrl: `${baseOrigin}/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/contact[\s\S]*\/downloads\/nonexistent-spec\.pdf[\s\S]*404/u,
      );
    });

    it("fails when a link with download attribute points to a missing extensionless local path", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [
            {
              href: "/downloads/latest-brochure",
              hasDownloadAttribute: true,
            },
          ],
          pageUrl: `${baseOrigin}/es/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/es\/contact[\s\S]*\/downloads\/latest-brochure[\s\S]*404/u,
      );
    });

    it("fails when a local redirect chain ends in a missing local download", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [{ href: "/legacy.pdf", hasDownloadAttribute: false }],
          pageUrl: `${baseOrigin}/`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(/\/[\s\S]*\/legacy\.pdf[\s\S]*404/u);

      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/legacy.pdf" },
        { method: "HEAD", url: "/downloads/missing.pdf" },
      ]);
    });

    it("fails on local redirect loops and 3xx responses missing Location", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [{ href: "/loop-a.pdf", hasDownloadAttribute: false }],
          pageUrl: `${baseOrigin}/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(/\/contact[\s\S]*\/loop-a\.pdf[\s\S]*redirect loop/u);

      await expect(
        verifyLocalDownloadLinks({
          links: [
            { href: "/missing-location.pdf", hasDownloadAttribute: false },
          ],
          pageUrl: `${baseOrigin}/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/contact[\s\S]*\/missing-location\.pdf[\s\S]*Location/u,
      );
    });

    it("fails when a non-HTML download redirects 308 to an ordinary HTML contact page", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [
            {
              href: "/downloads/spec-to-contact.pdf",
              hasDownloadAttribute: false,
            },
          ],
          pageUrl: `${baseOrigin}/`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/[\s\S]*\/downloads\/spec-to-contact\.pdf[\s\S]*\/contact[\s\S]*text\/html/u,
      );

      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/downloads/spec-to-contact.pdf" },
        { method: "HEAD", url: "/contact" },
      ]);
    });

    it("fails when a non-HTML download returns 200 text/html directly or an extensionless download redirects to a registered HTML page", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [
            { href: "/downloads/soft-404.pdf", hasDownloadAttribute: false },
          ],
          pageUrl: `${baseOrigin}/es/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/es\/contact[\s\S]*\/downloads\/soft-404\.pdf[\s\S]*text\/html/u,
      );

      await expect(
        verifyLocalDownloadLinks({
          links: [
            {
              href: "/downloads/brochure-to-contact",
              hasDownloadAttribute: true,
            },
          ],
          pageUrl: `${baseOrigin}/`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/[\s\S]*\/downloads\/brochure-to-contact[\s\S]*\/contact[\s\S]*text\/html/u,
      );
    });

    it("fails when a download endpoint returns 204 No Content directly or after redirect", async () => {
      await expect(
        verifyLocalDownloadLinks({
          links: [
            { href: "/downloads/empty-204.pdf", hasDownloadAttribute: false },
          ],
          pageUrl: `${baseOrigin}/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/contact[\s\S]*\/downloads\/empty-204\.pdf[\s\S]*204/u,
      );

      await expect(
        verifyLocalDownloadLinks({
          links: [
            {
              href: "/downloads/redirect-to-204.pdf",
              hasDownloadAttribute: false,
            },
          ],
          pageUrl: `${baseOrigin}/contact`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
          probe: loopbackProbe,
        }),
      ).rejects.toThrow(
        /\/contact[\s\S]*\/downloads\/redirect-to-204\.pdf[\s\S]*204/u,
      );
    });
  });

  describe("green cases (valid downloads, redirects, and ignored non-download links)", () => {
    it("passes for an existing local download with escaped space and query string", async () => {
      const candidates = await verifyLocalDownloadLinks({
        links: [
          {
            href: "/downloads/product%20spec.pdf?v=2",
            hasDownloadAttribute: false,
          },
        ],
        pageUrl: `${baseOrigin}/contact`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(candidates).toHaveLength(1);
      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/downloads/product%20spec.pdf?v=2" },
      ]);
    });

    it("passes for Unicode filenames with query string and strips #fragment on the wire", async () => {
      const candidates = await verifyLocalDownloadLinks({
        links: [
          {
            href: "/downloads/catálogo.pdf?v=1#page=2",
            hasDownloadAttribute: false,
          },
          {
            href: "/downloads/产品手册.pdf",
            hasDownloadAttribute: false,
          },
        ],
        pageUrl: `${baseOrigin}/es/contact`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(candidates).toHaveLength(2);
      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/downloads/cat%C3%A1logo.pdf?v=1" },
        {
          method: "HEAD",
          url: "/downloads/%E4%BA%A7%E5%93%81%E6%89%8B%E5%86%8C.pdf",
        },
      ]);
    });

    it("passes for a valid local 308 redirect chain to an existing local download", async () => {
      await verifyLocalDownloadLinks({
        links: [{ href: "/old-spec.pdf", hasDownloadAttribute: false }],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/old-spec.pdf" },
        { method: "HEAD", url: "/downloads/product%20spec.pdf?v=2" },
      ]);
    });

    it("passes for 308 redirects to actual documents with application/octet-stream, omitted content-type, or 206 partial content", async () => {
      await verifyLocalDownloadLinks({
        links: [
          { href: "/migrated-spec.pdf", hasDownloadAttribute: false },
          { href: "/migrated-raw.pdf", hasDownloadAttribute: false },
          {
            href: "/downloads/partial-manual.pdf",
            hasDownloadAttribute: false,
          },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/migrated-spec.pdf" },
        { method: "HEAD", url: "/assets/v2/spec-binary" },
        { method: "HEAD", url: "/migrated-raw.pdf" },
        { method: "HEAD", url: "/assets/v2/raw-blob" },
        { method: "HEAD", url: "/downloads/partial-manual.pdf" },
      ]);
    });

    it("passes for legitimate HTML downloads without false positives", async () => {
      const candidates = await verifyLocalDownloadLinks({
        links: [
          { href: "/downloads/catalog.html", hasDownloadAttribute: false },
          { href: "/downloads/export-html", hasDownloadAttribute: true },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(candidates).toHaveLength(2);
      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/downloads/catalog.html" },
        { method: "HEAD", url: "/downloads/export-html" },
      ]);
    });

    it("skips registered localized and dotted routes without issuing requests", async () => {
      const candidates = await verifyLocalDownloadLinks({
        links: [
          { href: "/docs/release.2026.1?tab=1", hasDownloadAttribute: false },
          {
            href: "/es/docs/release.2026.1?tab=1",
            hasDownloadAttribute: false,
          },
          { href: "/es", hasDownloadAttribute: false },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(candidates).toEqual([]);
      expect(recordedRequests).toEqual([]);
    });

    it("ignores anchors, external URLs, protocol-relative URLs, mailto, tel, javascript, and data with zero requests", async () => {
      const ignoredLinks = [
        { href: "", hasDownloadAttribute: true },
        { href: "#page-faq", hasDownloadAttribute: false },
        { href: "https://example.com/spec.pdf", hasDownloadAttribute: true },
        { href: "//cdn.example.com/spec.pdf", hasDownloadAttribute: true },
        { href: "mailto:sales@example.com", hasDownloadAttribute: false },
        { href: "tel:+15550100", hasDownloadAttribute: false },
        { href: "javascript:void(0)", hasDownloadAttribute: false },
        { href: "data:application/pdf,test", hasDownloadAttribute: true },
      ];

      expect(
        collectLocalDownloadLinkCandidates({
          links: ignoredLinks,
          pageUrl: `${baseOrigin}/`,
          allowedOrigin: baseOrigin,
          registeredPaths: REGISTERED_PATHS,
          locales: LOCALES,
        }),
      ).toEqual([]);

      await verifyLocalDownloadLinks({
        links: ignoredLinks,
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(recordedRequests).toEqual([]);
    });

    it("stops immediately without fetching when a same-origin link redirects to an external origin", async () => {
      const probedUrls: string[] = [];

      await verifyLocalDownloadLinks({
        links: [
          { href: "/external-redirect.pdf", hasDownloadAttribute: false },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: async (url, method) => {
          probedUrls.push(url);
          return loopbackProbe(url, method);
        },
      });

      expect(probedUrls).toEqual([`${baseOrigin}/external-redirect.pdf`]);
      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/external-redirect.pdf" },
      ]);
    });

    it("passes cleanly for ordinary pages with zero download links", async () => {
      const candidates = await verifyLocalDownloadLinks({
        links: [
          { href: "/", hasDownloadAttribute: false },
          { href: "/contact", hasDownloadAttribute: false },
          { href: "/es/contact", hasDownloadAttribute: false },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(candidates).toEqual([]);
      expect(recordedRequests).toEqual([]);
    });

    it("falls back from HEAD 405 to GET and passes on 200", async () => {
      await verifyLocalDownloadLinks({
        links: [
          {
            href: "/downloads/head-not-allowed.pdf",
            hasDownloadAttribute: false,
          },
        ],
        pageUrl: `${baseOrigin}/`,
        allowedOrigin: baseOrigin,
        registeredPaths: REGISTERED_PATHS,
        locales: LOCALES,
        probe: loopbackProbe,
      });

      expect(recordedRequests).toEqual([
        { method: "HEAD", url: "/downloads/head-not-allowed.pdf" },
        { method: "GET", url: "/downloads/head-not-allowed.pdf" },
      ]);
    });
  });
});
