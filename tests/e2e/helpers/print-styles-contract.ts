import { expect, type Page } from "@playwright/test";
import { SINGLE_SITE_FOOTER_COLUMNS } from "@/config/single-site";
import { SINGLE_SITE_NAVIGATION } from "@/config/single-site-navigation";

const MIN_TEXT_CONTRAST_RATIO = 4.5;
const MIN_PARAGRAPH_LENGTH = 20;
const DESKTOP_NAV_BREAKPOINT_PX = 1024;

// 覆盖浅色 :root 中全部 12 级品牌色阶，兼容派生站将语义令牌映射到任意 --brand-1..12。
const DERIVED_BRAND_SCALE: Readonly<Record<string, string>> = {
  "--brand-1": "#f4fcf7",
  "--brand-2": "#e9f9ef",
  "--brand-3": "#d9f5e5",
  "--brand-4": "#c3edd5",
  "--brand-5": "#a5e1bf",
  "--brand-6": "#84d3a6",
  "--brand-7": "#62c48c",
  "--brand-8": "#3ab06d",
  "--brand-9": "#1a8a4a",
  "--brand-10": "#157a40",
  "--brand-11": "#116b38",
  "--brand-12": "#0a4424",
};

// 当派生站将语义令牌直接写成自定义字面量或与上方色阶撞色时，选用与原浅/深色均不同的高对比度测试色。
const FALLBACK_SEMANTIC_BRAND_CANDIDATES = [
  "#6b21a8",
  "#9a3412",
  "#0f766e",
] as const;

export type RgbChannels = readonly [number, number, number];

export interface ExpectedConsentUi {
  expectConsentBanner: boolean;
  expectFooterCookieSettings: boolean;
}

export interface ExpectedHeaderDesktopNav {
  expectPresent: boolean;
  expectVisibleOnScreen: boolean;
}

export interface ExpectedOverlayUi {
  expectLanguageSuggestion: boolean;
  consentUi: ExpectedConsentUi;
  headerDesktopNav: ExpectedHeaderDesktopNav;
}

