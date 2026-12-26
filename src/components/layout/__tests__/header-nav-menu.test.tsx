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
});
