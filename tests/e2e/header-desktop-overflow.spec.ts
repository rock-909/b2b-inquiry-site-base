/* eslint-disable security/detect-non-literal-fs-filename -- 仅写入 OS 临时隔离构建目录内的测试配置与词典 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  CONSENT_STORAGE_KEY,
  CONSENT_VERSION,
} from "@/lib/cookie-consent/types";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import {
  prepareTurnstileLiveBuild,
  resolveInstalledNextCli,
  writeIsolatedBuildFile,
  type TurnstileLiveBuildHandle,
} from "./helpers/turnstile-live-build";
import { DEFAULT_LOCALE, localizePath, SECOND_LOCALE } from "./site-page-cases";

const REPO_ROOT = join(__dirname, "../..");
const HOME_PATH = localizePath(DEFAULT_LOCALE, "/");
const ACTIVE_LOCALES = SECOND_LOCALE
  ? [DEFAULT_LOCALE, SECOND_LOCALE]
  : [DEFAULT_LOCALE];

const DESKTOP_VIEWPORTS = [
  { width: 1024, height: 800 },
  { width: 1280, height: 800 },
  { width: 1440, height: 800 },
] as const;

const FONT_ROOTS = [16, 32] as const;

const GROUP_LINK_COUNT = 18;

const LONG_CTA_ICU_BY_LOCALE = {
  default: "Request technical quotation & ''B2B'' spec sheet",
  secondary: "Solicitar presupuesto técnico y cotización ''B2B''",
} as const;

function padIndex(index: number): string {
  return String(index).padStart(2, "0");
}

interface RectBox {
  label: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function boxesOverlap(a: RectBox, b: RectBox, tolerance = 1): boolean {
  return (
    a.left < b.right - tolerance &&
    a.right > b.left + tolerance &&
    a.top < b.bottom - tolerance &&
    a.bottom > b.top + tolerance
  );
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForServerReady(baseUrl: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}${HOME_PATH}`);
      if (response.ok) return;
    } catch {
      // 服务器尚未就绪，继续轮询。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for derived-header fixture server at ${baseUrl}`,
  );
}

function writeDerivedHeaderFixture(buildRoot: string): void {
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

async function wheelElementToBottom(
  page: Page,
  element: Locator,
  maxSteps = 40,
): Promise<{
  finalScrollTop: number;
  maxScrollTop: number;
  windowScrollY: number;
}> {
  const box = await element.boundingBox();
  if (!box) {
    throw new Error("Scrollable container has no bounding box");
  }
  await page.mouse.move(
    box.x + Math.min(box.width / 2, 120),
    box.y + Math.min(box.height / 2, 120),
  );
  for (let step = 0; step < maxSteps; step += 1) {
    const state = await element.evaluate((el) => ({
      scrollTop: el.scrollTop,
      maxScrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
    }));
    if (state.maxScrollTop === 0 || state.scrollTop >= state.maxScrollTop - 2) {
      break;
    }
    await page.mouse.wheel(0, 240);
  }
  return element.evaluate((el) => ({
    finalScrollTop: el.scrollTop,
    maxScrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
    windowScrollY: window.scrollY,
  }));
}

async function assertElementInsidePanelViewport(
  element: Locator,
  panelSelector: string,
  label: string,
): Promise<void> {
  const result = await element.evaluate((el, selector) => {
    const rect = el.getBoundingClientRect();
    const panel = el.closest(selector);
    if (!panel) throw new Error(`Panel not found for selector ${selector}`);
    const panelRect = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      top: Number(rect.top.toFixed(2)),
      bottom: Number(rect.bottom.toFixed(2)),
      panelTop: Number(panelRect.top.toFixed(2)),
      panelBottom: Number(panelRect.bottom.toFixed(2)),
      viewportHeight: window.innerHeight,
      hitSelf: hit !== null && el.contains(hit),
    };
  }, panelSelector);

  expect(
    result.top,
    `${label} must be below panel top (${JSON.stringify(result)})`,
  ).toBeGreaterThanOrEqual(result.panelTop - 1);
  expect(
    result.bottom,
    `${label} must be inside viewport (${JSON.stringify(result)})`,
  ).toBeLessThanOrEqual(
    Math.min(result.panelBottom, result.viewportHeight) + 1,
  );
  expect(
    result.hitSelf,
    `${label} must be unobstructed (${JSON.stringify(result)})`,
  ).toBe(true);
}

async function measureDesktopHeader(page: Page) {
  return page.evaluate(() => {
    const docScrollWidth = document.documentElement.scrollWidth;
    const viewportWidth = window.innerWidth;
    const header = document.querySelector<HTMLElement>("header");
    const navCenter = document.querySelector<HTMLElement>(
      '[data-testid="header-desktop-nav"]',
    );
    const logoLink = document.querySelector<HTMLElement>(
      "header .header-nav-left a",
    );
    const logoImg = document.querySelector<HTMLImageElement>(
      "header .header-nav-left img",
    );
    const cta = document.querySelector<HTMLElement>(
      '[data-testid="header-cta"]',
    );
    const langTrigger = document.querySelector<HTMLElement>(
      '[data-testid="language-toggle-button"]',
    );
    const navControls = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="header-desktop-nav"] > ul > li > :is(a, button)',
      ),
    );

    const toBox = (label: string, el: HTMLElement | null): RectBox | null => {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        label,
        left: Number(rect.left.toFixed(1)),
        top: Number(rect.top.toFixed(1)),
        right: Number(rect.right.toFixed(1)),
        bottom: Number(rect.bottom.toFixed(1)),
        width: Number(rect.width.toFixed(1)),
        height: Number(rect.height.toFixed(1)),
      };
    };

    return {
      docScrollWidth,
      viewportWidth,
      header: toBox("header", header),
      navCenter: toBox("navCenter", navCenter),
      logoLink: toBox("logoLink", logoLink),
      logoComplete: Boolean(
        logoImg && logoImg.complete && logoImg.naturalWidth > 0,
      ),
      cta: toBox("cta", cta),
      ctaText: cta?.textContent?.trim() ?? "",
      ctaClipped: cta ? cta.scrollWidth > cta.clientWidth + 1 : true,
      langTrigger: toBox("langTrigger", langTrigger),
      langClipped: langTrigger
        ? langTrigger.scrollWidth > langTrigger.clientWidth + 1
        : false,
      navItems: navControls.map((el, index) => ({
        box: toBox(`nav-${index}:${el.textContent?.trim() ?? ""}`, el)!,
        clipped: el.scrollWidth > el.clientWidth + 1,
      })),
    };
  });
}

test.describe("desktop header overflow and nav collapse regression (B14)", () => {
  test.describe.configure({ mode: "serial" });

  let buildHandle: TurnstileLiveBuildHandle | null = null;
  let serverProcess: ChildProcess | null = null;
  const fixtureServer = { baseUrl: "" };

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const port = await getFreePort();
    fixtureServer.baseUrl = `http://localhost:${port}`;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      APP_ENV: "preview",
      NEXT_PUBLIC_TEST_MODE: "true",
      NEXT_PUBLIC_BASE_URL: fixtureServer.baseUrl,
      NEXT_PUBLIC_SITE_URL: fixtureServer.baseUrl,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-E2ETEST000",
      RESEND_API_KEY: "",
      AIRTABLE_API_KEY: "",
      NEXT_PUBLIC_SECURITY_MODE: "relaxed",
      SECURITY_HEADERS_ENABLED: "false",
      SKIP_ENV_VALIDATION: "true",
    };

    buildHandle = await prepareTurnstileLiveBuild({
      repoRoot: REPO_ROOT,
      runBuild: ({ buildRoot, distDir }) => {
        writeDerivedHeaderFixture(buildRoot);
        const nextCli = resolveInstalledNextCli(buildRoot);
        const result = spawnSync(
          process.execPath,
          [nextCli, "build", "--turbopack"],
          {
            cwd: buildRoot,
            env: {
              ...env,
              NEXT_DIST_DIR: distDir,
            },
            encoding: "utf8",
          },
        );
        if (result.status !== 0) {
          throw new Error(
            `Derived-header fixture build failed:\n${result.stdout}\n${result.stderr}`,
          );
        }
      },
    });

    const nextCli = resolveInstalledNextCli(buildHandle.buildRoot);
    serverProcess = spawn(
      process.execPath,
      [nextCli, "start", "-H", "localhost", "-p", String(port)],
      {
        cwd: buildHandle.buildRoot,
        env: {
          ...env,
          NEXT_DIST_DIR: buildHandle.distDir,
        },
        stdio: "pipe",
      },
    );

    await waitForServerReady(fixtureServer.baseUrl);
  });

  test.afterAll(async () => {
    if (serverProcess && !serverProcess.killed) {
      serverProcess.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        serverProcess?.once("exit", () => resolve());
        setTimeout(() => resolve(), 3000);
      });
    }
    buildHandle?.cleanup();
  });

  test.describe("desktop viewport checks", () => {
    // 桌面滚轮与多行导航验证必须运行在真实桌面上下文，避免 Mobile Safari (isMobile: true) 拒绝 mouse.wheel。
    test.use({
      isMobile: false,
      hasTouch: false,
    });

    test("keeps desktop header free of horizontal overflow, crushed nav, and overlapping controls across 1024/1280/1440 at 16px and 32px root font sizes", async ({
      page,
    }) => {
      for (const locale of ACTIVE_LOCALES) {
        const routePath = localizePath(locale, "/");
        for (const viewport of DESKTOP_VIEWPORTS) {
          await page.setViewportSize(viewport);
          const response = await page.goto(
            `${fixtureServer.baseUrl}${routePath}`,
            { waitUntil: "networkidle" },
          );
          expect([200, 304]).toContain(response?.status());

          for (const fontSize of FONT_ROOTS) {
            await page.evaluate((size) => {
              document.documentElement.style.fontSize = `${size}px`;
            }, fontSize);

            const m = await measureDesktopHeader(page);
            const ctx = `${routePath} @ ${viewport.width}px / ${fontSize}px`;

            expect(
              m.docScrollWidth,
              `horizontal overflow on ${ctx}`,
            ).toBeLessThanOrEqual(m.viewportWidth + 1);
            expect(m.logoComplete, `logo loaded on ${ctx}`).toBe(true);
            expect(
              m.logoLink?.width ?? 0,
              `logo width on ${ctx}`,
            ).toBeGreaterThan(0);
            expect(
              m.navCenter?.width ?? 0,
              `nav center not crushed on ${ctx}`,
            ).toBeGreaterThan(0);
            expect(m.navItems.length, `nav items rendered on ${ctx}`).toBe(4);
            expect(m.cta?.width ?? 0, `cta visible on ${ctx}`).toBeGreaterThan(
              0,
            );
            expect(m.ctaClipped, `cta unclipped on ${ctx}`).toBe(false);
            // 验证 ICU 转义的单引号经 next-intl 正常渲染，而非保留双单引号。
            expect(m.ctaText, `ICU escaped apostrophes on ${ctx}`).toContain(
              "'B2B'",
            );
            expect(m.ctaText).not.toContain("''B2B''");

            if (LOCALES_CONFIG.locales.length > 1) {
              expect(
                m.langTrigger?.width ?? 0,
                `language switcher visible on ${ctx}`,
              ).toBeGreaterThan(0);
              expect(
                m.langClipped,
                `language switcher unclipped on ${ctx}`,
              ).toBe(false);
            }

            const interactiveBoxes: RectBox[] = [
              m.logoLink!,
              ...m.navItems.map((item) => item.box),
              m.cta!,
              ...(m.langTrigger ? [m.langTrigger] : []),
            ];

            for (const box of interactiveBoxes) {
              expect(
                box.left,
                `${box.label} left on ${ctx}`,
              ).toBeGreaterThanOrEqual(-1);
              expect(
                box.right,
                `${box.label} right on ${ctx}`,
              ).toBeLessThanOrEqual(m.viewportWidth + 1);
              expect(box.width, `${box.label} width on ${ctx}`).toBeGreaterThan(
                0,
              );
              expect(
                box.height,
                `${box.label} height on ${ctx}`,
              ).toBeGreaterThan(0);
            }

            for (let i = 0; i < interactiveBoxes.length; i += 1) {
              for (let j = i + 1; j < interactiveBoxes.length; j += 1) {
                const [a, b] = [interactiveBoxes[i]!, interactiveBoxes[j]!];
                expect(
                  boxesOverlap(a, b),
                  `overlap (${a.label} vs ${b.label}) on ${ctx}`,
                ).toBe(false);
              }
            }
          }
        }
      }
    });

    for (const javaScriptEnabled of [true, false] as const) {
      test(`keeps all desktop header controls keyboard-reachable and unclipped at 32px root (JS ${javaScriptEnabled ? "on" : "off"})`, async ({
        browser,
      }) => {
        const targetLocale = SECOND_LOCALE ?? DEFAULT_LOCALE;
        const routePath = localizePath(targetLocale, "/");
        const context = await browser.newContext({
          javaScriptEnabled,
          viewport: { width: 1024, height: 800 },
          isMobile: false,
          hasTouch: false,
        });
        const page = await context.newPage();
        try {
          await page.route(
            `${fixtureServer.baseUrl}${routePath}`,
            async (route) => {
              const response = await route.fetch();
              const html = await response.text();
              await route.fulfill({
                response,
                body: html.replace(
                  "</head>",
                  "<style>html { font-size: 32px !important; }</style></head>",
                ),
              });
            },
          );

          await page.goto(`${fixtureServer.baseUrl}${routePath}`, {
            waitUntil: javaScriptEnabled ? "networkidle" : "domcontentloaded",
          });

          const m = await measureDesktopHeader(page);
          expect(m.docScrollWidth).toBeLessThanOrEqual(m.viewportWidth + 1);
          expect(m.navCenter?.width ?? 0).toBeGreaterThan(0);

          // 依次 Tab 穿过页头交互控件，确认标志、主导航、CTA 和语言切换均可聚焦且位于视口内。
          const headerControls = [
            page.locator("header .header-nav-left a"),
            page.locator('[data-testid="header-desktop-nav"] a').first(),
            page.locator('header button[data-nav-trigger="catalog"]'),
            page.getByTestId("header-cta"),
            ...(LOCALES_CONFIG.locales.length > 1
              ? [page.getByTestId("language-toggle-button")]
              : []),
          ];

          for (const control of headerControls) {
            await control.focus();
            await expect(control).toBeFocused();
            const box = await control.boundingBox();
            expect(box).not.toBeNull();
            expect(box!.x).toBeGreaterThanOrEqual(-1);
            expect(box!.x + box!.width).toBeLessThanOrEqual(1025);
          }

          if (javaScriptEnabled) {
            // 确认分组二级菜单在 32px 换行页头下仍可正常展开与关闭。
            const catalogTrigger = page.locator(
              'header button[data-nav-trigger="catalog"]',
            );
            await catalogTrigger.click();
            await expect(catalogTrigger).toHaveAttribute(
              "aria-expanded",
              "true",
            );
            await expect(
              page.locator("#header-nav-panel-catalog"),
            ).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(catalogTrigger).toHaveAttribute(
              "aria-expanded",
              "false",
            );
          }
        } finally {
          await context.close();
        }
      });
    }

    async function openMultiRowCatalogMenu(
      page: Page,
      viewport: { width: number; height: number },
    ) {
      const targetLocale = SECOND_LOCALE ?? DEFAULT_LOCALE;
      const routePath = localizePath(targetLocale, "/");
      const contactPath = localizePath(targetLocale, PATHS_CONFIG.contact);

      // 决定 Cookie 同意状态并固定当前语言偏好（无语言建议条），聚焦检验页头自身与二级菜单高度交互。
      await page.addInitScript(
        ({ storageKey, version, locale }) => {
          const record = {
            version,
            updatedAt: new Date().toISOString(),
            consent: { necessary: true, analytics: false, advertising: false },
          };
          window.localStorage.setItem(storageKey, JSON.stringify(record));
          window.localStorage.setItem("preferred-locale", locale);
        },
        {
          storageKey: CONSENT_STORAGE_KEY,
          version: CONSENT_VERSION,
          locale: targetLocale,
        },
      );

      await page.setViewportSize(viewport);
      const response = await page.goto(`${fixtureServer.baseUrl}${routePath}`, {
        waitUntil: "networkidle",
      });
      expect([200, 304]).toContain(response?.status());
      await expect(page.locator("[data-cookie-banner]")).toBeHidden();

      await page.evaluate(() => {
        document.documentElement.style.fontSize = "32px";
      });

      const trigger = page.locator('header button[data-nav-trigger="catalog"]');
      await expect(trigger).toBeVisible();
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");

      const outerPanel = page.locator("#header-nav-panel-catalog");
      await expect(outerPanel).toBeVisible();

      const metrics = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>("body > header");
        const outer = document.getElementById("header-nav-panel-catalog");
        const inner = outer?.firstElementChild as HTMLElement | null;
        if (!header || !outer || !inner) {
          throw new Error("Missing header or catalog panel elements");
        }
        const hRect = header.getBoundingClientRect();
        const oRect = outer.getBoundingClientRect();
        return {
          viewportHeight: window.innerHeight,
          headerPosition: getComputedStyle(header).position,
          headerHeight: Number(hRect.height.toFixed(2)),
          outerHeight: Number(oRect.height.toFixed(2)),
          outerBottom: Number(oRect.bottom.toFixed(2)),
          outerOverflowY: getComputedStyle(outer).overflowY,
          innerClientHeight: inner.clientHeight,
          innerScrollHeight: inner.scrollHeight,
        };
      });

      return { contactPath, outerPanel, metrics };
    }

    async function assertEndFocusedLastLinkNavigates(
      page: Page,
      outerPanel: Locator,
      contactPath: string,
      label: string,
      scrollIntoView = false,
    ) {
      const firstLink = outerPanel.locator("a").first();
      const lastLink = outerPanel.locator("a").last();
      await firstLink.focus();
      await expect(firstLink).toBeFocused();
      await page.keyboard.press("End");
      await expect(lastLink).toBeFocused();
      if (scrollIntoView) await lastLink.scrollIntoViewIfNeeded();
      await assertElementInsidePanelViewport(
        lastLink,
        "[data-nav-panel]",
        label,
      );
      await lastLink.click();
      await expect.poll(() => new URL(page.url()).pathname).toBe(contactPath);
      await expect(outerPanel).toBeHidden();
      await expect(page.getByTestId("contact-form-column")).toBeVisible();
    }

    test("keeps long grouped submenu inside viewport and last link hittable under multi-row wrapped desktop header at 1024x800 and 32px root", async ({
      page,
    }) => {
      const { contactPath, outerPanel, metrics } =
        await openMultiRowCatalogMenu(page, { width: 1024, height: 800 });

      // 确认页头处于 sticky 且实际多行高度大于名义 --header-height (4rem = 128px @ 32px root)。
      expect(metrics.headerPosition).toBe("sticky");
      expect(
        metrics.headerHeight,
        `expected wrapped multi-row header taller than nominal 128px (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(140);
      expect(metrics.outerOverflowY).toBe("visible");
      expect(
        metrics.outerBottom,
        `long submenu panel bottom must stay within viewport under multi-row header (${JSON.stringify(metrics)})`,
      ).toBeLessThanOrEqual(metrics.viewportHeight + 1);
      expect(
        metrics.innerScrollHeight,
        `long submenu panel must scroll internally (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(metrics.innerClientHeight);

      const scrollContainer = outerPanel.locator("> div").first();
      const wheelResult = await wheelElementToBottom(page, scrollContainer);
      expect(wheelResult.finalScrollTop).toBeGreaterThan(0);
      expect(wheelResult.windowScrollY).toBe(0);

      // 回到顶部并按 End，验证末项位于视口内、可通过 elementFromPoint 命中并导航至真实联系页。
      await scrollContainer.evaluate((el) => {
        el.scrollTop = 0;
      });
      await assertEndFocusedLastLinkNavigates(
        page,
        outerPanel,
        contactPath,
        "End-focused last link under multi-row 32px header",
      );
    });

    test("keeps long grouped submenu non-zero and last link keyboard-reachable, hittable, and clickable on short desktop viewport (1024x360, 32px root)", async ({
      page,
    }) => {
      const { contactPath, outerPanel, metrics } =
        await openMultiRowCatalogMenu(page, { width: 1024, height: 360 });

      // 矮屏（<=480px）下页头回落为 relative 随文档流滚动；即使多行页头高度超过视口高度，面板也必须保持可见非零空间。
      expect(metrics.headerPosition).toBe("relative");
      expect(
        metrics.headerHeight,
        `expected wrapped multi-row header taller than 360px viewport (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(metrics.viewportHeight);
      expect(
        metrics.outerHeight,
        `short-viewport submenu panel must not collapse to zero height (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(100);
      expect(
        metrics.innerClientHeight,
        `short-viewport submenu scroll container must have visible space (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(100);
      expect(
        metrics.innerScrollHeight,
        `short-viewport long submenu must scroll internally (${JSON.stringify(metrics)})`,
      ).toBeGreaterThan(metrics.innerClientHeight);

      await assertEndFocusedLastLinkNavigates(
        page,
        outerPanel,
        contactPath,
        "End-focused last link on short 1024x360 desktop viewport",
        true,
      );
    });
  });

  test("preserves mobile header behavior at 320px and 390px without regression", async ({
    page,
  }) => {
    const targetLocale = SECOND_LOCALE ?? DEFAULT_LOCALE;
    const routePath = localizePath(targetLocale, "/");

    for (const width of [320, 390] as const) {
      await page.setViewportSize({ width, height: 844 });
      const response = await page.goto(`${fixtureServer.baseUrl}${routePath}`, {
        waitUntil: "networkidle",
      });
      expect([200, 304]).toContain(response?.status());

      const mobileMetrics = await page.evaluate(() => ({
        docScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        desktopNavVisible:
          (document
            .querySelector('[data-testid="header-desktop-nav"]')
            ?.getBoundingClientRect().width ?? 0) > 0,
        mobileCtaVisible:
          (document
            .querySelector('[data-testid="header-mobile-cta"]')
            ?.getBoundingClientRect().width ?? 0) > 0,
      }));

      expect(
        mobileMetrics.docScrollWidth,
        `mobile overflow at ${width}px`,
      ).toBeLessThanOrEqual(mobileMetrics.viewportWidth + 1);
      expect(mobileMetrics.desktopNavVisible).toBe(false);
      expect(mobileMetrics.mobileCtaVisible).toBe(true);

      const trigger = getHeaderMobileMenuButton(page);
      await expect(trigger).toBeVisible();
      await trigger.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
    }
  });
});
