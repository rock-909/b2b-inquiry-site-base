import { expect, test, type Page } from "@playwright/test";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  applyDerivedLightBrandVariant,
  assertContrastAudit,
  assertOverlayAudit,
  assertScreenPreconditions,
  auditPrintContrast,
  auditPrintFixture,
  auditPrintOverlays,
  buildPrintContractFixtureHtml,
  readBrandState,
  readColorChannels,
  readPendingBannerPrintDisplay,
  readSettledBrandRgb,
  resolveExpectedConsentUi,
  resolveExpectedHeaderDesktopNav,
  sameRgb,
  type RgbChannels,
} from "./helpers/print-styles-contract";
import {
  DEFAULT_LOCALE,
  SECOND_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const ACTIVE_LOCALES = SECOND_LOCALE
  ? ([DEFAULT_LOCALE, SECOND_LOCALE] as const)
  : ([DEFAULT_LOCALE] as const);

const MIN_PDF_BYTE_LENGTH = 1000;
const PDF_HEADER_LENGTH = 5;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const FIXTURE_ROUTE_PATH = "/__print-contract-fixture";

// 从站点配置动态解析法务页与联系页路径，兼容派生站自定义路由或精简页面。
const PAGE_PATH_BY_TYPE: Readonly<Record<string, string>> = PATHS_CONFIG;
const LEGAL_PAGE_PATH =
  PAGE_PATH_BY_TYPE.privacy ??
  PUBLIC_STATIC_PAGE_DEFINITIONS.find(
    (definition) =>
      definition.contentSlug !== null && definition.pageType !== "contact",
  )?.path ??
  PUBLIC_STATIC_PAGE_DEFINITIONS.find(
    (definition) => definition.contentSlug !== null,
  )?.path ??
  "/";
const CONTACT_PAGE_PATH =
  PAGE_PATH_BY_TYPE.contact ??
  PUBLIC_STATIC_PAGE_DEFINITIONS.find(
    (definition) => definition.pageType === "contact",
  )?.path ??
  LEGAL_PAGE_PATH;

async function setScreenTheme(page: Page, theme: "dark" | "light") {
  const buttons = page.getByTestId("footer-theme-toggle").getByRole("button");
  await expect(buttons.first()).toBeEnabled();
  await (theme === "dark" ? buttons.nth(2) : buttons.nth(1)).click();
  if (theme === "dark") {
    await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  } else {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/u);
  }
}

