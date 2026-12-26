import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildShellPageSchema } from "@/components/content/legal-page-shell";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import {
  buildCanonicalForPath,
  createStaticPageMetadataConfig,
  generateMetadataForPath,
  resolveStaticPageSeoTitle,
} from "../seo-metadata";

vi.mock("@/config/single-site", () => ({
  SINGLE_SITE_CONFIG: {
    baseUrl: "https://example.com",
    name: "Test Site",
    seo: {
      titleTemplate: "%s | Test Site",
      defaultTitle: "Default Title",
      defaultDescription: "Default Description",
    },
    company: {
      name: "Test Company",
      established: 2021,
    },
    contact: {
      email: "",
    },
    social: {
      twitter: "",
      linkedin: "",
    },
    brandAssets: {
      ogImage: "/images/facts-og.png",
    },
  },
}));

const { defaultLocale, locales } = LOCALES_CONFIG;
const localeUrl = (locale: string, path: string) =>
  `https://example.com${locale === defaultLocale ? "" : `/${locale}`}${path}`;
const otherLocale = locales.find((locale) => locale !== defaultLocale);
const expectedOpenGraphLocale = (locale: string) => {
  const { language, region } = new Intl.Locale(locale).maximize();
  return region ? `${language}_${region}` : language;
};

