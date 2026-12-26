/**
 * @vitest-environment jsdom
 */

import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useTranslations } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavigationLinks } from "@/components/layout/mobile-navigation";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import { createMockUseTranslations } from "@/test/utils";

const mockLocalePrefix = vi.hoisted(() => ({ current: "" }));

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(),
}));

vi.mock("@/i18n/routing", () => ({
  Link: ({
    href,
    prefetch: _prefetch,
    ...props
  }: ComponentProps<"a"> & {
    prefetch?: boolean;
  }) => (
    <a
      {...props}
      href={
        typeof href === "string" ? `${mockLocalePrefix.current}${href}` : href
      }
    />
  ),
}));

const mockNavigation = vi.hoisted(() => ({
  items: [
    { key: "home", href: "/", messageKey: "home" },
    {
      key: "menu",
      messageKey: "language",
      groups: [
        {
          key: "group",
          messageKey: "siteDescription",
          links: [
            { key: "internal", href: "/contact", messageKey: "contactSales" },
            {
              key: "external",
              href: "https://example.com/catalog",
              messageKey: "home",
              external: true,
            },
          ],
        },
      ],
    },
  ] as unknown[],
}));

// 模板不带二级菜单示例数据；这份带 groups 的导航只存在于测试里。
// 文案 key 必须是真实存在的 navigation key，取哪几个与断言无关。
vi.mock("@/config/single-site-navigation", () => ({
  get SINGLE_SITE_NAVIGATION() {
    return mockNavigation.items;
  },
}));

const DEFAULT_MOCK_NAVIGATION = mockNavigation.items;

const messages = getFlatMessages();
const label = (key: string) => lookupMessage(messages, `navigation.${key}`);

function renderStatic(currentPathname?: string) {
  const html = renderToStaticMarkup(
    <MobileNavigationLinks
      {...(currentPathname === undefined ? {} : { currentPathname })}
    />,
  );
  return new DOMParser().parseFromString(html, "text/html");
}

describe("MobileNavigationLinks with sub-items", () => {
  beforeEach(() => {
    mockLocalePrefix.current = "";
    mockNavigation.items = DEFAULT_MOCK_NAVIGATION;
    vi.mocked(useTranslations).mockImplementation(
      createMockUseTranslations() as unknown as typeof useTranslations,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders a native, collapsed accordion whose grouped links are in the no-JS HTML", () => {
    const doc = renderStatic("/contact");
    const details = doc.querySelector("details");

    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe(
      label("language"),
    );

    const group = details?.querySelector(
      `ul[aria-label="${label("siteDescription")}"]`,
    );
    const links = [...(group?.querySelectorAll("a") ?? [])].map((link) => ({
      text: link.textContent,
      href: link.getAttribute("href"),
      target: link.getAttribute("target"),
      rel: link.getAttribute("rel"),
      current: link.getAttribute("aria-current"),
    }));
    expect(links).toEqual([
      {
        text: label("contactSales"),
        href: "/contact",
        target: null,
        rel: null,
        current: "page",
      },
      {
        text: `${label("home")}↗`,
        href: "https://example.com/catalog",
        target: "_blank",
        rel: "noopener noreferrer",
        current: null,
      },
    ]);
  });

  it("bypasses locale prefix and emits canonical manifest hrefs only for verified public static downloads in mobile secondary menus", () => {
    mockLocalePrefix.current = "/es";
    vi.stubEnv(
      "PUBLIC_ASSET_PATHS",
      JSON.stringify([
        "/downloads/catalog",
        "/downloads/catalog.pdf",
        "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf",
      ]),
    );
    mockNavigation.items = [
      {
        key: "resources",
        messageKey: "language",
        groups: [
          {
            key: "files",
            messageKey: "siteDescription",
            links: [
              {
                key: "catalog-extensionless",
                href: "/downloads/catalog?dl=1#sec",
                messageKey: "home",
              },
              {
                key: "catalog-encoded",
                href: "/downloads/%63atalog.pdf?v=2#page=3",
                messageKey: "home",
              },
              {
                key: "non-ascii-lowercase",
                href: "/downloads/cat%c3%a1logo-%e8%b5%84%e6%96%99.pdf?lang=es#p2",
                messageKey: "contactSales",
              },
              {
                key: "non-ascii-raw",
                href: "/downloads/catálogo-资料.pdf?lang=es#p3",
                messageKey: "home",
              },
              {
                key: "privacy",
                href: "/privacy#cookies",
                messageKey: "language",
              },
              {
                key: "dotted-route",
                href: "/products/sample.v2?tab=overview",
                messageKey: "siteDescription",
              },
              {
                key: "external",
                href: "https://example.com/manual.pdf",
                messageKey: "home",
                external: true,
              },
              {
                key: "traversal",
                href: "/downloads/../catalog.pdf",
                messageKey: "contactSales",
              },
            ],
          },
        ],
      },
    ];

    const doc = renderStatic("/es");
    const group = doc.querySelector(
      `ul[aria-label="${label("siteDescription")}"]`,
    );
    const links = [...(group?.querySelectorAll("a") ?? [])].map((link) => ({
      href: link.getAttribute("href"),
      target: link.getAttribute("target"),
      rel: link.getAttribute("rel"),
      current: link.getAttribute("aria-current"),
    }));

    expect(links).toEqual([
      {
        href: "/downloads/catalog?dl=1#sec",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "/downloads/catalog.pdf?v=2#page=3",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p3",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "/es/privacy#cookies",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "/es/products/sample.v2?tab=overview",
        target: null,
        rel: null,
        current: null,
      },
      {
        href: "https://example.com/manual.pdf",
        target: "_blank",
        rel: "noopener noreferrer",
        current: null,
      },
      {
        href: "/es/downloads/../catalog.pdf",
        target: null,
        rel: null,
        current: null,
      },
    ]);
  });
});
