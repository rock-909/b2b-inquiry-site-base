import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { SINGLE_SITE_NAVIGATION } from "@/config/single-site-navigation";
import type {
  NavigationLabelKey,
  SiteNavigationGroup,
  SiteNavigationItem,
} from "@/config/site-types";
import {
  filterVisibleNavigationItems,
  isActivePath,
  resolvePublicStaticAssetHref,
} from "../navigation";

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

type FlatSiteNavigationItem = Extract<SiteNavigationItem, { href: string }>;
type GroupedSiteNavigationItem = Extract<
  SiteNavigationItem,
  { groups: readonly SiteNavigationGroup[] }
>;

function isFlatNavigationItem(
  item: SiteNavigationItem,
): item is FlatSiteNavigationItem {
  return !item.groups;
}

function isGroupedNavigationItem(
  item: SiteNavigationItem,
): item is GroupedSiteNavigationItem {
  return Array.isArray(item.groups);
}

// 校验原始二级菜单项、分组与链接的必填字段，防止破损配置被过滤掩盖。
function assertValidRawGroupedItem(item: GroupedSiteNavigationItem) {
  expect(item.key.trim()).not.toBe("");
  expect(item.messageKey.trim()).not.toBe("");
  for (const group of item.groups) {
    expect(group.key.trim()).not.toBe("");
    expect(group.messageKey.trim()).not.toBe("");
    for (const link of group.links) {
      expect(link.key.trim()).not.toBe("");
      expect(link.href.trim()).not.toBe("");
      expect(link.messageKey.trim()).not.toBe("");
    }
  }
}

// 校验真实可见投影：首页居首、平级项顺序不变、可见分组与链接均非空且保留非空原序。
function assertVisibleNavigationProjection(
  flatItems: readonly FlatSiteNavigationItem[],
  groupedItems: readonly GroupedSiteNavigationItem[],
  visibleItems: readonly SiteNavigationItem[],
) {
  expect(visibleItems[0]).toEqual({
    key: "home",
    href: "/",
    messageKey: "home",
  });

  const visibleFlatItems = visibleItems.filter(isFlatNavigationItem);
  const visibleGroupedItems = visibleItems.filter(isGroupedNavigationItem);

  expect(visibleFlatItems).toEqual(flatItems);
  for (const item of visibleGroupedItems) {
    expect(item.groups.length).toBeGreaterThan(0);
    for (const group of item.groups) {
      expect(group.links.length).toBeGreaterThan(0);
    }
  }

  const expectedNonEmptyGroups = groupedItems.flatMap((item) => {
    const nonEmptyGroups = item.groups.filter(
      (group) => group.links.length > 0,
    );
    return nonEmptyGroups.length > 0
      ? [{ key: item.key, groups: nonEmptyGroups }]
      : [];
  });
  expect(
    visibleGroupedItems.map((item) => ({
      key: item.key,
      groups: item.groups,
    })),
  ).toEqual(expectedNonEmptyGroups);

  return { visibleFlatItems, visibleGroupedItems };
}

