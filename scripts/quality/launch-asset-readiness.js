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

// 解析指向站点 public/ 的根相对路径或与 baseUrl 同源的绝对 HTTPS URL；外源 URL 直接跳过，不访问网络。
function resolveLocalShareImagePathname(assetPath, baseUrl) {
  const trimmed = typeof assetPath === "string" ? assetPath.trim() : "";
  if (!trimmed) return undefined;

  let rawPathname;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return undefined;
    rawPathname = trimmed.split(/[?#]/u, 1)[0];
  } else {
    try {
      const resolved = new URL(trimmed);
      if (resolved.protocol !== "https:") return undefined;
      const base = new URL(baseUrl);
      if (resolved.origin !== base.origin) return undefined;
      rawPathname = resolved.pathname;
    } catch {
      return undefined;
    }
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

module.exports = {
  validateConfiguredShareImage,
  validatePageMetadataLaunchReadiness,
};
