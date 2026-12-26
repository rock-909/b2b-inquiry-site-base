import { describe, expect, it } from "vitest";
import {
  assertRenderedOgMetadata,
  assertValidOgImageResponse,
  normalizeMediaType,
  resolveOgImageTarget,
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
    it("resolves extensionless and query-string local paths as same-origin", () => {
      const extensionless = resolveOgImageTarget(
        "/cards/share",
        "http://localhost:3000",
      );
      expect(extensionless.isSameOrigin).toBe(true);
      expect(extensionless.isAbsoluteConfig).toBe(false);
      expect(extensionless.localFetchPath).toBe("/cards/share");

      const withQuery = resolveOgImageTarget(
        "/cards/share?v=1",
        "http://localhost:3000",
      );
      expect(withQuery.isSameOrigin).toBe(true);
      expect(withQuery.isAbsoluteConfig).toBe(false);
      expect(withQuery.localFetchPath).toBe("/cards/share?v=1");
    });

    it("marks cross-origin CDN URLs as non-local so no external fetch is attempted", () => {
      const cdn = resolveOgImageTarget(
        "https://cdn.example.com/cards/share?v=2",
        "http://localhost:3000",
      );
      expect(cdn.isSameOrigin).toBe(false);
      expect(cdn.isAbsoluteConfig).toBe(true);
      expect(cdn.localFetchPath).toBeNull();
      expect(cdn.resolvedUrl.href).toBe(
        "https://cdn.example.com/cards/share?v=2",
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
            serverBaseUrl: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).not.toThrow();

      expect(() =>
        assertRenderedOgMetadata(
          {
            ogImage: "https://cdn.example.com/cards/share",
            ogTitle: "Acme Industrial",
            ogSiteName: "Acme Industrial",
            pageTitle: "Acme Industrial",
          },
          {
            configuredOgImage: "https://cdn.example.com/cards/share",
            serverBaseUrl: "http://localhost:3000",
            siteName: "Acme Industrial",
          },
        ),
      ).not.toThrow();
    });

    it("fails when rendered og:image, site name, or page title mismatches active config", () => {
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
            serverBaseUrl: "http://localhost:3000",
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
            serverBaseUrl: "http://localhost:3000",
            metadataBaseUrl: "https://site.example",
            siteName: "Acme Industrial",
          },
        ),
      ).toThrow(/does not match configured ogImage/u);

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
            serverBaseUrl: "http://localhost:3000",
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
            serverBaseUrl: "http://localhost:3000",
            siteName: "Acme Industrial",
            expectedPageTitle: "Home",
          },
        ),
      ).toThrow(/page title/u);
    });
  });
});
