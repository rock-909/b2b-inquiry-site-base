import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { READY_PUBLIC_LAUNCH_FIXTURE } from "./production-config-fixtures";
import {
  isSentinelBlocker,
  validateProductionConfig,
} from "../../../scripts/quality/checks/production-config.js";

const FIXTURE_PREFIX = "b2b-inquiry-launch-assets-";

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

// 其余上线信息全部就绪，只变动被检测的联系页元数据或分享图，失败必定来自本次门禁。
function createReadyInput() {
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
  return { rootDir, publicLaunch: READY_PUBLIC_LAUNCH_FIXTURE };
}

describe("default contact metadata and share image strict launch guard", () => {
  const strictEnv: NodeJS.ProcessEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };
  // 使用独立固定的模板样本，避免派生站合法替换或删除真实 public/opengraph-image.png 时破坏单测。
  const templateOgImageFixture = readFileSync(
    path.resolve(__dirname, "fixtures/template-opengraph-image.png"),
  );
  const customOgImageBytes = Buffer.from("custom-acme-og-image-bytes");

  function createIsolatedSiteInput(
    files: Record<string, string | Buffer>,
    options?: {
      locales?: readonly string[];
      ogImage?: string;
    },
  ) {
    const input = createReadyInput();
    for (const [file, content] of Object.entries(files)) {
      const filePath = path.join(input.rootDir, file);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
      mkdirSync(path.dirname(filePath), { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 同上
      writeFileSync(filePath, content);
    }

    const publicLaunch = options?.ogImage
      ? {
          SINGLE_SITE_CONFIG: {
            ...input.publicLaunch.SINGLE_SITE_CONFIG,
            brandAssets: {
              ...input.publicLaunch.SINGLE_SITE_CONFIG.brandAssets,
              ogImage: options.ogImage,
            },
          },
        }
      : input.publicLaunch;

    return {
      ...input,
      publicLaunch,
      ...(options?.locales ? { locales: options.locales } : {}),
    };
  }

  function createLocalesConfigSource(locales: readonly string[]) {
    return `export const LOCALES_CONFIG = Object.freeze({ locales: Object.freeze(${JSON.stringify(locales)} as const), defaultLocale: ${JSON.stringify(locales[0])} as const } as const);\n`;
  }

  it.each([
    {
      label: "en default contact metadata.description",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.metadata.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
    },
    {
      label:
        "en default contact metadata.description with extra whitespace and case change",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.metadata.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "  REFERENCE   contact content\\nfor a b2b inquiry site.  ", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
    },
    {
      label: "es default contact metadata.description",
      locale: "es",
      file: "src/content/pages/es/contact.ts",
      field: "default.metadata.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contacto", description: "Contenido de referencia para contactar con una empresa B2B.", seo: { title: "Contacto — Acme Industrial", description: "Solicita presupuesto a Acme Industrial." } }, content: "Contacta con nuestro equipo técnico." };\n',
    },
    {
      label: "en default contact metadata.seo.description",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.metadata.seo.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our industrial sales engineers.", seo: { title: "Contact — Acme Industrial", description: "Reference contact page showing the minimum information a future business should replace." } }, content: "Contact our engineering desk." };\n',
    },
    {
      label:
        "en default contact metadata.seo.description with extra whitespace and case change",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.metadata.seo.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our industrial sales engineers.", seo: { title: "Contact — Acme Industrial", description: "  reference contact page\\nshowing the MINIMUM information a future business should replace.  " } }, content: "Contact our engineering desk." };\n',
    },
    {
      label: "es default contact metadata.seo.description",
      locale: "es",
      file: "src/content/pages/es/contact.ts",
      field: "default.metadata.seo.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contacto", description: "Contacta con nuestros ingenieros comerciales.", seo: { title: "Contacto — Acme Industrial", description: "Página de contacto de referencia con la información mínima que debe sustituir una empresa real." } }, content: "Contacta con nuestro equipo técnico." };\n',
    },
    {
      label:
        "enabled es retaining English default contact metadata.description",
      locale: "es",
      file: "src/content/pages/es/contact.ts",
      field: "default.metadata.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contacto", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contacto — Acme Industrial", description: "Solicita presupuesto a Acme Industrial." } }, content: "Contacta con nuestro equipo técnico." };\n',
    },
    {
      label:
        "enabled en retaining Spanish default contact metadata.seo.description",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.metadata.seo.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our industrial sales engineers.", seo: { title: "Contact — Acme Industrial", description: "Página de contacto de referencia con la información mínima que debe sustituir una empresa real." } }, content: "Contact our engineering desk." };\n',
    },
    {
      label:
        "enabled fr retaining English default contact metadata.seo.description",
      locale: "fr",
      file: "src/content/pages/fr/contact.ts",
      field: "default.metadata.seo.description",
      content:
        'export default { slug: "contact", metadata: { title: "Contact", description: "Contactez notre équipe commerciale.", seo: { title: "Contact — Acme Industrial", description: "Reference contact page showing the minimum information a future business should replace." } }, content: "Contactez notre bureau technique." };\n',
    },
  ])(
    "blocks $label for enabled locale $locale and reports locale and field path",
    ({ locale, file, field, content }) => {
      const result = validateProductionConfig(
        strictEnv,
        createIsolatedSiteInput({ [file]: content }, { locales: [locale] }),
      );

      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain(file);
      expect(result.errors[0]).toContain(`locale: ${locale}`);
      expect(result.errors[0]).toContain(field);
      expect(result.errors.every(isSentinelBlocker)).toBe(true);
    },
  );

  // 未渲染的 metadata.author 与包含常见词的正常业务描述均不应触发误报。
  it("allows normal contact copy and unrendered metadata.author without false positives", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "src/content/pages/en/contact.ts":
            '// Previously: Reference contact content for a B2B inquiry site.\nexport default { slug: "contact", metadata: { title: "Contact", description: "Reference contact guide for our industrial valve buyers.", author: "B2B Inquiry Site Base", seo: { title: "Contact — Acme Industrial", description: "Contact our engineering desk with part numbers, reference drawings, and target delivery dates." } }, content: "Use the form below to request a quote." };\n',
          "src/content/pages/es/contact.ts":
            'export default { slug: "contact", metadata: { title: "Contacto", description: "Guía de contacto de referencia para compradores industriales.", author: "B2B Inquiry Site Base", seo: { title: "Contacto — Acme Industrial", description: "Contacta con nuestra empresa real para cotizaciones técnicas y planos de referencia." } }, content: "Envía tu consulta técnica." };\n',
        },
        { locales: ["en", "es"] },
      ),
    );

    expect(result.errors).toEqual([]);
  });

  // 默认模板分享图按精确 SHA-256 指纹拦截（支持根相对路径与同源绝对 HTTPS URL）；同名自定义图、外源 HTTPS 或未启用文件均放行。
  it("blocks the default template share image by SHA-256 hash when configured", () => {
    const defaultPathResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/opengraph-image.png": templateOgImageFixture },
        { locales: ["en"], ogImage: "/opengraph-image.png" },
      ),
    );

    expect(defaultPathResult.errors).toHaveLength(1);
    expect(defaultPathResult.errors[0]).toContain("brandAssets.ogImage");
    expect(defaultPathResult.errors[0]).toContain("public/opengraph-image.png");
    expect(defaultPathResult.errors.every(isSentinelBlocker)).toBe(true);

    const sameOriginHttpsResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/opengraph-image.png": templateOgImageFixture },
        {
          locales: ["en"],
          ogImage: "https://reference-site.com/opengraph-image.png",
        },
      ),
    );

    expect(sameOriginHttpsResult.errors).toHaveLength(1);
    expect(sameOriginHttpsResult.errors[0]).toContain("brandAssets.ogImage");
    expect(sameOriginHttpsResult.errors[0]).toContain(
      "public/opengraph-image.png",
    );
    expect(sameOriginHttpsResult.errors.every(isSentinelBlocker)).toBe(true);

    const sameOriginQueryResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/images/copied-template-og.png": templateOgImageFixture },
        {
          locales: ["en"],
          ogImage:
            "https://REFERENCE-SITE.COM:443/images/copied-template-og.png?v=2#share",
        },
      ),
    );

    expect(sameOriginQueryResult.errors).toHaveLength(1);
    expect(sameOriginQueryResult.errors[0]).toContain("brandAssets.ogImage");
    expect(sameOriginQueryResult.errors[0]).toContain(
      "public/images/copied-template-og.png",
    );
    expect(sameOriginQueryResult.errors.every(isSentinelBlocker)).toBe(true);

    const queryPathResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/images/copied-template-og.png": templateOgImageFixture },
        { locales: ["en"], ogImage: "/images/copied-template-og.png?v=2" },
      ),
    );

    expect(queryPathResult.errors).toHaveLength(1);
    expect(queryPathResult.errors[0]).toContain("brandAssets.ogImage");
    expect(queryPathResult.errors[0]).toContain(
      "public/images/copied-template-og.png",
    );
    expect(queryPathResult.errors.every(isSentinelBlocker)).toBe(true);

    const pageOgResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "public/opengraph-image.png": templateOgImageFixture,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/contact.ts":
            'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "https://reference-site.com/opengraph-image.png" } }, content: "Contact our engineering desk." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );

    expect(pageOgResult.errors).toHaveLength(1);
    expect(pageOgResult.errors[0]).toContain("src/content/pages/en/contact.ts");
    expect(pageOgResult.errors[0]).toContain("default.metadata.seo.ogImage");
    expect(pageOgResult.errors[0]).toContain("public/opengraph-image.png");
    expect(pageOgResult.errors.every(isSentinelBlocker)).toBe(true);

    const pageRelativeOgResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "public/opengraph-image.png": templateOgImageFixture,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/contact.ts":
            'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "opengraph-image.png" } }, content: "Contact our engineering desk." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );

    expect(pageRelativeOgResult.errors).toHaveLength(1);
    expect(pageRelativeOgResult.errors[0]).toContain(
      "src/content/pages/en/contact.ts",
    );
    expect(pageRelativeOgResult.errors[0]).toContain("locale: en");
    expect(pageRelativeOgResult.errors[0]).toContain(
      "default.metadata.seo.ogImage",
    );
    expect(pageRelativeOgResult.errors[0]).toContain(
      "public/opengraph-image.png",
    );
    expect(pageRelativeOgResult.errors.every(isSentinelBlocker)).toBe(true);
  });

  it("allows custom same-name opengraph-image.png and ignores unconfigured template images", () => {
    const sameNameCustomResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/opengraph-image.png": customOgImageBytes },
        { locales: ["en"], ogImage: "/opengraph-image.png" },
      ),
    );
    expect(sameNameCustomResult.errors).toEqual([]);

    const pageRelativeCustomResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "public/opengraph-image.png": customOgImageBytes,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/contact.ts":
            'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "opengraph-image.png" } }, content: "Contact our engineering desk." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );
    expect(pageRelativeCustomResult.errors).toEqual([]);

    const pageExternalHttpsResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "public/opengraph-image.png": templateOgImageFixture,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/contact.ts":
            'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial.", ogImage: "https://cdn.acme-industrial.com/opengraph-image.png" } }, content: "Contact our engineering desk." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );
    expect(pageExternalHttpsResult.errors).toEqual([]);

    const sameOriginCustomResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/opengraph-image.png": customOgImageBytes },
        {
          locales: ["en"],
          ogImage: "https://reference-site.com/opengraph-image.png",
        },
      ),
    );
    expect(sameOriginCustomResult.errors).toEqual([]);

    const customLocalPathResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "public/opengraph-image.png": templateOgImageFixture,
          "public/images/acme-og.png": customOgImageBytes,
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );
    expect(customLocalPathResult.errors).toEqual([]);

    const externalHttpsResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "public/opengraph-image.png": templateOgImageFixture },
        {
          locales: ["en"],
          ogImage: "https://cdn.acme-industrial.com/opengraph-image.png",
        },
      ),
    );
    expect(externalHttpsResult.errors).toEqual([]);
  });

  it("ignores disabled locale contact metadata when reading locales-config.ts", () => {
    const enOnlyResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["en"]),
        "public/opengraph-image.png": customOgImageBytes,
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our industrial sales team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
        "src/content/pages/es/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contacto", description: "Contenido de referencia para contactar con una empresa B2B.", seo: { title: "Contacto — Sitio de referencia para consultas B2B", description: "Página de contacto de referencia con la información mínima que debe sustituir una empresa real.", ogImage: "/opengraph-image.png" } }, content: "Este sitio de referencia no está listo." };\n',
      }),
    );

    expect(enOnlyResult.errors).toEqual([]);

    const esOnlyResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["es"]),
        "public/opengraph-image.png": customOgImageBytes,
        "src/content/pages/es/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contacto", description: "Contacta con nuestro equipo comercial.", seo: { title: "Contacto — Acme Industrial", description: "Solicita presupuesto a Acme Industrial." } }, content: "Contacta con nuestro equipo técnico." };\n',
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contact", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Reference B2B Inquiry Site", description: "Reference contact page showing the minimum information a future business should replace.", ogImage: "/opengraph-image.png" } }, content: "This reference site is not ready." };\n',
      }),
    );

    expect(esOnlyResult.errors).toEqual([]);
  });

  it("preserves dev, non-strict preview, and warning-only modes without blocking errors", () => {
    const defaultFiles = {
      "public/opengraph-image.png": templateOgImageFixture,
      "src/content/pages/en/contact.ts":
        'export default { slug: "contact", metadata: { title: "Contact", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Acme Industrial", description: "Reference contact page showing the minimum information a future business should replace." } }, content: "Contact our engineering desk." };\n',
    };

    const devResult = validateProductionConfig(
      { NODE_ENV: "development" },
      createIsolatedSiteInput(defaultFiles, { locales: ["en"] }),
    );
    expect(devResult.errors).toEqual([]);
    expect(devResult.warnings).toEqual([]);

    const previewResult = validateProductionConfig(
      { NODE_ENV: "production", APP_ENV: "preview" },
      createIsolatedSiteInput(defaultFiles, { locales: ["en"] }),
    );
    expect(previewResult.errors).toEqual([]);
    expect(previewResult.warnings).toEqual([]);

    const warningOnlyResult = validateProductionConfig(
      {
        NODE_ENV: "production",
        APP_ENV: "preview",
        VALIDATE_PUBLIC_LAUNCH_CONTENT: "true",
      },
      createIsolatedSiteInput(defaultFiles, { locales: ["en"] }),
    );
    expect(warningOnlyResult.errors).toEqual([]);
    expect(warningOnlyResult.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("default.metadata.description"),
        expect.stringContaining("default.metadata.seo.description"),
        expect.stringContaining("brandAssets.ogImage"),
      ]),
    );
  });

  // 与 PR #221 组合对照夹具：派生站仅替换实际对外发布的模板文案和分享图，
  // 保留未渲染的 metadata.author 与未启用语言目录，即可干净通过严格上线门禁。
  it("passes a derived site control fixture composed with PR #221 expectations", () => {
    const controlSite = createIsolatedSiteInput({
      "src/config/paths/locales-config.ts": createLocalesConfigSource(["en"]),
      "public/opengraph-image.png": customOgImageBytes,
      "public/.well-known/security.txt":
        "Contact: mailto:security@acme-industrial.com\nExpires: 2999-01-01T00:00:00.000Z\n",
      "messages/base/en/messages.json": JSON.stringify({
        home: {
          title: "Acme Industrial Valves",
          description: "Precision valves and fluid control systems.",
          metadata: {
            description: "Precision valves and fluid control systems.",
          },
        },
      }),
      "src/content/pages/en/contact.ts":
        'export default { slug: "contact", metadata: { title: "Contact", description: "Speak with Acme Industrial sales engineers.", author: "B2B Inquiry Site Base", seo: { title: "Contact — Acme Industrial", description: "Request technical specifications and commercial quotes from Acme Industrial." } }, content: "Use the inquiry form below to request a quote." };\n',
      "messages/base/es/messages.json": JSON.stringify({
        home: {
          title: "Sitio de consultas B2B",
          description:
            "Un punto de partida para un sitio web empresarial. Visita la página de contacto para preparar una consulta.",
        },
      }),
      "src/content/pages/es/contact.ts":
        'export default { slug: "contact", metadata: { title: "Contacto", description: "Contenido de referencia para contactar con una empresa B2B.", author: "B2B Inquiry Site Base", seo: { title: "Contacto — Sitio de referencia para consultas B2B", description: "Página de contacto de referencia con la información mínima que debe sustituir una empresa real." } }, content: "Este sitio de referencia no está listo para recibir consultas comerciales hasta que su responsable configure el envío y los datos de contacto." };\n',
    });

    const result = validateProductionConfig(strictEnv, controlSite);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  // 同一个模板分享图草稿：未在 pages.config.ts 注册前不误阻断，注册后立即命中严格校验阻断。
  it("does not block an unregistered template share image draft until it is registered in pages.config.ts", () => {
    const pagesConfigPath = "src/config/pages.config.ts";
    const unregisteredPagesConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "contact" },
  { pageType: "privacy", path: "/privacy", navigationKey: null, sitemap: { include: false }, contentSlug: "privacy" },
  { pageType: "terms", path: "/terms", navigationKey: null, sitemap: { include: false }, contentSlug: "terms" },
] as const;\n`;
    const registeredPagesConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "contact" },
  { pageType: "privacy", path: "/privacy", navigationKey: null, sitemap: { include: false }, contentSlug: "privacy" },
  { pageType: "terms", path: "/terms", navigationKey: null, sitemap: { include: false }, contentSlug: "terms" },
  { pageType: "draftCampaign", path: "/draft-campaign", navigationKey: null, sitemap: { include: true }, contentSlug: "draft-campaign" },
] as const;\n`;

    const siteInput = createIsolatedSiteInput(
      {
        [pagesConfigPath]: unregisteredPagesConfig,
        "public/opengraph-image.png": templateOgImageFixture,
        "public/images/acme-og.png": customOgImageBytes,
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
        "src/content/pages/en/draft-campaign.ts":
          'export default { slug: "draft-campaign", metadata: { title: "Draft Campaign", description: "Internal draft campaign.", seo: { title: "Draft Campaign — Acme Industrial", description: "Draft campaign SEO.", ogImage: "/opengraph-image.png" } }, content: "Draft content." };\n',
      },
      { locales: ["en"], ogImage: "/images/acme-og.png" },
    );

    const beforeRegister = validateProductionConfig(strictEnv, siteInput);
    expect(beforeRegister.errors).toEqual([]);

    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 更新同一临时测试夹具中的页面注册表
    writeFileSync(
      path.join(siteInput.rootDir, pagesConfigPath),
      registeredPagesConfig,
    );

    const afterRegister = validateProductionConfig(strictEnv, siteInput);
    expect(afterRegister.errors).toHaveLength(1);
    expect(afterRegister.errors[0]).toContain(
      "src/content/pages/en/draft-campaign.ts",
    );
    expect(afterRegister.errors[0]).toContain("default.metadata.seo.ogImage");
    expect(afterRegister.errors[0]).toContain("public/opengraph-image.png");
    expect(afterRegister.errors.every(isSentinelBlocker)).toBe(true);
  });

  // 自定义 contact contentSlug 时，仍按 pages.config.ts 的 pageType="contact" 识别并校验。
  it("validates default contact metadata for a registered contact page with a custom contentSlug", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "src/config/pages.config.ts": `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/get-in-touch", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "get-in-touch" },
] as const;\n`,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/get-in-touch.ts":
            'export default { slug: "get-in-touch", metadata: { title: "Contact", description: "Reference contact content for a B2B inquiry site.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("src/content/pages/en/get-in-touch.ts");
    expect(result.errors[0]).toContain("default.metadata.description");
    expect(result.errors.every(isSentinelBlocker)).toBe(true);
  });

  // 未注册草稿页不误阻断占位扫描；注册后与自定义 contact contentSlug 均必须命中阻断。
  it("scopes content page placeholder checks to registered pages in pages.config.ts", () => {
    const pagesConfigPath = "src/config/pages.config.ts";
    const unregisteredConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/reach-us", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "reach-us" },
] as const;\n`;
    const registeredConfig = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/reach-us", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "reach-us" },
  { pageType: "draftLegal", path: "/draft-legal", navigationKey: null, sitemap: { include: false }, contentSlug: "draft-legal" },
] as const;\n`;

    const siteInput = createIsolatedSiteInput(
      {
        [pagesConfigPath]: unregisteredConfig,
        "public/images/acme-og.png": customOgImageBytes,
        "src/content/pages/en/reach-us.ts":
          'export default { slug: "reach-us", content: "Contact our engineering desk." };\n',
        "src/content/pages/en/draft-legal.ts":
          'export const page = { title: "Terms — to be completed", content: "These terms are incomplete." };\n',
      },
      { locales: ["en"], ogImage: "/images/acme-og.png" },
    );

    expect(validateProductionConfig(strictEnv, siteInput).errors).toEqual([]);

    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 更新同一临时测试夹具中的页面注册表
    writeFileSync(
      path.join(siteInput.rootDir, pagesConfigPath),
      registeredConfig,
    );

    const registeredResult = validateProductionConfig(strictEnv, siteInput);
    expect(registeredResult.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("src/content/pages/en/draft-legal.ts"),
      ]),
    );
    expect(registeredResult.errors.every(isSentinelBlocker)).toBe(true);

    // 自定义 contact contentSlug 保留未就绪模板正文时，仍须按 pageType="contact" 拦截。
    const customContactResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          [pagesConfigPath]: unregisteredConfig,
          "public/images/acme-og.png": customOgImageBytes,
          "src/content/pages/en/reach-us.ts":
            'export default { slug: "reach-us", content: "This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
        },
        { locales: ["en"], ogImage: "/images/acme-og.png" },
      ),
    );
    expect(customContactResult.errors).toHaveLength(1);
    expect(customContactResult.errors[0]).toContain(
      "src/content/pages/en/reach-us.ts",
    );
    expect(customContactResult.errors[0]).toContain("default.content");
  });

  // 严格模式下精确拦截默认 starter 站点描述泄露到 /llms.txt，不误伤正常业务描述。
  it("blocks the exact default starter SITE_CONFIG.description in strict mode without false positives", () => {
    const baseInput = createReadyInput();
    const leakedResult = validateProductionConfig(strictEnv, {
      ...baseInput,
      locales: ["en"],
      publicLaunch: {
        SINGLE_SITE_CONFIG: {
          ...baseInput.publicLaunch.SINGLE_SITE_CONFIG,
          description:
            "Neutral B2B inquiry reference site that must be replaced before launch",
        },
      },
    });

    expect(leakedResult.errors).toEqual([
      expect.stringContaining("SITE_CONFIG.description"),
    ]);
    expect(leakedResult.errors.every(isSentinelBlocker)).toBe(true);

    const whitespaceVariantResult = validateProductionConfig(strictEnv, {
      ...baseInput,
      locales: ["en"],
      publicLaunch: {
        SINGLE_SITE_CONFIG: {
          ...baseInput.publicLaunch.SINGLE_SITE_CONFIG,
          description:
            "  neutral  B2B inquiry reference site\nthat must be replaced before launch  ",
        },
      },
    });
    expect(whitespaceVariantResult.errors).toEqual([
      expect.stringContaining("SITE_CONFIG.description"),
    ]);

    const realBusinessResult = validateProductionConfig(strictEnv, {
      ...baseInput,
      locales: ["en"],
      publicLaunch: {
        SINGLE_SITE_CONFIG: {
          ...baseInput.publicLaunch.SINGLE_SITE_CONFIG,
          description:
            "Neutral B2B engineering reference catalog for custom industrial valves.",
        },
      },
    });
    expect(realBusinessResult.errors).toEqual([]);
  });

  // 按 static-pages.ts 实际注册对象校验：别名模块模板图必须报错，同名干净草稿不能掩盖，换成品牌图通过，未注册草稿不阻断。
  it("validates actual published objects from static-pages.ts even when page module filenames are aliased", () => {
    const aliasModulePath = "src/content/pages/en/privacy-policy-v2.ts";
    const sameNameDraftPath = "src/content/pages/en/privacy.ts";
    const staticPagesSource = `import contactPage from "@/content/pages/en/contact";
import privacyPage from "@/content/pages/en/privacy-policy-v2";
import termsPage from "@/content/pages/en/terms";

const STATIC_PAGES = {
  en: { contact: contactPage, privacy: privacyPage, terms: termsPage },
};

export function getOptionalStaticPage(slug: string, locale: string) {
  return Object.hasOwn(STATIC_PAGES, locale) ? STATIC_PAGES[locale as keyof typeof STATIC_PAGES]?.[slug as "contact" | "privacy" | "terms"] : undefined;
}

export { STATIC_PAGES };
`;
    const pagesConfigSource = `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "contact" },
  { pageType: "privacy", path: "/privacy", navigationKey: null, sitemap: { include: false }, contentSlug: "privacy" },
  { pageType: "terms", path: "/terms", navigationKey: null, sitemap: { include: false }, contentSlug: "terms" },
] as const;\n`;

    const siteInput = createIsolatedSiteInput(
      {
        "src/config/pages.config.ts": pagesConfigSource,
        "src/lib/content/static-pages.ts": staticPagesSource,
        "public/opengraph-image.png": templateOgImageFixture,
        "public/images/acme-og.png": customOgImageBytes,
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", metadata: { title: "Contact", description: "Reach our engineering team.", seo: { title: "Contact — Acme Industrial", description: "Request a quote from Acme Industrial." } }, content: "Contact our engineering desk." };\n',
        [aliasModulePath]:
          'export default { slug: "privacy", metadata: { title: "Privacy Policy", description: "How Acme handles buyer data.", seo: { title: "Privacy — Acme Industrial", description: "Acme privacy policy.", ogImage: "/opengraph-image.png" } }, content: "We retain inquiry records for 24 months." };\n',
        "src/content/pages/en/terms.ts":
          'export default { slug: "terms", metadata: { title: "Terms", description: "Commercial terms." }, content: "Standard B2B sales terms." };\n',
        "src/content/pages/en/unregistered-draft.ts":
          'export default { slug: "unregistered-draft", metadata: { title: "Privacy policy — to be completed", seo: { ogImage: "/opengraph-image.png" } }, content: "This privacy policy is incomplete." };\n',
      },
      { locales: ["en"], ogImage: "/images/acme-og.png" },
    );

    const aliasTemplateResult = validateProductionConfig(strictEnv, siteInput);
    expect(aliasTemplateResult.errors).toHaveLength(1);
    expect(aliasTemplateResult.errors[0]).toContain(aliasModulePath);
    expect(aliasTemplateResult.errors[0]).toContain("locale: en");
    expect(aliasTemplateResult.errors[0]).toContain("metadata.seo.ogImage");
    expect(aliasTemplateResult.errors[0]).toContain(
      "public/opengraph-image.png",
    );
    expect(aliasTemplateResult.errors.every(isSentinelBlocker)).toBe(true);

    // 同名干净草稿文件不能掩盖真实已发布别名模块中的模板分享图。
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入同一临时测试夹具
    writeFileSync(
      path.join(siteInput.rootDir, sameNameDraftPath),
      'export default { slug: "privacy", metadata: { title: "Privacy Policy", seo: { ogImage: "/images/acme-og.png" } }, content: "Clean same-name draft." };\n',
    );
    const maskedAttemptResult = validateProductionConfig(strictEnv, siteInput);
    expect(maskedAttemptResult.errors).toHaveLength(1);
    expect(maskedAttemptResult.errors[0]).toContain(aliasModulePath);
    expect(maskedAttemptResult.errors[0]).toContain(
      "public/opengraph-image.png",
    );

    // 真实别名模块改为品牌分享图后通过，未注册草稿仍不阻断。
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 更新同一临时测试夹具
    writeFileSync(
      path.join(siteInput.rootDir, aliasModulePath),
      'export default { slug: "privacy", metadata: { title: "Privacy Policy", description: "How Acme handles buyer data.", seo: { title: "Privacy — Acme Industrial", description: "Acme privacy policy.", ogImage: "/images/acme-og.png" } }, content: "We retain inquiry records for 24 months." };\n',
    );
    expect(validateProductionConfig(strictEnv, siteInput).errors).toEqual([]);

    // 真实别名模块含模板占位文案时，同名干净草稿同样不能掩盖占位检查。
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 更新同一临时测试夹具
    writeFileSync(
      path.join(siteInput.rootDir, aliasModulePath),
      'export default { slug: "privacy", metadata: { title: "Privacy Policy", seo: { ogImage: "/images/acme-og.png" } }, content: "This privacy policy is incomplete." };\n',
    );
    const aliasPlaceholderResult = validateProductionConfig(
      strictEnv,
      siteInput,
    );
    expect(aliasPlaceholderResult.errors).toEqual([
      expect.stringContaining(aliasModulePath),
    ]);
    expect(aliasPlaceholderResult.errors.every(isSentinelBlocker)).toBe(true);
  });
});
