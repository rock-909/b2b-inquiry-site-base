import contactPage from "@/content/pages/en/contact";
import privacyPage from "@/content/pages/en/privacy";
import termsPage from "@/content/pages/en/terms";
import contactPageEs from "@/content/pages/es/contact";
import privacyPageEs from "@/content/pages/es/privacy";
import termsPageEs from "@/content/pages/es/terms";
import type { Locale, Page } from "@/types/content.types";

const STATIC_PAGES: Record<Locale, Record<string, Page>> = {
  en: {
    contact: contactPage,
    privacy: privacyPage,
    terms: termsPage,
  },
  es: {
    contact: contactPageEs,
    privacy: privacyPageEs,
    terms: termsPageEs,
  },
};

function assertValidStaticPageTitle(
  page: Page,
  slug: string,
  locale: Locale,
): void {
  // 启用的非首页静态内容页渲染 h1 时直接读取 metadata.title，禁止空串或纯空白通过构建。
  if (
    typeof page.metadata?.title !== "string" ||
    page.metadata.title.trim().length === 0
  ) {
    throw new Error(
      `Invalid static page metadata.title for page "${slug}" (locale "${locale}"): title must be a non-empty string`,
    );
  }
}

export function getStaticPage(slug: string, locale: Locale): Page {
  const page = STATIC_PAGES[locale]?.[slug];
  if (page === undefined) {
    throw new Error(`Content not found: ${slug}`);
  }
  assertValidStaticPageTitle(page, slug, locale);
  return page;
}

export function getOptionalStaticPage(
  slug: string,
  locale: Locale,
): Page | undefined {
  return STATIC_PAGES[locale]?.[slug];
}

export { STATIC_PAGES };
