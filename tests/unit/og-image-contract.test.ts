import { describe, expect, it } from "vitest";
import {
  assertRenderedOgMetadata,
  assertValidOgImageResponse,
  isExternalHttpUrl,
  normalizeMediaType,
  resolveConfiguredSiteOrigin,
  resolveOgImageTarget,
  resolveSameOriginAssetUrl,
} from "../e2e/helpers/og-image-contract";

const VALID_PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const VALID_WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("VP8 ", "ascii"),
]);
const VALID_JPEG_BYTES = Buffer.from("ffd8ffe000104a464946", "hex");

describe("og-image-contract helper", () => {
  describe("normalizeMediaType", () => {
    it("strips parameters, trims whitespace, and lowercases valid media types", () => {
      expect(normalizeMediaType("image/webp")).toBe("image/webp");
      expect(normalizeMediaType("IMAGE/WEBP; charset=utf-8")).toBe(
        "image/webp",
      );
      expect(normalizeMediaType("  Image/PNG ; q=0.9 ")).toBe("image/png");
      expect(normalizeMediaType(undefined)).toBe("");
    });
  });

  describe("assertValidOgImageResponse", () => {
    it("accepts valid PNG, WebP, and JPEG responses including parameterized/uppercase headers", () => {
      expect(assertValidOgImageResponse("image/png", VALID_PNG_BYTES)).toBe(
        "image/png",
      );
      expect(assertValidOgImageResponse("image/webp", VALID_WEBP_BYTES)).toBe(
        "image/webp",
      );
      expect(
        assertValidOgImageResponse(
          "IMAGE/WEBP; charset=utf-8",
          VALID_WEBP_BYTES,
        ),
      ).toBe("image/webp");
      expect(
        assertValidOgImageResponse(
          "IMAGE/JPEG; charset=utf-8",
          VALID_JPEG_BYTES,
        ),
      ).toBe("image/jpeg");
    });

    it("rejects malformed or unsupported MIME types even when body bytes are valid", () => {
      expect(() =>
        assertValidOgImageResponse("image/webp-invalid", VALID_WEBP_BYTES),
      ).toThrow(/Unsupported or malformed OG image Content-Type/u);
      expect(() =>
        assertValidOgImageResponse("text/html; charset=utf-8", VALID_PNG_BYTES),
      ).toThrow(/Unsupported or malformed OG image Content-Type/u);
      expect(() =>
        assertValidOgImageResponse(undefined, VALID_PNG_BYTES),
      ).toThrow(/Unsupported or malformed OG image Content-Type/u);
    });

    it("rejects mismatched or truncated magic bytes for a valid MIME type", () => {
      expect(() =>
        assertValidOgImageResponse("image/webp", VALID_PNG_BYTES),
      ).toThrow(/magic bytes do not match/u);
      expect(() =>
        assertValidOgImageResponse("image/png", VALID_WEBP_BYTES),
      ).toThrow(/magic bytes do not match/u);
      expect(() =>
        assertValidOgImageResponse("image/jpeg", Buffer.from("not-an-image")),
      ).toThrow(/magic bytes do not match/u);
      expect(() =>
        assertValidOgImageResponse("image/webp", Buffer.from("RIFF1234")),
      ).toThrow(/magic bytes do not match/u);
    });
  });

  describe("resolveOgImageTarget", () => {
    it("resolves extensionless and query-string local paths to strict absolute local-origin URLs", () => {
      const extensionless = resolveOgImageTarget(
        "/cards/share",
        "http://localhost:3000",
      );
      expect(extensionless.isSameOrigin).toBe(true);
      expect(extensionless.isAbsoluteConfig).toBe(false);
      expect(extensionless.localFetchUrl).toBe(
        "http://localhost:3000/cards/share",
      );

      const withQuery = resolveOgImageTarget(
        "/cards/share?v=1",
        "http://localhost:3000",
      );
      expect(withQuery.isSameOrigin).toBe(true);
      expect(withQuery.isAbsoluteConfig).toBe(false);
      expect(withQuery.localFetchUrl).toBe(
        "http://localhost:3000/cards/share?v=1",
      );
    });

    it("marks cross-origin CDN URLs as non-local so no external fetch is attempted", () => {
      const cdn = resolveOgImageTarget(
        "https://cdn.example.com/cards/share?v=2",
        "http://localhost:3000",
      );
      expect(cdn.isSameOrigin).toBe(false);
      expect(cdn.isAbsoluteConfig).toBe(true);
      expect(cdn.localFetchUrl).toBeNull();
      expect(cdn.resolvedUrl.href).toBe(
        "https://cdn.example.com/cards/share?v=2",
      );
    });

    it("rejects protocol-relative and non-HTTP(S) OG image URLs", () => {
      expect(() =>
        resolveOgImageTarget("//evil.example/og.png", "http://localhost:3000"),
      ).toThrow(/Protocol-relative/u);
      expect(() =>
        resolveOgImageTarget(
          "//localhost:3000/og.png",
          "http://localhost:3000",
        ),
      ).toThrow(/Protocol-relative/u);
      expect(() =>
        resolveOgImageTarget(
          "///evil.example/og.png?v=1",
          "http://127.0.0.1:4123",
        ),
      ).toThrow(/Protocol-relative/u);
      expect(() =>
        resolveOgImageTarget("javascript:alert(1)", "http://localhost:3000"),
      ).toThrow(/Unsupported ogImage URL protocol/u);
      expect(() =>
        resolveOgImageTarget(
          "data:image/png;base64,AA==",
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported ogImage URL protocol/u);
    });
  });

  describe("resolveConfiguredSiteOrigin", () => {
    it("returns the built-in webServer origin even when parent process exports a public NEXT_PUBLIC_SITE_URL", () => {
      expect(
        resolveConfiguredSiteOrigin(
          "https://brand.example",
          "http://localhost:3000",
          {
            usesBuiltInWebServer: true,
            hasExplicitEnvBaseUrl: true,
          },
        ),
      ).toBe("http://localhost:3000");
      expect(
        resolveConfiguredSiteOrigin(
          "https://brand.example",
          "http://localhost:3000",
          {
            usesBuiltInWebServer: true,
            hasExplicitEnvBaseUrl: false,
          },
        ),
      ).toBe("http://localhost:3000");
    });

    it("uses explicit configured site origin or https://example.invalid fallback for external servers (never loopback sample origin unless configured)", () => {
      expect(
        resolveConfiguredSiteOrigin(
          "https://acme.example",
          "http://127.0.0.1:4123",
          {
            usesBuiltInWebServer: false,
            hasExplicitEnvBaseUrl: false,
          },
        ),
      ).toBe("https://acme.example");
      expect(
        resolveConfiguredSiteOrigin(
          "https://brand.example",
          "http://127.0.0.1:4123",
          {
            usesBuiltInWebServer: false,
            hasExplicitEnvBaseUrl: true,
          },
        ),
      ).toBe("https://brand.example");
      expect(
        resolveConfiguredSiteOrigin(
          "http://localhost:3000",
          "http://127.0.0.1:4123",
          {
            usesBuiltInWebServer: false,
            hasExplicitEnvBaseUrl: true,
          },
        ),
      ).toBe("http://localhost:3000");
      expect(
        resolveConfiguredSiteOrigin(
          "http://localhost:3000",
          "http://127.0.0.1:4123",
          {
            usesBuiltInWebServer: false,
            hasExplicitEnvBaseUrl: false,
          },
        ),
      ).toBe("https://example.invalid");
      expect(
        resolveConfiguredSiteOrigin(
          "https://example.invalid",
          "http://127.0.0.1:4123",
          {
            usesBuiltInWebServer: false,
            hasExplicitEnvBaseUrl: false,
          },
        ),
      ).toBe("https://example.invalid");
    });
  });

  describe("resolveSameOriginAssetUrl", () => {
    it("resolves same-origin relative and absolute asset URLs while preserving query strings", () => {
      expect(
        resolveSameOriginAssetUrl(
          "/_next/static/css/app.css?v=1",
          "http://localhost:3000",
        ),
      ).toBe("http://localhost:3000/_next/static/css/app.css?v=1");
      expect(
        resolveSameOriginAssetUrl(
          "http://127.0.0.1:4123/_next/static/chunks/main.js",
          "http://127.0.0.1:4123",
        ),
      ).toBe("http://127.0.0.1:4123/_next/static/chunks/main.js");
    });

    it("rejects cross-origin, protocol-relative, non-HTTP(S), backslash-spoofed, and empty asset URLs", () => {
      expect(() =>
        resolveSameOriginAssetUrl(
          "https://fonts.googleapis.com/css2?family=Inter",
          "http://localhost:3000",
        ),
      ).toThrow(/Cross-origin asset URL/u);
      expect(() =>
        resolveSameOriginAssetUrl(
          "//cdn.example.com/app.css",
          "http://localhost:3000",
        ),
      ).toThrow(/Protocol-relative asset URL/u);
      expect(() =>
        resolveSameOriginAssetUrl(
          "/\\evil.example/app.css",
          "http://localhost:3000",
        ),
      ).toThrow(/Cross-origin asset URL/u);
      expect(() =>
        resolveSameOriginAssetUrl(
          "data:text/css,body{}",
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported asset URL protocol/u);
      expect(() =>
        resolveSameOriginAssetUrl(
          "javascript:alert(1)",
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported asset URL protocol/u);
      expect(() =>
        resolveSameOriginAssetUrl("   ", "http://localhost:3000"),
      ).toThrow(/must not be empty/u);
    });
  });

  describe("isExternalHttpUrl", () => {
    it("flags cross-origin HTTP(S) URLs and ignores same-origin or non-HTTP(S) URLs", () => {
      expect(
        isExternalHttpUrl(
          "https://cdn.example.com/cards/share?v=1",
          "http://localhost:3000",
        ),
      ).toBe(true);
      expect(
        isExternalHttpUrl(
          "http://127.0.0.1:3000/cards/share",
          "http://localhost:3000",
        ),
      ).toBe(true);
      expect(
        isExternalHttpUrl(
          "http://localhost:3000/cards/share?v=1",
          "http://localhost:3000",
        ),
      ).toBe(false);
      expect(
        isExternalHttpUrl(
          "data:image/png;base64,AA==",
          "http://localhost:3000",
        ),
      ).toBe(false);
      expect(isExternalHttpUrl("about:blank", "http://localhost:3000")).toBe(
        false,
      );
    });
  });

  describe("assertRenderedOgMetadata", () => {
    it("passes for matching local extensionless/query and cross-origin CDN metadata", () => {
      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "http://localhost:3000/cards/share?v=1",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "/cards/share?v=1",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).not.toThrow();

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "https://cdn.example.com/cards/share?v=2",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "https://cdn.example.com/cards/share?v=2",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).not.toThrow();
    });

    it("fails when rendered og:image origin, path, query, protocol, site name, or page title mismatches active config", () => {
      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "https://cdn.example.com/wrong-card",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "https://cdn.example.com/cards/share",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/does not match configured ogImage/u);

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "http://localhost:3000/cards/share",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "/cards/share?v=1",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/does not match configured ogImage/u);

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "https://wrong-origin.example/cards/share?v=1",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "/cards/share?v=1",
            siteOrigin: "https://site.example",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/does not match configured ogImage/u);

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "//cdn.example.com/cards/share?v=1",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "https://cdn.example.com/cards/share?v=1",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/protocol-relative/u);

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "http://localhost:3000/cards/share",
            ogTitle: "Acme Industrial",
            ogSiteName: "Wrong Site",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "/cards/share",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/og:site_name/u);

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "http://localhost:3000/cards/share",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Unrelated Title",
          },
          {
            configuredOgImage: "/cards/share",
            siteOrigin: "http://localhost:3000",
            siteName: "Acme Industrial",
            expectedPageTitle: "Home",
          },
        ),
      ).toThrow(/page title/u);
    });
  });
});