describe("SEO Metadata", () => {
  beforeEach(() => {
    process.env.GOOGLE_SITE_VERIFICATION = "google-verification-code";
    process.env.BING_SITE_VERIFICATION = "bing-verification-code";
  });

  afterEach(() => {
    delete process.env.GOOGLE_SITE_VERIFICATION;
    delete process.env.BING_SITE_VERIFICATION;
    delete process.env.APP_ENV;
  });

  describe("buildCanonicalForPath", () => {
    it("builds canonical URLs from the route path without locale prefixes", () => {
      expect(buildCanonicalForPath("/privacy")).toBe(
        "https://example.com/privacy",
      );
      expect(buildCanonicalForPath("/")).toBe("https://example.com/");
    });

    it("joins paths safely when SITE_CONFIG.baseUrl has a trailing slash", async () => {
      vi.resetModules();
      vi.doMock("@/config/single-site", () => ({
        SINGLE_SITE_CONFIG: {
          baseUrl: "https://example.com/",
          name: "Test Site",
          seo: {
            titleTemplate: "%s | Test Site",
            defaultTitle: "Default Title",
            defaultDescription: "Default Description",
          },
          brandAssets: { ogImage: "/images/facts-og.png" },
        },
      }));

      const { buildCanonicalForPath: buildCanonical } =
        await import("../seo-metadata");

      expect(buildCanonical("/products/sample-offering")).toBe(
        "https://example.com/products/sample-offering",
      );
      expect(buildCanonical("/")).toBe("https://example.com/");
    });
  });

  describe("generateMetadataForPath", () => {
    it("uses SITE_CONFIG fallbacks when page config is absent", () => {
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "home",
        path: "/",
      });

      expect(metadata.title).toBe("Default Title");
      expect(metadata.description).toBe("Default Description");
      expect(metadata.openGraph?.siteName).toBe("Test Site");
      expect(metadata.openGraph?.locale).toBe(
        expectedOpenGraphLocale(defaultLocale),
      );
      expect(metadata.verification).toEqual({
        google: "google-verification-code",
        other: { "msvalidate.01": "bing-verification-code" },
      });
    });

    it("emits no Bing verification tag when BING_SITE_VERIFICATION is unset", () => {
      delete process.env.BING_SITE_VERIFICATION;
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "home",
        path: "/",
      });

      expect(metadata.verification).toEqual({
        google: "google-verification-code",
      });
    });

    it("renders canonical, hreflang and openGraph.url from the actual route path", () => {
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "privacy",
        path: "/privacy",
        config: {
          title: "Custom About",
          description: "Custom About Description",
        },
      });

      expect(metadata.alternates?.canonical).toBe(
        "https://example.com/privacy",
      );
      expect(metadata.alternates?.languages).toEqual({
        ...Object.fromEntries(
          locales.map((locale) => [locale, localeUrl(locale, "/privacy")]),
        ),
        "x-default": "https://example.com/privacy",
      });
      expect(metadata.openGraph?.url).toBe("https://example.com/privacy");
    });

    // 单语言站点没有非默认语言，此用例自然跳过。
    it.skipIf(otherLocale === undefined)(
      "builds locale-specific canonical and alternate URLs",
      () => {
        const locale = otherLocale!;
        const metadata = generateMetadataForPath({
          locale,
          pageType: "privacy",
          path: "/privacy",
        });

        expect(metadata.alternates?.canonical).toBe(
          `https://example.com/${locale}/privacy`,
        );
        expect(metadata.openGraph?.url).toBe(
          `https://example.com/${locale}/privacy`,
        );
        expect(metadata.openGraph?.locale).toContain(`${locale}_`);
      },
    );

    it("noindexes active public pages outside production", () => {
      process.env.APP_ENV = "preview";

      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "contact",
        path: "/contact",
      });

      expect(metadata.robots).toMatchObject({
        index: false,
        follow: false,
        googleBot: {
          index: false,
          follow: false,
        },
      });
    });

    it("keeps active public pages indexable in production", () => {
      process.env.APP_ENV = "production";

      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "contact",
        path: "/contact",
      });

      expect(metadata.robots).toMatchObject({
        index: true,
        follow: true,
      });
    });

    it("follows the page registry sitemap flag for production robots, with localized canonical URLs", () => {
      process.env.APP_ENV = "production";
      for (const page of PUBLIC_STATIC_PAGE_DEFINITIONS) {
        for (const locale of locales) {
          const metadata = generateMetadataForPath({
            locale,
            pageType: page.pageType,
            path: page.path,
          });
          expect(metadata.robots).toMatchObject({
            index: page.sitemap.include,
            follow: page.sitemap.include,
          });
          // 非默认语言的首页 canonical 不带结尾斜杠（/es）。
          const canonicalPath =
            page.path === "/" && locale !== defaultLocale ? "" : page.path;
          expect(metadata.alternates?.canonical).toBe(
            localeUrl(locale, canonicalPath),
          );
          expect(metadata.alternates?.languages).toHaveProperty("x-default");
        }
      }
    });

    it("noindexes a core page type on a non-canonical path", () => {
      process.env.APP_ENV = "production";
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "contact",
        path: "/products",
      });

      expect(metadata.robots).toMatchObject({
        index: false,
        follow: false,
      });
    });

    it("renders default OG and Twitter images from page defaults", () => {
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "privacy",
        path: "/privacy",
        config: {
          title: "About Reference Industries",
          description: "About page description",
        },
      });

      expect(metadata.openGraph?.images).toEqual([
        { url: "/images/facts-og.png" },
      ]);
      expect(metadata.twitter?.images).toEqual(["/images/facts-og.png"]);
    });
  });

  describe("createStaticPageMetadataConfig", () => {
    it("builds title and description from static page SEO overrides by default", () => {
      expect(
        createStaticPageMetadataConfig({
          title: "Page title",
          description: "Page description",
          seo: {
            title: "SEO title",
            description: "SEO description",
            ogImage: "/seo.jpg",
          },
        }),
      ).toEqual({
        title: "SEO title",
        description: "SEO description",
      });
    });

    it("includes image only when a route opts in", () => {
      expect(
        createStaticPageMetadataConfig(
          {
            title: "Page title",
            description: "Page description",
            seo: {
              title: "SEO title",
              description: "SEO description",
              ogImage: "/seo.jpg",
            },
          },
          { includeImage: true },
        ),
      ).toEqual({
        title: "SEO title",
        description: "SEO description",
        image: "/seo.jpg",
      });
    });

    it("falls back to the site default description when seo.description is empty", () => {
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "privacy",
        path: "/privacy",
        config: createStaticPageMetadataConfig({
          title: "Page title",
          description: "Page description",
          seo: { description: "" },
        }),
      });

      expect(metadata.description).toBe("Default Description");
    });

    it.each([
      { label: "seo omitted", seo: undefined },
      { label: "seo.title omitted", seo: {} },
      { label: "seo.title empty string", seo: { title: "" } },
      { label: "seo.title whitespace-only", seo: { title: "   \t\n " } },
    ])(
      "prefers localized metadata.title over site default title when $label",
      ({ seo }) => {
        const locale = otherLocale ?? defaultLocale;
        const localizedTitle = `Contact (${locale})`;
        const pageConfig = createStaticPageMetadataConfig({
          title: localizedTitle,
          description: "Localized description",
          ...(seo ? { seo } : {}),
        });
        const metadata = generateMetadataForPath({
          locale,
          pageType: "contact",
          path: "/contact",
          config: pageConfig,
        });
        const schema = buildShellPageSchema({
          metadata: {
            title: localizedTitle,
            slug: "contact",
            publishedAt: "2026-08-06",
            ...(seo ? { seo } : {}),
          },
          locale,
          pageUrl: localeUrl(locale, "/contact"),
        });

        expect(
          resolveStaticPageSeoTitle({
            title: localizedTitle,
            ...(seo ? { seo } : {}),
          }),
        ).toBe(localizedTitle);
        expect(pageConfig.title).toBe(localizedTitle);
        expect(metadata.title).toBe(localizedTitle);
        expect(metadata.title).not.toBe("Default Title");
        expect(metadata.title).not.toContain("Test Site");
        expect(metadata.openGraph?.title).toBe(localizedTitle);
        expect(metadata.twitter?.title).toBe(localizedTitle);
        expect(schema.name).toBe(localizedTitle);
      },
    );

    it("preserves an explicit non-empty seo.title for both metadata and page schema", () => {
      const locale = otherLocale ?? defaultLocale;
      const localizedTitle = `Contact (${locale})`;
      const explicitSeoTitle = `Contact — Technical Inquiry (${locale})`;
      const pageConfig = createStaticPageMetadataConfig({
        title: localizedTitle,
        seo: { title: explicitSeoTitle },
      });
      const metadata = generateMetadataForPath({
        locale,
        pageType: "contact",
        path: "/contact",
        config: pageConfig,
      });
      const schema = buildShellPageSchema({
        metadata: {
          title: localizedTitle,
          slug: "contact",
          publishedAt: "2026-08-06",
          seo: { title: explicitSeoTitle },
        },
        locale,
        pageUrl: localeUrl(locale, "/contact"),
      });

      expect(pageConfig.title).toBe(explicitSeoTitle);
      expect(metadata.title).toBe(explicitSeoTitle);
      expect(schema.name).toBe(explicitSeoTitle);
    });
  });
});
