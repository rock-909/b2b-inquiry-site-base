import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { SINGLE_SITE_NAVIGATION } from "@/config/single-site-navigation";
import { isActivePath, isPublicStaticAssetHref } from "../navigation";

// Use vi.hoisted to ensure proper mock setup
const { mockLocalesConfig } = vi.hoisted(() => ({
  mockLocalesConfig: {
    locales: ["en"],
    defaultLocale: "en",
    localePrefix: "never",
  },
}));

// Mock the locale config module used by the client-safe navigation helpers.
vi.mock("@/config/paths/locales-config", () => ({
  LOCALES_CONFIG: mockLocalesConfig,
}));

describe("navigation", () => {
  describe("main navigation", () => {
    it("lists pages with a navigationKey in registry order, home first, leaving contact to the header CTA", () => {
      expect(SINGLE_SITE_NAVIGATION.map((item) => item.href)).toEqual(
        PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
          (page) => page.navigationKey !== null && page.path !== "/contact",
        ).map((page) => page.path),
      );
      expect(SINGLE_SITE_NAVIGATION[0]).toEqual({
        key: "home",
        href: "/",
        messageKey: "home",
      });
    });
  });

  // 每行一个 (当前路径, 导航项路径, 是否高亮)；高亮决定 aria-current。
  describe("isActivePath", () => {
    it.each([
      // 根路径只匹配根，以及默认 locale 的根
      ["/", "/", true],
      ["/en", "/", true],
      ["", "/", true],
      ["/fr", "/", false],
      ["/about", "/", false],
      ["/en/about", "/", false],
      ["/fr/products", "/", false],
      // 精确匹配；只剥离已配置的 locale 前缀
      ["/about", "/about", true],
      ["/en/about", "/about", true],
      ["/fr/about", "/about", false],
      // 子路径
      ["/about/team", "/about", true],
      ["/en/about/team", "/about", true],
      ["/fr/products/enterprise", "/products", false],
      // 不匹配
      ["/about", "/products", false],
      ["/en/about", "/products", false],
      ["/fr/services", "/products", false],
      // 尾斜杠
      ["/about/", "/about", true],
      ["/en/about/", "/about", true],
      ["/about/team", "/about/", true],
      ["/en/about/team", "/about/", true],
      ["/fr/products/enterprise", "/products/", false],
      // 不按字符串前缀匹配半个路径段
      ["/aboutus", "/about", false],
      ["/en/aboutus", "/about", false],
      // 只剥离完整的 locale 段
      ["/enquiry", "/enquiry", true],
      ["/engineering/pumps", "/engineering", true],
      ["/estimate", "/estimate", true],
      ["/enquiry", "/", false],
    ] as const)("isActivePath(%j, %j) is %s", (current, item, expected) => {
      expect(isActivePath(current, item)).toBe(expected);
    });
  });

  describe("isPublicStaticAssetHref", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("matches real public assets while preserving query parameters and anchors", () => {
      vi.stubEnv(
        "PUBLIC_ASSET_PATHS",
        JSON.stringify([
          "/downloads/catalog.pdf",
          "/downloads/Spec%20Sheet.pdf",
          "/opengraph-image.png",
        ]),
      );

      expect(isPublicStaticAssetHref("/downloads/catalog.pdf")).toBe(true);
      expect(isPublicStaticAssetHref("/downloads/catalog.pdf?v=2")).toBe(true);
      expect(isPublicStaticAssetHref("/downloads/catalog.pdf#page=3")).toBe(
        true,
      );
      expect(isPublicStaticAssetHref("/downloads/catalog.pdf?v=2#page=3")).toBe(
        true,
      );
      expect(isPublicStaticAssetHref("/downloads/Spec%20Sheet.pdf")).toBe(true);
      expect(isPublicStaticAssetHref("/downloads/Spec Sheet.pdf")).toBe(true);
      expect(isPublicStaticAssetHref("/opengraph-image.png")).toBe(true);
    });

    it("does not classify dot-containing routes or missing files as static downloads", () => {
      vi.stubEnv(
        "PUBLIC_ASSET_PATHS",
        JSON.stringify(["/downloads/catalog.pdf"]),
      );

      for (const href of [
        "/products/sample.v2",
        "/releases/v2.0",
        "/v1.2/guide",
        "/docs/next.js#install",
        "/downloads/missing.pdf",
        "/_headers",
        "/privacy",
        "/privacy#cookies",
        "/contact?ref=nav",
      ]) {
        expect(isPublicStaticAssetHref(href)).toBe(false);
      }
    });

    it("rejects external URLs, protocol-relative paths, traversal, and malformed paths", () => {
      vi.stubEnv(
        "PUBLIC_ASSET_PATHS",
        JSON.stringify(["/downloads/catalog.pdf", "/opengraph-image.png"]),
      );

      for (const href of [
        "https://example.com/downloads/catalog.pdf",
        "http://example.com/downloads/catalog.pdf",
        "//evil.com/downloads/catalog.pdf",
        "/\\evil.com/downloads/catalog.pdf",
        "javascript:alert(1)",
        "data:application/pdf;base64,JVBERi0=",
        "/downloads/../opengraph-image.png",
        "/downloads/%2e%2e/opengraph-image.png",
        "/downloads/./catalog.pdf",
        "/downloads/%2f/catalog.pdf",
        "/downloads/%ZZ.pdf",
        "/downloads/catalog.pdf\n",
        "downloads/catalog.pdf",
        "?v=2",
        "#section",
        "",
      ]) {
        expect(isPublicStaticAssetHref(href)).toBe(false);
      }
    });

    it("fails closed when PUBLIC_ASSET_PATHS is unset or malformed", () => {
      vi.stubEnv("PUBLIC_ASSET_PATHS", "");
      expect(isPublicStaticAssetHref("/downloads/catalog.pdf")).toBe(false);

      vi.stubEnv("PUBLIC_ASSET_PATHS", "{not-json");
      expect(isPublicStaticAssetHref("/downloads/catalog.pdf")).toBe(false);
    });
  });
});
