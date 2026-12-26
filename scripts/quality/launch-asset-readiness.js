const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

// 模板默认分享图 public/opengraph-image.png 的精确 SHA-256 指纹：按内容校验，不按文件名一刀切。
const DEFAULT_TEMPLATE_OG_IMAGE_HASHES = new Set([
  "811d2adaea4aa93735d02ff1d88feaf674e721838f98a42032f923bf64a06e0b",
]);

// App Router 文件约定图标 src/app/icon.svg 的模板默认字节 SHA-256 指纹。
// App Router 会直接对外提供 /icon.svg，不受 brandAssets.favicon 配置影响。
const APP_ICON_PATH = "src/app/icon.svg";
const DEFAULT_TEMPLATE_APP_ICON_HASHES = new Set([
  "541ed93a70b7e598468c52d380eb4cc235a36cfc9d2ed4c6b3e579fd915772e3",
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

// 仅在 src/app/icon.svg 作为文件存在且内容匹配模板默认字节时拦截；缺失或已替换为自定义图标时放行。
function validateAppIcon(target, rootDir) {
  const filePath = path.resolve(rootDir, APP_ICON_PATH);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return;
  }
  const digest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
  if (DEFAULT_TEMPLATE_APP_ICON_HASHES.has(digest)) {
    target.push(
      `${APP_ICON_PATH} is not public-launch ready (replace the default template app icon before client launch).`,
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

function isContactPageContext(context) {
  const { file, locale, pageType, pageTypes } = context;
  return (
    pageTypes?.has("contact") ||
    pageType === "contact" ||
    (!pageType &&
      !pageTypes?.size &&
      file === `src/content/pages/${locale}/contact.ts`)
  );
}

// 仅校验对外发布的联系页默认描述与已配置的本地分享图；不校验未渲染的 author 字段。
function validatePageMetadataLaunchReadiness(target, context, values) {
  const { rootDir, file, locale, baseUrl } = context;
  const isContactPage = isContactPageContext(context);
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
const STATIC_PAGES_REGISTRY_PATH = "src/lib/content/static-pages.ts";
const RESOLVABLE_MODULE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".cjs",
  ".mjs",
  ".json",
];

function resolveSpecifierBase(rootDir, fromFile, specifier) {
  if (specifier.startsWith("@/")) {
    return path.resolve(rootDir, "src", specifier.slice("@/".length));
  }
  if (specifier.startsWith("@messages/")) {
    return path.resolve(
      rootDir,
      "messages",
      specifier.slice("@messages/".length),
    );
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return path.resolve(path.dirname(fromFile), specifier);
  }
  return undefined;
}

function resolveLocalModuleFile(rootDir, basePath) {
  const candidates = [
    basePath,
    ...RESOLVABLE_MODULE_EXTENSIONS.map((ext) => `${basePath}${ext}`),
    ...RESOLVABLE_MODULE_EXTENSIONS.map((ext) =>
      path.join(basePath, `index${ext}`),
    ),
  ];
  for (const candidate of candidates) {
    const relative = path.relative(rootDir, candidate);
    if (
      !relative ||
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      !fs.existsSync(candidate) ||
      !fs.statSync(candidate).isFile()
    ) {
      continue;
    }
    return candidate;
  }
  return undefined;
}

function recordExportSources(objectSources, exportsObj, relPath) {
  if (!isRecord(exportsObj)) return;
  if (!objectSources.has(exportsObj)) {
    objectSources.set(exportsObj, relPath);
  }
  for (const value of Object.values(exportsObj)) {
    if (isRecord(value) && !objectSources.has(value)) {
      objectSources.set(value, relPath);
    }
  }
}

function createLocalRequire(fromFile, state) {
  const fallbackRequire = Module.createRequire(fromFile);
  return function localRequire(specifier) {
    const basePath = resolveSpecifierBase(state.rootDir, fromFile, specifier);
    if (!basePath) return fallbackRequire(specifier);
    const resolved = resolveLocalModuleFile(state.rootDir, basePath);
    if (!resolved) {
      throw new Error(
        `Cannot resolve module "${specifier}" from "${path.relative(state.rootDir, fromFile)}"`,
      );
    }
    if (resolved.endsWith(".ts") || resolved.endsWith(".tsx")) {
      return loadFreshTypeScriptModule(resolved, state);
    }
    if (resolved.endsWith(".json")) {
      return JSON.parse(fs.readFileSync(resolved, "utf8"));
    }
    return fallbackRequire(resolved);
  };
}

// 通过独立 Module 编译读取最新 TS 模块并解析站点内 @/ 与相对导入，记录对象来源路径。
function loadFreshTypeScriptModule(filePath, state) {
  if (state.cache.has(filePath)) return state.cache.get(filePath);
  const source = fs.readFileSync(filePath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const compiled = new Module(filePath);
  compiled.filename = filePath;
  compiled.paths = Module._nodeModulePaths(path.dirname(filePath));
  compiled.require = createLocalRequire(filePath, state);
  state.cache.set(filePath, compiled.exports);
  compiled._compile(outputText, filePath);
  state.cache.set(filePath, compiled.exports);
  const relPath = path.relative(state.rootDir, filePath).replace(/\\/gu, "/");
  recordExportSources(state.objectSources, compiled.exports, relPath);
  return compiled.exports;
}

// 通过独立 Module 编译读取最新配置，避开 Node ESM 模块缓存导致的同路径陈旧读取。
function requireFreshModule(filePath, rootDir = path.dirname(filePath)) {
  return loadFreshTypeScriptModule(filePath, {
    rootDir,
    cache: new Map(),
    objectSources: new WeakMap(),
  });
}

// 从站点既有语言配置读取当前启用的语言集合，不新增派生配置项。
function loadEnabledLocales(rootDir, input) {
  if (Array.isArray(input?.locales)) return input.locales;
  const localesConfigPath = path.join(rootDir, LOCALES_CONFIG_PATH);
  if (fs.existsSync(localesConfigPath)) {
    const locales = requireFreshModule(localesConfigPath, rootDir)
      ?.LOCALES_CONFIG?.locales;
    if (Array.isArray(locales)) return locales;
  }
  return require("../../i18n-locales.config").locales;
}

// 从站点既有页面注册表读取实际发布的静态页面定义，默认回退至仓库 pages.config.ts。
function loadPublishedPageDefinitions(rootDir, input) {
  if (Array.isArray(input?.pages)) return input.pages;
  const pagesConfigPath = path.join(rootDir, PAGES_CONFIG_PATH);
  if (fs.existsSync(pagesConfigPath)) {
    const definitions = requireFreshModule(
      pagesConfigPath,
      rootDir,
    )?.PUBLIC_STATIC_PAGE_DEFINITIONS;
    if (Array.isArray(definitions)) return definitions;
  }
  return require("../../src/config/pages.config.ts")
    .PUBLIC_STATIC_PAGE_DEFINITIONS;
}

// 注册表键是逻辑键而非文件名，原样保留非空 contentSlug（含 "sales.ts" 等带点键）。
function readRawContentSlug(definition) {
  return typeof definition?.contentSlug === "string" &&
    definition.contentSlug.length > 0
    ? definition.contentSlug
    : undefined;
}

function resolveFallbackModuleFile(rootDir, absLocaleDir, localeDir, rawSlug) {
  const cleaned = rawSlug.replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (!cleaned || cleaned.split("/").includes("..")) return undefined;
  const candidates = cleaned.endsWith(".ts")
    ? [`${cleaned}.ts`, cleaned]
    : [`${cleaned}.ts`];
  for (const candidateName of candidates) {
    const file = path.posix.join(localeDir, candidateName);
    const absFile = path.resolve(rootDir, file);
    const relative = path.relative(absLocaleDir, absFile);
    if (
      relative &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative) &&
      fs.existsSync(absFile) &&
      fs.statSync(absFile).isFile()
    ) {
      return file;
    }
  }
  return undefined;
}

function recordPageType(entry, pageType) {
  if (typeof pageType !== "string" || !pageType) return;
  entry.pageTypes.add(pageType);
  if (pageType === "contact" || !entry.pageType) {
    entry.pageType = pageType;
  }
}

function readRegisteredStaticPage(registryExports, slug, locale) {
  if (typeof registryExports?.getOptionalStaticPage === "function") {
    return registryExports.getOptionalStaticPage(slug, locale);
  }
  const pagesByLocale = registryExports?.STATIC_PAGES;
  if (
    isRecord(pagesByLocale) &&
    Object.hasOwn(pagesByLocale, locale) &&
    isRecord(pagesByLocale[locale]) &&
    Object.hasOwn(pagesByLocale[locale], slug)
  ) {
    return pagesByLocale[locale][slug];
  }
  return undefined;
}

// 仅列举 pages.config.ts 中已注册且存在于启用语言目录下的页面模块（无 static-pages.ts 的最小夹具回退）。
function listPublishedPageModules(rootDir, enabledLocales, publishedPages) {
  const modules = [];
  const entriesByKey = new Map();
  for (const locale of new Set(enabledLocales)) {
    const localeDir = path.posix.join("src/content/pages", locale);
    const absLocaleDir = path.resolve(rootDir, localeDir);
    if (!fs.existsSync(absLocaleDir)) continue;
    for (const definition of publishedPages) {
      const slug = readRawContentSlug(definition);
      if (!slug) continue;
      const file = resolveFallbackModuleFile(
        rootDir,
        absLocaleDir,
        localeDir,
        slug,
      );
      if (!file) continue;
      const existing = entriesByKey.get(file);
      if (existing) {
        recordPageType(existing, definition.pageType);
        continue;
      }
      const entry = {
        file,
        locale,
        pageType: undefined,
        pageTypes: new Set(),
        contentSlug: slug,
      };
      recordPageType(entry, definition.pageType);
      entriesByKey.set(file, entry);
      modules.push(entry);
    }
  }
  return modules;
}

// 优先按启用语言和 pages.config.ts 原始逻辑 slug 从 static-pages.ts 读取实际发布对象，
// 并聚合同一对象的所有 pageType，确保校验结果与定义顺序无关且不漏检带点键或别名模块。
function loadPublishedStaticPages(rootDir, enabledLocales, publishedPages) {
  const registryPath = path.join(rootDir, STATIC_PAGES_REGISTRY_PATH);
  if (!fs.existsSync(registryPath)) {
    return listPublishedPageModules(rootDir, enabledLocales, publishedPages);
  }

  const state = { rootDir, cache: new Map(), objectSources: new WeakMap() };
  let registryExports;
  try {
    registryExports = loadFreshTypeScriptModule(registryPath, state);
  } catch (loadError) {
    return [{ file: STATIC_PAGES_REGISTRY_PATH, loadError }];
  }

  const entries = [];
  const entriesByKey = new Map();
  for (const locale of new Set(enabledLocales)) {
    for (const definition of publishedPages) {
      const slug = readRawContentSlug(definition);
      if (!slug) continue;
      const key = `${locale}\0${slug}`;
      const existing = entriesByKey.get(key);
      if (existing) {
        recordPageType(existing, definition.pageType);
        continue;
      }
      const page = readRegisteredStaticPage(registryExports, slug, locale);
      if (page === undefined) continue;
      const file =
        (isRecord(page) && state.objectSources.get(page)) ||
        STATIC_PAGES_REGISTRY_PATH;
      const entry = {
        file,
        locale,
        pageType: undefined,
        pageTypes: new Set(),
        contentSlug: slug,
        values: page,
      };
      recordPageType(entry, definition.pageType);
      entriesByKey.set(key, entry);
      entries.push(entry);
    }
  }
  return entries;
}

// 统一编排站点级分享图与启用语言已发布页面元数据/分享图检查，保持 production-config.js 精简。
function validatePublicLaunchAssets(
  target,
  {
    rootDir,
    enabledLocales,
    publishedPages,
    publishedStaticPages,
    siteConfig,
    loadPublishedValues,
  },
) {
  const baseUrl = siteConfig?.baseUrl;
  validateConfiguredShareImage(
    target,
    { rootDir, baseUrl },
    siteConfig?.brandAssets?.ogImage,
    "brandAssets.ogImage",
  );
  validateAppIcon(target, rootDir);

  const pages = publishedPages ?? loadPublishedPageDefinitions(rootDir);
  const staticPages =
    publishedStaticPages ??
    loadPublishedStaticPages(rootDir, enabledLocales, pages);
  for (const entry of staticPages) {
    if (entry.loadError) continue;
    let values = entry.values;
    if (values === undefined) {
      try {
        values = loadPublishedValues(rootDir, entry.file);
      } catch {
        // 无法加载的文件已由 validateTemplatePlaceholderFiles 报告，这里不重复上报。
        continue;
      }
    }
    validatePageMetadataLaunchReadiness(
      target,
      {
        rootDir,
        file: entry.file,
        locale: entry.locale,
        pageType: entry.pageType,
        pageTypes: entry.pageTypes,
        baseUrl,
      },
      values,
    );
  }
}

module.exports = {
  isDefaultStarterSiteDescription,
  listPublishedPageModules,
  loadEnabledLocales,
  loadPublishedPageDefinitions,
  loadPublishedStaticPages,
  validateConfiguredShareImage,
  validatePageMetadataLaunchReadiness,
  validatePublicLaunchAssets,
};
