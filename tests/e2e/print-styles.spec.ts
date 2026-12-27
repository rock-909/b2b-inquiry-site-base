import { expect, test, type Page } from "@playwright/test";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  DEFAULT_LOCALE,
  SECOND_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const ACTIVE_LOCALES = SECOND_LOCALE
  ? ([DEFAULT_LOCALE, SECOND_LOCALE] as const)
  : ([DEFAULT_LOCALE] as const);

const MIN_TEXT_CONTRAST_RATIO = 4.5;
const MIN_PDF_BYTE_LENGTH = 1000;
const PDF_HEADER_LENGTH = 5;
const MIN_PARAGRAPH_LENGTH = 20;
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

// 覆盖浅色 :root 中与语义令牌关联的品牌色阶，避免依赖模板默认蓝色。
const DERIVED_BRAND_SCALE: Readonly<Record<string, string>> = {
  "--brand-3": "#d9f5e5",
  "--brand-7": "#62c48c",
  "--brand-9": "#1a8a4a",
  "--brand-11": "#116b38",
  "--brand-12": "#0a4424",
};

type RgbChannels = readonly [number, number, number];

interface ContrastAudit {
  colorScheme: string;
  mainVisible: boolean;
  h1Visible: boolean;
  h1ContrastVsWhite: number;
  paragraphVisible: boolean;
  paragraphContrastVsWhite: number;
  visibleFooterLinkCount: number;
  footerLinkVisible: boolean;
  footerLinkContrastVsWhite: number;
}

interface OverlayAudit {
  headerPosition: string;
  headerOverlapsMain: boolean;
  headerOverlapsFooter: boolean;
  cookieBannerPresent: boolean;
  cookieBannerVisible: boolean;
  cookieBannerDisplay: string;
  cookieBannerOverlapsFooter: boolean;
  skipLinkPresent: boolean;
  skipLinkVisible: boolean;
  skipLinkDisplay: string;
  footerThemeTogglePresent: boolean;
  footerThemeToggleVisible: boolean;
  footerCookieSettingsPresent: boolean;
  footerCookieSettingsVisible: boolean;
  headerUtilityControlsPresent: boolean;
  headerUtilityControlsVisible: boolean;
  headerDesktopNavPresent: boolean;
  headerDesktopNavVisible: boolean;
  legalTocPresent: boolean;
  legalTocVisible: boolean;
  languageSuggestionPresent: boolean;
  languageSuggestionVisible: boolean;
  scrollableTablePresent: boolean;
  scrollableTableOverflowX: string | null;
}

interface BrandState {
  colorScheme: string;
  buttonBg: string;
  buttonPrimaryBgToken: string;
  primary: string;
  primaryText: string;
  isDarkClass: boolean;
}

interface ResolvedBrandRgb {
  buttonBg: RgbChannels;
  buttonPrimaryBgToken: RgbChannels;
  primary: RgbChannels;
  primaryText: RgbChannels;
}

interface PrintFixtureAudit {
  tocPresent: boolean;
  tocVisible: boolean;
  tocDisplay: string;
  tocWidth: number;
  tocHeight: number;
  tableContainerPresent: boolean;
  tableOverflowX: string;
  tableScrollWidth: number;
  tableClientWidth: number;
}

async function auditPrintContrast(page: Page): Promise<ContrastAudit> {
  return page.evaluate((minParagraphLength) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas context unavailable");

    const contrastVsWhite = (el: Element | null): number => {
      if (!el) return 0;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(el).color;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
      const toLinear = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const lum =
        0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
      return Number((1.05 / (lum + 0.05)).toFixed(2));
    };

    const isVisible = (el: Element | null): boolean => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const main = document.querySelector<HTMLElement>("main");
    const h1 = main?.querySelector<HTMLElement>("h1") ?? null;
    const paragraph =
      Array.from(main?.querySelectorAll<HTMLElement>("p") ?? []).find(
        (p) => (p.textContent?.trim().length ?? 0) > minParagraphLength,
      ) ?? null;
    const footerLinks = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("footer a[href]"),
    );
    const visibleFooterLinks = footerLinks.filter((link) => isVisible(link));
    const firstFooterLink = visibleFooterLinks[0] ?? footerLinks[0] ?? null;

    return {
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      mainVisible: isVisible(main),
      h1Visible: isVisible(h1),
      h1ContrastVsWhite: contrastVsWhite(h1),
      paragraphVisible: isVisible(paragraph),
      paragraphContrastVsWhite: contrastVsWhite(paragraph),
      visibleFooterLinkCount: visibleFooterLinks.length,
      footerLinkVisible: isVisible(firstFooterLink),
      footerLinkContrastVsWhite: contrastVsWhite(firstFooterLink),
    };
  }, MIN_PARAGRAPH_LENGTH);
}

