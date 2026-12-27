import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { isLocale } from "@/i18n/locale-utils";
import { getRuntimeAppEnv } from "@/lib/env";
import {
  buildVerification,
  INDEXABLE_ROBOTS,
  NOINDEX_ROBOTS,
} from "@/lib/seo-metadata";

/**
 * Locale layout metadata (base only).
 *
 * Next.js metadata is shallow-merged: page routes that don't explicitly return
 * `alternates` or `openGraph` may inherit those fields from layouts.
 *
 * This function intentionally avoids returning `alternates` / `openGraph` to
 * prevent polluting all child pages. Per-page metadata should be generated via
 * path-aware helpers (see `generateMetadataForPath`).
 */
export async function generateLocaleMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  // 元数据生成先于布局渲染执行。布局里那句 `if (!isLocale(locale)) notFound()`
  // 因此来不及拦住非法 locale：若非法首段落到 `[locale]` 上，某个页面的
  // generateMetadata 拿它去查路径表，直接 `throw new Error("Unknown locale")`，
  // 返回 500。
  // 同一句校验放在最早的入口这里，非法 locale 走正常的 404 兜底，而不是异常。
  // 见 docs/项目.md 的路由行为契约
  const { locale } = await params;
  if (!isLocale(locale)) {
    notFound();
  }

  const t = await getTranslations({ locale, namespace: "home.metadata" });
  const rawDescription = t("description");
  // 空白描述不写入父布局，避免省略 description 的子页经 Next.js 分段合并继承空白 meta 标签。
  const descriptionField =
    rawDescription.trim().length > 0 ? { description: rawDescription } : {};
  const metadataBaseUrl = SINGLE_SITE_CONFIG.baseUrl || "http://localhost:3000";

  return {
    metadataBase: new URL(metadataBaseUrl),
    title: {
      default: SINGLE_SITE_CONFIG.name,
      template: SINGLE_SITE_CONFIG.seo.titleTemplate,
    },
    ...descriptionField,
    robots:
      getRuntimeAppEnv() === "production" ? INDEXABLE_ROBOTS : NOINDEX_ROBOTS,
    verification: buildVerification(),
  };
}
