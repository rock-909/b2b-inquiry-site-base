/**
 * @vitest-environment jsdom
 */

/**
 * MobileNavigationInteractive — the client drawer island.
 *
 * Sole owner of drawer interaction proofs against the real Base UI Sheet:
 * open/close via trigger, close button, Enter/Escape, nav-link click and route
 * change; active-route wiring; translated chrome; and an undefined pathname.
 * Static link-list content is proven in mobile-navigation-links.test.tsx.
 * Focus trapping and restoration need a real browser (e2e navigation.spec.ts).
 *
 * Every test drives the component through its public surface; nothing here is
 * a bare "does not throw" smoke test, and nothing named "performance" or
 * "memory" claims a measurement it does not take.
 */

import { usePathname } from "next/navigation";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useTranslations } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SINGLE_SITE_NAVIGATION,
  type SiteNavigationItem,
} from "@/config/single-site-navigation";
import { MobileNavigationInteractive as MobileNavigation } from "@/components/layout/mobile-navigation-interactive";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import { createMockUseTranslations } from "@/test/utils";

type MockLinkHref =
  string | { pathname: string; query?: Record<string, string> };

function stringifyMockHref(href: MockLinkHref): string {
  if (typeof href === "string") {
    return href;
  }

  const query =
    href.query === undefined ? "" : `?${new URLSearchParams(href.query)}`;

  return `${href.pathname}${query}`;
}

vi.mock("next-intl", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  return {
    useTranslations: vi.fn(),
    useLocale: vi.fn(() => LOCALES_CONFIG.defaultLocale),
    useFormatter: vi.fn(() => ({
      dateTime: vi.fn(),
      number: vi.fn(),
      relativeTime: vi.fn(),
    })),
    NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
      children,
  };
});

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  redirect: vi.fn(),
  permanentRedirect: vi.fn(),
}));

// Mutable pathname source read by the component's @/i18n/routing usePathname.
const mockPathname: { current: string | undefined } = { current: "/" };

vi.mock("@/i18n/routing", () => ({
  Link: ({
    children,
    href,
    className,
    onClick,
    prefetch: _prefetch,
    ...props
  }: any) => (
    <a
      href={stringifyMockHref(href)}
      className={className}
      onClick={onClick}
      {...props}
    >
      {children}
    </a>
  ),
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  })),
  usePathname: vi.fn(() => mockPathname.current),
}));

vi.mock("lucide-react", () => ({
  Menu: () => <span data-testid="menu-icon">☰</span>,
  X: () => <span data-testid="close-icon">✕</span>,
  // The Sheet wrapper renders its built-in close affordance with XIcon.
  XIcon: () => <span data-testid="x-icon">✕</span>,
  Globe: () => <span data-testid="globe-icon">🌐</span>,
  Check: () => <span data-testid="check-icon">✓</span>,
  ChevronDown: () => <span data-testid="chevron-down-icon">▾</span>,
}));

const MOBILE_NAV_LABELS = {
  openMenuLabel: "Open navigation menu",
  closeMenuLabel: "Close navigation menu",
} as const;

const messages = getFlatMessages();
const HOME_LABEL = lookupMessage(messages, "navigation.home");
const CTA_LABEL = lookupMessage(messages, "navigation.contactSales");
const MOBILE_NAV_LANDMARK_LABEL = lookupMessage(
  messages,
  "accessibility.mobileNavigation",
);