async function auditPrintOverlays(page: Page): Promise<OverlayAudit> {
  return page.evaluate(() => {
    const isVisible = (el: Element | null): boolean => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const overlaps = (a: Element | null, b: Element | null): boolean => {
      if (!isVisible(a) || !isVisible(b) || !a || !b) return false;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (
        ra.left < rb.right &&
        ra.right > rb.left &&
        ra.top < rb.bottom &&
        ra.bottom > rb.top
      );
    };

    const displayOf = (el: Element | null): string =>
      el ? getComputedStyle(el).display : "";

    const main = document.querySelector<HTMLElement>("main");
    const footer = document.querySelector<HTMLElement>("footer");
    const header = document.querySelector<HTMLElement>("body > header");
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    const skipLink = document.querySelector<HTMLElement>(".skip-link");
    const footerThemeToggle = document.querySelector<HTMLElement>(
      "[data-testid='footer-theme-toggle']",
    );
    const footerCookieSettings =
      document.querySelector<HTMLElement>("footer nav button");
    const headerUtilityControls = document.querySelector<HTMLElement>(
      "[data-testid='header-utility-controls']",
    );
    const headerDesktopNav = document.querySelector<HTMLElement>(
      "[data-testid='header-desktop-nav']",
    );
    const legalToc = document.querySelector<HTMLElement>("main aside");
    const scrollableTable = document.querySelector<HTMLElement>(
      "[data-scrollable-table='true']",
    );
    const langBars = Array.from(
      document.querySelectorAll<HTMLElement>("[id^='language-suggestion-']"),
    );

    return {
      headerPosition: header ? getComputedStyle(header).position : "",
      headerOverlapsMain: overlaps(header, main),
      headerOverlapsFooter: overlaps(header, footer),
      cookieBannerPresent: banner !== null,
      cookieBannerVisible: isVisible(banner),
      cookieBannerDisplay: displayOf(banner),
      cookieBannerOverlapsFooter: overlaps(banner, footer),
      skipLinkPresent: skipLink !== null,
      skipLinkVisible: isVisible(skipLink),
      skipLinkDisplay: displayOf(skipLink),
      footerThemeTogglePresent: footerThemeToggle !== null,
      footerThemeToggleVisible: isVisible(footerThemeToggle),
      footerCookieSettingsPresent: footerCookieSettings !== null,
      footerCookieSettingsVisible: isVisible(footerCookieSettings),
      headerUtilityControlsPresent: headerUtilityControls !== null,
      headerUtilityControlsVisible: isVisible(headerUtilityControls),
      headerDesktopNavPresent: headerDesktopNav !== null,
      headerDesktopNavVisible: isVisible(headerDesktopNav),
      legalTocPresent: legalToc !== null,
      legalTocVisible: isVisible(legalToc),
      languageSuggestionPresent: langBars.length > 0,
      languageSuggestionVisible: langBars.some((bar) => isVisible(bar)),
      scrollableTablePresent: scrollableTable !== null,
      scrollableTableOverflowX: scrollableTable
        ? getComputedStyle(scrollableTable).overflowX
        : null,
    };
  });
}

async function readPendingBannerPrintDisplay(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    if (!banner) return "missing";
    const wasPending = root.hasAttribute("data-consent-pending");
    const wasHidden = banner.hidden;
    root.setAttribute("data-consent-pending", "");
    banner.hidden = true;
    const display = getComputedStyle(banner).display;
    if (!wasPending) root.removeAttribute("data-consent-pending");
    banner.hidden = wasHidden;
    return display;
  });
}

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

