import { describe, expect, it, vi } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import {
  SINGLE_SITE_NAVIGATION,
  type SiteNavigationItem,
} from "@/config/single-site-navigation";
import type { NavigationLabelKey } from "@/config/site-types";
import { isActivePath } from "../navigation";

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
          messageKey: "solutions" as NavigationLabelKey,
          groups: [
            {
              key: "industries",
              messageKey: "industries" as NavigationLabelKey,
              links: [
                {
                  key: "mining",
                  href: "/solutions/mining",
                  messageKey: "mining" as NavigationLabelKey,
                },
                {
                  key: "catalog",
                  href: "https://acme.example/catalog",
                  messageKey: "catalog" as NavigationLabelKey,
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
});