function assertNavigationContract(items: readonly SiteNavigationItem[]) {
  expect(items[0]).toEqual({
    key: "home",
    href: "/",
    messageKey: "home",
  });

  const flatItems = items.filter(isFlatNavigationItem);
  const groupedItems = items.filter(isGroupedNavigationItem);

  expect(flatItems.map((item) => item.href)).not.toContain("/contact");
  for (const item of flatItems) {
    expect(item.key.trim()).not.toBe("");
    expect(item.href.trim()).not.toBe("");
    expect(item.messageKey.trim()).not.toBe("");
  }
  for (const item of groupedItems) {
    assertValidRawGroupedItem(item);
  }

  const visibleItems = filterVisibleNavigationItems(items);
  const { visibleGroupedItems } = assertVisibleNavigationProjection(
    flatItems,
    groupedItems,
    visibleItems,
  );

  return { flatItems, groupedItems, visibleItems, visibleGroupedItems };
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

      const { flatItems, visibleGroupedItems } =
        assertNavigationContract(mixedNavigation);

      expect(flatItems).toHaveLength(1);
      expect(visibleGroupedItems).toHaveLength(1);
      expect(
        visibleGroupedItems[0]?.groups.flatMap((group) =>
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

    it("accepts optional empty grouped items and empty submenu groups via the visible projection", () => {
      // 派生站留空可选二级菜单或空分组时，原始结构有效且运行时可见投影只保留平级页面。
      const navigationWithEmptyGroups: readonly SiteNavigationItem[] = [
        { key: "home", href: "/", messageKey: "home" },
        {
          key: "resources",
          messageKey: "language",
          groups: [],
        },
        {
          key: "downloads",
          messageKey: "siteDescription",
          groups: [
            {
              key: "brochures",
              messageKey: "language",
              links: [],
            },
          ],
        },
      ];

      const { flatItems, visibleItems, visibleGroupedItems } =
        assertNavigationContract(navigationWithEmptyGroups);
      expect(flatItems).toEqual([
        { key: "home", href: "/", messageKey: "home" },
      ]);
      expect(visibleItems).toEqual([
        { key: "home", href: "/", messageKey: "home" },
      ]);
      expect(visibleGroupedItems).toEqual([]);
    });

    it("projects mixed empty and non-empty submenu groups while preserving visible item and link order", () => {
      // 混合配置同时包含空二级菜单、空分组与真实链接，可见投影须剔除空项并保持原有顺序。
      const mixedWithEmptyGroups: readonly SiteNavigationItem[] = [
        { key: "home", href: "/", messageKey: "home" },
        {
          key: "emptyMenu",
          messageKey: "language",
          groups: [],
        },
        {
          key: "solutions",
          messageKey: "language",
          groups: [
            {
              key: "upcoming",
              messageKey: "siteDescription",
              links: [],
            },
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
        { key: "about", href: "/about", messageKey: "language" },
      ];

      const { visibleItems } = assertNavigationContract(mixedWithEmptyGroups);
      expect(visibleItems).toEqual([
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
        { key: "about", href: "/about", messageKey: "language" },
      ]);
    });

    // 反例校验：破损的非空分组、非法链接字段、缺失首页或把联系页放进主导航都必须失败。
    it.each([
      [
        "blank href inside a non-empty group",
        [
          { key: "home", href: "/", messageKey: "home" },
          {
            key: "solutions",
            messageKey: "language",
            groups: [
              {
                key: "industries",
                messageKey: "siteDescription",
                links: [{ key: "mining", href: "   ", messageKey: "language" }],
              },
            ],
          },
        ],
      ],
      [
        "blank link key inside a non-empty group",
        [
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
                    key: " ",
                    href: "/solutions/mining",
                    messageKey: "language",
                  },
                ],
              },
            ],
          },
        ],
      ],
      [
        "blank link messageKey inside a non-empty group",
        [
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
                    messageKey: " " as NavigationLabelKey,
                  },
                ],
              },
            ],
          },
        ],
      ],
      [
        "blank group key on a non-empty group",
        [
          { key: "home", href: "/", messageKey: "home" },
          {
            key: "solutions",
            messageKey: "language",
            groups: [
              {
                key: "",
                messageKey: "siteDescription",
                links: [
                  {
                    key: "mining",
                    href: "/solutions/mining",
                    messageKey: "language",
                  },
                ],
              },
            ],
          },
        ],
      ],
      [
        "blank group messageKey on a non-empty group",
        [
          { key: "home", href: "/", messageKey: "home" },
          {
            key: "solutions",
            messageKey: "language",
            groups: [
              {
                key: "industries",
                messageKey: "" as NavigationLabelKey,
                links: [
                  {
                    key: "mining",
                    href: "/solutions/mining",
                    messageKey: "language",
                  },
                ],
              },
            ],
          },
        ],
      ],
      [
        "blank item key on an empty grouped item",
        [
          { key: "home", href: "/", messageKey: "home" },
          { key: " ", messageKey: "language", groups: [] },
        ],
      ],
      [
        "contact page duplicated in flat main navigation",
        [
          { key: "home", href: "/", messageKey: "home" },
          { key: "contact", href: "/contact", messageKey: "contactSales" },
        ],
      ],
      [
        "home missing from first navigation slot",
        [{ key: "about", href: "/about", messageKey: "language" }],
      ],
    ] as const)("rejects %s", (_label, invalidNavigation) => {
      expect(() => assertNavigationContract(invalidNavigation)).toThrow();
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