test.describe("print media styles and A4 PDF output", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const screenTheme of ["dark", "light"] as const) {
      test(`renders legible high-contrast white-paper print output without interactive overlays (${locale} ${LEGAL_PAGE_PATH}, ${screenTheme} screen theme)`, async ({
        browser,
        browserName,
        headless,
      }) => {
        const alternateLocale = ACTIVE_LOCALES.find((item) => item !== locale);
        const context = await browser.newContext({
          locale: alternateLocale ?? locale,
        });
        const page = await context.newPage();

        try {
          const { cookie } = getLocaleMessages(locale);
          const consentUi = resolveExpectedConsentUi();
          const response = await page.goto(
            localizePath(locale, LEGAL_PAGE_PATH),
            { waitUntil: "domcontentloaded" },
          );
          expect(response?.status()).toBe(200);

          const cookieBanner = page.getByRole("region", { name: cookie.title });
          const cookieBannerLocator = page.locator("[data-cookie-banner]");
          if (consentUi.expectConsentBanner) {
            await expect(cookieBanner).toBeVisible();
          } else {
            await expect(cookieBannerLocator).toHaveCount(0);
          }
          await setScreenTheme(page, screenTheme);

          if (alternateLocale) {
            await expect(
              page.locator(`#language-suggestion-${alternateLocale}`),
            ).toBeVisible();
          }

          const viewportWidth =
            page.viewportSize()?.width ??
            (await page.evaluate(() => window.innerWidth));
          const expectedOverlayUi = {
            expectLanguageSuggestion: Boolean(alternateLocale),
            consentUi,
            headerDesktopNav: resolveExpectedHeaderDesktopNav(viewportWidth),
          };

          assertScreenPreconditions(
            await auditPrintOverlays(page),
            expectedOverlayUi,
          );

          await page.emulateMedia({ media: "print" });
          await expect(async () => {
            assertContrastAudit(await auditPrintContrast(page));
          }).toPass();
          assertOverlayAudit(await auditPrintOverlays(page), expectedOverlayUi);
          if (consentUi.expectConsentBanner) {
            expect(await readPendingBannerPrintDisplay(page)).toBe("none");
          }

          // Playwright's page.pdf() is only supported in headless Chromium.
          if (browserName === "chromium" && headless) {
            const pdfBuffer = await page.pdf({
              format: "A4",
              printBackground: false,
            });
            expect(
              pdfBuffer.subarray(0, PDF_HEADER_LENGTH).toString("ascii"),
            ).toBe("%PDF-");
            expect(pdfBuffer.byteLength).toBeGreaterThan(MIN_PDF_BYTE_LENGTH);
          }

          await page.emulateMedia({ media: "screen" });
          if (screenTheme === "dark") {
            await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
          } else {
            await expect(page.locator("html")).not.toHaveClass(/\bdark\b/u);
          }
          if (consentUi.expectConsentBanner) {
            await expect(cookieBanner).toBeVisible();
          } else {
            await expect(cookieBannerLocator).toHaveCount(0);
          }
          await expect(page.getByTestId("footer-theme-toggle")).toBeVisible();
        } finally {
          await context.close();
        }
      });
    }
  }

  test("expands overflowing scrollable tables and hides visible legal TOC in print with compiled stylesheets", async ({
    page,
  }) => {
    const response = await page.goto(
      localizePath(DEFAULT_LOCALE, LEGAL_PAGE_PATH),
      { waitUntil: "domcontentloaded" },
    );
    expect(response?.status()).toBe(200);

    const stylesheetHrefs = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLLinkElement>("link[rel='stylesheet']"),
      )
        .map((link) => link.getAttribute("href"))
        .filter((href): href is string => Boolean(href)),
    );
    expect(stylesheetHrefs.length).toBeGreaterThan(0);

    const fixtureHtml = buildPrintContractFixtureHtml(
      DEFAULT_LOCALE,
      stylesheetHrefs,
    );
    await page.route(`**${FIXTURE_ROUTE_PATH}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: fixtureHtml,
      });
    });

    try {
      const fixtureResponse = await page.goto(FIXTURE_ROUTE_PATH, {
        waitUntil: "networkidle",
      });
      expect(fixtureResponse?.status()).toBe(200);

      // 屏幕态前置验证：TOC 具备正向可见尺寸，宽表格容器为 overflow-x: auto 且真实横向溢出。
      const screenFixture = await auditPrintFixture(page);
      expect(screenFixture.tocPresent).toBe(true);
      expect(screenFixture.tocVisible).toBe(true);
      expect(screenFixture.tocWidth).toBeGreaterThan(0);
      expect(screenFixture.tocHeight).toBeGreaterThan(0);
      expect(screenFixture.tableContainerPresent).toBe(true);
      expect(screenFixture.tableOverflowX).toBe("auto");
      expect(screenFixture.tableScrollWidth).toBeGreaterThan(
        screenFixture.tableClientWidth,
      );

      // 打印态验证：TOC 被隐藏且几何尺寸归零，宽表格容器由全局打印规则展开为 overflow-x: visible。
      await page.emulateMedia({ media: "print" });
      await expect(async () => {
        const printFixture = await auditPrintFixture(page);
        expect(printFixture.tocPresent).toBe(true);
        expect(printFixture.tocVisible).toBe(false);
        expect(printFixture.tocDisplay).toBe("none");
        expect(printFixture.tocWidth).toBe(0);
        expect(printFixture.tocHeight).toBe(0);
        expect(printFixture.tableContainerPresent).toBe(true);
        expect(printFixture.tableOverflowX).toBe("visible");
      }).toPass();
    } finally {
      await page.unroute(`**${FIXTURE_ROUTE_PATH}`);
    }
  });

  for (const screenTheme of ["dark", "light"] as const) {
    test(`preserves derived theme.css brand tokens in print without falling back to template blue (${screenTheme} screen theme)`, async ({
      page,
    }) => {
      const response = await page.goto(
        localizePath(DEFAULT_LOCALE, CONTACT_PAGE_PATH),
        { waitUntil: "domcontentloaded" },
      );
      expect(response?.status()).toBe(200);

      const submitButton = page.locator("main button[type='submit']").first();
      await expect(submitButton).toBeVisible();

      // 先分别采样覆写前的深/浅色屏幕基线，再覆写非 print 的浅色 :root 品牌色阶与自定义语义令牌。
      await setScreenTheme(page, "dark");
      const beforePatchDark = await readSettledBrandRgb(page);
      await setScreenTheme(page, "light");
      const beforePatchLight = await readSettledBrandRgb(page);
      const darkDiffersFromLight = !sameRgb(
        beforePatchDark.rgb.buttonBg,
        beforePatchLight.rgb.buttonBg,
      );

      const expectedLightPrint = await applyDerivedLightBrandVariant(
        page,
        beforePatchLight.rgb,
        beforePatchDark.rgb,
      );

      await setScreenTheme(page, screenTheme);
      let beforePrintScreenButtonRgb: RgbChannels = [0, 0, 0];
      await expect(async () => {
        const { state, rgb } = await readSettledBrandRgb(page);
        beforePrintScreenButtonRgb = rgb.buttonBg;
        if (screenTheme === "light") {
          expect(rgb.buttonBg).toEqual(expectedLightPrint.buttonBg);
        } else {
          expect(state.isDarkClass).toBe(true);
          expect(state.colorScheme).toBe("dark");
          if (darkDiffersFromLight) {
            expect(rgb.buttonBg).not.toEqual(expectedLightPrint.buttonBg);
          }
        }
      }).toPass();

      // 打印态应精确继承浅色屏幕态的实际语义计算值，而不硬编码某个 --brand-* 色阶。
      await page.emulateMedia({ media: "print" });
      await expect(async () => {
        const printState = await readBrandState(page);
        expect(printState.colorScheme).toBe("light");
        expect(await readColorChannels(page, printState.buttonBg)).toEqual(
          expectedLightPrint.buttonBg,
        );
        expect(
          await readColorChannels(page, printState.buttonPrimaryBgToken),
        ).toEqual(expectedLightPrint.buttonPrimaryBgToken);
        expect(await readColorChannels(page, printState.primary)).toEqual(
          expectedLightPrint.primary,
        );
        expect(await readColorChannels(page, printState.primaryText)).toEqual(
          expectedLightPrint.primaryText,
        );
        assertContrastAudit(await auditPrintContrast(page));
      }).toPass();

      await page.emulateMedia({ media: "screen" });
      await expect(async () => {
        const afterPrintScreen = await readBrandState(page);
        expect(afterPrintScreen.isDarkClass).toBe(screenTheme === "dark");
        expect(
          await readColorChannels(page, afterPrintScreen.buttonBg),
        ).toEqual(beforePrintScreenButtonRgb);
      }).toPass();
    });
  }

  test("hides open mobile navigation sheet portal and backdrop in print while preserving screen drawer state", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: MOBILE_VIEWPORT,
    });
    const page = await context.newPage();

    try {
      const response = await page.goto(
        localizePath(DEFAULT_LOCALE, LEGAL_PAGE_PATH),
        { waitUntil: "domcontentloaded" },
      );
      expect(response?.status()).toBe(200);

      const menuButton = page.getByTestId("header-mobile-menu-button");
      await expect(menuButton).toBeVisible();
      await menuButton.click();

      const sheetContent = page.getByTestId("mobile-menu-content");
      const sheetOverlay = page.locator("[data-slot='sheet-overlay']");
      await expect(sheetContent).toBeVisible();
      await expect(sheetOverlay).toBeVisible();

      await page.emulateMedia({ media: "print" });
      await expect(async () => {
        const sheetPrintState = await page.evaluate(() => {
          const readDisplay = (selector: string) => {
            const el = document.querySelector<HTMLElement>(selector);
            return el ? getComputedStyle(el).display : "missing";
          };
          return {
            overlayDisplay: readDisplay("[data-slot='sheet-overlay']"),
            viewportDisplay: readDisplay("[data-slot='sheet-viewport']"),
            contentDisplay: readDisplay("[data-slot='sheet-content']"),
            htmlOverflow: getComputedStyle(document.documentElement).overflow,
            bodyOverflow: getComputedStyle(document.body).overflow,
          };
        });
        expect(sheetPrintState.overlayDisplay).toBe("none");
        expect(sheetPrintState.viewportDisplay).toBe("none");
        expect(sheetPrintState.contentDisplay).toBe("none");
        expect(sheetPrintState.htmlOverflow).toBe("visible");
        expect(sheetPrintState.bodyOverflow).toBe("visible");
        assertContrastAudit(await auditPrintContrast(page));
      }).toPass();

      await page.emulateMedia({ media: "screen" });
      await expect(sheetContent).toBeVisible();
      await expect(sheetOverlay).toBeVisible();
      await expect(menuButton).toHaveAttribute("aria-expanded", "true");
    } finally {
      await context.close();
    }
  });
});
