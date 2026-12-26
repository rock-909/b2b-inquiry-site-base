import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import {
  SINGLE_SITE_NAVIGATION,
  type SiteNavigationItem,
} from "@/config/single-site-navigation";
import { isActivePath, resolvePublicStaticAssetHref } from "../navigation";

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

function assertNavigationContract(items: readonly SiteNavigationItem[]) {
  expect(items[0]).toEqual({
    key: "home",
    href: "/",
    messageKey: "home",
  });

  const flatItems = items.filter(
    (item): item is Extract<SiteNavigationItem, { href: string }> =>
      !item.groups,
  );
  const groupedItems = items.filter(
    (
      item,
    ): item is Extract<SiteNavigationItem, { groups: readonly unknown[] }> =>
      Array.isArray(item.groups),
  );

  expect(flatItems.map((item) => item.href)).not.toContain("/contact");
  for (const item of groupedItems) {
    expect(item.key.trim()).not.toBe("");
    expect(item.groups.length).toBeGreaterThan(0);
    for (const group of item.groups) {
      expect(group.key.trim()).not.toBe("");
      expect(group.links.length).toBeGreaterThan(0);
      for (const link of group.links) {
        expect(link.key.trim()).not.toBe("");
        expect(link.href.trim()).not.toBe("");
        expect(link.messageKey.trim()).not.toBe("");
      }
    }
  }

  return { flatItems, groupedItems };
}

describe("navigation", () => {
  describe("main navigation", () => {
    it("lists flat registry pages in order, home first, leaving contact to the header CTA, and validates any grouped submenus", () => {
      const { flatItems } = assertNavigationContract(SINGLE_SITE_NAVIGATION);

      expect(flatItems.map((item) => item.href)).toEqual(
        PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
          (page) => page.navigationKey !== null && page.path !== "/contact",
        ).map((page) => page.path),
      );
    });

    it("supports mixed flat and grouped navigation items with valid sub-links", () => {
      const mixedNavigation: readonly SiteNavigationItem[] = [
        { key: "home", href: "/", messageKey: "home" },
        {
          key: "solutions",
          messageKey: "language",
          groups: [
            {
              key: "industries",
              messageKey: "siteDescription",
              links: [
                {
                  key: "mining",
                  href: "/solutions/mining",
                  messageKey: "language",
                },
                {
                  key: "catalog",
                  href: "https://acme.example/catalog",
                  messageKey: "siteDescription",
                  external: true,
                },
              ],
            },
          ],
        },
      ];

      const { flatItems, groupedItems } =
        assertNavigationContract(mixedNavigation);

      expect(flatItems).toHaveLength(1);
      expect(groupedItems).toHaveLength(1);
      expect(
        groupedItems[0]?.groups.flatMap((group) =>
          group.links.map((link) => link.href),
        ),
      ).toEqual(["/solutions/mining", "https://acme.example/catalog"]);
      expect(
        isActivePath("/solutions/mining/valves", "/solutions/mining"),
      ).toBe(true);
      expect(isActivePath("/solutions/energy", "/solutions/mining")).toBe(
        false,
      );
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

  describe("resolvePublicStaticAssetHref", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("resolves real public assets to the canonical manifest path while preserving query and hash", () => {
      vi.stubEnv(
        "PUBLIC_ASSET_PATHS",
        JSON.stringify([
          "/downloads/catalog",
          "/downloads/catalog.pdf",
          "/downloads/Spec%20Sheet.pdf",
          "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf",
          "/opengraph-image.png",
        ]),
      );

      expect(resolvePublicStaticAssetHref("/downloads/catalog?dl=1#sec")).toBe(
        "/downloads/catalog?dl=1#sec",
      );
      expect(resolvePublicStaticAssetHref("/downloads/catalog.pdf")).toBe(
        "/downloads/catalog.pdf",
      );
      expect(resolvePublicStaticAssetHref("/downloads/catalog.pdf?v=2")).toBe(
        "/downloads/catalog.pdf?v=2",
      );
      expect(
        resolvePublicStaticAssetHref("/downloads/catalog.pdf#page=3"),
      ).toBe("/downloads/catalog.pdf#page=3");
      expect(
        resolvePublicStaticAssetHref("/downloads/catalog.pdf?v=2#page=3"),
      ).toBe("/downloads/catalog.pdf?v=2#page=3");
      expect(
        resolvePublicStaticAssetHref("/downloads/%63atalog.pdf?v=2#page=3"),
      ).toBe("/downloads/catalog.pdf?v=2#page=3");
      expect(resolvePublicStaticAssetHref("/downloads/Spec%20Sheet.pdf")).toBe(
        "/downloads/Spec%20Sheet.pdf",
      );
      expect(resolvePublicStaticAssetHref("/downloads/Spec Sheet.pdf")).toBe(
        "/downloads/Spec%20Sheet.pdf",
      );
      expect(
        resolvePublicStaticAssetHref(
          "/downloads/cat%c3%a1logo-%e8%b5%84%e6%96%99.pdf?lang=es#p2",
        ),
      ).toBe("/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2");
      expect(
        resolvePublicStaticAssetHref(
          "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2",
        ),
      ).toBe("/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2");
      expect(
        resolvePublicStaticAssetHref("/downloads/catálogo-资料.pdf?lang=es#p2"),
      ).toBe("/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2");
      expect(resolvePublicStaticAssetHref("/opengraph-image.png")).toBe(
        "/opengraph-image.png",
      );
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
        expect(resolvePublicStaticAssetHref(href)).toBeNull();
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
        expect(resolvePublicStaticAssetHref(href)).toBeNull();
      }
    });

    it("fails closed when PUBLIC_ASSET_PATHS is unset or malformed", () => {
      vi.stubEnv("PUBLIC_ASSET_PATHS", "");
      expect(resolvePublicStaticAssetHref("/downloads/catalog.pdf")).toBeNull();

      vi.stubEnv("PUBLIC_ASSET_PATHS", "{not-json");
      expect(resolvePublicStaticAssetHref("/downloads/catalog.pdf")).toBeNull();
    });
  });
});