export interface ContrastAudit {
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

export interface OverlayAudit {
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

export interface BrandState {
  colorScheme: string;
  buttonBg: string;
  buttonPrimaryBgToken: string;
  primary: string;
  primaryText: string;
  isDarkClass: boolean;
}

export interface ResolvedBrandRgb {
  buttonBg: RgbChannels;
  buttonPrimaryBgToken: RgbChannels;
  primary: RgbChannels;
  primaryText: RgbChannels;
}

export interface PrintFixtureAudit {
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

// 从构建与测试运行配置推导是否应渲染 Cookie 同意控件，绝不事后观察 DOM 节点决定预期。
export function resolveExpectedConsentUi(): ExpectedConsentUi {
  const usesBuiltInWebServer = !(
    process.env.STAGING_URL?.trim() || process.env.PLAYWRIGHT_BASE_URL?.trim()
  );
  // 内置 webServer 模式由 playwright.config.ts 固定注入合成 GA（G-E2ETEST000），
  // 即使父进程（如未配置 GA 的生产 release proof）传入空字符串也不影响内置服务；
  // 外部服务（STAGING_URL / PLAYWRIGHT_BASE_URL）模式则严格按调用方传入的真实构建配置判断。
  const isGaConfigured = usesBuiltInWebServer
    ? true
    : Boolean(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim());
  const hasSupportFooterColumn = SINGLE_SITE_FOOTER_COLUMNS.some(
    (column) => column.key === "support",
  );
  return {
    expectConsentBanner: isGaConfigured,
    expectFooterCookieSettings: isGaConfigured && hasSupportFooterColumn,
  };
}

// 从真实主导航配置与视口断点独立推导桌面导航存在性与屏幕可见性，兼容空导航派生站与 <1024px 窄屏/移动项目。
export function resolveExpectedHeaderDesktopNav(
  viewportWidth: number,
): ExpectedHeaderDesktopNav {
  const hasRenderableDesktopNav = SINGLE_SITE_NAVIGATION.some((item) =>
    item.groups ? item.groups.some((group) => group.links.length > 0) : true,
  );
  return {
    expectPresent: hasRenderableDesktopNav,
    expectVisibleOnScreen:
      hasRenderableDesktopNav && viewportWidth >= DESKTOP_NAV_BREAKPOINT_PX,
  };
}

export function sameRgb(a: RgbChannels, b: RgbChannels): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export async function auditPrintContrast(page: Page): Promise<ContrastAudit> {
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

export async function auditPrintOverlays(page: Page): Promise<OverlayAudit> {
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

export async function readPendingBannerPrintDisplay(
  page: Page,
): Promise<string> {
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

export function assertContrastAudit(contrast: ContrastAudit) {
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

// 切入打印态前先按真实配置与断点验证交互控件状态，杜绝节点缺失导致的空断言假通过。
export function assertScreenPreconditions(
  overlays: OverlayAudit,
  expected: ExpectedOverlayUi,
) {
  const { consentUi, expectLanguageSuggestion, headerDesktopNav } = expected;
  if (consentUi.expectConsentBanner) {
    expect(overlays.cookieBannerPresent).toBe(true);
    expect(overlays.cookieBannerVisible).toBe(true);
    expect(overlays.cookieBannerDisplay).not.toBe("none");
  } else {
    expect(overlays.cookieBannerPresent).toBe(false);
    expect(overlays.cookieBannerVisible).toBe(false);
  }
  expect(overlays.skipLinkPresent).toBe(true);
  expect(overlays.skipLinkDisplay).not.toBe("none");
  expect(overlays.footerThemeTogglePresent).toBe(true);
  expect(overlays.footerThemeToggleVisible).toBe(true);
  if (consentUi.expectFooterCookieSettings) {
    expect(overlays.footerCookieSettingsPresent).toBe(true);
    expect(overlays.footerCookieSettingsVisible).toBe(true);
  } else {
    expect(overlays.footerCookieSettingsPresent).toBe(false);
    expect(overlays.footerCookieSettingsVisible).toBe(false);
  }
  expect(overlays.headerUtilityControlsPresent).toBe(true);
  expect(overlays.headerUtilityControlsVisible).toBe(true);
  expect(overlays.headerDesktopNavPresent).toBe(headerDesktopNav.expectPresent);
  expect(overlays.headerDesktopNavVisible).toBe(
    headerDesktopNav.expectVisibleOnScreen,
  );
  if (expectLanguageSuggestion) {
    expect(overlays.languageSuggestionPresent).toBe(true);
    expect(overlays.languageSuggestionVisible).toBe(true);
  }
  if (overlays.legalTocPresent) {
    expect(overlays.legalTocVisible).toBe(true);
  }
}

export function assertOverlayAudit(
  overlays: OverlayAudit,
  expected: ExpectedOverlayUi,
) {
  const { consentUi, expectLanguageSuggestion, headerDesktopNav } = expected;
  expect(overlays.headerPosition).toBe("static");
  expect(overlays.headerOverlapsMain).toBe(false);
  expect(overlays.headerOverlapsFooter).toBe(false);
  if (consentUi.expectConsentBanner) {
    expect(overlays.cookieBannerPresent).toBe(true);
    expect(overlays.cookieBannerDisplay).toBe("none");
  } else {
    expect(overlays.cookieBannerPresent).toBe(false);
  }
  expect(overlays.cookieBannerVisible).toBe(false);
  expect(overlays.cookieBannerOverlapsFooter).toBe(false);
  expect(overlays.skipLinkPresent).toBe(true);
  expect(overlays.skipLinkVisible).toBe(false);
  expect(overlays.skipLinkDisplay).toBe("none");
  expect(overlays.footerThemeTogglePresent).toBe(true);
  expect(overlays.footerThemeToggleVisible).toBe(false);
  expect(overlays.footerCookieSettingsPresent).toBe(
    consentUi.expectFooterCookieSettings,
  );
  expect(overlays.footerCookieSettingsVisible).toBe(false);
  expect(overlays.headerUtilityControlsPresent).toBe(true);
  expect(overlays.headerUtilityControlsVisible).toBe(false);
  expect(overlays.headerDesktopNavPresent).toBe(headerDesktopNav.expectPresent);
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

export async function readColorChannels(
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

export async function readBrandState(page: Page): Promise<BrandState> {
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

export async function readSettledBrandRgb(page: Page): Promise<{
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

async function pickDistinctFallbackColor(
  page: Page,
  avoidColors: readonly RgbChannels[],
): Promise<string> {
  for (const candidate of FALLBACK_SEMANTIC_BRAND_CANDIDATES) {
    const rgb = await readColorChannels(page, candidate);
    if (!avoidColors.some((avoid) => sameRgb(rgb, avoid))) {
      return candidate;
    }
  }
  return FALLBACK_SEMANTIC_BRAND_CANDIDATES[0];
}

async function patchLightRootCssProperties(
  page: Page,
  tokenOverrides: Readonly<Record<string, string>>,
  matchTokens: readonly string[],
): Promise<number> {
  return page.evaluate(
    ({ overrides, matchKeys }) => {
      let patched = 0;

      const isRootSelector = (selectorText: string): boolean =>
        selectorText
          .split(",")
          .map((part) => part.trim())
          .includes(":root");

      const visitRules = (rules: CSSRuleList, inExcludedMedia: boolean) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSMediaRule) {
            const isExcluded =
              /\bprint\b/iu.test(rule.conditionText) ||
              /prefers-contrast/iu.test(rule.conditionText);
            visitRules(rule.cssRules, inExcludedMedia || isExcluded);
          } else if (rule instanceof CSSGroupingRule) {
            visitRules(rule.cssRules, inExcludedMedia);
          } else if (
            !inExcludedMedia &&
            rule instanceof CSSStyleRule &&
            isRootSelector(rule.selectorText) &&
            matchKeys.some(
              (token) => rule.style.getPropertyValue(token).trim().length > 0,
            )
          ) {
            for (const [token, value] of Object.entries(overrides)) {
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
    },
    { overrides: tokenOverrides, matchKeys: matchTokens },
  );
}

// 先覆写全部 12 级 --brand-* 色阶；若有语义令牌在浅色 :root 中写成自定义字面量或恰好未变化，则针对该语义令牌补写测试色。
export async function applyDerivedLightBrandVariant(
  page: Page,
  beforePatchLight: ResolvedBrandRgb,
  beforePatchDark: ResolvedBrandRgb,
): Promise<ResolvedBrandRgb> {
  const brandScaleKeys = Object.keys(DERIVED_BRAND_SCALE);
  const patchedScaleCount = await patchLightRootCssProperties(
    page,
    DERIVED_BRAND_SCALE,
    brandScaleKeys,
  );
  expect(patchedScaleCount).toBeGreaterThan(0);

  const afterScalePatch = await readSettledBrandRgb(page);
  const semanticOverrides: Record<string, string> = {};

  if (
    sameRgb(afterScalePatch.rgb.buttonBg, beforePatchLight.buttonBg) ||
    sameRgb(
      afterScalePatch.rgb.buttonPrimaryBgToken,
      beforePatchLight.buttonPrimaryBgToken,
    )
  ) {
    semanticOverrides["--button-primary-bg"] = await pickDistinctFallbackColor(
      page,
      [beforePatchLight.buttonBg, beforePatchDark.buttonBg],
    );
  }
  if (sameRgb(afterScalePatch.rgb.primary, beforePatchLight.primary)) {
    semanticOverrides["--primary"] = await pickDistinctFallbackColor(page, [
      beforePatchLight.primary,
      beforePatchDark.primary,
    ]);
  }
  if (sameRgb(afterScalePatch.rgb.primaryText, beforePatchLight.primaryText)) {
    semanticOverrides["--primary-text"] = await pickDistinctFallbackColor(
      page,
      [beforePatchLight.primaryText, beforePatchDark.primaryText],
    );
  }

  const semanticKeys = Object.keys(semanticOverrides);
  if (semanticKeys.length > 0) {
    const patchedSemanticCount = await patchLightRootCssProperties(
      page,
      semanticOverrides,
      [...semanticKeys, ...brandScaleKeys],
    );
    expect(patchedSemanticCount).toBeGreaterThan(0);
  }

  let expectedLightPrint: ResolvedBrandRgb = beforePatchLight;
  await expect(async () => {
    const afterPatchLight = await readSettledBrandRgb(page);
    expect(afterPatchLight.rgb.buttonBg).not.toEqual(beforePatchLight.buttonBg);
    expect(afterPatchLight.rgb.buttonPrimaryBgToken).not.toEqual(
      beforePatchLight.buttonPrimaryBgToken,
    );
    expect(afterPatchLight.rgb.primary).not.toEqual(beforePatchLight.primary);
    expect(afterPatchLight.rgb.primaryText).not.toEqual(
      beforePatchLight.primaryText,
    );
    expectedLightPrint = afterPatchLight.rgb;
  }).toPass();

  return expectedLightPrint;
}

export async function auditPrintFixture(
  page: Page,
): Promise<PrintFixtureAudit> {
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
export function buildPrintContractFixtureHtml(
  locale: string,
  stylesheetHrefs: readonly string[],
) {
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
<html lang="${locale}">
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
