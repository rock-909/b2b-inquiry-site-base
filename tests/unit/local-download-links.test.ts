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

function handleStubRequest(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? "GET";
  const requestUrl = req.url ?? "/";
  recordedRequests.push({ method, url: requestUrl });

  const parsed = new URL(requestUrl, baseOrigin);
  const { pathname, search } = parsed;

  // 带转义空格与 query string 的现存本地文件。
  if (pathname === "/downloads/product%20spec.pdf" && search === "?v=2") {
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end(method === "HEAD" ? undefined : "%PDF-1.4\n");
    return;
  }

  // Unicode 文件名（西班牙语重音与中文字符）且保留 query string。
  if (
    (pathname === "/downloads/cat%C3%A1logo.pdf" && search === "?v=1") ||
    pathname === "/downloads/%E4%BA%A7%E5%93%81%E6%89%8B%E5%86%8C.pdf"
  ) {
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end(method === "HEAD" ? undefined : "%PDF-1.4\n");
    return;
  }

  // 合法同源 308 重定向到现存本地文件。
  if (pathname === "/old-spec.pdf") {
    res.writeHead(308, { location: "/downloads/product%20spec.pdf?v=2" });
    res.end();
    return;
  }

  // 同源 302 重定向到缺失本地文件。
  if (pathname === "/legacy.pdf") {
    res.writeHead(302, { location: "/downloads/missing.pdf" });
    res.end();
    return;
  }

  // 同源 302 重定向到外部源：探测应立即停止且不访问外部源。
  if (pathname === "/external-redirect.pdf") {
    res.writeHead(302, { location: "https://cdn.example.com/file.pdf" });
    res.end();
    return;
  }

  // 同源重定向环路。
  if (pathname === "/loop-a.pdf") {
    res.writeHead(302, { location: "/loop-b.pdf" });
    res.end();
    return;
  }
  if (pathname === "/loop-b.pdf") {
    res.writeHead(302, { location: "/loop-a.pdf" });
    res.end();
    return;
  }

  // 302 缺少 Location 响应头。
  if (pathname === "/missing-location.pdf") {
    res.writeHead(302);
    res.end();
    return;
  }

  // 仅允许 GET（HEAD 返回 405）的本地下载文件。
  if (pathname === "/downloads/head-not-allowed.pdf") {
    if (method === "HEAD") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("%PDF-1.4\n");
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
  // 主动消费响应体，避免 Node keep-alive 连接泄漏。
  await response.arrayBuffer();
  return {
    status: response.status,
    location: response.headers.get("location"),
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
