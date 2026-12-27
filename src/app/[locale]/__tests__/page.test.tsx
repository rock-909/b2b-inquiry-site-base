import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import HomePage, { generateMetadata } from "@/app/[locale]/page";
import { LOCALES_CONFIG } from "@/config/paths";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";

vi.mock("@/components/seo/json-ld-script", () => ({
  JsonLdGraphScript: () => null,
}));

const { defaultLocale, locales } = LOCALES_CONFIG;
const urlFor = (path: string) =>
  new URL(path, SINGLE_SITE_CONFIG.baseUrl).toString();
const homePathFor = (locale: string) =>
  locale === defaultLocale ? "/" : `/${locale}`;

describe("home page", () => {
  it("renders a localized heading and ordinary contact link without a form", async () => {
    const defaultMessages = getFlatMessages(defaultLocale);

    render(
      await HomePage({ params: Promise.resolve({ locale: defaultLocale }) }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      lookupMessage(defaultMessages, "home.title"),
    );
    expect(
      screen.getByRole("link", {
        name: lookupMessage(defaultMessages, "home.contactLink"),
      }),
    ).toHaveAttribute("href", "/contact");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
});

describe("home page metadata", () => {
  it.each(locales)(
    "takes %s search and social metadata from that locale's home messages",
    async (locale) => {
      const localeMessages = getFlatMessages(locale);
      const metadata = await generateMetadata({
        params: Promise.resolve({ locale }),
      });

      const homeDescription =
        localeMessages.get("home.metadata.description") ?? "";
      const expectedDescription =
        homeDescription.trim().length > 0
          ? homeDescription
          : locale === defaultLocale
            ? SINGLE_SITE_CONFIG.seo.defaultDescription
            : undefined;

      expect(metadata.title).toBe(SINGLE_SITE_CONFIG.name);
      // 非默认语言首页描述为空或全空白时应省略 description，不回退英文默认描述也不输出空白值。
      if (expectedDescription !== undefined) {
        expect(metadata.description).toBe(expectedDescription);
        expect(metadata.openGraph).toMatchObject({
          title: metadata.title,
          description: expectedDescription,
          siteName: SINGLE_SITE_CONFIG.name,
          locale: expect.stringContaining(`${locale}_`),
        });
        expect(metadata.twitter).toMatchObject({
          title: metadata.title,
          description: expectedDescription,
        });
      } else {
        expect(metadata.description).toBeUndefined();
        expect("description" in metadata).toBe(false);
        expect(metadata.openGraph).toMatchObject({
          title: metadata.title,
          siteName: SINGLE_SITE_CONFIG.name,
          locale: expect.stringContaining(`${locale}_`),
        });
        expect(metadata.openGraph?.description).toBeUndefined();
        expect(
          metadata.openGraph ? "description" in metadata.openGraph : false,
        ).toBe(false);
        expect(metadata.twitter).toMatchObject({
          title: metadata.title,
        });
        expect(metadata.twitter?.description).toBeUndefined();
        expect(
          metadata.twitter ? "description" in metadata.twitter : false,
        ).toBe(false);
      }
      expect(metadata.alternates).toMatchObject({
        canonical: urlFor(homePathFor(locale)),
        languages: {
          ...Object.fromEntries(
            locales.map((entry) => [entry, urlFor(homePathFor(entry))]),
          ),
          "x-default": urlFor("/"),
        },
      });
    },
  );
});
