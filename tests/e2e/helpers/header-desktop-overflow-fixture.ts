/* eslint-disable security/detect-non-literal-fs-filename -- 仅写入 OS 临时隔离构建目录内的测试配置与词典 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { writeIsolatedBuildFile } from "./turnstile-live-build";

const GROUP_LINK_COUNT = 18;

const LONG_CTA_ICU_BY_LOCALE = {
  default: "Request technical quotation & ''B2B'' spec sheet",
  secondary: "Solicitar presupuesto técnico y cotización ''B2B''",
} as const;

function padIndex(index: number): string {
  return String(index).padStart(2, "0");
}

export function writeDerivedHeaderFixture(buildRoot: string): void {
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32" viewBox="0 0 140 32"><rect width="140" height="32" rx="4" fill="#1d4ed8"/><text x="70" y="21" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="14" font-weight="bold">ACME IND.</text></svg>\n`;
  writeIsolatedBuildFile(
    buildRoot,
    join("public", "synthetic-logo-140x32.svg"),
    logoSvg,
  );

  // 通过独立配置叠加层覆写 brandAssets.logo，不匹配模板字面量（兼容自定义 favicon 与已有 ready logo 的合法派生站）。
  const siteConfigSource = readFileSync(
    join(buildRoot, "src", "config", "single-site.ts"),
    "utf8",
  );
  writeIsolatedBuildFile(
    buildRoot,
    join("src", "config", "single-site.fixture-base.ts"),
    siteConfigSource,
  );
  const siteConfigOverlay = `import {
  SINGLE_SITE_CONFIG as BASE_SITE_CONFIG,
  SINGLE_SITE_FOOTER_COLUMNS,
  type SiteConfig,
} from "./single-site.fixture-base";
import {
  assertLogoFileExists,
  assertValidSiteConfig,
} from "@/config/site-config-schema";
import { getPublicRuntimeEnvString } from "@/lib/public-runtime-env";

export type {
  CompanyInfo,
  ContactInfo,
  SiteConfig,
  SiteNavigationItem,
  SiteSeoConfig,
  SocialLinks,
} from "./single-site.fixture-base";
export { SINGLE_SITE_FOOTER_COLUMNS };

const fixtureSiteConfig: SiteConfig = {
  ...BASE_SITE_CONFIG,
  brandAssets: {
    ...BASE_SITE_CONFIG.brandAssets,
    logo: {
      status: "ready",
      horizontal: "/synthetic-logo-140x32.svg",
      width: 140,
      height: 32,
    },
  },
};

assertValidSiteConfig(fixtureSiteConfig);
const publicAssetPathsJson = getPublicRuntimeEnvString("PUBLIC_ASSET_PATHS");
assertLogoFileExists(
  fixtureSiteConfig,
  publicAssetPathsJson
    ? (JSON.parse(publicAssetPathsJson) as string[])
    : undefined,
);

export const SINGLE_SITE_CONFIG: SiteConfig = fixtureSiteConfig;
`;
  writeIsolatedBuildFile(
    buildRoot,
    join("src", "config", "single-site.ts"),
    siteConfigOverlay,
  );

  const groupALinks: { key: string; href: string; messageKey: string }[] = [];
  const groupBLinks: { key: string; href: string; messageKey: string }[] = [];
  const groupNavEntriesEn: [string, string][] = [];
  const groupNavEntriesSecondary: [string, string][] = [];

  for (let i = 1; i <= GROUP_LINK_COUNT; i += 1) {
    const id = padIndex(i);
    const keyA = `catalogA${id}`;
    const keyB = `catalogB${id}`;
    groupNavEntriesEn.push([keyA, `Series A Unit ${id}`]);
    groupNavEntriesEn.push([keyB, `Series B Unit ${id}`]);
    groupNavEntriesSecondary.push([keyA, `Serie A Unidad ${id}`]);
    groupNavEntriesSecondary.push([keyB, `Serie B Unidad ${id}`]);
    groupALinks.push({
      key: `series-a-${id}`,
      href: i === GROUP_LINK_COUNT ? PATHS_CONFIG.privacy : PATHS_CONFIG.terms,
      messageKey: keyA,
    });
    groupBLinks.push({
      key: `series-b-${id}`,
      href:
        i === GROUP_LINK_COUNT ? PATHS_CONFIG.contact : PATHS_CONFIG.privacy,
      messageKey: keyB,
    });
  }

  const navConfigSource = `import type { SiteNavigationItem } from "@/config/site-types";

export type { SiteNavigationItem } from "@/config/site-types";

export const SINGLE_SITE_NAVIGATION: readonly SiteNavigationItem[] = [
  { key: "home", href: "/", messageKey: "home" },
  {
    key: "catalog",
    messageKey: "catalogMenu",
    groups: [
      {
        key: "lines-a",
        messageKey: "catalogGroupA",
        links: ${JSON.stringify(groupALinks, null, 8)},
      },
      {
        key: "lines-b",
        messageKey: "catalogGroupB",
        links: ${JSON.stringify(groupBLinks, null, 8)},
      },
    ],
  },
  { key: "solutions", href: ${JSON.stringify(PATHS_CONFIG.privacy)}, messageKey: "solutions" },
  { key: "resources", href: ${JSON.stringify(PATHS_CONFIG.terms)}, messageKey: "resources" },
];
`;
  writeIsolatedBuildFile(
    buildRoot,
    join("src", "config", "single-site-navigation.ts"),
    navConfigSource,
  );

  // site-types.ts 的 NavigationLabelKey 来自 messages/base/en/messages.json；
  // 即使合法派生站仅启用 es（es-only），也同步补齐 en 词典源以保持类型检查一致。
  const localesToPatch = new Set<string>([...LOCALES_CONFIG.locales, "en"]);
  for (const locale of localesToPatch) {
    const relativeMessagesPath = join(
      "messages",
      "base",
      locale,
      "messages.json",
    );
    const messagesPath = join(buildRoot, relativeMessagesPath);
    if (!existsSync(messagesPath)) continue;
    const parsed = JSON.parse(readFileSync(messagesPath, "utf8")) as {
      navigation: Record<string, string>;
    };
    const isSecondary = locale !== "en";
    parsed.navigation = {
      ...parsed.navigation,
      contactSales: isSecondary
        ? LONG_CTA_ICU_BY_LOCALE.secondary
        : LONG_CTA_ICU_BY_LOCALE.default,
      catalogMenu: isSecondary ? "Catálogo industrial" : "Industrial Catalog",
      catalogGroupA: isSecondary
        ? "Líneas principales"
        : "Primary Product Lines",
      catalogGroupB: isSecondary
        ? "Líneas secundarias"
        : "Secondary Product Lines",
      solutions: isSecondary ? "Soluciones a medida" : "Custom Solutions",
      resources: isSecondary
        ? "Documentación técnica"
        : "Technical Documentation",
      ...Object.fromEntries(
        isSecondary ? groupNavEntriesSecondary : groupNavEntriesEn,
      ),
    };
    writeIsolatedBuildFile(
      buildRoot,
      relativeMessagesPath,
      `${JSON.stringify(parsed, null, 2)}\n`,
    );
  }
}
