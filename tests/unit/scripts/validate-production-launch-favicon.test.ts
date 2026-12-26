import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { READY_PUBLIC_LAUNCH_FIXTURE } from "./production-config-fixtures";
import {
  isSentinelBlocker,
  validateProductionConfig,
} from "../../../scripts/quality/checks/production-config.js";

const FIXTURE_PREFIX = "b2b-inquiry-launch-favicon-";
const MIN_PEPPER_LENGTH = 32;

// 独立固化的模板默认 src/app/icon.svg 字节样本，不读取仓库实时文件，
// 避免派生站合法替换或移除 src/app/icon.svg 时破坏单元测试。
const TEMPLATE_APP_ICON_BYTES = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#0f2742" />
  <path
    d="M136 338V174h72c55 0 88 27 88 71 0 45-33 72-88 72h-28v21h-44Zm44-61h27c29 0 44-10 44-32 0-21-15-31-44-31h-27v63Z"
    fill="#f7fafc"
  />
  <path d="m309 174 67 82-67 82h56l67-82-67-82h-56Z" fill="#31b6a6" />
</svg>
`,
  "utf8",
);

const CUSTOM_APP_ICON_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#1e40af" /></svg>\n',
  "utf8",
);

const CUSTOM_PNG_ICON_BYTES = Buffer.from("custom-acme-icon-png-bytes");

function createValidProductionEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    DEPLOYMENT_PLATFORM: "cloudflare",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "upstash-token",
    RATE_LIMIT_PEPPER: "a".repeat(MIN_PEPPER_LENGTH),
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
  options?: { favicon?: string },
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

  const publicLaunch =
    options?.favicon !== undefined
      ? {
          SINGLE_SITE_CONFIG: {
            ...READY_PUBLIC_LAUNCH_FIXTURE.SINGLE_SITE_CONFIG,
            brandAssets: {
              ...READY_PUBLIC_LAUNCH_FIXTURE.SINGLE_SITE_CONFIG.brandAssets,
              favicon: options.favicon,
            },
          },
        }
      : READY_PUBLIC_LAUNCH_FIXTURE;

  return {
    rootDir,
    publicLaunch,
    locales: ["en"],
  };
}

describe("starter src/app/icon.svg strict launch guard", () => {
  const strictEnv: NodeJS.ProcessEnv = {
    ...createValidProductionEnv(),
    APP_ENV: "production",
    PUBLIC_LAUNCH_STRICT: "true",
  };

  // App Router 直接对外暴露 src/app/icon.svg，无论 brandAssets.favicon 如何配置都必须拦截模板字节。
  it("blocks starter src/app/icon.svg bytes in strict mode regardless of brandAssets.favicon", () => {
    const defaultConfigResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/app/icon.svg": TEMPLATE_APP_ICON_BYTES,
      }),
    );

    expect(defaultConfigResult.errors).toHaveLength(1);
    expect(defaultConfigResult.errors[0]).toContain("src/app/icon.svg");
    expect(defaultConfigResult.errors[0]).toContain(
      "is not public-launch ready",
    );
    expect(defaultConfigResult.errors.every(isSentinelBlocker)).toBe(true);

    const customFaviconConfigResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput(
        { "src/app/icon.svg": TEMPLATE_APP_ICON_BYTES },
        { favicon: "/custom-favicon.png" },
      ),
    );

    expect(customFaviconConfigResult.errors).toHaveLength(1);
    expect(customFaviconConfigResult.errors[0]).toContain("src/app/icon.svg");
    expect(customFaviconConfigResult.errors.every(isSentinelBlocker)).toBe(
      true,
    );
  });

  it("allows valid custom SVG bytes at src/app/icon.svg", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/app/icon.svg": CUSTOM_APP_ICON_BYTES,
      }),
    );

    expect(result.errors).toEqual([]);
  });

  // 派生站改用 icon.png、favicon.ico 或不提供 src/app/icon.svg 时不误阻断。
  it("allows absent src/app/icon.svg when using another Next.js icon convention", () => {
    const iconPngResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/app/icon.png": CUSTOM_PNG_ICON_BYTES,
      }),
    );
    expect(iconPngResult.errors).toEqual([]);

    const faviconIcoResult = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "src/app/favicon.ico": CUSTOM_PNG_ICON_BYTES,
      }),
    );
    expect(faviconIcoResult.errors).toEqual([]);
  });

  // 位于非 src/app/icon.svg 路径的未对外发布模板图标文件不误阻断。
  it("does not block unused template icon bytes located outside src/app/icon.svg", () => {
    const result = validateProductionConfig(
      strictEnv,
      createIsolatedSiteInput({
        "public/icon.svg": TEMPLATE_APP_ICON_BYTES,
        "public/unused/template-icon.svg": TEMPLATE_APP_ICON_BYTES,
        "src/app/icon.svg": CUSTOM_APP_ICON_BYTES,
      }),
    );

    expect(result.errors).toEqual([]);
  });

  // 普通开发模式、非严格预览模式以及仅告警模式在保留模板图标时均不阻断。
  it("preserves dev, non-strict preview, and warning-only modes with starter src/app/icon.svg", () => {
    const input = createIsolatedSiteInput({
      "src/app/icon.svg": TEMPLATE_APP_ICON_BYTES,
    });

    const devResult = validateProductionConfig(
      { NODE_ENV: "development" },
      input,
    );
    expect(devResult.errors).toEqual([]);
    expect(devResult.warnings).toEqual([]);

    const previewResult = validateProductionConfig(
      { NODE_ENV: "production", APP_ENV: "preview" },
      input,
    );
    expect(previewResult.errors).toEqual([]);
    expect(previewResult.warnings).toEqual([]);

    const warningOnlyResult = validateProductionConfig(
      {
        NODE_ENV: "production",
        APP_ENV: "preview",
        VALIDATE_PUBLIC_LAUNCH_CONTENT: "true",
      },
      input,
    );
    expect(warningOnlyResult.errors).toEqual([]);
    expect(warningOnlyResult.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("src/app/icon.svg")]),
    );
  });
});
