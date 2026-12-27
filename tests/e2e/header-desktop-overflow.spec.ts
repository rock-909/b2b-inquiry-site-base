/* eslint-disable security/detect-non-literal-fs-filename -- 仅写入 OS 临时隔离构建目录内的测试配置与词典 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import {
  prepareTurnstileLiveBuild,
  resolveInstalledNextCli,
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

const LONG_CTA_ICU_BY_LOCALE = {
  default: "Request technical quotation & ''B2B'' spec sheet",
  secondary: "Solicitar presupuesto técnico y cotización ''B2B''",
} as const;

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
      const { port } = address;
      server.close(() => resolve(port));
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
  writeFileSync(
    join(buildRoot, "public", "synthetic-logo-140x32.svg"),
    logoSvg,
    "utf8",
  );

  const siteConfigPath = join(buildRoot, "src", "config", "single-site.ts");
  const siteConfigSource = readFileSync(siteConfigPath, "utf8");
  const updatedSiteConfig = siteConfigSource.replace(
    'favicon: "/icon.svg",',
    `favicon: "/icon.svg",\n    logo: { status: "ready", horizontal: "/synthetic-logo-140x32.svg", width: 140, height: 32 },`,
  );
  if (updatedSiteConfig === siteConfigSource) {
    throw new Error(
      "Failed to inject 140x32 logo into single-site.ts fixture config",
    );
  }
  writeFileSync(siteConfigPath, updatedSiteConfig, "utf8");

  const navConfigSource = `import type { SiteNavigationItem } from "@/config/site-types";

export type { SiteNavigationItem } from "@/config/site-types";

export const SINGLE_SITE_NAVIGATION: readonly SiteNavigationItem[] = [
  { key: "home", href: "/", messageKey: "home" },
  {
    key: "catalog",
    messageKey: "catalogMenu",
    groups: [
      {
        key: "lines",
        messageKey: "catalogGroup",
        links: [
          { key: "overview", href: "/privacy", messageKey: "catalogOverview" },
          { key: "specs", href: "/terms", messageKey: "catalogSpecs" },
        ],
      },
    ],
  },
  { key: "solutions", href: "/privacy", messageKey: "solutions" },
  { key: "resources", href: "/terms", messageKey: "resources" },
];
`;
  writeFileSync(
    join(buildRoot, "src", "config", "single-site-navigation.ts"),
    navConfigSource,
    "utf8",
  );

  for (const locale of LOCALES_CONFIG.locales) {
    const messagesPath = join(
      buildRoot,
      "messages",
      "base",
      locale,
      "messages.json",
    );
    const parsed = JSON.parse(readFileSync(messagesPath, "utf8")) as {
      navigation: Record<string, string>;
    };
    const isSecondary = locale === SECOND_LOCALE;
    parsed.navigation = {
      ...parsed.navigation,
      contactSales: isSecondary
        ? LONG_CTA_ICU_BY_LOCALE.secondary
        : LONG_CTA_ICU_BY_LOCALE.default,
      catalogMenu: isSecondary ? "Catálogo industrial" : "Industrial Catalog",
      catalogGroup: isSecondary ? "Líneas de producto" : "Product Lines",
      catalogOverview: isSecondary ? "Resumen técnico" : "Technical Overview",
      catalogSpecs: isSecondary ? "Especificaciones" : "Specifications",
      solutions: isSecondary ? "Soluciones a medida" : "Custom Solutions",
      resources: isSecondary
        ? "Documentación técnica"
        : "Technical Documentation",
    };
    writeFileSync(messagesPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  }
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
        expect(response?.status()).toBe(200);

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
          expect(m.cta?.width ?? 0, `cta visible on ${ctx}`).toBeGreaterThan(0);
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
            expect(m.langClipped, `language switcher unclipped on ${ctx}`).toBe(
              false,
            );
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
              `${box.label} left in viewport on ${ctx}`,
            ).toBeGreaterThanOrEqual(-1);
            expect(
              box.right,
              `${box.label} right in viewport on ${ctx}`,
            ).toBeLessThanOrEqual(m.viewportWidth + 1);
            expect(
              box.width,
              `${box.label} width > 0 on ${ctx}`,
            ).toBeGreaterThan(0);
            expect(
              box.height,
              `${box.label} height > 0 on ${ctx}`,
            ).toBeGreaterThan(0);
          }

          for (let i = 0; i < interactiveBoxes.length; i += 1) {
            for (let j = i + 1; j < interactiveBoxes.length; j += 1) {
              const boxA = interactiveBoxes[i]!;
              const boxB = interactiveBoxes[j]!;
              expect(
                boxesOverlap(boxA, boxB),
                `controls overlap (${boxA.label} vs ${boxB.label}) on ${ctx}`,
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
          await expect(catalogTrigger).toHaveAttribute("aria-expanded", "true");
          await expect(page.locator("#header-nav-panel-catalog")).toBeVisible();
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
      expect(response?.status()).toBe(200);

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
