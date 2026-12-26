import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import { Footer } from "../footer";

const messages = getFlatMessages();
const SOCIAL_COLUMN_TITLE = lookupMessage(messages, "footer.columns.social");
const FOOTER_NAVIGATION_LABEL = lookupMessage(
  messages,
  "accessibility.footerNavigation",
);
const COOKIE_SETTINGS_LABEL = lookupMessage(messages, "cookie.settings");

describe("Footer", () => {
  const template = structuredClone(SINGLE_SITE_CONFIG);

  beforeEach(() => {
    delete SINGLE_SITE_CONFIG.company;
    SINGLE_SITE_CONFIG.contact = { email: "" };
    SINGLE_SITE_CONFIG.social = { linkedin: "", twitter: "" };
  });

  afterEach(() => {
    delete SINGLE_SITE_CONFIG.company;
    Object.assign(SINGLE_SITE_CONFIG, structuredClone(template));
  });

  it("shows only the site name and copyright when no company facts are configured", () => {
    SINGLE_SITE_CONFIG.name = "Neutral Fixture Site";
    const { container } = render(<Footer />);
    expect(
      screen.getByText(`© ${new Date().getFullYear()} Neutral Fixture Site`),
    ).toBeInTheDocument();
    expect(container.querySelector("address")).toBeNull();
    expect(
      screen.queryByRole("heading", { name: SOCIAL_COLUMN_TITLE }),
    ).not.toBeInTheDocument();
  });

  it("shows the configured company name, contact links, address and social column", () => {
    Object.assign(SINGLE_SITE_CONFIG, {
      company: {
        name: "Acme Valves S.L.",
        location: { address: "Calle Mayor 1", city: "Valencia", country: "ES" },
      },
      contact: {
        email: "sales@acme.com",
        phone: "+34 960 123 456",
        whatsapp: "+34 600 123 456",
      },
      social: {
        linkedin: "https://www.linkedin.com/company/acme",
        twitter: "",
      },
    });
    const { container } = render(<Footer />);
    const address = container.querySelector("address") as HTMLElement;
    expect(
      screen.getByText(`© ${new Date().getFullYear()} Acme Valves S.L.`),
    ).toBeInTheDocument();
    expect(
      within(address)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "mailto:sales@acme.com",
      "tel:+34 960 123 456",
      "https://wa.me/34600123456",
    ]);
    expect(address).toHaveTextContent("Calle Mayor 1, Valencia, ES");
    expect(
      screen.getByRole("heading", { name: SOCIAL_COLUMN_TITLE }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "LinkedIn" }).getAttribute("href"),
    ).toBe("https://www.linkedin.com/company/acme");
  });

  it("keeps core links and theme control without placeholder contact details", () => {
    render(<Footer themeToggleSlot={<button>Toggle Theme</button>} />);
    const nav = screen.getByRole("navigation", {
      name: FOOTER_NAVIGATION_LABEL,
    });
    const hrefs = within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    // 预期集合跟随页面注册表：派生站合法删掉 Terms 时这里不用改。
    const legalPaths = PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
      (page) => page.pageType === "privacy" || page.pageType === "terms",
    ).map((page) => page.path);
    expect(hrefs).toEqual([
      ...PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
        (page) => page.navigationKey !== null,
      ).map((page) => page.path),
      ...legalPaths,
    ]);
    // 独立锚点：首页在最前，隐私政策是法务链接的第一项。
    expect(hrefs[0]).toBe("/");
    expect(legalPaths[0]).toBe("/privacy");
    expect(
      screen.getByRole("button", { name: "Toggle Theme" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/example.invalid/)).not.toBeInTheDocument();
  });

  it("offers cookie settings only when analytics is configured", () => {
    const { unmount } = render(<Footer />);
    expect(
      screen.queryByRole("button", { name: COOKIE_SETTINGS_LABEL }),
    ).not.toBeInTheDocument();
    unmount();

    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(<Footer />);
    expect(
      screen.getByRole("button", { name: COOKIE_SETTINGS_LABEL }),
    ).toBeInTheDocument();
    vi.unstubAllEnvs();
  });
});