function assertContrastAudit(contrast: ContrastAudit) {
  expect(contrast.colorScheme).toBe("light");
  expect(contrast.mainVisible).toBe(true);
  expect(contrast.h1Visible).toBe(true);
  expect(contrast.h1ContrastVsWhite).toBeGreaterThanOrEqual(
    MIN_TEXT_CONTRAST_RATIO,
  );
  expect(contrast.paragraphVisible).toBe(true);
  expect(contrast.paragraphContrastVsWhite).toBeGreaterThanOrEqual(
    MIN_TEXT_CONTRAST_RATIO,
  );
  expect(contrast.visibleFooterLinkCount).toBeGreaterThan(0);
  expect(contrast.footerLinkVisible).toBe(true);
  expect(contrast.footerLinkContrastVsWhite).toBeGreaterThanOrEqual(
    MIN_TEXT_CONTRAST_RATIO,
  );
}

// 切入打印态前先验证页面必有交互控件确实存在且处于屏幕可见态，杜绝节点缺失导致的空断言假通过。
function assertScreenPreconditions(
  overlays: OverlayAudit,
  expectLanguageSuggestion: boolean,
) {
  expect(overlays.cookieBannerPresent).toBe(true);
  expect(overlays.cookieBannerVisible).toBe(true);
  expect(overlays.cookieBannerDisplay).not.toBe("none");
  expect(overlays.skipLinkPresent).toBe(true);
  expect(overlays.skipLinkDisplay).not.toBe("none");
  expect(overlays.footerThemeTogglePresent).toBe(true);
  expect(overlays.footerThemeToggleVisible).toBe(true);
  expect(overlays.footerCookieSettingsPresent).toBe(true);
  expect(overlays.footerCookieSettingsVisible).toBe(true);
  expect(overlays.headerUtilityControlsPresent).toBe(true);
  expect(overlays.headerUtilityControlsVisible).toBe(true);
  expect(overlays.headerDesktopNavPresent).toBe(true);
  expect(overlays.headerDesktopNavVisible).toBe(true);
  if (expectLanguageSuggestion) {
    expect(overlays.languageSuggestionPresent).toBe(true);
    expect(overlays.languageSuggestionVisible).toBe(true);
  }
  if (overlays.legalTocPresent) {
    expect(overlays.legalTocVisible).toBe(true);
  }
}

function assertOverlayAudit(
  overlays: OverlayAudit,
  expectLanguageSuggestion: boolean,
) {
  expect(overlays.headerPosition).toBe("static");
  expect(overlays.headerOverlapsMain).toBe(false);
  expect(overlays.headerOverlapsFooter).toBe(false);
  expect(overlays.cookieBannerPresent).toBe(true);
  expect(overlays.cookieBannerVisible).toBe(false);
  expect(overlays.cookieBannerDisplay).toBe("none");
  expect(overlays.cookieBannerOverlapsFooter).toBe(false);
  expect(overlays.skipLinkPresent).toBe(true);
  expect(overlays.skipLinkVisible).toBe(false);
  expect(overlays.skipLinkDisplay).toBe("none");
  expect(overlays.footerThemeTogglePresent).toBe(true);
  expect(overlays.footerThemeToggleVisible).toBe(false);
  expect(overlays.footerCookieSettingsPresent).toBe(true);
  expect(overlays.footerCookieSettingsVisible).toBe(false);
  expect(overlays.headerUtilityControlsPresent).toBe(true);
  expect(overlays.headerUtilityControlsVisible).toBe(false);
  expect(overlays.headerDesktopNavPresent).toBe(true);
  expect(overlays.headerDesktopNavVisible).toBe(false);
  if (overlays.legalTocPresent) {
    expect(overlays.legalTocVisible).toBe(false);
  }
  if (expectLanguageSuggestion) {
    expect(overlays.languageSuggestionPresent).toBe(true);
  }
  expect(overlays.languageSuggestionVisible).toBe(false);
  if (overlays.scrollableTablePresent) {
    expect(overlays.scrollableTableOverflowX).toBe("visible");
  }
}

async function readColorChannels(
  page: Page,
  cssExpression: string,
): Promise<RgbChannels> {
  return page.evaluate((expr) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas context unavailable");
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = expr;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b] as const;
  }, cssExpression);
}

async function readBrandState(page: Page): Promise<BrandState> {
  return page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const button = document.querySelector<HTMLElement>(
      "main button[type='submit']",
    );
    return {
      colorScheme: rootStyle.colorScheme,
      buttonBg: button ? getComputedStyle(button).backgroundColor : "",
      buttonPrimaryBgToken: rootStyle
        .getPropertyValue("--button-primary-bg")
        .trim(),
      primary: rootStyle.getPropertyValue("--primary").trim(),
      primaryText: rootStyle.getPropertyValue("--primary-text").trim(),
      isDarkClass: document.documentElement.classList.contains("dark"),
    };
  });
}

