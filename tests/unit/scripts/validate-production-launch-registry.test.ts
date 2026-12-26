import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { READY_PUBLIC_LAUNCH_FIXTURE } from "./production-config-fixtures";
import {
  isSentinelBlocker,
  validateProductionConfig,
} from "../../../scripts/quality/checks/production-config.js";

const FIXTURE_PREFIX = "b2b-inquiry-launch-registry-";

function createValidProductionEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    DEPLOYMENT_PLATFORM: "cloudflare",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "upstash-token",
    RATE_LIMIT_PEPPER: "a".repeat(32),
    TURNSTILE_SECRET_KEY: "turnstile-secret",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "turnstile-site-key",
    EMAIL_FROM: "noreply@example.com",
    INQUIRY_RECIPIENT_EMAIL: "sales@example.com",
    RESEND_API_KEY: "resend-api-key",
    AIRTABLE_API_KEY: "airtable-api-key",
    AIRTABLE_BASE_ID: "appBaseId",
  };
}

function createIsolatedSiteInput(
  files: Record<string, string | Buffer>,
  options?: {
    locales?: readonly string[];
    ogImage?: string;
  },
) {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), FIXTURE_PREFIX));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
  writeFileSync(
    path.join(rootDir, "wrangler.jsonc"),
    JSON.stringify({
      name: "reference-site",
      env: {
        production: {
          vars: {
            NEXT_PUBLIC_SITE_URL: "https://reference-site.com",
            NEXT_PUBLIC_BASE_URL: "https://reference-site.com",
            TURNSTILE_ALLOWED_HOSTS: "reference-site.com",
          },
        },
      },
    }),
  );

  for (const [file, content] of Object.entries(files)) {
    const filePath = path.join(rootDir, file);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
    mkdirSync(path.dirname(filePath), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 同上
    writeFileSync(filePath, content);
  }

  const publicLaunch = options?.ogImage
    ? {
        SINGLE_SITE_CONFIG: {
          ...READY_PUBLIC_LAUNCH_FIXTURE.SINGLE_SITE_CONFIG,
          brandAssets: {
            ...READY_PUBLIC_LAUNCH_FIXTURE.SINGLE_SITE_CONFIG.brandAssets,
            ogImage: options.ogImage,
          },
        },
      }
    : READY_PUBLIC_LAUNCH_FIXTURE;

  return {
    rootDir,
    publicLaunch,
    ...(options?.locales ? { locales: options.locales } : {}),
  };
}

