/**
 * @vitest-environment jsdom
 */

/**
 * MobileNavigationLinks — server-rendered / no-JS link list.
 *
 * This is the sole owner of proofs about the *content* of the mobile link
 * list: the no-JS SSR fallback, the contact CTA, active-path
 * highlighting, and the exact item set/order. Drawer interaction (opening,
 * closing, keyboard) and the toggle button live in mobile-navigation.test.tsx.
 */

import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { useTranslations } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SINGLE_SITE_NAVIGATION,
  type SiteNavigationItem,
} from "@/config/single-site-navigation";
import type { NavigationLabelKey } from "@/config/site-types";
import { MobileNavigationLinks } from "@/components/layout/mobile-navigation";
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

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(),
  useLocale: vi.fn(() => "en"),
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

vi.mock("@/i18n/routing", () => ({
  Link: ({ children, href, className, prefetch: _prefetch, ...props }: any) => (
    <a href={stringifyMockHref(href)} className={className} {...props}>
      {children}
    </a>
  ),
}));

const messages = getFlatMessages();
const CTA_LABEL = lookupMessage(messages, "navigation.contactSales");

function getExpectedNavigationLinks(items: readonly SiteNavigationItem[]) {
  return items.flatMap((item) => {
    if (item.groups) {
      return item.groups.flatMap((group) =>
        group.links.map((link) => ({
          label: `${lookupMessage(messages, `navigation.${link.messageKey}`)}${
            link.external ? "↗" : ""
          }`,
          href: link.href,
        })),
      );
    }
    return [
      {
        label: lookupMessage(messages, `navigation.${item.messageKey}`),
        href: item.href,
      },
    ];
  });
}

describe("MobileNavigationLinks", () => {
  const originalNavigation = [...SINGLE_SITE_NAVIGATION];

  beforeEach(() => {
    vi.clearAllMocks();
    (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
      createMockUseTranslations(),
    );
  });

  afterEach(() => {
    const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
    mutableNavigation.splice(
      0,
      mutableNavigation.length,
      ...originalNavigation,
    );
  });

  it("renders a server-safe link list for the no-JS fallback", () => {
    // renderToStaticMarkup proves the list works with no client runtime and
    // exposes no interactive drawer state (aria-expanded lives on the button).
    const html = renderToStaticMarkup(<MobileNavigationLinks />);

    expect(html).toContain("Home");
    expect(html).toContain("Start an inquiry");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("aria-expanded");
  });

  it("uses the accessibility mobile navigation label on the nav landmark", () => {
    (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
      createMockUseTranslations({
        "accessibility.mobileNavigation": "TEST mobile nav landmark",
      }),
    );

    render(<MobileNavigationLinks />);

    expect(
      screen.getByRole("navigation", { name: "TEST mobile nav landmark" }),
    ).toBeInTheDocument();
  });

  it("renders every navigation item plus the CTA in order", () => {
    render(<MobileNavigationLinks />);

    const expectedLinks = getExpectedNavigationLinks(SINGLE_SITE_NAVIGATION);
    const links = screen.getAllByRole("link");
    const linkTexts = links.map((link) => link.textContent?.trim());
    const linkHrefs = links.map((link) => link.getAttribute("href"));

    expect(linkTexts).toEqual([
      ...expectedLinks.map((item) => item.label),
      CTA_LABEL,
    ]);
    expect(linkHrefs).toEqual([
      ...expectedLinks.map((item) => item.href),
      "/contact",
    ]);
    expect(links[0]).toHaveAttribute("href", "/");
    // The link list is exactly the flattened nav links plus a single contact CTA.
    expect(links).toHaveLength(expectedLinks.length + 1);
    // "Contact" is only ever the CTA, never a standalone nav item.
    expect(screen.queryByRole("link", { name: "Contact" })).toBeNull();
  });

  it("renders grouped submenu disclosures, internal and external sub-links, and active state", () => {
    const groupedFixture: readonly SiteNavigationItem[] = [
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
                href: "/terms",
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
    const fixtureLabels: Record<string, string> = {
      "navigation.solutions": "Solutions",
      "navigation.industries": "Industries",
      "navigation.mining": "Mining",
      "navigation.catalog": "Catalog",
    };
    const baseUseTranslations = createMockUseTranslations();
    (useTranslations as ReturnType<typeof vi.fn>).mockImplementation(
      (namespace?: string) => {
        const baseT = baseUseTranslations(namespace);
        return (key: string, values?: Record<string, string | number>) => {
          const fullKey = namespace ? `${namespace}.${key}` : key;
          if (fullKey in fixtureLabels) {
            return fixtureLabels[fullKey];
          }
          return baseT(key, values);
        };
      },
    );

    const mutableNavigation = SINGLE_SITE_NAVIGATION as SiteNavigationItem[];
    mutableNavigation.splice(0, mutableNavigation.length, ...groupedFixture);

    const { container } = render(
      <MobileNavigationLinks currentPathname="/terms" />,
    );

    expect(container.querySelector("details > summary")).toHaveTextContent(
      "Solutions",
    );
    expect(screen.getByText("Industries")).toBeInTheDocument();

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      "Home",
      "Mining",
      "Catalog↗",
      CTA_LABEL,
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/",
      "/terms",
      "https://acme.example/catalog",
      "/contact",
    ]);
    expect(
      screen.getByRole("link", { name: "Mining", current: "page" }),
    ).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Catalog" })).toHaveAttribute(
      "target",
      "_blank",
    );
    expect(screen.getByRole("link", { name: "Catalog" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
  });

  it("points the CTA at the inquiry form", () => {
    render(<MobileNavigationLinks />);

    expect(
      screen.getAllByRole("link", { name: CTA_LABEL }).at(-1),
    ).toHaveAttribute("href", "/contact");
  });

  it("marks the active item with aria-current and leaves others unset", () => {
    render(<MobileNavigationLinks currentPathname="/" />);

    expect(
      screen.getByRole("link", { name: "Home", current: "page" }),
    ).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: CTA_LABEL })).not.toHaveAttribute(
      "aria-current",
    );
  });
});