async function readSettledBrandRgb(page: Page): Promise<{
  state: BrandState;
  rgb: ResolvedBrandRgb;
}> {
  let result: { state: BrandState; rgb: ResolvedBrandRgb } | undefined;
  await expect(async () => {
    const state = await readBrandState(page);
    const buttonBg = await readColorChannels(page, state.buttonBg);
    const buttonPrimaryBgToken = await readColorChannels(
      page,
      state.buttonPrimaryBgToken,
    );
    const primary = await readColorChannels(page, state.primary);
    const primaryText = await readColorChannels(page, state.primaryText);
    // 等待主题切换过渡结束，确保按钮实测背景色与当前语义令牌完全一致。
    expect(buttonBg).toEqual(buttonPrimaryBgToken);
    result = {
      state,
      rgb: { buttonBg, buttonPrimaryBgToken, primary, primaryText },
    };
  }).toPass();
  if (!result) {
    throw new Error("未能采集到稳定的品牌语义色计算值");
  }
  return result;
}

async function patchLightRootBrandTokens(page: Page): Promise<number> {
  return page.evaluate((derivedBrand) => {
    const brandKeys = Object.keys(derivedBrand);
    let patched = 0;

    const visitRules = (rules: CSSRuleList, inPrint: boolean) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) {
          const isPrintMedia = /\bprint\b/iu.test(rule.conditionText);
          visitRules(rule.cssRules, inPrint || isPrintMedia);
        } else if (
          !inPrint &&
          rule instanceof CSSStyleRule &&
          rule.selectorText === ":root" &&
          brandKeys.some(
            (token) => rule.style.getPropertyValue(token).trim().length > 0,
          )
        ) {
          for (const [token, value] of Object.entries(derivedBrand)) {
            rule.style.setProperty(token, value);
          }
          patched += 1;
        }
      }
    };

    for (const sheet of Array.from(document.styleSheets)) {
      try {
        visitRules(sheet.cssRules, false);
      } catch {
        // 跳过无法读取 cssRules 的跨源样式表。
      }
    }
    return patched;
  }, DERIVED_BRAND_SCALE);
}

async function auditPrintFixture(page: Page): Promise<PrintFixtureAudit> {
  return page.evaluate(() => {
    const toc = document.querySelector<HTMLElement>("main aside");
    const tableContainer = document.querySelector<HTMLElement>(
      "[data-scrollable-table='true']",
    );
    const tocStyle = toc ? getComputedStyle(toc) : null;
    const tocRect = toc ? toc.getBoundingClientRect() : null;
    const tocVisible = Boolean(
      tocStyle &&
      tocRect &&
      tocStyle.display !== "none" &&
      tocStyle.visibility !== "hidden" &&
      tocRect.width > 0 &&
      tocRect.height > 0,
    );
    return {
      tocPresent: toc !== null,
      tocVisible,
      tocDisplay: tocStyle ? tocStyle.display : "",
      tocWidth: tocRect ? tocRect.width : 0,
      tocHeight: tocRect ? tocRect.height : 0,
      tableContainerPresent: tableContainer !== null,
      tableOverflowX: tableContainer
        ? getComputedStyle(tableContainer).overflowX
        : "",
      tableScrollWidth: tableContainer ? tableContainer.scrollWidth : 0,
      tableClientWidth: tableContainer ? tableContainer.clientWidth : 0,
    };
  });
}

