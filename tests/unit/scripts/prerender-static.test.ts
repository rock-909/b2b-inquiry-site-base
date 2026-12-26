import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { collectPrerenderStaticFindings } from "../../../scripts/quality/checks/prerender-static.js";

const FIXTURE_PREFIX = "prerender-static-";
const DEFAULT_LOCALE: string = LOCALES_CONFIG.defaultLocale;
const EXPECTED_OG_IMAGE_URL = "https://example.invalid/opengraph-image.png";

function collectFindings(
  options: Parameters<typeof collectPrerenderStaticFindings>[0],
) {
  return collectPrerenderStaticFindings({
    ...options,
    expectedOgImageUrl: EXPECTED_OG_IMAGE_URL,
  });
}

function writeJson(rootDir: string, relativePath: string, value: unknown) {
  const filePath = path.join(rootDir, relativePath);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixture path stays inside the test-owned temp directory
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixture path stays inside the test-owned temp directory
  fs.writeFileSync(filePath, JSON.stringify(value));
}

function writeText(rootDir: string, relativePath: string, value: string) {
  const filePath = path.join(rootDir, relativePath);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixture path stays inside the test-owned temp directory
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixture path stays inside the test-owned temp directory
  fs.writeFileSync(filePath, value);
}

function renderHeadHtml(ogImage?: string) {
  return renderToStaticMarkup(
    createElement(
      "html",
      null,
      createElement(
        "head",
        null,
        ogImage
          ? createElement("meta", {
              property: "og:image",
              content: ogImage,
            })
          : null,
      ),
    ),
  );
}

function writeMetadataArtifacts({
  rootDir,
  metadataLocale = DEFAULT_LOCALE,
  rootNotFoundOgImage,
  homeOgImage = EXPECTED_OG_IMAGE_URL,
}: {
  rootDir: string;
  metadataLocale?: string;
  rootNotFoundOgImage?: string;
  homeOgImage?: string;
}) {
  writeText(
    rootDir,
    ".next/server/app/_not-found.html",
    renderHeadHtml(rootNotFoundOgImage),
  );
  writeText(
    rootDir,
    `.next/server/app/${metadataLocale}.html`,
    renderHeadHtml(homeOgImage),
  );
}

function createBuildFixture({
  aboutPostponed = false,
  contactPostponed = false,
  locales = [...LOCALES_CONFIG.locales] as string[],
  metadataLocale = DEFAULT_LOCALE,
  secondaryAboutPrerendered = true,
  includeAboutRoute = true,
} = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), FIXTURE_PREFIX));
  writeJson(rootDir, ".next/server/app-paths-manifest.json", {
    "/[locale]/about/page": "app/[locale]/about/page.js",
    "/[locale]/contact/page": "app/[locale]/contact/page.js",
  });
  writeJson(rootDir, ".next/prerender-manifest.json", {
    routes: Object.fromEntries(
      locales.flatMap((locale) => [
        ...(includeAboutRoute
          ? [[`/${locale}/about`, { srcRoute: "/[locale]/about" }]]
          : []),
        [`/${locale}/contact`, { srcRoute: "/[locale]/contact" }],
      ]),
    ),
  });
  for (const locale of locales) {
    const isPrimary = locale === metadataLocale;
    writeJson(rootDir, `.next/server/app/${locale}/about.meta`, {
      headers:
        isPrimary || secondaryAboutPrerendered
          ? { "x-nextjs-prerender": "1" }
          : {},
      ...(isPrimary && aboutPostponed ? { postponed: "dynamic content" } : {}),
    });
    writeJson(rootDir, `.next/server/app/${locale}/contact.meta`, {
      headers: { "x-nextjs-prerender": "1" },
      ...(contactPostponed ? { postponed: "search params" } : {}),
    });
  }
  writeMetadataArtifacts({ rootDir, metadataLocale });
  return rootDir;
}

