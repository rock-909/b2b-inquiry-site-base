/**
 * Navigation Configuration and Utilities
 *
 * This module provides navigation configuration, route definitions,
 * and utility functions for the responsive navigation system.
 */
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getPublicRuntimeEnvString } from "@/lib/public-runtime-env";

const SYNTHETIC_ORIGIN = "https://site.invalid";
const ASCII_CONTROL_MAX = 0x1f;
const ASCII_DELETE = 0x7f;
const BACKSLASH_CODE = 0x5c;

let cachedPublicAssetPathsRaw: string | undefined;
let cachedPublicAssetPaths: ReadonlySet<string> = new Set();

function getPublicAssetPaths(): ReadonlySet<string> {
  const raw = getPublicRuntimeEnvString("PUBLIC_ASSET_PATHS");
  if (raw === cachedPublicAssetPathsRaw) {
    return cachedPublicAssetPaths;
  }
  cachedPublicAssetPathsRaw = raw;
  if (!raw) {
    cachedPublicAssetPaths = new Set();
    return cachedPublicAssetPaths;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    cachedPublicAssetPaths = Array.isArray(parsed)
      ? new Set(
          parsed.filter((entry): entry is string => typeof entry === "string"),
        )
      : new Set();
  } catch {
    cachedPublicAssetPaths = new Set();
  }
  return cachedPublicAssetPaths;
}

function hasUnsafePathChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code <= ASCII_CONTROL_MAX ||
      code === ASCII_DELETE ||
      code === BACKSLASH_CODE
    ) {
      return true;
    }
  }
  return false;
}

function extractRawPathPart(href: string): string {
  const queryIndex = href.indexOf("?");
  const hashIndex = href.indexOf("#");
  if (queryIndex === -1 && hashIndex === -1) return href;
  if (queryIndex === -1) return href.slice(0, hashIndex);
  if (hashIndex === -1) return href.slice(0, queryIndex);
  return href.slice(0, Math.min(queryIndex, hashIndex));
}

// 仅当 href 是安全的根相对路径且命中构建期 public/ 真实文件清单（PUBLIC_ASSET_PATHS）时返回 true；
// 不因路径含点（如 /products/sample.v2）误判，保留查询参数与锚点，拒绝外链、协议相对地址及路径穿越。
export function isPublicStaticAssetHref(href: string): boolean {
  if (
    !href.startsWith("/") ||
    href.startsWith("//") ||
    hasUnsafePathChar(href)
  ) {
    return false;
  }

  const rawPath = extractRawPathPart(href);
  const rawSegments = rawPath.split("/");
  for (const segment of rawSegments) {
    if (segment === "." || segment === "..") {
      return false;
    }
    try {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\")
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }

  try {
    const parsed = new URL(href, SYNTHETIC_ORIGIN);
    if (parsed.origin !== SYNTHETIC_ORIGIN) {
      return false;
    }
    const manifestPath = parsed.pathname
      .split("/")
      .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
      .join("/");
    return getPublicAssetPaths().has(manifestPath);
  } catch {
    return false;
  }
}

// Utility function to check if a path is active
export function isActivePath(currentPath: string, itemPath: string): boolean {
  // Handle empty string as root path
  let cleanCurrentPath = currentPath || "/";

  // 只去掉完整的 locale 段："/en/about" 变成 "/about"，"/enquiry" 保持不变。
  for (const locale of LOCALES_CONFIG.locales) {
    const localePrefix = `/${locale}`;
    if (
      cleanCurrentPath === localePrefix ||
      cleanCurrentPath.startsWith(`${localePrefix}/`)
    ) {
      cleanCurrentPath = cleanCurrentPath.slice(localePrefix.length) || "/";
      break;
    }
  }

  const cleanItemPath = itemPath === "/" ? "/" : itemPath;

  // Handle root path matching
  if (cleanItemPath === "/") {
    return cleanCurrentPath === "/";
  }

  // Ensure we match complete path segments, not partial matches
  // Add trailing slash to both paths for comparison to avoid partial matches
  const normalizedCurrentPath = cleanCurrentPath.endsWith("/")
    ? cleanCurrentPath
    : `${cleanCurrentPath}/`;
  const normalizedItemPath = cleanItemPath.endsWith("/")
    ? cleanItemPath
    : `${cleanItemPath}/`;

  return normalizedCurrentPath.startsWith(normalizedItemPath);
}
