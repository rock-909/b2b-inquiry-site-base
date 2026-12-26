const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

// 模板默认分享图 public/opengraph-image.png 的精确 SHA-256 指纹：按内容校验，不按文件名一刀切。
const DEFAULT_TEMPLATE_OG_IMAGE_HASHES = new Set([
  "811d2adaea4aa93735d02ff1d88feaf674e721838f98a42032f923bf64a06e0b",
]);

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// 默认 starter 站点描述会直接输出到 /llms.txt，严格模式下按精确归一化匹配拦截。
const DEFAULT_SITE_DESCRIPTIONS = new Set(
  [
    "Neutral B2B inquiry reference site that must be replaced before launch",
  ].map(normalizeTemplateCopy),
);

function isDefaultStarterSiteDescription(value) {
  return (
    typeof value === "string" &&
    DEFAULT_SITE_DESCRIPTIONS.has(normalizeTemplateCopy(value))
  );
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
  const { rootDir, file, locale, pageType, baseUrl } = context;
  const isContactPage =
    pageType === "contact" ||
    (!pageType && file === `src/content/pages/${locale}/contact.ts`);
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
const PAGES_CONFIG_PATH = "src/config/pages.config.ts";

// 通过独立 Module 编译读取最新配置，避开 Node ESM 模块缓存导致的同路径陈旧读取。
function requireFreshModule(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const compiled = new Module(filePath);
  compiled.filename = filePath;
  compiled.paths = Module._nodeModulePaths(path.dirname(filePath));
  compiled._compile(outputText, filePath);
  return compiled.exports;
}

// 从站点既有语言配置读取当前启用的语言集合，不新增派生配置项。
function loadEnabledLocales(rootDir, input) {
  if (Array.isArray(input?.locales)) return input.locales;
  const localesConfigPath = path.join(rootDir, LOCALES_CONFIG_PATH);
  if (fs.existsSync(localesConfigPath)) {
    const locales =
      requireFreshModule(localesConfigPath)?.LOCALES_CONFIG?.locales;
    if (Array.isArray(locales)) return locales;
  }
  return require("../../i18n-locales.config").locales;
}

// 从站点既有页面注册表读取实际发布的静态页面定义，默认回退至仓库 pages.config.ts。
function loadPublishedPageDefinitions(rootDir, input) {
  if (Array.isArray(input?.pages)) return input.pages;
  const pagesConfigPath = path.join(rootDir, PAGES_CONFIG_PATH);
  if (fs.existsSync(pagesConfigPath)) {
    const definitions =
      requireFreshModule(pagesConfigPath)?.PUBLIC_STATIC_PAGE_DEFINITIONS;
    if (Array.isArray(definitions)) return definitions;
  }
  return require("../../src/config/pages.config.ts")
    .PUBLIC_STATIC_PAGE_DEFINITIONS;
}

function normalizeContentSlug(contentSlug) {
  if (typeof contentSlug !== "string") return undefined;
  const cleaned = contentSlug
    .trim()
    .replace(/\\/gu, "/")
    .replace(/^\/+/u, "")
    .replace(/\.ts$/u, "");
  if (!cleaned || cleaned.split("/").includes("..")) return undefined;
  return cleaned;
}

// 仅列举 pages.config.ts 中已注册且存在于启用语言目录下的页面模块，避免未注册草稿误阻断上线。
function listPublishedPageModules(rootDir, enabledLocales, publishedPages) {
  const modules = [];
  const seen = new Set();
  for (const locale of new Set(enabledLocales)) {
    const localeDir = path.posix.join("src/content/pages", locale);
    const absLocaleDir = path.resolve(rootDir, localeDir);
    if (!fs.existsSync(absLocaleDir)) continue;
    for (const definition of publishedPages) {
      const slug = normalizeContentSlug(definition?.contentSlug);
      if (!slug) continue;
      const file = path.posix.join(localeDir, `${slug}.ts`);
      if (seen.has(file)) continue;
      const absFile = path.resolve(rootDir, file);
      const relative = path.relative(absLocaleDir, absFile);
      if (
        !relative ||
        relative.startsWith("..") ||
        path.isAbsolute(relative) ||
        !fs.existsSync(absFile) ||
        !fs.statSync(absFile).isFile()
      ) {
        continue;
      }
      seen.add(file);
      modules.push({
        file,
        locale,
        pageType: definition.pageType,
        contentSlug: slug,
      });
    }
  }
  return modules;
}

// 统一编排站点级分享图与启用语言已发布页面元数据/分享图检查，保持 production-config.js 精简。
function validatePublicLaunchAssets(
  target,
  { rootDir, enabledLocales, publishedPages, siteConfig, loadPublishedValues },
) {
  const baseUrl = siteConfig?.baseUrl;
  validateConfiguredShareImage(
    target,
    { rootDir, baseUrl },
    siteConfig?.brandAssets?.ogImage,
    "brandAssets.ogImage",
  );

  const pages = publishedPages ?? loadPublishedPageDefinitions(rootDir);
  for (const { file, locale, pageType } of listPublishedPageModules(
    rootDir,
    enabledLocales,
    pages,
  )) {
    let values;
    try {
      values = loadPublishedValues(rootDir, file);
    } catch {
      // 无法加载的文件已由 validateTemplatePlaceholderFiles 报告，这里不重复上报。
      continue;
    }
    validatePageMetadataLaunchReadiness(
      target,
      { rootDir, file, locale, pageType, baseUrl },
      values,
    );
  }
}

module.exports = {
  isDefaultStarterSiteDescription,
  listPublishedPageModules,
  loadEnabledLocales,
  loadPublishedPageDefinitions,
  validateConfiguredShareImage,
  validatePageMetadataLaunchReadiness,
  validatePublicLaunchAssets,
};