function createStaticBuildWithoutTemplateShellsFixture({
  locales = [...LOCALES_CONFIG.locales] as string[],
  metadataLocale = DEFAULT_LOCALE,
} = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), FIXTURE_PREFIX));
  writeJson(rootDir, ".next/server/app-paths-manifest.json", {
    "/[locale]/about/page": "app/[locale]/about/page.js",
    "/[locale]/contact/page": "app/[locale]/contact/page.js",
  });
  writeJson(rootDir, ".next/prerender-manifest.json", {
    routes: Object.fromEntries(
      locales.flatMap((locale) => [
        [`/${locale}/about`, { srcRoute: "/[locale]/about" }],
        [`/${locale}/contact`, { srcRoute: "/[locale]/contact" }],
      ]),
    ),
  });
  for (const locale of locales) {
    writeJson(rootDir, `.next/server/app/${locale}/about.meta`, {
      headers: { "x-nextjs-prerender": "1" },
    });
    writeJson(rootDir, `.next/server/app/${locale}/contact.meta`, {
      headers: { "x-nextjs-prerender": "1" },
    });
  }
  writeMetadataArtifacts({ rootDir, metadataLocale });
  return rootDir;
}

describe("prerender static behavior gate", () => {
  it("accepts a configured image URL escaped by React SSR", () => {
    const rootDir = createBuildFixture();
    const expectedOgImageUrl =
      "https://cdn.example.invalid/share.png?width=1200&height=630";
    writeText(
      rootDir,
      `.next/server/app/${DEFAULT_LOCALE}.html`,
      renderToStaticMarkup(
        createElement("meta", {
          property: "og:image",
          content: expectedOgImageUrl,
        }),
      ),
    );
    expect(
      collectPrerenderStaticFindings({ rootDir, expectedOgImageUrl }),
    ).toEqual([]);
    expect(
      collectPrerenderStaticFindings({
        rootDir,
        expectedOgImageUrl: `${expectedOgImageUrl}0`,
      }),
    ).not.toEqual([]);
  });

  it("accepts the sharing image selected by a derived site", () => {
    const rootDir = createBuildFixture();
    writeMetadataArtifacts({
      rootDir,
      homeOgImage: "https://example.invalid/derived-share.png",
    });
    const output = execFileSync(
      process.execPath,
      [
        "-e",
        `
      require("tsx/cjs");
      require("./src/config/single-site").SINGLE_SITE_CONFIG.brandAssets.ogImage = "/derived-share.png";
      const { collectPrerenderStaticFindings } = require("./scripts/quality/checks/prerender-static");
      console.log(JSON.stringify(collectPrerenderStaticFindings({ rootDir: process.argv[1] })));
    `,
        rootDir,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NEXT_PUBLIC_SITE_URL: "https://example.invalid",
        },
        timeout: 10_000,
      },
    );
    expect(JSON.parse(output)).toEqual([]);
  });

  // 脚本在 CLI 里不带 NODE_ENV 运行，但构建产物按 production 解析站点地址；
  // 显式环境变量必须由独立预期直接断言，避免解析器忽略 SITE/BASE 时两边一同回退而误绿。
  it.each([
    [
      "an explicit localhost site URL",
      { NEXT_PUBLIC_SITE_URL: "http://localhost:3000" },
      "http://localhost:3000",
      "https://wrong.example",
    ],
    [
      "an explicit localhost base URL",
      { NEXT_PUBLIC_BASE_URL: "http://localhost:3000" },
      "http://localhost:3000",
      "https://wrong.example",
    ],
    [
      "an explicit site URL overriding a localhost base URL",
      {
        NEXT_PUBLIC_SITE_URL: "https://site-override.example",
        NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
      },
      "https://site-override.example",
      "http://localhost:3000",
    ],
  ])(
    "expects the independent og:image base URL for %s",
    (_label, siteEnv, expectedBaseUrl, rejectedBaseUrl) => {
      const inheritedEnv = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            ![
              "NODE_ENV",
              "NEXT_PUBLIC_SITE_URL",
              "NEXT_PUBLIC_BASE_URL",
            ].includes(key),
        ),
      ) as NodeJS.ProcessEnv;
      const configuredOgImage = execFileSync(
        process.execPath,
        [
          "-e",
          `
      require("tsx/cjs");
      const { SINGLE_SITE_CONFIG } = require("./src/config/single-site");
      console.log(SINGLE_SITE_CONFIG.brandAssets.ogImage);
    `,
        ],
        {
          encoding: "utf8",
          env: { ...inheritedEnv, NODE_ENV: "production" },
          timeout: 10_000,
        },
      ).trim();

      const expectedOgImage = new URL(
        configuredOgImage,
        expectedBaseUrl,
      ).toString();
      const rootDir = createBuildFixture();
      writeMetadataArtifacts({
        rootDir,
        homeOgImage: expectedOgImage,
      });
      const output = execFileSync(
        process.execPath,
        [
          "-e",
          `
      const { collectPrerenderStaticFindings } = require("./scripts/quality/checks/prerender-static");
      console.log(JSON.stringify(collectPrerenderStaticFindings({ rootDir: process.argv[1] })));
    `,
          rootDir,
        ],
        {
          encoding: "utf8",
          env: { ...inheritedEnv, ...siteEnv },
          timeout: 10_000,
        },
      );

      expect(JSON.parse(output)).toEqual([]);

      // 反向验证：若页面输出的是不匹配的域名，CLI 门禁必须报错。
      const rejectedOgImage = configuredOgImage.startsWith("/")
        ? new URL(configuredOgImage, rejectedBaseUrl).toString()
        : `${rejectedBaseUrl}/opengraph-image.png`;
      const mismatchedRootDir = createBuildFixture();
      writeMetadataArtifacts({
        rootDir: mismatchedRootDir,
        homeOgImage: rejectedOgImage,
      });
      const mismatchedOutput = execFileSync(
        process.execPath,
        [
          "-e",
          `
      const { collectPrerenderStaticFindings } = require("./scripts/quality/checks/prerender-static");
      console.log(JSON.stringify(collectPrerenderStaticFindings({ rootDir: process.argv[1] })));
    `,
          mismatchedRootDir,
        ],
        {
          encoding: "utf8",
          env: { ...inheritedEnv, ...siteEnv },
          timeout: 10_000,
        },
      );

      expect(JSON.parse(mismatchedOutput)).toContainEqual({
        file: `server/app/${DEFAULT_LOCALE}.html`,
        error: `localized home metadata is missing configured Open Graph image "${expectedOgImage}"`,
      });
    },
  );

  it("ignores the development default localhost base URL when no site or base URL env is set", () => {
    const inheritedEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          ![
            "NODE_ENV",
            "NEXT_PUBLIC_SITE_URL",
            "NEXT_PUBLIC_BASE_URL",
          ].includes(key),
      ),
    ) as NodeJS.ProcessEnv;
    const { buildEmittedOgImage, configuredOgImage } = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "-e",
          `
      require("tsx/cjs");
      const { SINGLE_SITE_CONFIG } = require("./src/config/single-site");
      console.log(JSON.stringify({
        configuredOgImage: SINGLE_SITE_CONFIG.brandAssets.ogImage,
        buildEmittedOgImage: new URL(
          SINGLE_SITE_CONFIG.brandAssets.ogImage,
          SINGLE_SITE_CONFIG.baseUrl,
        ).toString(),
      }));
    `,
        ],
        {
          encoding: "utf8",
          env: { ...inheritedEnv, NODE_ENV: "production" },
          timeout: 10_000,
        },
      ).trim(),
    ) as { buildEmittedOgImage: string; configuredOgImage: string };

    // 生产构建在未显式配置 URL 时不得回退到开发默认 localhost。
    expect(new URL(buildEmittedOgImage).origin).not.toBe(
      "http://localhost:3000",
    );

    const rootDir = createBuildFixture();
    writeMetadataArtifacts({
      rootDir,
      homeOgImage: buildEmittedOgImage,
    });
    const output = execFileSync(
      process.execPath,
      [
        "-e",
        `
      const { collectPrerenderStaticFindings } = require("./scripts/quality/checks/prerender-static");
      console.log(JSON.stringify(collectPrerenderStaticFindings({ rootDir: process.argv[1] })));
    `,
        rootDir,
      ],
      {
        encoding: "utf8",
        env: inheritedEnv,
        timeout: 10_000,
      },
    );

    expect(JSON.parse(output)).toEqual([]);

    // CLI 未传 NODE_ENV 时同样必须拒绝开发默认 localhost 产物。
    const localhostOgImage = configuredOgImage.startsWith("/")
      ? new URL(configuredOgImage, "http://localhost:3000").toString()
      : "http://localhost:3000/opengraph-image.png";
    const localhostRootDir = createBuildFixture();
    writeMetadataArtifacts({
      rootDir: localhostRootDir,
      homeOgImage: localhostOgImage,
    });
    const localhostOutput = execFileSync(
      process.execPath,
      [
        "-e",
        `
      const { collectPrerenderStaticFindings } = require("./scripts/quality/checks/prerender-static");
      console.log(JSON.stringify(collectPrerenderStaticFindings({ rootDir: process.argv[1] })));
    `,
        localhostRootDir,
      ],
      {
        encoding: "utf8",
        env: inheritedEnv,
        timeout: 10_000,
      },
    );

    expect(JSON.parse(localhostOutput)).toContainEqual({
      file: `server/app/${DEFAULT_LOCALE}.html`,
      error: `localized home metadata is missing configured Open Graph image "${buildEmittedOgImage}"`,
    });
  });

  it("accepts fully prerendered locale routes", () => {
    expect(
      collectFindings({
        rootDir: createBuildFixture({ contactPostponed: false }),
      }),
    ).toEqual([]);
  });

  it("rejects a localized page template without a concrete locale route", () => {
    const findings = collectFindings({
      rootDir: createBuildFixture({ includeAboutRoute: false }),
    });
    expect(findings).toContainEqual({
      file: "prerender-manifest.json",
      error: `localized route template has no prerender output for locale "${DEFAULT_LOCALE}" "/[locale]/about"`,
    });

    const syntheticLocaleFindings = collectFindings({
      rootDir: createBuildFixture({
        locales: [DEFAULT_LOCALE, "fr"],
        metadataLocale: DEFAULT_LOCALE,
        includeAboutRoute: false,
      }),
      configuredLocales: [DEFAULT_LOCALE, "fr"],
      metadataLocale: DEFAULT_LOCALE,
    });
    expect(syntheticLocaleFindings).toContainEqual({
      file: "prerender-manifest.json",
      error:
        'localized route template has no prerender output for locale "fr" "/[locale]/about"',
    });
  });

  it("rejects postponed rendering", () => {
    const findings = collectFindings({
      rootDir: createBuildFixture({ aboutPostponed: true }),
    });
    expect(findings).toContainEqual({
      file: `server/app/${DEFAULT_LOCALE}/about.meta`,
      error: `localized route unexpectedly keeps postponed rendering "/${DEFAULT_LOCALE}/about"`,
    });
  });

  it("checks every configured locale instead of only the default locale", () => {
    const findings = collectFindings({
      rootDir: createBuildFixture({
        locales: ["en", "fr"],
        metadataLocale: "en",
        secondaryAboutPrerendered: false,
      }),
      configuredLocales: ["en", "fr"],
      metadataLocale: "en",
    });

    expect(findings).toContainEqual({
      file: "server/app/fr/about.meta",
      error: 'localized route is not marked prerendered "/fr/about"',
    });
  });

  it("rejects the root 404 localhost Open Graph fallback", () => {
    const rootDir = createStaticBuildWithoutTemplateShellsFixture();
    writeMetadataArtifacts({
      rootDir,
      rootNotFoundOgImage:
        "http://localhost:3000/opengraph-image.png?opengraph-image.123.png",
    });

    expect(
      collectFindings({
        rootDir,
      }),
    ).toContainEqual({
      file: "server/app/_not-found.html",
      error: "root 404 metadata contains the localhost Open Graph fallback",
    });
  });

  it("rejects a localized home without the configured Open Graph image", () => {
    const rootDir = createStaticBuildWithoutTemplateShellsFixture();
    writeMetadataArtifacts({
      rootDir,
      homeOgImage: "https://wrong.example/opengraph-image.png",
    });

    expect(
      collectFindings({
        rootDir,
      }),
    ).toContainEqual({
      file: `server/app/${DEFAULT_LOCALE}.html`,
      error: `localized home metadata is missing configured Open Graph image "${EXPECTED_OG_IMAGE_URL}"`,
    });
  });
});
