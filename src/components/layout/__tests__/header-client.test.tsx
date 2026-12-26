/**
 * @vitest-environment jsdom
 * Tests for header client components (Island components)
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import {
  DEFAULT_LOCALE,
  LOCALES_CONFIG as TWO_LOCALES_CONFIG,
} from "@/test/two-locales";
import { LanguageToggleIsland, MobileNavigationIsland } from "../header-client";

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

const DEFAULT_LOCALE_DISPLAY_NAME =
  TWO_LOCALES_CONFIG.displayNames[TWO_LOCALES_CONFIG.defaultLocale];
const LANGUAGE_TOGGLE_ARIA_LABEL = lookupMessage(
  getFlatMessages(DEFAULT_LOCALE),
  "accessibility.language",
  { language: DEFAULT_LOCALE_DISPLAY_NAME },
);

describe("LanguageToggleIsland", () => {
  it("server-renders native language choices before hydration", () => {
    const html = renderToStaticMarkup(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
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
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
        locale={DEFAULT_LOCALE}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: LANGUAGE_TOGGLE_ARIA_LABEL,
    });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("language-current-label")).toHaveTextContent(
      DEFAULT_LOCALE_DISPLAY_NAME,
    );
    expect(
      screen.queryByTestId("header-language-menu"),
    ).not.toBeInTheDocument();
  });

  it("loads the menu after user intent without claiming it opened on another route", async () => {
    const { rerender } = render(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
        locale={DEFAULT_LOCALE}
      />,
    );

    fireEvent.click(screen.getByTestId("language-toggle-button"));
    mockPathname.current = "/about";
    rerender(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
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
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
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

  it.each(["Enter", " "] as const)(
    "opens the lazy menu on first %s key activation",
    async (key) => {
      const user = userEvent.setup();
      render(
        <LanguageToggleIsland
          ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
          locale={DEFAULT_LOCALE}
        />,
      );

      const trigger = screen.getByTestId("language-toggle-button");
      act(() => trigger.focus());
      expect(document.activeElement).toBe(trigger);

      await user.keyboard(key === " " ? "[Space]" : "{Enter}");

      await act(async () => {
        await vi.dynamicImportSettled();
      });

      expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
        "data-initial-open",
        "true",
      );
    },
  );

  it.each(["ArrowDown", "ArrowUp"] as const)(
    "opens the lazy menu on first %s key press and prevents default scrolling",
    async (key) => {
      render(
        <LanguageToggleIsland
          ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
          locale={DEFAULT_LOCALE}
        />,
      );

      const trigger = screen.getByTestId("language-toggle-button");
      act(() => trigger.focus());
      expect(document.activeElement).toBe(trigger);

      const keyDownEvent = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      });
      fireEvent(trigger, keyDownEvent);

      expect(keyDownEvent.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(trigger);
      expect(trigger).toHaveAttribute("aria-busy", "true");

      await act(async () => {
        await vi.dynamicImportSettled();
      });

      expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
        "data-initial-open",
        "true",
      );
    },
  );

  it("keeps focus on the same trigger button while the lazy menu chunk is loading", async () => {
    render(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
        locale={DEFAULT_LOCALE}
      />,
    );

    const trigger = screen.getByTestId("language-toggle-button");
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);

    expect(screen.getByTestId("language-toggle-button")).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(document.activeElement).not.toBe(document.body);
    expect(trigger).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "true",
    );
  });

  it("does not auto-open or steal focus when focus moves away during lazy loading", async () => {
    render(
      <>
        <LanguageToggleIsland
          ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
          locale={DEFAULT_LOCALE}
        />
        <button type="button" data-testid="other-focusable">
          Other control
        </button>
      </>,
    );

    const trigger = screen.getByTestId("language-toggle-button");
    const other = screen.getByTestId("other-focusable");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(document.activeElement).toBe(trigger);

    act(() => other.focus());
    expect(document.activeElement).toBe(other);

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "false",
    );
    expect(document.activeElement).toBe(other);
  });

  it("cancels pending auto-open on Escape while loading, keeps trigger focused after chunk resolves, and opens on next ArrowDown", async () => {
    render(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
        locale={DEFAULT_LOCALE}
      />,
    );

    const trigger = screen.getByTestId("language-toggle-button");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(trigger).toHaveAttribute("aria-busy", "true");

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute("aria-busy", "false");

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    // 分块就绪后原触发按钮仍保持挂载和持焦，菜单保持关闭。
    expect(
      screen.queryByTestId("header-language-menu"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("language-toggle-button")).toBe(trigger);
    expect(document.activeElement).toBe(trigger);

    // 再次按 ArrowDown 时，已就绪的菜单立即展开。
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "true",
    );
  });

  it("swaps to closed menu without stealing focus when user blurs after Escape cancellation", async () => {
    render(
      <>
        <LanguageToggleIsland
          ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
          locale={DEFAULT_LOCALE}
        />
        <button type="button" data-testid="other-focusable">
          Other control
        </button>
      </>,
    );

    const trigger = screen.getByTestId("language-toggle-button");
    const other = screen.getByTestId("other-focusable");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Escape" });

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(document.activeElement).toBe(trigger);
    expect(
      screen.queryByTestId("header-language-menu"),
    ).not.toBeInTheDocument();

    act(() => other.focus());

    expect(screen.getByTestId("header-language-menu")).toHaveAttribute(
      "data-initial-open",
      "false",
    );
    expect(document.activeElement).toBe(other);
  });

  it("preserves on-demand lazy loading before user interaction", async () => {
    render(
      <LanguageToggleIsland
        ariaLabel={LANGUAGE_TOGGLE_ARIA_LABEL}
        locale={DEFAULT_LOCALE}
      />,
    );

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(
      screen.queryByTestId("header-language-menu"),
    ).not.toBeInTheDocument();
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