describe("static page registry logical keys and order-independent validation", () => {
  const strictEnv: NodeJS.ProcessEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };
  const templateOgImageFixture = readFileSync(
    path.resolve(__dirname, "fixtures/template-opengraph-image.png"),
  );
  const customOgImageBytes = Buffer.from("custom-acme-og-image-bytes");

  // 注册表键是逻辑键而非文件名：带点键（如 "sales.ts"）必须原样查找，不得剥离 .ts 后跳过或误路由到同名无后缀键。
  it("preserves raw dotted registry keys such as sales.ts without stripping .ts or misrouting", () => {
    const dottedModulePath = "src/content/pages/en/sales-contact-v2.ts";
    const cleanDistractorPath = "src/content/pages/en/sales.ts";
    const staticPagesSource = `import cleanSalesPage from "@/content/pages/en/sales";
import dottedSalesPage from "@/content/pages/en/sales-contact-v2";

const STATIC_PAGES = {
  en: {
    sales: cleanSalesPage,
    "sales.ts": dottedSalesPage,
  },
};

export function getOptionalStaticPage(slug: string, locale: string) {
  return Object.hasOwn(STATIC_PAGES, locale)
    ? STATIC_PAGES[locale as keyof typeof STATIC_PAGES]?.[slug as "sales" | "sales.ts"]
    : undefined;
}

export { STATIC_PAGES };
`;
    const pagesConfigSource = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/sales", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "sales.ts" },
] as const;\n`;

    const siteInput = createIsolatedSiteInput(
      {
        "src/config/pages.config.ts": pagesConfigSource,
        "src/lib/content/static-pages.ts": staticPagesSource,
        "public/opengraph-image.png": templateOgImageFixture,
        "public/images/acme-og.png": customOgImageBytes,
        [cleanDistractorPath]:
          'export default { slug: "sales", metadata: { title: "Sales", description: "Clean sales page.", seo: { title: "Sales — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "/images/acme-og.png" } }, content: "Talk to our sales engineers." };\n',
        [dottedModulePath]:
          'export default { slug: "sales.ts", metadata: { title: "Contact Sales", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "/opengraph-image.png" } }, content: "Contact our engineering desk." };\n',
        "src/content/pages/en/unused-draft.ts":
          'export default { slug: "unused-draft", metadata: { title: "Privacy policy — to be completed", seo: { ogImage: "/opengraph-image.png" } }, content: "This privacy policy is incomplete." };\n',
      },
      { locales: ["en"], ogImage: "/images/acme-og.png" },
    );

    const dottedBlocked = validateProductionConfig(strictEnv, siteInput);
    expect(dottedBlocked.errors).toHaveLength(2);
    expect(dottedBlocked.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`${dottedModulePath} (locale: en)`),
        expect.stringContaining("metadata.description"),
        expect.stringContaining("metadata.seo.ogImage"),
      ]),
    );
    expect(dottedBlocked.errors.every(isSentinelBlocker)).toBe(true);

    // 替换为真实业务文案与品牌图后通过，未注册草稿仍不阻断。
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 更新同一临时测试夹具
    writeFileSync(
      path.join(siteInput.rootDir, dottedModulePath),
      'export default { slug: "sales.ts", metadata: { title: "Contact Sales", description: "Speak with Acme Industrial sales engineers.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "/images/acme-og.png" } }, content: "Contact our engineering desk." };\n',
    );
    expect(validateProductionConfig(strictEnv, siteInput).errors).toEqual([]);
  });

  // 多个页面类型复用同一内容对象时，无论 contact 在前还是非 contact 在前，校验结果必须完全与顺序无关。
  it.each(["shared-contact", "shared.ts"] as const)(
    "validates shared registered content object (%s) independently of page definition order",
    (sharedSlug) => {
      const sharedModulePath = "src/content/pages/en/shared-contact-desk.ts";
      const staticPagesSource = `import sharedPage from "@/content/pages/en/shared-contact-desk";

const STATIC_PAGES = {
  en: {
    ${JSON.stringify(sharedSlug)}: sharedPage,
  },
};

export function getOptionalStaticPage(slug: string, locale: string) {
  return Object.hasOwn(STATIC_PAGES, locale)
    ? STATIC_PAGES[locale as keyof typeof STATIC_PAGES]?.[slug as ${JSON.stringify(sharedSlug)}]
    : undefined;
}

export { STATIC_PAGES };
`;
      const contactFirstConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: ${JSON.stringify(sharedSlug)} },
  { pageType: "support", path: "/support", navigationKey: null, sitemap: { include: true }, contentSlug: ${JSON.stringify(sharedSlug)} },
] as const;\n`;
      const nonContactFirstConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "support", path: "/support", navigationKey: null, sitemap: { include: true }, contentSlug: ${JSON.stringify(sharedSlug)} },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: ${JSON.stringify(sharedSlug)} },
] as const;\n`;
      const templateSharedContent = `export default { slug: ${JSON.stringify(sharedSlug)}, metadata: { title: "Contact", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Acme Industrial", description: "Reference contact page showing the minimum information a future business should replace.", ogImage: "/opengraph-image.png" } }, content: "This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n`;
      const cleanSharedContent = `export default { slug: ${JSON.stringify(sharedSlug)}, metadata: { title: "Contact", description: "Speak with Acme Industrial sales engineers.", seo: { title: "Contact — Acme Industrial", description: "Request technical quotes from Acme Industrial.", ogImage: "/images/acme-og.png" } }, content: "Use the form below to reach our sales desk." };\n`;

      const createSharedInput = (pagesConfig: string, moduleContent: string) =>
        createIsolatedSiteInput(
          {
            "src/config/pages.config.ts": pagesConfig,
            "src/lib/content/static-pages.ts": staticPagesSource,
            "public/opengraph-image.png": templateOgImageFixture,
            "public/images/acme-og.png": customOgImageBytes,
            [sharedModulePath]: moduleContent,
            "src/content/pages/en/unused-draft.ts":
              'export default { slug: "unused-draft", metadata: { title: "Terms — to be completed", seo: { ogImage: "/opengraph-image.png" } }, content: "These terms are incomplete." };\n',
          },
          { locales: ["en"], ogImage: "/images/acme-og.png" },
        );

      const contactFirstResult = validateProductionConfig(
        strictEnv,
        createSharedInput(contactFirstConfig, templateSharedContent),
      );
      const nonContactFirstResult = validateProductionConfig(
        strictEnv,
        createSharedInput(nonContactFirstConfig, templateSharedContent),
      );

      expect(contactFirstResult.errors).toHaveLength(4);
      expect(nonContactFirstResult.errors).toEqual(contactFirstResult.errors);
      expect(nonContactFirstResult.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining(`${sharedModulePath} (locale: en) content`),
          expect.stringContaining(
            `${sharedModulePath} (locale: en) metadata.description`,
          ),
          expect.stringContaining(
            `${sharedModulePath} (locale: en) metadata.seo.description`,
          ),
          expect.stringContaining(
            `${sharedModulePath} (locale: en) metadata.seo.ogImage`,
          ),
        ]),
      );
      expect(nonContactFirstResult.errors.every(isSentinelBlocker)).toBe(true);

      // 替换为干净业务文案与品牌图后，两种顺序均无误报。
      expect(
        validateProductionConfig(
          strictEnv,
          createSharedInput(contactFirstConfig, cleanSharedContent),
        ).errors,
      ).toEqual([]);
      expect(
        validateProductionConfig(
          strictEnv,
          createSharedInput(nonContactFirstConfig, cleanSharedContent),
        ).errors,
      ).toEqual([]);
    },
  );
});
