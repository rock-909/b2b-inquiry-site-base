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

function splitRawHref(href: string): { path: string; suffix: string } {
  const queryIndex = href.indexOf("?");
  const hashIndex = href.indexOf("#");
  let splitIndex = -1;
  if (queryIndex !== -1 && hashIndex !== -1) {
    splitIndex = Math.min(queryIndex, hashIndex);
  } else if (queryIndex !== -1) {
    splitIndex = queryIndex;
  } else if (hashIndex !== -1) {
    splitIndex = hashIndex;
  }
  if (splitIndex === -1) {
    return { path: href, suffix: "" };
  }
  return {
    path: href.slice(0, splitIndex),
    suffix: href.slice(splitIndex),
  };
}

function hasUnsafeRawPathSegments(rawPath: string): boolean {
  for (const segment of rawPath.split("/")) {
    if (segment === "." || segment === "..") {
      return true;
    }
    try {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\")
      ) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

// 解析指向 public/ 真实静态资源的根相对链接，用于决定是否绕过 next-intl locale 前缀：
// 命中构建期 PUBLIC_ASSET_PATHS 清单时返回规范化 manifest 路径并保留原 query 与 hash，
// 使渲染出的 href 与 middleware.ts 的精确匹配一致；不因路径含点（如 /products/sample.v2）误判。
export function resolvePublicStaticAssetHref(href: string): string | null {
  if (
    !href.startsWith("/") ||
    href.startsWith("//") ||
    hasUnsafePathChar(href)
  ) {
    return null;
  }

  const { path: rawPath, suffix } = splitRawHref(href);
  if (hasUnsafeRawPathSegments(rawPath)) {
    return null;
  }

  try {
    const parsed = new URL(href, SYNTHETIC_ORIGIN);
    if (parsed.origin !== SYNTHETIC_ORIGIN) {
      return null;
    }
    const manifestPath = parsed.pathname
      .split("/")
      .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
      .join("/");
    return getPublicAssetPaths().has(manifestPath)
      ? `${manifestPath}${suffix}`
      : null;
  } catch {
    return null;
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

interface NavGroupWithLinks {
  readonly links: readonly unknown[];
}

// 过滤掉无链接的导航分组，保持其余分组原有顺序。
export function filterVisibleNavigationGroups<TGroup extends NavGroupWithLinks>(
  groups: readonly TGroup[],
): TGroup[] {
  return groups.filter((group) => group.links.length > 0);
}

// 过滤掉无可见分组的二级菜单项，并剔除混合菜单中的空分组，保留平级链接与原有顺序。
export function filterVisibleNavigationItems<
  TItem extends
    | { readonly groups?: never }
    | { readonly groups: readonly NavGroupWithLinks[] },
>(items: readonly TItem[]): TItem[] {
  const visibleItems: TItem[] = [];
  for (const item of items) {
    if (!item.groups) {
      visibleItems.push(item);
      continue;
    }
    const visibleGroups = filterVisibleNavigationGroups(item.groups);
    if (visibleGroups.length > 0) {
      visibleItems.push({ ...item, groups: visibleGroups } as TItem);
    }
  }
  return visibleItems;
}
