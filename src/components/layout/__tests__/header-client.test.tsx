/**
 * @vitest-environment jsdom
 * Tests for header client components (Island components)
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageToggleIsland, MobileNavigationIsland } from "../header-client";
import { DEFAULT_LOCALE } from "@/test/two-locales";

vi.hoisted(() => vi.resetModules());
vi.mock("@/config/paths/locales-config", () => import("@/test/two-locales"));

const mockPathname = vi.hoisted(() => ({ current: "/" }));

vi.mock("@/i18n/routing", () => ({
  usePathname: () => mockPathname.current,
}));

vi.mock("@/components/layout/mobile-navigation-interactive", () => ({
  MobileNavigationInteractive: ({
    children,
    closeMenuLabel,
    initialOpen,
    openMenuLabel,
  }: {
    children?: React.ReactNode;
    closeMenuLabel?: string;
    initialOpen?: boolean;
    openMenuLabel?: string;
  }) => (
    <div
      data-testid="mobile-navigation-interactive"
      data-close-menu-label={closeMenuLabel}
      data-initial-open={String(initialOpen ?? false)}
      data-open-menu-label={openMenuLabel}
    >
      {children}
    </div>
  ),
}));

vi.mock("@/components/layout/header-language-menu", () => ({
  HeaderLanguageMenu: ({
    initialOpen,
    locale,
  }: {
    initialOpen?: boolean;
    locale: string;
  }) => (
    <div
      data-testid="header-language-menu"
      data-initial-open={String(initialOpen ?? false)}
      data-locale={locale}
    />
  ),
}));

beforeEach(() => {
  mockPathname.current = "/";
});

const MOBILE_NAV_ISLAND_LABELS = {
  openMenuLabel: "Open navigation menu",
  closeMenuLabel: "Close navigation menu",
} as const;

describe("MobileNavigationIsland", () => {
  it("renders deferred trigger before loading dynamic component", () => {
    render(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
      />,
    );

    const trigger = screen.getByTestId("header-mobile-menu-button");
    expect(trigger).toBeInTheDocument();
    expect(trigger).not.toHaveAttribute("aria-haspopup");
    expect(trigger).not.toHaveAttribute("aria-label");
    expect(trigger).toHaveAttribute("aria-controls", "mobile-navigation");
    expect(screen.getByTestId("header-mobile-menu-label")).toHaveTextContent(
      "Open navigation menu",
    );
    expect(
      screen.getByTestId("header-mobile-navigation-fallback"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("mobile-navigation-interactive"),
    ).not.toBeInTheDocument();
  });

  it("server-renders mobile navigation fallback without loading interactive navigation", () => {
    const html = renderToStaticMarkup(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
      >
        <nav data-testid="header-mobile-navigation-fallback-links">
          Fallback navigation
        </nav>
      </MobileNavigationIsland>,
    );

    expect(html).toContain('data-testid="header-mobile-menu-button"');
    expect(html).toContain(
      'data-testid="header-mobile-navigation-fallback-links"',
    );
    expect(html).not.toContain("mobile-language-fallback");
    expect(html).not.toContain("mobile-navigation-interactive");
  });

  it("passes localized labels to the hydrated mobile navigation", async () => {
    render(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
        openMenuLabel="打开导航菜单"
        closeMenuLabel="关闭导航菜单"
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("header-mobile-menu-button"));
      await vi.dynamicImportSettled();
    });

    const interactive = screen.getByTestId("mobile-navigation-interactive");
    expect(interactive).toHaveAttribute("data-open-menu-label", "打开导航菜单");
    expect(interactive).toHaveAttribute(
      "data-close-menu-label",
      "关闭导航菜单",
    );
  });

  it("loads interactive component after trigger click", async () => {
    render(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("header-mobile-menu-button"));
      await vi.dynamicImportSettled();
    });

    const interactive = screen.getByTestId("mobile-navigation-interactive");
    expect(interactive).toHaveAttribute("data-initial-open", "true");
    expect(
      screen.queryByTestId("header-mobile-navigation-fallback"),
    ).not.toBeInTheDocument();
  });

  it("does not open the drawer on another route when navigation happens while it loads", async () => {
    const { rerender } = render(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
      />,
    );

    fireEvent.click(screen.getByTestId("header-mobile-menu-button"));
    mockPathname.current = "/contact";
    rerender(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
      />,
    );

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId("mobile-navigation-interactive")).toHaveAttribute(
      "data-initial-open",
      "false",
    );
  });

  it("marks the deferred menu label as notranslate", () => {
    render(
      <MobileNavigationIsland
        siteName="Test Site"
        {...MOBILE_NAV_ISLAND_LABELS}
        openMenuLabel="Open navigation menu"
      />,
    );

    expect(screen.getByTestId("header-mobile-menu-label")).toHaveAttribute(
      "translate",
      "no",
    );
  });
});

describe("LanguageToggleIsland", () => {
  it("server-renders native language choices before hydration", () => {
    const html = renderToStaticMarkup(
      <LanguageToggleIsland
        ariaLabel="Languages: English"
        locale={DEFAULT_LOCALE}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;
    expect(container.querySelector("details > summary")).not.toBeNull();
    expect(container.querySelector('a[hreflang="de"]')).toHaveAttribute(
      "href",
      "/de",
    );
    expect(container.querySelector("button")).toBeNull();
  });

  it("renders the localized fallback trigger before loading the menu", () => {
    render(
      <LanguageToggleIsland
        ariaLabel="Languages: English"
        locale={DEFAULT_LOCALE}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "Languages: English",
    });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("language-current-label")).toHaveTextContent(
      "English",
    );
    expect(
      screen.queryByTestId("header-language-menu"),
    ).not.toBeInTheDocument();
  });

  it("loads the menu after user intent without claiming it opened on another route", async () => {
    const { rerender } = render(
      <LanguageToggleIsland
        ariaLabel="Languages: English"
        locale={DEFAULT_LOCALE}
      />,
    );

    fireEvent.click(screen.getByTestId("language-toggle-button"));
    mockPathname.current = "/about";
    rerender(
      <LanguageToggleIsland
        ariaLabel="Languages: English"
        locale={DEFAULT_LOCALE}
      />,
    );

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "false",
    );
  });

  it("activates the lazy menu when the command area is hovered", async () => {
    render(
      <LanguageToggleIsland
        ariaLabel="Languages: English"
        locale={DEFAULT_LOCALE}
      />,
    );

    fireEvent.pointerEnter(screen.getByTestId("language-toggle-button"));

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "true",
    );
  });
});

describe("Island components integration", () => {
  it("mobile island renders without loading hydrated navigation", async () => {
    const { container } = render(
      <>
        <MobileNavigationIsland
          siteName="Test Site"
          {...MOBILE_NAV_ISLAND_LABELS}
        />
      </>,
    );

    expect(screen.getByTestId("header-mobile-menu-button")).toBeInTheDocument();

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    const dynamicComponents = container.querySelectorAll(
      '[data-testid="mobile-navigation-interactive"]',
    );
    expect(dynamicComponents.length).toBe(0);
  });
});
