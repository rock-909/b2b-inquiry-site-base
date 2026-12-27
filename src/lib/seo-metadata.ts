import type { Metadata } from "next";
import { createTranslator, type Messages } from "next-intl";
import type { Locale, PageType } from "@/config/paths";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { shouldIndexPublicPage } from "@/config/single-site-seo";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { routing } from "@/i18n/routing-config";
import { getLocalePath } from "@/config/paths/utils";
import { getRuntimeAppEnv, getRuntimeEnvString } from "@/lib/env";
import { loadCompleteMessages } from "@/lib/i18n/load-messages";

export type { Locale } from "@/config/paths";

interface SEOConfig {
  title?: string;
  description?: string;
  image?: string;
  type?: "website" | "article";
}

interface StaticPageMetadata {
  readonly title: string;
  readonly description?: string;
  readonly seo?: {
    readonly title?: string;
    readonly description?: string;
    readonly ogImage?: string;
  };
}

interface StaticPageMetadataConfigOptions {
  readonly includeImage?: boolean;
}

const DEFAULT_OG_IMAGE = SINGLE_SITE_CONFIG.brandAssets.ogImage;

function normalizePath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "" || trimmed === "/") {
    return "";
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function buildCanonicalForPath(
  path: string,
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): string {
  const normalizedPath = normalizePath(path);
  return new URL(
    getLocalePath(locale, normalizedPath),
    SINGLE_SITE_CONFIG.baseUrl,
  ).toString();
}

export { buildCanonicalForPath };

export function buildLanguagesForPath(path: string): Record<string, string> {
  const normalizedPath = normalizePath(path);

  const entries: Array<[string, string]> = routing.locales.map((locale) => [
    locale,
    new URL(
      getLocalePath(locale, normalizedPath),
      SINGLE_SITE_CONFIG.baseUrl,
    ).toString(),
  ]);
  entries.push([
    "x-default",
    new URL(
      getLocalePath(routing.defaultLocale, normalizedPath),
      SINGLE_SITE_CONFIG.baseUrl,
    ).toString(),
  ]);

  return Object.fromEntries(entries);
}

const STATIC_PAGE_SEO_DEFAULTS = {
  type: "website",
  image: DEFAULT_OG_IMAGE,
} as const satisfies SEOConfig;

interface GenerateMetadataForPathParams {
  locale: Locale;
  pageType: PageType;
  path: string;
  config?: Partial<SEOConfig>;
}

export const NOINDEX_ROBOTS = {
  index: false,
  follow: false,
  googleBot: {
    index: false,
    follow: false,
  },
} as const satisfies Metadata["robots"];

export const INDEXABLE_ROBOTS = {
  index: true,
  follow: true,
  googleBot: {
    index: true,
    follow: true,
    "max-video-preview": -1,
    "max-image-preview": "large",
    "max-snippet": -1,
  },
} as const satisfies Metadata["robots"];

export function buildVerification(): Metadata["verification"] {
  const bing = getRuntimeEnvString("BING_SITE_VERIFICATION");
  return {
    google: getRuntimeEnvString("GOOGLE_SITE_VERIFICATION"),
    ...(bing ? { other: { "msvalidate.01": bing } } : {}),
  };
}

function shouldIndexRuntimeEnvironment(): boolean {
  return getRuntimeAppEnv() === "production";
}

function resolveMetadataTitle(config: SEOConfig): string {
  if (config.title !== undefined && config.title.trim().length > 0) {
    return config.title;
  }

  return SINGLE_SITE_CONFIG.seo.defaultTitle;
}

// 非默认语言缺省时优先回退到该语言自身的 home.metadata.description；仍为空则省略 description，避免泄漏默认语言文案。
function resolveMetadataDescription(
  locale: Locale,
  config: SEOConfig,
): string | undefined {
  if (
    config.description !== undefined &&
    config.description.trim().length > 0
  ) {
    return config.description;
  }

  if (locale === LOCALES_CONFIG.defaultLocale) {
    return SINGLE_SITE_CONFIG.seo.defaultDescription;
  }

  const localizedDescription = createTranslator({
    locale,
    messages: loadCompleteMessages(locale) as Messages,
    namespace: "home.metadata",
  })("description");
  if (localizedDescription.trim().length > 0) {
    return localizedDescription;
  }

  return undefined;
}

// Open Graph 要求 language_TERRITORY 形式（en_US），由语言代码推出最可能的地区。
function toOpenGraphLocale(locale: string): string {
  const { language, region } = new Intl.Locale(locale).maximize();
  return region ? `${language}_${region}` : language;
}

export function generateMetadataForPath(
  params: GenerateMetadataForPathParams,
): Metadata {
  const { locale, pageType, path, config } = params;
  const seoConfig = { ...STATIC_PAGE_SEO_DEFAULTS, ...config };
  const canonical = buildCanonicalForPath(path, locale);
  const languages = buildLanguagesForPath(path);
  const title = resolveMetadataTitle(seoConfig);
  const description = resolveMetadataDescription(locale, seoConfig);
  const descriptionField = description !== undefined ? { description } : {};
  const siteName = SINGLE_SITE_CONFIG.name;
  const openGraphType = seoConfig.type || "website";

  const metadata: Metadata = {
    title,
    ...descriptionField,
    openGraph: {
      title,
      ...descriptionField,
      siteName,
      locale: toOpenGraphLocale(locale),
      type: openGraphType,
      url: canonical,
      images: seoConfig.image ? [{ url: seoConfig.image }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title,
      ...descriptionField,
      images: seoConfig.image ? [seoConfig.image] : undefined,
    },
    alternates: {
      canonical,
      languages,
    },
    robots: INDEXABLE_ROBOTS,
    verification: buildVerification(),
  };

  if (
    !shouldIndexRuntimeEnvironment() ||
    !shouldIndexPublicPage(pageType, path)
  ) {
    metadata.robots = NOINDEX_ROBOTS;
  }

  return metadata;
}

// seo.title 为可选项；未填写或纯空白时回退到本页已校验的本地化 metadata.title，避免回落到站点默认标题。
export function resolveStaticPageSeoTitle(
  metadata: Pick<StaticPageMetadata, "title" | "seo">,
): string {
  const seoTitle = metadata.seo?.title;
  if (seoTitle !== undefined && seoTitle.trim().length > 0) {
    return seoTitle;
  }

  return metadata.title;
}

// seo.description 为可选项；未填写或纯空白时回退到本页非空白的 metadata.description，均为空时交由后续按语言回退。
export function resolveStaticPageSeoDescription(
  metadata: Pick<StaticPageMetadata, "description" | "seo">,
): string | undefined {
  const seoDescription = metadata.seo?.description;
  if (seoDescription !== undefined && seoDescription.trim().length > 0) {
    return seoDescription;
  }

  const pageDescription = metadata.description;
  if (pageDescription !== undefined && pageDescription.trim().length > 0) {
    return pageDescription;
  }

  return undefined;
}

export function createStaticPageMetadataConfig(
  metadata: StaticPageMetadata,
  options: StaticPageMetadataConfigOptions = {},
): Partial<SEOConfig> {
  const description = resolveStaticPageSeoDescription(metadata);

  return {
    title: resolveStaticPageSeoTitle(metadata),
    ...(description !== undefined ? { description } : {}),
    ...(options.includeImage && metadata.seo?.ogImage
      ? { image: metadata.seo.ogImage }
      : {}),
  };
}
