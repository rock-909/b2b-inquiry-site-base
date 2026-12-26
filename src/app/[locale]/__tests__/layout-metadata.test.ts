import { notFound } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateLocaleMetadata } from "@/app/[locale]/layout-metadata";
import { LOCALES_CONFIG } from "@/config/paths";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";

const { defaultLocale } = LOCALES_CONFIG;

const { mockSiteConfig } = vi.hoisted(() => ({
  mockSiteConfig: {
    name: "Test Site",
    seo: {
      titleTemplate: "%s | Test Site",
      defaultTitle: "Default Title",
      defaultDescription: "Default Description",
    },
    brandAssets: { ogImage: "/images/og.png" },
  },
}));

vi.mock("@/config/single-site", () => ({
  SINGLE_SITE_CONFIG: mockSiteConfig,
}));

describe("Locale layout metadata", () => {
  beforeEach(() => {
    process.env.GOOGLE_SITE_VERIFICATION = "google-verification-code";
    process.env.BING_SITE_VERIFICATION = "bing-verification-code";
  });

  afterEach(() => {
    delete process.env.GOOGLE_SITE_VERIFICATION;
    delete process.env.BING_SITE_VERIFICATION;
    delete process.env.APP_ENV;
  });

  it("returns base metadata without alternates", async () => {
    process.env.APP_ENV = "production";
    const params = Promise.resolve({ locale: defaultLocale });
    const metadata = await generateLocaleMetadata({ params });

    expect(metadata.title).toEqual({
      default: "Test Site",
      template: "%s | Test Site",
    });
    expect(metadata.description).toBe(
      lookupMessage(
        getFlatMessages(defaultLocale),
        "home.metadata.description",
      ),
    );
    expect(metadata.alternates).toBeUndefined();
    expect(metadata.openGraph).toBeUndefined();

    expect(metadata.verification).toEqual({
      google: "google-verification-code",
      other: { "msvalidate.01": "bing-verification-code" },
    });

    const robots = metadata.robots as unknown as {
      googleBot?: { "max-video-preview"?: number };
    };
    expect(robots.googleBot?.["max-video-preview"]).toBe(-1);
  });

  // 单语言站点没有非默认语言，此用例自然跳过。
  const otherLocales = LOCALES_CONFIG.locales.filter(
    (locale) => locale !== LOCALES_CONFIG.defaultLocale,
  );
  it.skipIf(otherLocales.length === 0)(
    "localizes inherited non-default-locale metadata without publishing page URLs",
    async () => {
      for (const locale of otherLocales) {
        const messages = getFlatMessages(locale);
        const metadata = await generateLocaleMetadata({
          params: Promise.resolve({ locale }),
        });
        expect(metadata.title).toEqual({
          default: "Test Site",
          template: "%s | Test Site",
        });
        expect(metadata.description).toBe(
          messages.get("home.metadata.description"),
        );
        expect(metadata.alternates).toBeUndefined();
        expect(metadata.openGraph).toBeUndefined();
      }
    },
  );

  it("rejects an invalid locale through notFound", async () => {
    const notFoundError = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
    vi.mocked(notFound).mockImplementationOnce(() => {
      throw notFoundError;
    });

    await expect(
      generateLocaleMetadata({
        params: Promise.resolve({ locale: "invalid" }),
      }),
    ).rejects.toBe(notFoundError);
  });

  it("noindexes non-production layout metadata", async () => {
    process.env.APP_ENV = "preview";
    const params = Promise.resolve({ locale: defaultLocale });
    const metadata = await generateLocaleMetadata({ params });

    expect(metadata.robots).toMatchObject({
      index: false,
      follow: false,
      googleBot: {
        index: false,
        follow: false,
      },
    });
  });
});