// 构造与业务内容无关的本地回环打印夹具，直接加载构建产物中的真实样式表。
function buildPrintContractFixtureHtml(stylesheetHrefs: readonly string[]) {
  const linkTags = stylesheetHrefs
    .map((href) => `<link rel="stylesheet" href="${href}" />`)
    .join("\n");
  const columnCount = 8;
  const headers = Array.from(
    { length: columnCount },
    (_, index) =>
      `<th class="px-3 py-2 text-left font-medium text-foreground whitespace-nowrap">Specification Column ${index + 1}</th>`,
  ).join("");
  const cells = Array.from(
    { length: columnCount },
    (_, index) =>
      `<td class="px-3 py-2 text-muted-foreground whitespace-nowrap">Wide-Cell-Value-Segment-${index + 1}-0123456789</td>`,
  ).join("");

  return `<!doctype html>
<html lang="${DEFAULT_LOCALE}">
  <head>
    <meta charset="utf-8" />
    <title>Print Contract Fixture</title>
    ${linkTags}
  </head>
  <body>
    <main class="mx-auto max-w-narrow px-6 py-8">
      <h1 class="text-heading mb-4">Print Layout Contract</h1>
      <div class="grid gap-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,1.2fr)] print:block">
        <article class="min-w-0">
          <h2 id="section-a" class="text-section">Section A</h2>
          <p class="mt-3 text-base text-muted-foreground">
            Content-independent fixture paragraph verifying overflow tables and table of contents print rules.
          </p>
          <div class="relative mt-4">
            <div class="overflow-x-auto" data-scrollable-table="true" role="region" tabindex="0">
              <table class="w-full text-sm">
                <thead><tr class="border-b">${headers}</tr></thead>
                <tbody><tr class="border-b last:border-0">${cells}</tr></tbody>
              </table>
            </div>
          </div>
          <h2 id="section-b" class="text-section mt-10">Section B</h2>
        </article>
        <aside class="order-first surface-card p-4 text-sm lg:order-none print:hidden">
          <h2 class="mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Contents</h2>
          <nav aria-label="Contents">
            <ol class="space-y-2">
              <li><a href="#section-a">Section A</a></li>
              <li><a href="#section-b">Section B</a></li>
            </ol>
          </nav>
        </aside>
      </div>
    </main>
  </body>
</html>`;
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
          const response = await page.goto(
            localizePath(locale, LEGAL_PAGE_PATH),
            { waitUntil: "domcontentloaded" },
          );
          expect(response?.status()).toBe(200);

          const cookieBanner = page.getByRole("region", { name: cookie.title });
          await expect(cookieBanner).toBeVisible();
          await setScreenTheme(page, screenTheme);

          if (alternateLocale) {
            await expect(
              page.locator(`#language-suggestion-${alternateLocale}`),
            ).toBeVisible();
          }

          assertScreenPreconditions(
            await auditPrintOverlays(page),
            Boolean(alternateLocale),
          );

          await page.emulateMedia({ media: "print" });
          await expect(async () => {
            assertContrastAudit(await auditPrintContrast(page));
          }).toPass();
          assertOverlayAudit(
            await auditPrintOverlays(page),
            Boolean(alternateLocale),
          );
          expect(await readPendingBannerPrintDisplay(page)).toBe("none");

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
          await expect(cookieBanner).toBeVisible();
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

    const fixtureHtml = buildPrintContractFixtureHtml(stylesheetHrefs);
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

      // 先在浅色屏幕态采样覆写前的模板基线，再覆写非 print 的 :root 品牌色阶并确认语义色真实变化。
      await setScreenTheme(page, "light");
      const beforePatchLight = await readSettledBrandRgb(page);

      const patchedRuleCount = await patchLightRootBrandTokens(page);
      expect(patchedRuleCount).toBeGreaterThan(0);

      let expectedLightPrint: ResolvedBrandRgb = beforePatchLight.rgb;
      await expect(async () => {
        const afterPatchLight = await readSettledBrandRgb(page);
        expect(afterPatchLight.rgb.buttonBg).not.toEqual(
          beforePatchLight.rgb.buttonBg,
        );
        expect(afterPatchLight.rgb.primary).not.toEqual(
          beforePatchLight.rgb.primary,
        );
        expect(afterPatchLight.rgb.primaryText).not.toEqual(
          beforePatchLight.rgb.primaryText,
        );
        expectedLightPrint = afterPatchLight.rgb;
      }).toPass();

      await setScreenTheme(page, screenTheme);
      let beforePrintScreenButtonRgb: RgbChannels = [0, 0, 0];
      await expect(async () => {
        const { state, rgb } = await readSettledBrandRgb(page);
        beforePrintScreenButtonRgb = rgb.buttonBg;
        if (screenTheme === "light") {
          expect(rgb.buttonBg).toEqual(expectedLightPrint.buttonBg);
        } else {
          expect(state.isDarkClass).toBe(true);
          expect(rgb.buttonBg).not.toEqual(expectedLightPrint.buttonBg);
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
