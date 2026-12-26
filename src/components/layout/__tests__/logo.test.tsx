/**
 * @vitest-environment jsdom
 * Tests for the Logo component.
 */
import React from "react";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SINGLE_SITE_CONFIG as SITE_CONFIG } from "@/config/single-site";
import type { BrandAssets } from "@/config/site-types";
import { Logo } from "../logo";

// Mock @/i18n/routing Link (locale-aware navigation)
vi.mock("@/i18n/routing", () => ({
  Link: ({
    href,
    children,
    className,
    "aria-label": ariaLabel,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
    "aria-label"?: string;
  }) => (
    <a href={href} className={className} aria-label={ariaLabel}>
      {children}
    </a>
  ),
}));

const BASE_BRAND_ASSETS: BrandAssets = {
  ogImage: "/opengraph-image.png",
  favicon: "/icon.svg",
};

describe("Logo", () => {
  const originalBrandAssets = SITE_CONFIG.brandAssets;
  const originalSiteName = SITE_CONFIG.name;

  afterEach(() => {
    SITE_CONFIG.brandAssets = originalBrandAssets;
    SITE_CONFIG.name = originalSiteName;
  });

  // 没有可公开的 logo 时页头不留品牌位，也不留空的可聚焦链接。
  it.each([
    { name: "no logo", brandAssets: { ...BASE_BRAND_ASSETS } },
    {
      name: "pending logo",
      brandAssets: {
        ...BASE_BRAND_ASSETS,
        logo: {
          status: "pending" as const,
          horizontal: "/logo.svg",
          width: 240,
          height: 72,
        },
      },
    },
  ])("renders nothing with $name", ({ brandAssets }) => {
    SITE_CONFIG.brandAssets = brandAssets;

    const { container } = render(<Logo />);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders the ready logo image as the home link", () => {
    SITE_CONFIG.brandAssets = {
      ...BASE_BRAND_ASSETS,
      logo: {
        status: "ready",
        horizontal: "/logo.svg",
        width: 240,
        height: 72,
      },
    };

    render(<Logo />);

    const link = screen.getByRole("link", { name: SITE_CONFIG.name });
    expect(link).toHaveAttribute("href", "/");
    expect(
      within(link).getByRole("img", { name: `${SITE_CONFIG.name} Logo` }),
    ).toHaveAttribute("src", "/logo.svg");
  });

  // 省略或显式为 true 时保持深色反色默认行为，兼容既有单色标志。
  it.each([
    { label: "omitted", invertInDark: undefined },
    { label: "true", invertInDark: true },
  ])("applies dark:invert when invertInDark is $label", ({ invertInDark }) => {
    SITE_CONFIG.name = "Helios Valve Systems";
    SITE_CONFIG.brandAssets = {
      ...BASE_BRAND_ASSETS,
      logo: {
        status: "ready",
        horizontal: "/brand/helios-mono.svg",
        width: 180,
        height: 44,
        ...(invertInDark === undefined ? {} : { invertInDark }),
      },
    };

    render(<Logo />);

    const link = screen.getByRole("link", { name: "Helios Valve Systems" });
    const image = within(link).getByRole("img", {
      name: "Helios Valve Systems Logo",
    });
    expect(image).toHaveAttribute("src", "/brand/helios-mono.svg");
    expect(image).toHaveAttribute("width", "180");
    expect(image).toHaveAttribute("height", "44");
    expect(image).toHaveClass("dark:invert", "print:invert-0");
  });

  // 彩色标志显式关闭深色反色时，不附加 dark:invert，避免原色被翻转。
  it("omits dark:invert when invertInDark is false while preserving path and dimensions", () => {
    SITE_CONFIG.name = "Helios Valve Systems";
    SITE_CONFIG.brandAssets = {
      ...BASE_BRAND_ASSETS,
      logo: {
        status: "ready",
        horizontal: "/brand/helios-color.svg",
        width: 180,
        height: 44,
        invertInDark: false,
      },
    };

    render(<Logo />);

    const link = screen.getByRole("link", { name: "Helios Valve Systems" });
    const image = within(link).getByRole("img", {
      name: "Helios Valve Systems Logo",
    });
    expect(image).toHaveAttribute("src", "/brand/helios-color.svg");
    expect(image).toHaveAttribute("width", "180");
    expect(image).toHaveAttribute("height", "44");
    expect(image).not.toHaveClass("dark:invert");
    expect(image).not.toHaveClass("print:invert-0");
  });
});
