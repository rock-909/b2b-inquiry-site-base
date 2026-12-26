import React from "react";
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContactPage, { generateMetadata } from "@/app/[locale]/contact/page";
import { getStaticPageContentSlug } from "@/config/pages.config";
import {
  getCanonicalPath,
  getLocalePath,
  LOCALES_CONFIG,
} from "@/config/paths";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { loadLegalPage } from "@/lib/content/legal-page";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import { renderAsyncPage } from "@/test/render-async-page";

const defaultLocale = LOCALES_CONFIG.defaultLocale;
const contactContent = loadLegalPage(
  getStaticPageContentSlug("contact"),
  defaultLocale,
);
const defaultMessages = getFlatMessages(defaultLocale);

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof React>("react");

  return {
    ...actual,
    Suspense: ({
      children,
      fallback,
    }: {
      children: React.ReactNode;
      fallback?: React.ReactNode;
    }) => (
      <section data-testid="suspense-boundary">
        {fallback ? (
          <div data-testid="suspense-fallback">{fallback}</div>
        ) : null}
        {children}
      </section>
    ),
  };
});

vi.mock("@/components/forms/inquiry-form", () => ({
  InquiryForm: ({
    copy,
    fallback,
  }: {
    copy: unknown;
    fallback: React.ReactNode;
  }) => (
    <section data-testid="inquiry-form" data-has-copy={copy ? "true" : "false"}>
      {fallback}
    </section>
  ),
}));

describe("ContactPage static content", () => {
  const templateContact = structuredClone(SINGLE_SITE_CONFIG.contact);
  const templateCompany = structuredClone(SINGLE_SITE_CONFIG.company);

  afterEach(() => {
    SINGLE_SITE_CONFIG.contact = structuredClone(templateContact);
    if (templateCompany) {
      SINGLE_SITE_CONFIG.company = structuredClone(templateCompany);
    } else {
      delete SINGLE_SITE_CONFIG.company;
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    SINGLE_SITE_CONFIG.contact = { email: "" };
    delete SINGLE_SITE_CONFIG.company;
  });

  it("renders hero and body from static content while keeping the form", async () => {
    const page = await ContactPage({
      params: Promise.resolve({ locale: defaultLocale }),
    });

    await renderAsyncPage(page as React.JSX.Element);

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      contactContent.metadata.title,
    );
    expect(screen.getByRole("article")).not.toBeEmptyDOMElement();
    expect(screen.getByTestId("inquiry-form")).toBeInTheDocument();
  });

  it.each([
    { email: "", expectedHref: null },
    { email: "sales@acme.example", expectedHref: "mailto:sales@acme.example" },
  ])(
    "keeps the no-JS inquiry fallback inside the form column when public email is '$email'",
    async ({ email, expectedHref }) => {
      SINGLE_SITE_CONFIG.contact = { email };
      const page = await ContactPage({
        params: Promise.resolve({ locale: defaultLocale }),
      });

      await renderAsyncPage(page as React.JSX.Element);

      const formColumn = screen.getByTestId("contact-form-column");
      const staticFallback = within(formColumn).getByTestId(
        "inquiry-form-static-fallback",
      );

      expect(staticFallback).toBeInTheDocument();
      expect(staticFallback.tagName).not.toBe("FORM");
      expect(staticFallback.querySelector("form")).toBeNull();
      expect(
        within(staticFallback).queryByRole("link")?.getAttribute("href") ??
          null,
      ).toBe(expectedHref);
      expect(screen.getByTestId("inquiry-form")).toBeInTheDocument();
    },
  );

  // 留空即不展示：联系方式全空时整块不渲染；派生站填上邮箱后显示 mailto 链接。
  it.each([
    { email: "", expectedHref: null, showsSection: false },
    {
      email: "sales@acme.example",
      expectedHref: "mailto:sales@acme.example",
      showsSection: true,
    },
  ])(
    "renders contact methods when the public email is '$email'",
    async ({ email, expectedHref, showsSection }) => {
      SINGLE_SITE_CONFIG.contact = { email };
      const { ContactMethodsCard } = await import("../contact-page-sections");

      await renderAsyncPage(<ContactMethodsCard locale={defaultLocale} />);

      expect(screen.queryByRole("link")?.getAttribute("href") ?? null).toBe(
        expectedHref,
      );
      expect(
        screen.queryByRole("heading", {
          name: lookupMessage(defaultMessages, "contact.panel.contactTitle"),
        }) !== null,
      ).toBe(showsSection);
    },
  );

  it("adds the configured WhatsApp link and company address", async () => {
    SINGLE_SITE_CONFIG.contact = {
      email: "sales@acme.com",
      whatsapp: "+34 600 123 456",
    };
    SINGLE_SITE_CONFIG.company = {
      name: "Acme",
      location: { address: "Calle Mayor 1", city: "Valencia" },
    };
    const { ContactMethodsCard } = await import("../contact-page-sections");

    await renderAsyncPage(<ContactMethodsCard locale={defaultLocale} />);

    expect(
      screen.getByRole("link", { name: /WhatsApp/u }).getAttribute("href"),
    ).toBe("https://wa.me/34600123456");
    expect(screen.getByText("Calle Mayor 1, Valencia")).toBeInTheDocument();
  });

  it("generates runtime SEO metadata for the actual localized contact route", async () => {
    vi.stubEnv("APP_ENV", "production");

    const metadata = await generateMetadata({
      params: Promise.resolve({ locale: defaultLocale }),
    });
    const contactPath = getCanonicalPath("contact");
    const expectedCanonical = new URL(
      getLocalePath(defaultLocale, contactPath),
      SINGLE_SITE_CONFIG.baseUrl,
    ).toString();
    const expectedLanguages = Object.fromEntries([
      ...LOCALES_CONFIG.locales.map((locale) => [
        locale,
        new URL(
          getLocalePath(locale, contactPath),
          SINGLE_SITE_CONFIG.baseUrl,
        ).toString(),
      ]),
      ["x-default", expectedCanonical],
    ]);
    const { language, region } = new Intl.Locale(defaultLocale).maximize();
    const expectedOpenGraphLocale = region ? `${language}_${region}` : language;
    const expectedTitle =
      contactContent.metadata.seo?.title ?? contactContent.metadata.title;
    const expectedDescription =
      contactContent.metadata.seo?.description ??
      contactContent.metadata.description;

    expect(metadata.title).toBe(expectedTitle);
    expect(metadata.description).toBe(expectedDescription);
    expect(metadata.alternates).toEqual(
      expect.objectContaining({
        canonical: expectedCanonical,
        languages: expectedLanguages,
      }),
    );
    expect(metadata.openGraph).toEqual(
      expect.objectContaining({
        url: expectedCanonical,
        locale: expectedOpenGraphLocale,
        type: "website",
      }),
    );
    expect(metadata.twitter).toEqual(
      expect.objectContaining({
        card: "summary_large_image",
        title: expectedTitle,
      }),
    );
    expect(metadata.robots).toEqual(
      expect.objectContaining({
        index: true,
        follow: true,
      }),
    );
  });
});
