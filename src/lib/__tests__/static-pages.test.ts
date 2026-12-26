import { describe, expect, it } from "vitest";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getStaticPage, STATIC_PAGES } from "@/lib/content/static-pages";

const ENABLED_NON_HOME_PAGES = PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
  (definition): definition is typeof definition & { contentSlug: string } =>
    definition.contentSlug !== null,
);

describe("static content source", () => {
  it("keeps authored internal links free of locale prefixes", () => {
    for (const [locale, pages] of Object.entries(STATIC_PAGES)) {
      for (const page of Object.values(pages)) {
        expect(page.content).not.toContain(`](/${locale}/`);
        expect(page.content).not.toContain(`](/${locale})`);
      }
    }
  });

  it("ensures every enabled non-home page across all configured locales has a non-empty metadata.title", () => {
    for (const locale of LOCALES_CONFIG.locales) {
      for (const definition of ENABLED_NON_HOME_PAGES) {
        const page = getStaticPage(definition.contentSlug, locale);
        expect(page.metadata.title.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it.each(["", "   ", "\t\n"])(
    "rejects empty or whitespace-only metadata.title (%j) with page and locale context",
    (invalidTitle) => {
      const targetLocale = LOCALES_CONFIG.locales.at(-1)!;
      const targetSlug = ENABLED_NON_HOME_PAGES[0]!.contentSlug;
      const targetPage = STATIC_PAGES[targetLocale][targetSlug]!;
      const originalTitle = targetPage.metadata.title;

      targetPage.metadata.title = invalidTitle;
      try {
        let thrown: unknown;
        try {
          getStaticPage(targetSlug, targetLocale);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain(targetSlug);
        expect((thrown as Error).message).toContain(targetLocale);
      } finally {
        targetPage.metadata.title = originalTitle;
      }
    },
  );

  it("allows valid non-empty metadata.title when optional metadata.seo is omitted", () => {
    const targetLocale = LOCALES_CONFIG.defaultLocale;
    const targetSlug = ENABLED_NON_HOME_PAGES[0]!.contentSlug;
    const targetPage = STATIC_PAGES[targetLocale][targetSlug]!;
    const originalSeo = targetPage.metadata.seo;

    delete targetPage.metadata.seo;
    try {
      const loaded = getStaticPage(targetSlug, targetLocale);
      expect(loaded.metadata.title.trim().length).toBeGreaterThan(0);
      expect(loaded.metadata.seo).toBeUndefined();
    } finally {
      if (originalSeo !== undefined) {
        targetPage.metadata.seo = originalSeo;
      }
    }
  });
});
