import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

// 为隔离临时目录生成独立的语言配置，避免回落到仓库实时 i18n-locales.config.js，
// 导致单语派生站或更改默认语言后误影响占位扫描测试。
function createLocalesConfigSource(locales: readonly string[]) {
  return `export const LOCALES_CONFIG = Object.freeze({ locales: Object.freeze(${JSON.stringify(locales)} as const), defaultLocale: ${JSON.stringify(locales[0])} as const } as const);\n`;
}

describe("template placeholder files", () => {
  const strictEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };
  const readyFiles: Record<string, string> = {
    "src/config/paths/locales-config.ts": createLocalesConfigSource([
      "en",
      "es",
    ]),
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

  // 单语隔离夹具：仅扫描该夹具启用的语言，未启用语言的残余法务占位文件不误报，
  // 而启用的第三语言（如 fr）若含模板占位仍须阻断。
  it("scopes placeholder file scanning to the fixture's enabled locales", () => {
    const enOnlyWithResidualEs = validateProductionConfig(
      strictEnv,
      inputWithFiles({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["en"]),
        "src/content/pages/es/terms.ts":
          'export const page = { title: "Condiciones — pendientes de completar" };',
      }),
    );
    expect(enOnlyWithResidualEs.errors).toEqual([]);

    const esOnlyWithResidualEn = validateProductionConfig(
      strictEnv,
      inputWithFiles({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["es"]),
        "src/content/pages/en/privacy.ts":
          'export const page = { title: "Privacy policy — to be completed" };',
      }),
    );
    expect(esOnlyWithResidualEn.errors).toEqual([]);

    const frBlocked = validateProductionConfig(
      strictEnv,
      inputWithFiles({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["fr"]),
        "messages/base/fr/messages.json": JSON.stringify({
          description: "A non-production B2B inquiry reference site.",
        }),
      }),
    );
    expect(frBlocked.errors).toEqual([
      expect.stringContaining("messages/base/fr/messages.json"),
    ]);
    expect(frBlocked.errors.every(isSentinelBlocker)).toBe(true);
  });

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

