/**
 * @vitest-environment jsdom
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HeaderNavMenuBar,
  type HeaderNavItem,
} from "@/components/layout/header-nav-menu";

const mockPathname = vi.hoisted(() => ({ current: "/" }));
const mockLocalePrefix = vi.hoisted(() => ({ current: "" }));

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
  usePathname: () => mockPathname.current,
}));

const ITEMS: HeaderNavItem[] = [
  {
    key: "products",
    label: "Products",
    groups: [
      {
        key: "catalog",
        label: "Catalog",
        links: [{ key: "all", href: "/products", label: "All products" }],
      },
    ],
  },
  { key: "contact", label: "Contact", href: "/contact" },
];

describe("HeaderNavMenuBar", () => {
  beforeEach(() => {
    mockPathname.current = "/";
    mockLocalePrefix.current = "";
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stays closed after navigating away and returning to the route where it opened", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<HeaderNavMenuBar items={ITEMS} />);
    const trigger = screen.getByRole("button", { name: "Products" });

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    // 持久页头不卸载：先换到别的路径，再像浏览器后退一样回到原路径。
    mockPathname.current = "/contact";
    rerender(<HeaderNavMenuBar items={ITEMS} />);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    mockPathname.current = "/";
    rerender(<HeaderNavMenuBar items={ITEMS} />);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(
      document.getElementById("header-nav-panel-products"),
    ).toHaveAttribute("hidden");
  });

  it("bypasses locale prefix and emits canonical manifest hrefs only for verified public static downloads in desktop secondary menus", async () => {
    mockLocalePrefix.current = "/es";
    vi.stubEnv(
      "PUBLIC_ASSET_PATHS",
      JSON.stringify([
        "/downloads/catalog",
        "/downloads/catalog.pdf",
        "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf",
      ]),
    );

    const items: HeaderNavItem[] = [
      {
        key: "resources",
        label: "Resources",
        groups: [
          {
            key: "files",
            label: "Files",
            links: [
              {
                key: "catalog-extensionless",
                href: "/downloads/catalog?dl=1#sec",
                label: "Catalog Extensionless",
              },
              {
                key: "catalog-encoded",
                href: "/downloads/%63atalog.pdf?v=2#page=3",
                label: "Catalog PDF",
              },
              {
                key: "non-ascii-lowercase",
                href: "/downloads/cat%c3%a1logo-%e8%b5%84%e6%96%99.pdf?lang=es#p2",
                label: "Non-ASCII Lowercase PDF",
              },
              {
                key: "non-ascii-raw",
                href: "/downloads/catálogo-资料.pdf?lang=es#p3",
                label: "Non-ASCII Raw PDF",
              },
              {
                key: "privacy",
                href: "/privacy#cookies",
                label: "Privacy",
              },
              {
                key: "dotted-route",
                href: "/products/sample.v2?tab=overview",
                label: "Sample v2",
              },
              {
                key: "external",
                href: "https://example.com/manual.pdf",
                label: "External Manual",
                external: true,
              },
              {
                key: "protocol-relative",
                href: "//evil.com/downloads/catalog.pdf",
                label: "Protocol Relative",
              },
            ],
          },
        ],
      },
    ];

    const user = userEvent.setup();
    render(<HeaderNavMenuBar items={items} />);
    await user.click(screen.getByRole("button", { name: "Resources" }));

    const extensionlessLink = screen.getByRole("link", {
      name: "Catalog Extensionless",
    });
    expect(extensionlessLink).toHaveAttribute(
      "href",
      "/downloads/catalog?dl=1#sec",
    );
    expect(extensionlessLink).not.toHaveAttribute("target");
    expect(extensionlessLink).not.toHaveAttribute("rel");

    const catalogLink = screen.getByRole("link", { name: "Catalog PDF" });
    expect(catalogLink).toHaveAttribute(
      "href",
      "/downloads/catalog.pdf?v=2#page=3",
    );
    expect(catalogLink).not.toHaveAttribute("target");
    expect(catalogLink).not.toHaveAttribute("rel");

    expect(
      screen.getByRole("link", { name: "Non-ASCII Lowercase PDF" }),
    ).toHaveAttribute(
      "href",
      "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p2",
    );
    expect(
      screen.getByRole("link", { name: "Non-ASCII Raw PDF" }),
    ).toHaveAttribute(
      "href",
      "/downloads/cat%C3%A1logo-%E8%B5%84%E6%96%99.pdf?lang=es#p3",
    );

    // 普通本地化页面与带点但非 public/ 静态资源的路由保持 locale 前缀。
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "/es/privacy#cookies",
    );
    expect(screen.getByRole("link", { name: "Sample v2" })).toHaveAttribute(
      "href",
      "/es/products/sample.v2?tab=overview",
    );

    // 外链继续新标签页打开且带 noopener noreferrer。
    const externalLink = screen.getByRole("link", { name: /External Manual/ });
    expect(externalLink).toHaveAttribute(
      "href",
      "https://example.com/manual.pdf",
    );
    expect(externalLink).toHaveAttribute("target", "_blank");
    expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");

    // 协议相对路径不作为静态下载绕过。
    expect(
      screen.getByRole("link", { name: "Protocol Relative" }),
    ).toHaveAttribute("href", "/es//evil.com/downloads/catalog.pdf");
  });

  it("hides empty-only grouped items and preserves non-empty groups in original order for mixed items", async () => {
    const user = userEvent.setup();
    const syntheticItems: HeaderNavItem[] = [
      { key: "empty-groups", label: "Empty Groups", groups: [] },
      {
        key: "empty-links-only",
        label: "Empty Links Only",
        groups: [
          { key: "g-empty-1", label: "Empty One", links: [] },
          { key: "g-empty-2", label: "Empty Two", links: [] },
        ],
      },
      {
        key: "mixed-catalog",
        label: "Mixed Catalog",
        groups: [
          { key: "g-removed", label: "Removed Series", links: [] },
          {
            key: "g-alpha",
            label: "Alpha Series",
            links: [
              { key: "a1", href: "/alpha-1", label: "Alpha Unit 1" },
              {
                key: "a2",
                href: "https://example.com/spec",
                label: "Alpha Spec",
                external: true,
              },
            ],
          },
          { key: "g-archived", label: "Archived Series", links: [] },
          {
            key: "g-beta",
            label: "Beta Series",
            links: [{ key: "b1", href: "/beta-1", label: "Beta Unit 1" }],
          },
        ],
      },
      { key: "flat-item", label: "Flat Item", href: "/flat" },
    ];

    render(<HeaderNavMenuBar items={syntheticItems} />);

    // 全空菜单项不渲染触发按钮和面板。
    expect(
      screen.queryByRole("button", { name: "Empty Groups" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Empty Links Only" }),
    ).not.toBeInTheDocument();
    expect(document.getElementById("header-nav-panel-empty-groups")).toBeNull();
    expect(
      document.getElementById("header-nav-panel-empty-links-only"),
    ).toBeNull();

    // 混合菜单项保留触发按钮并按原顺序只渲染非空分组。
    const mixedTrigger = screen.getByRole("button", { name: "Mixed Catalog" });
    await user.click(mixedTrigger);
    expect(mixedTrigger).toHaveAttribute("aria-expanded", "true");

    const panel = document.getElementById("header-nav-panel-mixed-catalog");
    expect(panel).not.toBeNull();
    const groupLists = [...(panel?.querySelectorAll("ul") ?? [])].map((ul) =>
      ul.getAttribute("aria-label"),
    );
    expect(groupLists).toEqual(["Alpha Series", "Beta Series"]);
    expect(panel).not.toHaveTextContent("Removed Series");
    expect(panel).not.toHaveTextContent("Archived Series");

    // 面板内键盘上下导航与外链标记均正常工作。
    const externalLink = screen.getByRole("link", { name: /Alpha Spec/ });
    expect(externalLink).toHaveAttribute("target", "_blank");
    expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");

    mixedTrigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "Alpha Unit 1" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(externalLink).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "Beta Unit 1" })).toHaveFocus();

    // 平级链接保持不变。
    expect(screen.getByRole("link", { name: "Flat Item" })).toHaveAttribute(
      "href",
      "/flat",
    );
  });

  it("renders nothing when all navigation items only contain empty groups", () => {
    const { container } = render(
      <HeaderNavMenuBar
        items={[
          { key: "empty-a", label: "Empty A", groups: [] },
          {
            key: "empty-b",
            label: "Empty B",
            groups: [{ key: "g1", label: "Group 1", links: [] }],
          },
        ]}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it("toggles data-header-flow dynamically based on remaining space below header and visible language suggestion", () => {
    const originalInnerHeight = window.innerHeight;
    const originalFontSize = document.documentElement.style.fontSize;
    const header = document.createElement("header");
    const suggestion = document.createElement("div");
    suggestion.id = "language-suggestion-en";
    document.body.append(suggestion, header);

    let headerHeight = 393;
    let suggestionHeight = 89;
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          height: headerHeight,
          width: 1024,
          top: suggestion.hidden ? 0 : suggestionHeight,
          left: 0,
          right: 1024,
          bottom: (suggestion.hidden ? 0 : suggestionHeight) + headerHeight,
          x: 0,
          y: suggestion.hidden ? 0 : suggestionHeight,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    vi.spyOn(suggestion, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          height: suggestion.hidden ? 0 : suggestionHeight,
          width: 1024,
          top: 0,
          left: 0,
          right: 1024,
          bottom: suggestion.hidden ? 0 : suggestionHeight,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );

    try {
      document.documentElement.style.fontSize = "32px";
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: 481,
      });

      const { unmount } = render(
        <HeaderNavMenuBar
          items={[{ key: "home", label: "Home", href: "/" }]}
        />,
      );

      // 481 - 393 - 89 - 2 = -3 < 32 * 8 (256) -> 启用文档流回退。
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        true,
      );

      // 切回 800px 高度（800 - 393 - 89 - 2 = 316 >= 256）-> 恢复 sticky。
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: 800,
      });
      window.dispatchEvent(new Event("resize"));
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        false,
      );

      // 视口 680px + 建议条（680 - 393 - 89 - 2 = 196 < 256）-> 启用回退；关闭建议条后（680 - 393 - 2 = 285 >= 256）-> 恢复 sticky。
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: 680,
      });
      window.dispatchEvent(new Event("resize"));
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        true,
      );

      suggestion.hidden = true;
      window.dispatchEvent(new Event("resize"));
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        false,
      );

      // 重新进入不足空间态后卸载组件，确认清理 data-header-flow。
      headerHeight = 450;
      suggestionHeight = 0;
      window.dispatchEvent(new Event("resize"));
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        true,
      );

      unmount();
      expect(document.documentElement.hasAttribute("data-header-flow")).toBe(
        false,
      );
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: originalInnerHeight,
      });
      document.documentElement.style.fontSize = originalFontSize;
      delete document.documentElement.dataset.headerFlow;
      header.remove();
      suggestion.remove();
    }
  });
});
