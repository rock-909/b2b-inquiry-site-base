// 上线前加载单站配置并校验主导航二级分组与页脚列结构，防止派生站删减栏目后遗留空分组或空列。

function ensureTypeScriptRequireRuntime() {
  if (require.extensions[".ts"]) return;
  require("tsx/cjs");
}

function loadPublicLaunchInput() {
  ensureTypeScriptRequireRuntime();
  return {
    ...require("../../src/config/single-site"),
    ...require("../../src/config/single-site-navigation"),
  };
}

function readTrimmedEnv(source, key) {
  const value = source?.[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateNavigationItemGroups(target, item) {
  if (!item || !Object.hasOwn(item, "groups") || item.groups === undefined) {
    return;
  }
  const itemKey = item.key ?? "unknown";
  if (!Array.isArray(item.groups) || item.groups.length === 0) {
    target.push(
      `SINGLE_SITE_NAVIGATION item "${itemKey}" has no navigation groups (remove the empty menu item or add at least one non-empty group).`,
    );
    return;
  }
  for (const group of item.groups) {
    if (!Array.isArray(group?.links) || group.links.length === 0) {
      target.push(
        `SINGLE_SITE_NAVIGATION item "${itemKey}" group "${group?.key ?? "unknown"}" has no links (remove the empty group or add at least one link).`,
      );
    }
  }
}

function validateFooterColumns(target, footerColumns, hasCookieSettings) {
  if (!Array.isArray(footerColumns)) return;
  for (const column of footerColumns) {
    const hasLinks = Array.isArray(column?.links) && column.links.length > 0;
    const keepsCookieSettingsOnly =
      column?.key === "support" && hasCookieSettings;
    if (!hasLinks && !keepsCookieSettingsOnly) {
      target.push(
        `SINGLE_SITE_FOOTER_COLUMNS column "${column?.key ?? "unknown"}" has no links (remove the empty footer column or add at least one link).`,
      );
    }
  }
}

function validateNavigationAndFooterStructure(
  target,
  env,
  wranglerConfig,
  publicLaunch,
) {
  const navigation = publicLaunch?.SINGLE_SITE_NAVIGATION;
  if (Array.isArray(navigation)) {
    for (const item of navigation) {
      validateNavigationItemGroups(target, item);
    }
  }

  const productionVars = wranglerConfig?.env?.production?.vars;
  const hasCookieSettings = Boolean(
    readTrimmedEnv(env, "NEXT_PUBLIC_GA_MEASUREMENT_ID") ||
    readTrimmedEnv(productionVars, "NEXT_PUBLIC_GA_MEASUREMENT_ID"),
  );
  validateFooterColumns(
    target,
    publicLaunch?.SINGLE_SITE_FOOTER_COLUMNS,
    hasCookieSettings,
  );
}

module.exports = {
  loadPublicLaunchInput,
  validateLaunchNavigation: validateNavigationAndFooterStructure,
};