describe("MobileNavigationInteractive", () => {
  const originalNavigation = [...SINGLE_SITE_NAVIGATION];
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    user = userEvent.setup();
    vi.clearAllMocks();
    mockPathname.current = "/";
    (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
      createMockUseTranslations(),
    );
    (usePathname as ReturnType<typeof vi.fn>).mockReturnValue("/");
  });

  afterEach(() => {
    const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
    mutableNavigation.splice(
      0,
      mutableNavigation.length,
      ...originalNavigation,
    );
  });

  describe("Rendering (closed)", () => {
    it("renders the trigger with closed ARIA inside the mobile-only shell", () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      expect(trigger).toHaveAttribute("type", "button");
      expect(trigger).not.toHaveAttribute("aria-label");
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveAttribute("aria-controls", "mobile-navigation");
      expect(screen.getByTestId("menu-icon")).toBeInTheDocument();
      expect(trigger.closest("div")).toHaveClass("header-mobile-only");
      // The toggle label is shielded from machine translation.
      expect(screen.getByTestId("mobile-menu-toggle-label")).toHaveAttribute(
        "translate",
        "no",
      );
    });

    it("shows no navigation landmark or items until opened", () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
      expect(screen.queryByText(HOME_LABEL)).not.toBeInTheDocument();
    });
  });

  describe("Open and close", () => {
    it("opens on click, revealing the drawer, close icon and switched label", () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(trigger);

      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByTestId("mobile-menu-toggle-label")).toHaveTextContent(
        "Close navigation menu",
      );
      expect(screen.getByTestId("close-icon")).toBeInTheDocument();
      const nav = screen.getByRole("navigation", {
        name: MOBILE_NAV_LANDMARK_LABEL,
      });
      expect(nav).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: HOME_LABEL }),
      ).toBeInTheDocument();
      expect(
        screen.getAllByRole("link", { name: CTA_LABEL }).at(-1),
      ).toBeInTheDocument();
    });

    it("closes again when the trigger is clicked a second time", () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute("aria-expanded", "true");

      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    });

    it("closes via the drawer's dedicated close button", async () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      fireEvent.click(screen.getByRole("button", { name: /menu/i }));
      expect(screen.getByRole("navigation")).toBeInTheDocument();

      const drawer = screen.getByTestId("mobile-menu-content");
      const closeButton = drawer.querySelector("button");
      if (!closeButton) {
        throw new Error("Expected the drawer's built-in close button");
      }
      await user.click(closeButton);
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    });

    it("closes when a navigation link is clicked", async () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      await user.click(trigger);
      await user.click(screen.getByRole("link", { name: HOME_LABEL }));

      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("renders grouped submenu toggles with ChevronDown and closes the drawer when a sub-link is clicked", async () => {
      const languageLabel = lookupMessage(messages, "navigation.language");
      const siteDescriptionLabel = lookupMessage(
        messages,
        "navigation.siteDescription",
      );
      const groupedFixture: readonly SiteNavigationItem[] = [
        { key: "home", href: "/", messageKey: "home" },
        {
          key: "resources",
          messageKey: "language",
          groups: [
            {
              key: "overview",
              messageKey: "siteDescription",
              links: [
                {
                  key: "terms",
                  href: "/terms",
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

      const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
      mutableNavigation.splice(0, mutableNavigation.length, ...groupedFixture);
      mockPathname.current = "/terms";

      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      await user.click(trigger);

      expect(screen.getByTestId("chevron-down-icon")).toBeInTheDocument();
      const drawer = screen.getByTestId("mobile-menu-content");
      const details = drawer.querySelector("details");
      const summary = drawer.querySelector("details > summary");
      if (!details || !summary) {
        throw new Error("Expected grouped submenu disclosure in drawer");
      }
      expect(details).not.toHaveAttribute("open");
      await user.click(summary);
      expect(details).toHaveAttribute("open");

      const subLink = screen.getByRole("link", {
        name: languageLabel,
        current: "page",
      });
      expect(subLink).toHaveAttribute("aria-current", "page");
      expect(
        screen.getByRole("link", { name: siteDescriptionLabel }),
      ).toHaveAttribute("target", "_blank");
      expect(
        screen.getByRole("link", { name: siteDescriptionLabel }),
      ).toHaveAttribute("rel", "noopener noreferrer");

      await user.click(subLink);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("omits empty-only groups and keeps non-empty groups and CTA in the interactive drawer", async () => {
      const siteDescriptionLabel = lookupMessage(
        messages,
        "navigation.siteDescription",
      );
      const homeLabel = lookupMessage(messages, "navigation.home");
      const mixedFixture: readonly SiteNavigationItem[] = [
        { key: "empty-groups", messageKey: "language", groups: [] },
        {
          key: "empty-links",
          messageKey: "siteDescription",
          groups: [{ key: "g-empty", messageKey: "home", links: [] }],
        },
        {
          key: "mixed-drawer",
          messageKey: "language",
          groups: [
            { key: "g-dropped", messageKey: "home", links: [] },
            {
              key: "g-kept",
              messageKey: "siteDescription",
              links: [{ key: "kept", href: "/terms", messageKey: "home" }],
            },
          ],
        },
      ];

      const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
      mutableNavigation.splice(0, mutableNavigation.length, ...mixedFixture);

      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      await user.click(trigger);

      const drawer = screen.getByTestId("mobile-menu-content");
      const detailsList = [...drawer.querySelectorAll("details")];
      expect(detailsList).toHaveLength(1);
      const groupLists = [
        ...(detailsList[0]?.querySelectorAll("ul") ?? []),
      ].map((ul) => ul.getAttribute("aria-label"));
      expect(groupLists).toEqual([siteDescriptionLabel]);

      const summary = detailsList[0]?.querySelector("summary");
      if (!summary) {
        throw new Error("Expected kept submenu summary in interactive drawer");
      }
      await user.click(summary);
      expect(screen.getByRole("link", { name: homeLabel })).toHaveAttribute(
        "href",
        "/terms",
      );
      expect(drawer.querySelector('a[href="/contact"]')).not.toBeNull();
    });

    it("omits empty navigation list in the interactive drawer when all items are empty while keeping CTA and language switcher", async () => {
      const emptyFixture: readonly SiteNavigationItem[] = [
        { key: "empty-groups", messageKey: "language", groups: [] },
        {
          key: "empty-links",
          messageKey: "siteDescription",
          groups: [{ key: "g-empty", messageKey: "home", links: [] }],
        },
      ];

      const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
      mutableNavigation.splice(0, mutableNavigation.length, ...emptyFixture);

      render(
        <MobileNavigation
          siteName="Test Site"
          languageSwitcher={<div data-testid="drawer-lang-switcher">Lang</div>}
          {...MOBILE_NAV_LABELS}
        />,
      );

      await user.click(screen.getByRole("button", { name: /menu/i }));

      const drawer = screen.getByTestId("mobile-menu-content");
      // 全部导航项为空时不渲染空的 ul 或 details，保留 nav、联系 CTA 与语言切换。
      expect(
        screen.getByRole("navigation", { name: MOBILE_NAV_LANDMARK_LABEL }),
      ).toBeInTheDocument();
      expect(drawer.querySelector("ul")).toBeNull();
      expect(drawer.querySelectorAll("details")).toHaveLength(0);
      expect(drawer.querySelector('a[href="/contact"]')).not.toBeNull();
      expect(
        drawer.querySelector('[data-testid="drawer-lang-switcher"]'),
      ).not.toBeNull();
    });
  });

  describe("Keyboard", () => {
    // 焦点归还属于真实浏览器行为，由 e2e navigation.spec.ts 证明；这里只守按键接线。
    it("opens with Enter and closes with Escape", async () => {
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      await user.tab();
      expect(trigger).toHaveFocus();

      await user.keyboard("{Enter}");
      expect(trigger).toHaveAttribute("aria-expanded", "true");

      await user.keyboard("{Escape}");
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });
  });

  describe("Route awareness", () => {
    it("closes the drawer when the pathname changes", () => {
      const { rerender } = render(
        <MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />,
      );

      const trigger = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute("aria-expanded", "true");

      mockPathname.current = "/contact";
      rerender(
        <MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />,
      );

      expect(trigger).toHaveAttribute("aria-expanded", "false");

      // 不经抽屉链接离开（如浏览器后退/前进）再回到原路径，抽屉不能自行重新打开。
      mockPathname.current = "/";
      rerender(
        <MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />,
      );

      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("marks the current route's item with aria-current", () => {
      mockPathname.current = "/";
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      fireEvent.click(screen.getByRole("button", { name: /menu/i }));

      expect(
        screen.getByRole("link", { name: HOME_LABEL, current: "page" }),
      ).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("link", { name: CTA_LABEL })).not.toHaveAttribute(
        "aria-current",
      );
    });
  });

  describe("Translation", () => {
    it("renders localized labels and switches the screen-reader label (CJK)", () => {
      (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
        createMockUseTranslations({
          "navigation.home": "首页",
          "navigation.contactSales": "联系销售",
          "accessibility.openMenu": "打开菜单",
          "accessibility.closeMenu": "关闭菜单",
          "accessibility.mobileNavigation": "TEST mobile nav landmark",
        }),
      );

      render(
        <MobileNavigation
          siteName="Test Site"
          openMenuLabel="打开菜单"
          closeMenuLabel="关闭菜单"
        />,
      );

      expect(screen.getByTestId("mobile-menu-toggle-label")).toHaveTextContent(
        "打开菜单",
      );
      const trigger = screen.getByRole("button");
      expect(trigger).not.toHaveAttribute("aria-label");

      fireEvent.click(trigger);
      expect(
        screen.getByTestId("mobile-menu-content").querySelector("button"),
      ).toHaveTextContent("✕");
      expect(screen.getByTestId("mobile-menu-content")).toHaveTextContent(
        "关闭菜单",
      );
      expect(
        screen.getByRole("navigation", { name: "TEST mobile nav landmark" }),
      ).toBeInTheDocument();
      expect(screen.getByText("首页")).toBeInTheDocument();
      // 联系页只由 CTA 承担，不再作为导航项重复出现。
      expect(screen.getAllByText("联系销售")).toHaveLength(1);
    });

    it("renders the translated site description inside the drawer", () => {
      (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
        createMockUseTranslations({
          "navigation.siteDescription": "A neutral B2B inquiry site reference.",
        }),
      );

      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);
      fireEvent.click(screen.getByRole("button", { name: /menu/i }));

      expect(
        screen.getByText("A neutral B2B inquiry site reference."),
      ).toBeInTheDocument();
    });
  });

  describe("Graceful degradation", () => {
    it("renders without marking any item active when the pathname is undefined", () => {
      mockPathname.current = undefined;
      render(<MobileNavigation siteName="Test Site" {...MOBILE_NAV_LABELS} />);

      const trigger = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(trigger);

      expect(trigger).toHaveAttribute("aria-expanded", "true");
      for (const link of screen.getAllByRole("link")) {
        expect(link).not.toHaveAttribute("aria-current");
      }
    });
  });
});
