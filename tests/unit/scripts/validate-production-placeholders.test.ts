import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { READY_PUBLIC_LAUNCH_FIXTURE } from "./production-config-fixtures";
import {
  isSentinelBlocker,
  validateProductionConfig,
} from "../../../scripts/quality/checks/production-config.js";

const FIXTURE_PREFIX = "b2b-inquiry-placeholders-";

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

// 其余上线信息全部就绪，只变动被扫描的文件，失败必定来自占位扫描。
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

describe("template placeholder files", () => {
  const strictEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };
  const readyFiles: Record<string, string> = {
    "messages/base/en/messages.json": JSON.stringify(
      { home: { metadata: { description: "Valves made to order." } } },
      null,
      2,
    ),
    "messages/base/es/messages.json": JSON.stringify(
      { home: { metadata: { description: "Válvulas a medida." } } },
      null,
      2,
    ),
    "src/content/pages/en/privacy.ts":
      'export const page = { title: "Privacy policy", content: "We keep inquiries for 24 months." };\n',
    "src/content/pages/es/terms.ts":
      'export const page = { title: "Términos", content: "Condiciones de uso del sitio." };\n',
    "public/.well-known/security.txt":
      "Contact: mailto:security@acme-industrial.com\nExpires: 2999-01-01T00:00:00.000Z\n",
    ".env.production":
      "NEXT_PUBLIC_SITE_URL=https://acme-industrial.com\nNEXT_PUBLIC_TURNSTILE_SITE_KEY=0x4AAAAAAAOwnerSiteKey\n",
  };

  function inputWithFiles(overrides: Record<string, string> = {}) {
    const input = createReadyInput();
    for (const [file, content] of Object.entries({
      ...readyFiles,
      ...overrides,
    })) {
      const filePath = path.join(input.rootDir, file);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
      mkdirSync(path.dirname(filePath), { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 同上
      writeFileSync(filePath, content);
    }
    return input;
  }

  it("passes owner-ready messages, legal pages, security.txt and .env.production", () => {
    const result = validateProductionConfig(strictEnv, inputWithFiles());

    expect(result.errors).toEqual([]);
  });

  it("accepts a mailto security.txt Contact with header fields", () => {
    const result = validateProductionConfig(
      strictEnv,
      inputWithFiles({
        "public/.well-known/security.txt":
          "Contact: mailto:security@acme-industrial.com?subject=Security\nExpires: 2999-01-01T00:00:00.000Z\n",
      }),
    );

    expect(result.errors).toEqual([]);
  });

  it("accepts an https security.txt Contact", () => {
    const result = validateProductionConfig(
      strictEnv,
      inputWithFiles({
        "public/.well-known/security.txt":
          "Contact: https://acme-industrial.com/security\nExpires: 2999-01-01T00:00:00.000Z\n",
      }),
    );

    expect(result.errors).toEqual([]);
  });

  // 只拦模板占位本身：正常条款里的相同短语、不会输出的注释都不能阻断上线。
  it.each([
    {
      file: "src/content/pages/en/terms.ts",
      content:
        'export const page = { content: "Payment is to be completed within 30 days of invoice." };',
    },
    {
      file: "src/content/pages/es/terms.ts",
      content:
        'export const page = { content: "Los pedidos pendientes de completar se facturan a fin de mes." };',
    },
    {
      file: "src/content/pages/en/terms.ts",
      content:
        '// Previous template title: Terms — to be completed\nexport const page = { title: "Terms" };',
    },
    {
      file: "src/content/pages/en/terms.ts",
      content:
        '/**\n * Previous template title: Terms — to be completed\n */\nexport default { content: "Payment is due within 30 days." };',
    },
    {
      file: "src/content/pages/en/terms.ts",
      content:
        'export default { content: "Payment is due within 30 days." }; // Previous template title: Terms — to be completed',
    },
    {
      file: ".env.production",
      content:
        "# Was https://example.invalid before launch\nNEXT_PUBLIC_SITE_URL=https://acme-industrial.com\n",
    },
  ])("passes owner text in $file: $content", ({ file, content }) => {
    const result = validateProductionConfig(
      strictEnv,
      inputWithFiles({ [file]: content }),
    );

    expect(result.errors).toEqual([]);
  });

  it.each([
    {
      file: "messages/base/en/messages.json",
      content:
        '{ "description": "A non-production B2B inquiry reference site." }',
    },
    {
      file: "messages/base/es/messages.json",
      content: '{ "title": "{siteName} - Plantilla de consultas B2B" }',
    },
    {
      file: "src/content/pages/en/privacy.ts",
      content:
        'export const page = { title: "Privacy policy — to be completed" };',
    },
    {
      file: "src/content/pages/en/terms.ts",
      content:
        'export default {\n/* Legal title */ title: "Terms — to be completed",\ncontent: "Payment is due within 30 days." };',
    },
    {
      file: "src/content/pages/en/terms.ts",
      content: "export default { title: ",
    },
    {
      file: "src/content/pages/en/terms.ts",
      content:
        'export const page = { title: "Terms of sale", content: `\nThese terms are incomplete. Replace this placeholder with real terms.\n` };',
    },
    {
      file: "src/content/pages/en/privacy.ts",
      content:
        'export const page = { title: "Privacy policy", content: `\nThis privacy policy is incomplete.\n` };',
    },
    {
      file: "src/content/pages/es/terms.ts",
      content:
        'export const page = { description: "Texto provisional incompleto." };',
    },
    {
      file: "src/content/pages/es/terms.ts",
      content:
        'export const page = { title: "Condiciones — pendientes de completar" };',
    },
    {
      file: "src/content/pages/es/terms.ts",
      content:
        'export const page = { title: "Condiciones", content: `\nEstas condiciones están incompletas.\n` };',
    },
    {
      file: "src/content/pages/es/privacy.ts",
      content:
        'export const page = { title: "Privacidad", content: `\nEsta política de privacidad está incompleta.\n` };',
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: mailto:security@example.invalid\nExpires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: mailto:security@acme-industrial.com\nExpires: 2001-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content: "Contact: mailto:security@acme-industrial.com\n",
    },
    // RFC 9116 要求至少一个可用的 Contact；保留域名同样联系不上。
    {
      file: "public/.well-known/security.txt",
      content: "Expires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: http://acme-industrial.com/security\nExpires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: mailto:security@acme-industrial.test\nExpires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: https://10.0.0.1/security\nExpires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: "public/.well-known/security.txt",
      content:
        "Contact: mailto:security@10.0.0.1\nExpires: 2999-01-01T00:00:00.000Z\n",
    },
    {
      file: ".env.production",
      content: "NEXT_PUBLIC_SITE_URL=https://example.invalid\n",
    },
    {
      file: ".env.production",
      content: "NEXT_PUBLIC_TURNSTILE_SITE_KEY=0x4AAAAAADvC8KDbJ54402pb\n",
    },
  ])(
    "blocks a template placeholder in $file: $content",
    ({ file, content }) => {
      const result = validateProductionConfig(
        strictEnv,
        inputWithFiles({ [file]: content }),
      );

      expect(result.errors).toEqual([expect.stringContaining(file)]);
      expect(result.errors.every(isSentinelBlocker)).toBe(true);
    },
  );

  // 门禁进程的 NODE_ENV 由 workflow 固定为 production，Worker 真正拿到的是这里的 vars。
  it.each([
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "0x4AAAAAADvC8KDbJ54402pb"],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA"],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "3x00000000000000000000FF"],
    ["TURNSTILE_SECRET_KEY", "2x0000000000000000000000000000000AA"],
    ["NODE_ENV", "development"],
    ["NODE_ENV", "test"],
    ["TURNSTILE_BYPASS", "true"],
  ])("blocks %s=%s in wrangler production vars", (key, value) => {
    const input = inputWithFiles();
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
    writeFileSync(
      path.join(input.rootDir, "wrangler.jsonc"),
      JSON.stringify({
        name: "reference-site",
        env: {
          production: {
            vars: {
              NEXT_PUBLIC_SITE_URL: "https://reference-site.com",
              NEXT_PUBLIC_BASE_URL: "https://reference-site.com",
              TURNSTILE_ALLOWED_HOSTS: "reference-site.com",
              [key]: value,
            },
          },
        },
      }),
    );

    const result = validateProductionConfig(strictEnv, input);

    expect(result.errors).toEqual([
      expect.stringContaining(`env.production.vars.${key}`),
    ]);
  });

  it.each(["verbose", " "])(
    "blocks LOG_LEVEL=%j in wrangler production vars",
    (logLevel) => {
      const input = inputWithFiles();
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
      writeFileSync(
        path.join(input.rootDir, "wrangler.jsonc"),
        JSON.stringify({
          name: "reference-site",
          env: {
            production: {
              vars: {
                NEXT_PUBLIC_SITE_URL: "https://reference-site.com",
                NEXT_PUBLIC_BASE_URL: "https://reference-site.com",
                TURNSTILE_ALLOWED_HOSTS: "reference-site.com",
                LOG_LEVEL: logLevel,
              },
            },
          },
        }),
      );

      const result = validateProductionConfig(strictEnv, input);

      expect(result.errors).toEqual([expect.stringContaining("LOG_LEVEL")]);
    },
  );
});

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
});
