const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// 模板默认分享图 public/opengraph-image.png 的精确 SHA-256 指纹：按内容校验，不按文件名一刀切。
const DEFAULT_TEMPLATE_OG_IMAGE_HASHES = new Set([
  "811d2adaea4aa93735d02ff1d88feaf674e721838f98a42032f923bf64a06e0b",
]);

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// 仅针对当前模板内置英/西语言且实际对外发布的联系页默认描述做完整归一化精确匹配。
function normalizeTemplateCopy(value) {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

const DEFAULT_CONTACT_METADATA_RULES = [
  [
    "description",
    "contact page description",
    [
      "Reference contact content for a B2B inquiry site.",
      "Contenido de referencia para contactar con una empresa B2B.",
    ],
  ],
  [
    "seo.description",
    "contact SEO description",
    [
      "Reference contact page showing the minimum information a future business should replace.",
      "Página de contacto de referencia con la información mínima que debe sustituir una empresa real.",
    ],
  ],
].map(([field, label, values]) => [
  field,
  new Set(values.map(normalizeTemplateCopy)),
  label,
]);

// 按 layout metadataBase 语义解析相对路径（含无前导 / 的页面相对文件名）与同源绝对 URL；外源 URL 直接跳过，不访问网络。
function resolveLocalShareImagePathname(assetPath, baseUrl) {
  const trimmed = typeof assetPath === "string" ? assetPath.trim() : "";
  if (!trimmed) return undefined;

  let rawPathname;
  try {
    const base = new URL(baseUrl || "http://localhost:3000");
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return undefined;
    rawPathname = resolved.pathname;
  } catch {
    return undefined;
  }

  try {
    return decodeURIComponent(rawPathname);
  } catch {
    return undefined;
  }
}

// 仅校验指向站点 public/ 下的本地分享图精确 SHA-256 指纹；外源 URL 或越界路径跳过。
function validateConfiguredShareImage(target, context, assetPath, label) {
  const pathname = resolveLocalShareImagePathname(assetPath, context.baseUrl);
  if (!pathname) return;
  const publicRoot = path.resolve(context.rootDir, "public");
  const filePath = path.resolve(publicRoot, pathname.replace(/^\/+/u, ""));
  const relative = path.relative(publicRoot, filePath);
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !fs.existsSync(filePath) ||
    !fs.statSync(filePath).isFile()
  ) {
    return;
  }
  const digest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
  if (DEFAULT_TEMPLATE_OG_IMAGE_HASHES.has(digest)) {
    target.push(
      `${label} (public/${relative.replace(/\\/gu, "/")}) is not public-launch ready (replace the default template share image before client launch).`,
    );
  }
}

// 提取页面模块导出的 metadata 对象（兼容 export default 与命名导出）。
function collectPageMetadataEntries(values) {
  if (!isRecord(values)) return [];
  if (isRecord(values.metadata)) {
    return [{ prefix: "metadata", metadata: values.metadata }];
  }
  return Object.entries(values)
    .filter(([, child]) => isRecord(child) && isRecord(child.metadata))
    .map(([key, child]) => ({
      prefix: `${key}.metadata`,
      metadata: child.metadata,
    }));
}

// 仅校验对外发布的联系页默认描述与已配置的本地分享图；不校验未渲染的 author 字段。
function validatePageMetadataLaunchReadiness(target, context, values) {
  const { rootDir, file, locale, baseUrl } = context;
  const isContactPage = file === `src/content/pages/${locale}/contact.ts`;
  for (const { prefix, metadata } of collectPageMetadataEntries(values)) {
    const seo = isRecord(metadata.seo) ? metadata.seo : undefined;
    if (isContactPage) {
      for (const [field, defaults, label] of DEFAULT_CONTACT_METADATA_RULES) {
        const value =
          field === "description" ? metadata.description : seo?.description;
        if (
          typeof value === "string" &&
          defaults.has(normalizeTemplateCopy(value))
        ) {
          target.push(
            `${file} (locale: ${locale}) ${prefix}.${field} is not public-launch ready (replace default template ${label} before client launch).`,
          );
        }
      }
    }
    if (typeof seo?.ogImage === "string" && seo.ogImage.trim()) {
      validateConfiguredShareImage(
        target,
        { rootDir, baseUrl },
        seo.ogImage,
        `${file} (locale: ${locale}) ${prefix}.seo.ogImage`,
      );
    }
  }
}

const LOCALES_CONFIG_PATH = "src/config/paths/locales-config.ts";

// 从站点既有语言配置读取当前启用的语言集合，不新增派生配置项。
function loadEnabledLocales(rootDir, input) {
  if (Array.isArray(input?.locales)) return input.locales;
  const localesConfigPath = path.join(rootDir, LOCALES_CONFIG_PATH);
  if (fs.existsSync(localesConfigPath)) {
    // eslint-disable-next-line security/detect-non-literal-require -- 路径固定指向站点根目录下的语言配置文件
    const locales = require(localesConfigPath)?.LOCALES_CONFIG?.locales;
    if (Array.isArray(locales)) return locales;
  }
  return require("../../i18n-locales.config").locales;
}

// 统一编排站点级分享图与启用语言页面元数据/分享图检查，保持 production-config.js 精简。
function validatePublicLaunchAssets(
  target,
  { rootDir, enabledLocales, siteConfig, loadPublishedValues },
) {
  const baseUrl = siteConfig?.baseUrl;
  validateConfiguredShareImage(
    target,
    { rootDir, baseUrl },
    siteConfig?.brandAssets?.ogImage,
    "brandAssets.ogImage",
  );

  for (const locale of new Set(enabledLocales)) {
    const localeDir = path.posix.join("src/content/pages", locale);
    const absDir = path.join(rootDir, localeDir);
    if (!fs.existsSync(absDir)) continue;
    for (const entry of fs.readdirSync(absDir, { recursive: true })) {
      if (!/\.ts$/u.test(entry)) continue;
      const file = path.posix.join(localeDir, entry.replace(/\\/gu, "/"));
      let values;
      try {
        values = loadPublishedValues(rootDir, file);
      } catch {
        // 无法加载的文件已由 validateTemplatePlaceholderFiles 报告，这里不重复上报。
        continue;
      }
      validatePageMetadataLaunchReadiness(
        target,
        { rootDir, file, locale, baseUrl },
        values,
      );
    }
  }
}

module.exports = {
  loadEnabledLocales,
  validateConfiguredShareImage,
  validatePageMetadataLaunchReadiness,
  validatePublicLaunchAssets,
};
