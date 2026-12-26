/**
 * @vitest-environment jsdom
 *
 * Synthetic derived-site regression contract for responsive Header, Logo,
 * MobileNavigationLinks, Button, and globals.css header breakpoint rules.
 *
 * Renders the real components with an independent synthetic fixture (140×32
 * horizontal logo, deterministic 5-item nav, long CTA & submit copy) without
 * copying target CSS onto hand-crafted DOM nodes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/header";
import type { HeaderNavItem } from "@/components/layout/header-nav-menu";
import { Logo } from "@/components/layout/logo";
import { MobileNavigationLinks } from "@/components/layout/mobile-navigation";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";

vi.hoisted(() => vi.resetModules());
vi.mock("@/config/paths/locales-config", () => import("@/test/two-locales"));

vi.mock("@/components/layout/header-client", () => ({
  LanguageToggleIsland: () => (
    <div data-testid="language-toggle-island">Language</div>
  ),
  MobileNavigationIsland: () => (
    <div data-testid="mobile-navigation">
      <button data-testid="header-mobile-menu-button" type="button">
        Menu
      </button>
    </div>
  ),
}));

const SYNTHETIC_FIVE_NAV_ITEMS: HeaderNavItem[] = [
  { key: "home", href: "/", label: "Inicio" },
  { key: "products", href: "/products", label: "Productos" },
  { key: "solutions", href: "/solutions", label: "Soluciones" },
  { key: "resources", href: "/resources", label: "Recursos" },
  { key: "about", href: "/about", label: "Nosotros" },
];

const SYNTHETIC_LONG_CTA = "Solicitar presupuesto";
const SYNTHETIC_LONG_SUBMIT =
  "Solicitar presupuesto personalizado y ficha técnica";

const HEADER_LABELS = {
  contactSalesLabel: SYNTHETIC_LONG_CTA,
  openMenuLabel: "Open navigation menu",
  closeMenuLabel: "Close navigation menu",
  languageAriaLabel: "Languages: English",
  mainNavigationLabel: "Main navigation",
} as const;

describe("Header responsive derived-site contract", () => {
  const templateBrandAssets = SINGLE_SITE_CONFIG.brandAssets;

  afterEach(() => {
    SINGLE_SITE_CONFIG.brandAssets = templateBrandAssets;
  });

  it("renders a real 140x32 horizontal logo, deterministic 5-item nav, and wrapping mobile CTA via Header and Logo", () => {
    SINGLE_SITE_CONFIG.brandAssets = {
      ...templateBrandAssets,
      logo: {
        status: "ready",
        horizontal: "/synthetic-logo-140x32.svg",
        width: 140,
        height: 32,
      },
    };

    const { container } = render(
      Header({
        ...HEADER_LABELS,
        locale: "en",
        mainNavItems: SYNTHETIC_FIVE_NAV_ITEMS,
      }),
    );

    // Real Logo component rendered inside .header-nav-left with proportional scaling classes.
    const leftSlot = container.querySelector("header .header-nav-left");
    expect(leftSlot).not.toBeNull();
    const logoImg = within(leftSlot as HTMLElement).getByRole("img", {
      name: `${SINGLE_SITE_CONFIG.name} Logo`,
    });
    expect(logoImg).toHaveAttribute("src", "/synthetic-logo-140x32.svg");
    expect(logoImg).toHaveAttribute("width", "140");
    expect(logoImg).toHaveAttribute("height", "32");
    expect(logoImg).toHaveClass(
      "h-auto",
      "max-h-8",
      "w-auto",
      "max-w-full",
      "object-contain",
    );
    expect(logoImg).not.toHaveClass("h-8");

    // Deterministic 5-item top-level navigation fixture rendered in desktop nav.
    const desktopNav = screen.getByTestId("header-desktop-nav");
    const navLinks = within(desktopNav).getAllByRole("link");
    expect(navLinks.map((link) => link.textContent)).toEqual(
      SYNTHETIC_FIVE_NAV_ITEMS.map((item) => item.label),
    );

    // Desktop CTA remains single-line and non-shrinking.
    const desktopCta = screen.getByTestId("header-cta");
    expect(desktopCta).toHaveTextContent(SYNTHETIC_LONG_CTA);
    expect(desktopCta).toHaveClass(
      "header-cta-desktop-only",
      "shrink-0",
      "whitespace-nowrap",
    );

    // Mobile CTA wrapper allows shrinking (min-w-0) and CTA allows wrapping without fixed height.
    const mobileCtaWrapper = screen.getByTestId("header-mobile-cta-wrapper");
    expect(mobileCtaWrapper).toHaveClass("header-mobile-only", "min-w-0");

    const mobileCta = screen.getByTestId("header-mobile-cta");
    expect(mobileCta).toHaveTextContent(SYNTHETIC_LONG_CTA);
    expect(mobileCta).toHaveClass(
      "max-w-full",
      "whitespace-normal",
      "break-words",
      "min-h-[var(--button-height-sm)]",
    );
    expect(mobileCta).not.toHaveClass("whitespace-nowrap");
    expect(mobileCta).not.toHaveClass("shrink-0");
    expect(mobileCta).not.toHaveClass("h-[var(--button-height-sm)]");

    // Mobile menu trigger wrapper stays fixed width and non-shrinking.
    const mobileMenuTrigger = screen.getByTestId("header-mobile-menu-button");
    const mobileMenuWrapper = mobileMenuTrigger.closest(".header-mobile-only");
    expect(mobileMenuWrapper).toHaveClass("shrink-0");
  });

  it("renders the real mobile drawer CTA with min-h-11 so long labels wrap without clipping", () => {
    render(
      <MobileNavigationLinks
        contactSalesLabel={SYNTHETIC_LONG_CTA}
        data-testid="header-mobile-navigation-fallback-links"
      />,
    );

    const drawerLinks = screen.getByTestId(
      "header-mobile-navigation-fallback-links",
    );
    const drawerCta = within(drawerLinks).getByRole("link", {
      name: SYNTHETIC_LONG_CTA,
    });
    expect(drawerCta).toHaveClass("min-h-11");
    expect(drawerCta).not.toHaveClass("h-11");
  });

  it("supports non-140:32 brand logo dimensions (e.g. square 64x64) without hardcoded ratio constraints", () => {
    SINGLE_SITE_CONFIG.brandAssets = {
      ...templateBrandAssets,
      logo: {
        status: "ready",
        horizontal: "/synthetic-square-logo.svg",
        width: 64,
        height: 64,
      },
    };

    render(<Logo />);

    const logoImg = screen.getByRole("img", {
      name: `${SINGLE_SITE_CONFIG.name} Logo`,
    });
    expect(logoImg).toHaveAttribute("width", "64");
    expect(logoImg).toHaveAttribute("height", "64");
    expect(logoImg).toHaveClass(
      "h-auto",
      "max-h-8",
      "w-auto",
      "max-w-full",
      "object-contain",
    );
  });

  it("renders a long submit button that wraps inside its container while keeping icon buttons fixed", () => {
    render(<Button type="submit">{SYNTHETIC_LONG_SUBMIT}</Button>);

    const submitButton = screen.getByRole("button", {
      name: SYNTHETIC_LONG_SUBMIT,
    });
    expect(submitButton).toHaveClass(
      "max-w-full",
      "whitespace-normal",
      "break-words",
      "min-h-[var(--button-height-default)]",
    );
    expect(submitButton).not.toHaveClass("whitespace-nowrap");
    expect(submitButton).not.toHaveClass("shrink-0");
    expect(submitButton).not.toHaveClass("h-[var(--button-height-default)]");

    const iconClasses = buttonVariants({ size: "icon" }).split(/\s+/u);
    expect(iconClasses).toContain("size-10");
    expect(iconClasses).toContain("shrink-0");
  });

  it("enforces the 1024px responsive header breakpoint and unclipped logo column in globals.css", () => {
    const globalsCss = readFileSync(
      join(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const headerContractStart = globalsCss.indexOf(
      "/* ==================== HEADER RESPONSIVE CONTRACT ==================== */",
    );
    expect(headerContractStart).toBeGreaterThan(-1);

    const headerContract = globalsCss.slice(headerContractStart);
    expect(headerContract).not.toContain("min-width: 840px");
    expect(headerContract).not.toContain("overflow-x-clip");

    const breakpointMatches = headerContract.match(
      /@media\s*\(\s*min-width:\s*1024px\s*\)/gu,
    );
    expect(breakpointMatches?.length ?? 0).toBeGreaterThanOrEqual(5);
    expect(headerContract).toContain("min-h-16");
    expect(headerContract).toContain(
      "grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)]",
    );
  });
});