describe("default home and contact template copy guard", () => {
  const strictEnv: NodeJS.ProcessEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };

  function createIsolatedSiteInput(
    files: Record<string, string>,
    locales?: readonly string[],
  ) {
    const input = createReadyInput();
    for (const [file, content] of Object.entries(files)) {
      const filePath = path.join(input.rootDir, file);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
      mkdirSync(path.dirname(filePath), { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 同上
      writeFileSync(filePath, content);
    }
    return locales ? { ...input, locales } : input;
  }

  it.each([
    {
      label: "en default home.title",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.title",
      content: JSON.stringify({
        home: {
          title: "B2B inquiry site",
          description: "Industrial valves made to order.",
        },
      }),
    },
    {
      label: "en default home.title with extra whitespace and case change",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.title",
      content: JSON.stringify({
        home: {
          title: "  b2b   inquiry site  ",
          description: "Industrial valves made to order.",
        },
      }),
    },
    {
      label: "es default home.title",
      locale: "es",
      file: "messages/base/es/messages.json",
      field: "home.title",
      content: JSON.stringify({
        home: {
          title: "Sitio de consultas B2B",
          description: "Válvulas industriales a medida.",
        },
      }),
    },
    {
      label: "en default home.description",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.description",
      content: JSON.stringify({
        home: {
          title: "Acme Industrial Valves",
          description:
            "A starting point for a business website. Visit the contact page to prepare an inquiry.",
        },
      }),
    },
    {
      label:
        "en default home.description with extra whitespace and case change",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.description",
      content: JSON.stringify({
        home: {
          title: "Acme Industrial Valves",
          description:
            "  a   Starting Point for a Business Website.\n  Visit the contact page to prepare an inquiry.  ",
        },
      }),
    },
    {
      label: "es default home.description",
      locale: "es",
      file: "messages/base/es/messages.json",
      field: "home.description",
      content: JSON.stringify({
        home: {
          title: "Válvulas Industriales Acme",
          description:
            "Un punto de partida para un sitio web empresarial. Visita la página de contacto para preparar una consulta.",
        },
      }),
    },
    {
      label: "en unready contact page body copy",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "Use the **[inquiry form](/contact#inquiry)** below. This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
    },
    {
      label:
        "en unready contact page body copy with extra whitespace and case change",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "Use the form below.\\n\\n  THIS   REFERENCE SITE IS NOT READY TO RECEIVE BUSINESS INQUIRIES\\nuntil its owner configures delivery and contact details.  " };\n',
    },
    {
      label: "es unready contact page body copy",
      locale: "es",
      file: "src/content/pages/es/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "Utiliza el **[formulario de consulta](/contact#inquiry)**. Este sitio de referencia no está listo para recibir consultas comerciales hasta que su responsable configure el envío y los datos de contacto." };\n',
    },
  ])(
    "blocks $label for enabled locale $locale and reports locale and field path",
    ({ locale, file, field, content }) => {
      const result = validateProductionConfig(
        strictEnv,
        createIsolatedSiteInput({ [file]: content }, [locale]),
      );

      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain(file);
      expect(result.errors[0]).toContain(`locale: ${locale}`);
      expect(result.errors[0]).toContain(field);
      expect(result.errors.every(isSentinelBlocker)).toBe(true);
    },
  );

  it.each([
    {
      label: "enabled es retaining English default home.title",
      locale: "es",
      file: "messages/base/es/messages.json",
      field: "home.title",
      content: JSON.stringify({
        home: {
          title: "B2B inquiry site",
          description: "Válvulas industriales a medida.",
        },
      }),
    },
    {
      label: "enabled es retaining English default home.description",
      locale: "es",
      file: "messages/base/es/messages.json",
      field: "home.description",
      content: JSON.stringify({
        home: {
          title: "Válvulas Industriales Acme",
          description:
            "A starting point for a business website. Visit the contact page to prepare an inquiry.",
        },
      }),
    },
    {
      label: "enabled es retaining English unready contact page copy",
      locale: "es",
      file: "src/content/pages/es/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "Use the **[inquiry form](/contact#inquiry)** below. This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
    },
    {
      label: "enabled en retaining Spanish default home.title",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.title",
      content: JSON.stringify({
        home: {
          title: "Sitio de consultas B2B",
          description: "Industrial valves made to order.",
        },
      }),
    },
    {
      label: "enabled en retaining Spanish default home.description",
      locale: "en",
      file: "messages/base/en/messages.json",
      field: "home.description",
      content: JSON.stringify({
        home: {
          title: "Acme Industrial Valves",
          description:
            "Un punto de partida para un sitio web empresarial. Visita la página de contacto para preparar una consulta.",
        },
      }),
    },
    {
      label: "enabled en retaining Spanish unready contact page copy",
      locale: "en",
      file: "src/content/pages/en/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "Utiliza el **[formulario de consulta](/contact#inquiry)**. Este sitio de referencia no está listo para recibir consultas comerciales hasta que su responsable configure el envío y los datos de contacto." };\n',
    },
    {
      label: "enabled fr retaining English unready contact page copy",
      locale: "fr",
      file: "src/content/pages/fr/contact.ts",
      field: "default.content",
      content:
        'export default { slug: "contact", content: "This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
    },
  ])(
    "blocks cross-locale leftover template copy ($label) and reports enabled directory locale and field path",
    ({ locale, file, field, content }) => {
      const result = validateProductionConfig(
        strictEnv,
        createIsolatedSiteInput({ [file]: content }, [locale]),
      );

      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain(file);
      expect(result.errors[0]).toContain(`locale: ${locale}`);
      expect(result.errors[0]).toContain(field);
      expect(result.errors.every(isSentinelBlocker)).toBe(true);
    },
  );

  it("allows normal business copy containing similar or contiguous phrases without false positives", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        {
          "messages/base/en/messages.json": JSON.stringify({
            home: {
              title: "Acme B2B inquiry site",
              description:
                "Looking for a starting point for a business website redesign? Request a technical audit.",
            },
          }),
          "messages/base/es/messages.json": JSON.stringify({
            home: {
              title: "Sitio de consultas B2B de Aceros Norte",
              description:
                "¿Buscas un punto de partida para un sitio web empresarial moderno? Solicita una auditoría técnica.",
            },
          }),
          "src/content/pages/en/contact.ts":
            '// Previously: This reference site is not ready to receive business inquiries until its owner configures delivery and contact details.\nexport default { slug: "contact", content: "Use the inquiry form below. Unlike a demo where this reference site is not ready to receive business inquiries, our engineering team answers every quote request within one business day." };\n',
          "src/content/pages/es/contact.ts":
            'export default { slug: "contact", content: "Utiliza el formulario de consulta. A diferencia de una demo donde este sitio de referencia no está listo para recibir consultas comerciales, nuestro equipo técnico responde en 24 horas." };\n',
        },
        ["en", "es"],
      ),
    );

    expect(result.errors).toEqual([]);
  });

  // 从站点根目录的 locales-config.ts 读取启用语言：未启用语言的残余模板文件不能误报。
  it("ignores residual template files in disabled locales for single-locale sites", () => {
    const enOnlyResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["en"]),
        "messages/base/en/messages.json": JSON.stringify({
          home: {
            title: "Acme Industrial Valves",
            description: "Precision valves and fluid control systems.",
          },
        }),
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", content: "Contact our engineering desk for quotations." };\n',
        "messages/base/es/messages.json": JSON.stringify({
          home: {
            metadata: {
              description:
                "Un sitio de referencia de consultas B2B no destinado a producción.",
            },
            title: "Sitio de consultas B2B",
            description:
              "Un punto de partida para un sitio web empresarial. Visita la página de contacto para preparar una consulta.",
          },
        }),
        "src/content/pages/es/contact.ts":
          'export default { slug: "contact", content: "Este sitio de referencia no está listo para recibir consultas comerciales hasta que su responsable configure el envío y los datos de contacto." };\n',
      }),
    );

    expect(enOnlyResult.errors).toEqual([]);

    const esOnlyResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["es"]),
        "messages/base/es/messages.json": JSON.stringify({
          home: {
            title: "Válvulas Industriales Acme",
            description: "Válvulas de precisión para industria pesada.",
          },
        }),
        "src/content/pages/es/contact.ts":
          'export default { slug: "contact", content: "Contacta con nuestro equipo técnico para presupuestos." };\n',
        "messages/base/en/messages.json": JSON.stringify({
          home: {
            title: "B2B inquiry site",
            description:
              "A starting point for a business website. Visit the contact page to prepare an inquiry.",
          },
        }),
        "src/content/pages/en/contact.ts":
          'export default { slug: "contact", content: "This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
      }),
    );

    expect(esOnlyResult.errors).toEqual([]);
  });

  it("does not require en or es to exist when a site enables another locale", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/config/paths/locales-config.ts": createLocalesConfigSource(["fr"]),
        "messages/base/fr/messages.json": JSON.stringify({
          home: {
            title: "Vannes Industrielles Acme",
            description: "Solutions de contrôle de fluides pour l'industrie.",
          },
        }),
        "src/content/pages/fr/contact.ts":
          'export default { slug: "contact", content: "Contactez notre équipe commerciale." };\n',
      }),
    );

    expect(result.errors).toEqual([]);
  });

  it("preserves default dev mode and non-strict mode without blocking errors", () => {
    const defaultTemplateFiles = {
      "messages/base/en/messages.json": JSON.stringify({
        home: {
          title: "B2B inquiry site",
          description:
            "A starting point for a business website. Visit the contact page to prepare an inquiry.",
        },
      }),
      "src/content/pages/en/contact.ts":
        'export default { slug: "contact", content: "This reference site is not ready to receive business inquiries until its owner configures delivery and contact details." };\n',
    };

    const devResult = validateProductionConfig(
      { NODE_ENV: "development" },
      createIsolatedSiteInput(defaultTemplateFiles, ["en"]),
    );
    expect(devResult.errors).toEqual([]);
    expect(devResult.warnings).toEqual([]);

    const nonStrictPreviewResult = validateProductionConfig(
      { NODE_ENV: "production", APP_ENV: "preview" },
      createIsolatedSiteInput(defaultTemplateFiles, ["en"]),
    );
    expect(nonStrictPreviewResult.errors).toEqual([]);
    expect(nonStrictPreviewResult.warnings).toEqual([]);

    const warningOnlyResult = validateProductionConfig(
      {
        NODE_ENV: "production",
        APP_ENV: "preview",
        VALIDATE_PUBLIC_LAUNCH_CONTENT: "true",
      },
      createIsolatedSiteInput(defaultTemplateFiles, ["en"]),
    );
    expect(warningOnlyResult.errors).toEqual([]);
    expect(warningOnlyResult.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("home.title"),
        expect.stringContaining("home.description"),
        expect.stringContaining("default.content"),
      ]),
    );
  });
});
