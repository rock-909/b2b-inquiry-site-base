import contactPage from "@/content/pages/en/contact";
import privacyPage from "@/content/pages/en/privacy";
import termsPage from "@/content/pages/en/terms";
import contactPageEs from "@/content/pages/es/contact";
import privacyPageEs from "@/content/pages/es/privacy";
import termsPageEs from "@/content/pages/es/terms";
import type { Locale, Page } from "@/types/content.types";

// 显式静态注册表允许保留未启用语言的原始页面模块，同时仍要求所有已启用 Locale 均有注册。
export type LocaleStaticPageRegistry<ActiveLocale extends string = Locale> =
  Record<ActiveLocale, Record<string, Page>> &
    Record<string, Record<string, Page>>;

const REGISTERED_STATIC_PAGES = {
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
} satisfies LocaleStaticPageRegistry;

const STATIC_PAGES: Record<Locale, Record<string, Page>> =
  REGISTERED_STATIC_PAGES;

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
  const page = getOptionalStaticPage(slug, locale);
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
  if (!Object.hasOwn(STATIC_PAGES, locale)) {
    return undefined;
  }
  return STATIC_PAGES[locale]?.[slug];
}

export { STATIC_PAGES };
