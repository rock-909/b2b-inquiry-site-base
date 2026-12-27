import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator, type Messages } from "next-intl";
import { buildShellPageSchema } from "@/components/content/legal-page-shell";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { loadCompleteMessages } from "@/lib/i18n/load-messages";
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

    it("falls back to the site default description on default locale when both description and seo.description are blank", () => {
      const metadata = generateMetadataForPath({
        locale: defaultLocale,
        pageType: "privacy",
        path: "/privacy",
        config: createStaticPageMetadataConfig({
          title: "Page title",
          description: "   ",
          seo: { description: "" },
        }),
      });
      const schema = buildShellPageSchema({
        metadata: {
          title: "Page title",
          description: "   ",
          slug: "privacy",
          publishedAt: "2026-08-06",
          seo: { description: "   " },
        },
        locale: defaultLocale,
        pageUrl: localeUrl(defaultLocale, "/privacy"),
      });

      expect(metadata.description).toBe("Default Description");
      expect(metadata.openGraph?.description).toBe("Default Description");
      expect(metadata.twitter?.description).toBe("Default Description");
      expect("description" in schema).toBe(false);
    });

    // seo.description 为空或纯空白时，应保留本页有意义的 metadata.description，覆盖 meta/OG/Twitter 与 WebPage JSON-LD。
    it.each([
      { label: "empty string", seoDescription: "" },
      { label: "whitespace-only", seoDescription: "   \t\n " },
    ])(
      "preserves meaningful metadata.description when seo.description is $label across default and non-default locales",
      ({ seoDescription }) => {
        const targetLocales = otherLocale
          ? [defaultLocale, otherLocale]
          : [defaultLocale];

        for (const locale of targetLocales) {
          const explicitDescription = `Explicit page description (${locale})`;
          const pageConfig = createStaticPageMetadataConfig({
            title: `Privacy (${locale})`,
            description: explicitDescription,
            seo: { description: seoDescription },
          });
          const metadata = generateMetadataForPath({
            locale,
            pageType: "privacy",
            path: "/privacy",
            config: pageConfig,
          });
          const schema = buildShellPageSchema({
            metadata: {
              title: `Privacy (${locale})`,
              description: explicitDescription,
              slug: "privacy",
              publishedAt: "2026-08-06",
              seo: { description: seoDescription },
            },
            locale,
            pageUrl: localeUrl(locale, "/privacy"),
          });

          expect(pageConfig.description).toBe(explicitDescription);
          expect(metadata.description).toBe(explicitDescription);
          expect(metadata.openGraph?.description).toBe(explicitDescription);
          expect(metadata.twitter?.description).toBe(explicitDescription);
          expect(schema.description).toBe(explicitDescription);
        }
      },
    );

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

    const registeredPageFor = (pageType: "contact" | "privacy") => {
      const page = PUBLIC_STATIC_PAGE_DEFINITIONS.find(
        (entry) => entry.pageType === pageType,
      );
      expect(page).toBeDefined();
      return page!;
    };

    // 非默认语言页面省略描述时，按该语言词典的 home.metadata.description 回退（为空则省略），不泄漏站点默认英文描述，也不写死派生文案或注册页路径与索引策略。
    it.skipIf(otherLocale === undefined).each([
      {
        pageType: "contact" as const,
        label: "description and seo.description omitted",
        description: undefined,
        seo: undefined,
      },
      {
        pageType: "privacy" as const,
        label: "description and seo.description omitted",
        description: undefined,
        seo: undefined,
      },
      {
        pageType: "privacy" as const,
        label: "description empty and seo.description whitespace-only",
        description: "",
        seo: { description: "   \t\n " },
      },
    ])(
      "follows the configured non-default locale home.metadata.description on $pageType page when $label",
      ({ pageType, description, seo }) => {
        process.env.APP_ENV = "production";
        const locale = otherLocale!;
        const page = registeredPageFor(pageType);
        const path = page.path;
        const slug = page.contentSlug ?? pageType;
        const localizedTitle = `${slug} (${locale})`;
        const expectIndexable = page.sitemap.include;
        const expectedCanonical = localeUrl(locale, path === "/" ? "" : path);
        const configuredHomeDescription = createTranslator({
          locale,
          messages: loadCompleteMessages(locale) as Messages,
          namespace: "home.metadata",
        })("description");

        const pageConfig = createStaticPageMetadataConfig({
          title: localizedTitle,
          ...(description !== undefined ? { description } : {}),
          ...(seo !== undefined ? { seo } : {}),
        });
        const metadata = generateMetadataForPath({
          locale,
          pageType,
          path,
          config: pageConfig,
        });
        const schema = buildShellPageSchema({
          metadata: {
            title: localizedTitle,
            slug,
            publishedAt: "2026-08-06",
            ...(description !== undefined ? { description } : {}),
            ...(seo !== undefined ? { seo } : {}),
          },
          locale,
          pageUrl: expectedCanonical,
        });

        expect(metadata.description).not.toBe("Default Description");
        if (configuredHomeDescription.trim().length > 0) {
          expect(metadata.description).toBe(configuredHomeDescription);
          expect(metadata.openGraph?.description).toBe(
            configuredHomeDescription,
          );
          expect(metadata.twitter?.description).toBe(configuredHomeDescription);
        } else {
          expect(metadata.description).toBeUndefined();
          expect("description" in metadata).toBe(false);
          expect(metadata.openGraph?.description).toBeUndefined();
          expect(
            metadata.openGraph ? "description" in metadata.openGraph : false,
          ).toBe(false);
          expect(metadata.twitter?.description).toBeUndefined();
          expect(
            metadata.twitter ? "description" in metadata.twitter : false,
          ).toBe(false);
        }
        expect(metadata.title).toBe(localizedTitle);
        expect(metadata.robots).toMatchObject({
          index: expectIndexable,
          follow: expectIndexable,
        });
        expect(metadata.alternates?.canonical).toBe(expectedCanonical);
        expect(metadata.alternates?.languages).toHaveProperty("x-default");
        expect(schema).toMatchObject({
          "@type": "WebPage",
          name: localizedTitle,
          url: expectedCanonical,
          inLanguage: locale,
        });
      },
    );

    it.skipIf(otherLocale === undefined)(
      "preserves explicit metadata.seo.description and metadata.description on non-default locales",
      () => {
        const locale = otherLocale!;
        const contactPage = registeredPageFor("contact");
        const privacyPage = registeredPageFor("privacy");

        const fromSeo = generateMetadataForPath({
          locale,
          pageType: "contact",
          path: contactPage.path,
          config: createStaticPageMetadataConfig({
            title: `Contact (${locale})`,
            description: "Explicit page description",
            seo: { description: "Explicit SEO description" },
          }),
        });
        expect(fromSeo.description).toBe("Explicit SEO description");
        expect(fromSeo.openGraph?.description).toBe("Explicit SEO description");
        expect(fromSeo.twitter?.description).toBe("Explicit SEO description");

        const fromMetadata = generateMetadataForPath({
          locale,
          pageType: "privacy",
          path: privacyPage.path,
          config: createStaticPageMetadataConfig({
            title: `Privacy (${locale})`,
            description: "Explicit page description",
          }),
        });
        expect(fromMetadata.description).toBe("Explicit page description");
        expect(fromMetadata.openGraph?.description).toBe(
          "Explicit page description",
        );
        expect(fromMetadata.twitter?.description).toBe(
          "Explicit page description",
        );
      },
    );

    // 使用独立 fixture（含自有语言、词典与页面注册表）验证自定义非默认语言（fr）的描述回退/省略，
    // 以及注册路径改为 /privacy-policy 并启用索引时，新路径可索引而旧路径 /privacy 保持 noindex。
    it("uses isolated locale, messages, and page registry for a custom non-default locale", async () => {
      const customLocale = "fr";
      const customDescription =
        "Site de référence B2B pour demandes commerciales.";
      let frHomeDescription = customDescription;
      const fixturePages = [
        {
          pageType: "home",
          path: "/",
          navigationKey: "navigation.home",
          sitemap: { include: true },
          contentSlug: null,
        },
        {
          pageType: "contact",
          path: "/contact",
          navigationKey: "navigation.contactSales",
          sitemap: { include: true },
          contentSlug: "contact",
        },
        {
          pageType: "privacy",
          path: "/privacy-policy",
          navigationKey: null,
          sitemap: { include: true },
          contentSlug: "privacy",
        },
        {
          pageType: "terms",
          path: "/terms",
          navigationKey: null,
          sitemap: { include: false },
          contentSlug: "terms",
        },
      ] as const;

      try {
        vi.resetModules();
        vi.doMock("@/config/pages.config", () => ({
          PUBLIC_STATIC_PAGE_DEFINITIONS: fixturePages,
        }));
        vi.doMock("@/config/paths/locales-config", () => ({
          LOCALES_CONFIG: {
            locales: ["en", "fr"] as const,
            defaultLocale: "en",
            displayNames: { en: "English", fr: "Français" },
          },
        }));
        vi.doMock("@/i18n/routing-config", () => ({
          routing: {
            locales: ["en", "fr"] as const,
            defaultLocale: "en",
            localePrefix: "as-needed",
          },
        }));
        vi.doMock("@/lib/i18n/load-messages", () => ({
          loadCompleteMessages: (locale: string) =>
            locale === customLocale
              ? { home: { metadata: { description: frHomeDescription } } }
              : { home: { metadata: { description: "English home desc" } } },
        }));

        const {
          createStaticPageMetadataConfig: createConfig,
          generateMetadataForPath: generateMeta,
        } = await import("../seo-metadata");

        process.env.APP_ENV = "production";

        // 已注册到 /privacy-policy 且开启 sitemap.include 的页面应返回新路径 canonical 与 index/follow。
        const localizedPrivacy = generateMeta({
          locale: customLocale as never,
          pageType: "privacy",
          path: "/privacy-policy",
          config: createConfig({
            title: "Confidentialité",
            description: "",
            seo: { description: "   \t\n " },
          }),
        });

        expect(localizedPrivacy.description).toBe(customDescription);
        expect(localizedPrivacy.description).not.toBe("Default Description");
        expect(localizedPrivacy.openGraph?.description).toBe(customDescription);
        expect(localizedPrivacy.twitter?.description).toBe(customDescription);
        expect(localizedPrivacy.title).toBe("Confidentialité");
        expect(localizedPrivacy.alternates?.canonical).toBe(
          "https://example.com/fr/privacy-policy",
        );
        expect(localizedPrivacy.robots).toMatchObject({
          index: true,
          follow: true,
        });

        // 旧路径 /privacy 不再匹配已注册的规范路径，即使 sitemap.include 为 true 仍应保持 noindex。
        const stalePrivacyPath = generateMeta({
          locale: customLocale as never,
          pageType: "privacy",
          path: "/privacy",
          config: createConfig({ title: "Confidentialité" }),
        });

        expect(stalePrivacyPath.alternates?.canonical).toBe(
          "https://example.com/fr/privacy",
        );
        expect(stalePrivacyPath.robots).toMatchObject({
          index: false,
          follow: false,
        });

        // 自定义语言的 home.metadata.description 为空或全空白时，应省略 description 而非回退英文默认描述。
        for (const blankValue of ["", "   \t\n "]) {
          frHomeDescription = blankValue;
          const omitted = generateMeta({
            locale: customLocale as never,
            pageType: "privacy",
            path: "/privacy-policy",
            config: createConfig({ title: "Confidentialité" }),
          });

          expect(omitted.description).toBeUndefined();
          expect("description" in omitted).toBe(false);
          expect(omitted.openGraph?.description).toBeUndefined();
          expect(
            omitted.openGraph ? "description" in omitted.openGraph : false,
          ).toBe(false);
          expect(omitted.twitter?.description).toBeUndefined();
          expect(
            omitted.twitter ? "description" in omitted.twitter : false,
          ).toBe(false);
          expect(omitted.title).toBe("Confidentialité");
          expect(omitted.alternates?.canonical).toBe(
            "https://example.com/fr/privacy-policy",
          );
          expect(omitted.robots).toMatchObject({
            index: true,
            follow: true,
          });
        }
      } finally {
        vi.doUnmock("@/config/pages.config");
        vi.doUnmock("@/config/paths/locales-config");
        vi.doUnmock("@/i18n/routing-config");
        vi.doUnmock("@/lib/i18n/load-messages");
        vi.resetModules();
      }
    });
  });
});
