import { expect, test, type Locator, type Page } from "@playwright/test";
import { JSDOM } from "jsdom";
import { createTranslator, type Messages } from "next-intl";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

function createLocaleTranslator(
  locale: (typeof LOCALES_CONFIG.locales)[number],
) {
  return createTranslator({
    locale,
    messages: getLocaleMessages(locale) as Messages,
    onError: (error) => {
      throw error;
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function replaceUniqueHtmlFragment(
  html: string,
  pattern: RegExp,
  replacement: string | ((...args: string[]) => string),
  description: string,
): string {
  let matchCount = 0;
  const nextHtml = html.replace(pattern, (...args) => {
    matchCount += 1;
    if (typeof replacement === "function") {
      return replacement(...(args as string[]));
    }
    return replacement;
  });
  if (matchCount !== 1) {
    throw new Error(
      `Expected exactly 1 match for ${description}, found ${matchCount}`,
    );
  }
  return nextHtml;
}

function removeUniqueFallbackLanguageSwitcherBlock(navHtml: string): string {
  const dom = new JSDOM(navHtml);
  try {
    const switchers = dom.window.document.querySelectorAll(
      'details[data-testid="mobile-language-switcher"]',
    );
    const [switcher] = Array.from(switchers);
    if (switchers.length !== 1 || !switcher) {
      throw new Error(
        `Expected exactly 1 match for fallback panel language switcher block, found ${switchers.length}`,
      );
    }
    const wrapper = switcher.parentElement;
    if (!wrapper || wrapper.tagName !== "DIV") {
      throw new Error(
        "Missing enclosing <div> for fallback panel language switcher block",
      );
    }
    wrapper.remove();
    const nav = dom.window.document.querySelector(
      'nav[data-testid="header-mobile-navigation-fallback-links"]',
    );
    if (!nav) {
      throw new Error("Missing fallback navigation element");
    }
    return nav.outerHTML;
  } finally {
    dom.window.close();
  }
}

function removeFallbackNavDirectList(html: string): string {
  const dom = new JSDOM(html);
  try {
    const navs = dom.window.document.querySelectorAll(
      'nav[data-testid="header-mobile-navigation-fallback-links"]',
    );
    const [nav] = Array.from(navs);
    if (navs.length !== 1 || !nav) {
      throw new Error(
        `Expected exactly 1 match for fallback panel navigation links, found ${navs.length}`,
      );
    }
    for (const child of Array.from(nav.children)) {
      if (child.tagName === "UL") {
        child.remove();
      }
    }
    const doctype = dom.window.document.doctype
      ? `<!DOCTYPE ${dom.window.document.doctype.name}>`
      : "";
    return `${doctype}${dom.window.document.documentElement.outerHTML}`;
  } finally {
    dom.window.close();
  }
}

async function routeDocumentHtml(
  page: Page,
  path: string,
  transform: (html: string) => string,
): Promise<void> {
  await page.route(`**${path}`, async (route) => {
    if (route.request().resourceType() !== "document") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    await route.fulfill({ response, body: transform(await response.text()) });
  });
}

async function pressTabUntilFocused(
  page: Page,
  target: Locator,
): Promise<void> {
  const focusableCount = await page.evaluate(
    () =>
      document.querySelectorAll(
        'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      ).length,
  );
  const maxPresses = Math.max(30, focusableCount + 10);

  for (let i = 0; i < maxPresses; i += 1) {
    await page.keyboard.press("Tab");
    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      return;
    }
  }

  await expect(target).toBeFocused();
}

async function measureAndAssertFocus(
  focusTarget: Locator,
  details: string,
  expectedMinScrollY: number,
): Promise<{ fitsInsidePanel: boolean }> {
  const metrics = await focusTarget.evaluate((targetEl) => {
    const summaryEl = document.querySelector<HTMLElement>(
      '[data-testid="header-mobile-menu-button"]',
    );
    const panelEl = document.querySelector<HTMLElement>(
      '[data-testid="header-mobile-navigation-fallback-panel"]',
    );
    if (!summaryEl || !panelEl) {
      throw new Error("Missing fallback summary or panel");
    }
    const summaryRect = summaryEl.getBoundingClientRect();
    const summaryHit = document.elementFromPoint(
      summaryRect.left + summaryRect.width / 2,
      summaryRect.top + summaryRect.height / 2,
    );
    const panelRect = panelEl.getBoundingClientRect();
    const panelStyle = getComputedStyle(panelEl);
    const panelClipTop =
      panelRect.top + (Number.parseFloat(panelStyle.borderTopWidth) || 0);
    const panelClipBottom =
      panelRect.bottom - (Number.parseFloat(panelStyle.borderBottomWidth) || 0);
    const panelClipLeft =
      panelRect.left + (Number.parseFloat(panelStyle.borderLeftWidth) || 0);
    const panelClipRight =
      panelRect.right - (Number.parseFloat(panelStyle.borderRightWidth) || 0);
    const targetRect = targetEl.getBoundingClientRect();
    const targetStyle = getComputedStyle(targetEl);
    const outlineWidth = Number.parseFloat(targetStyle.outlineWidth) || 0;
    const outlineOffset = Number.parseFloat(targetStyle.outlineOffset) || 0;
    const ringExpand = outlineWidth + outlineOffset;
    const measureVertical = () => {
      const tRect = targetEl.getBoundingClientRect();
      const r = document.createRange();
      r.selectNodeContents(targetEl);
      const txtRect = r.getBoundingClientRect();
      return {
        targetTop: Number(tRect.top.toFixed(1)),
        targetBottom: Number(tRect.bottom.toFixed(1)),
        textTop: Number(txtRect.top.toFixed(1)),
        textBottom: Number(txtRect.bottom.toFixed(1)),
        focusRingTop: Number((tRect.top - ringExpand).toFixed(1)),
        focusRingBottom: Number((tRect.bottom + ringExpand).toFixed(1)),
      };
    };

    const initialVertical = measureVertical();
    const panelClipHeight = panelClipBottom - panelClipTop;
    const focusRingHeight =
      initialVertical.focusRingBottom - initialVertical.focusRingTop;
    const fitsInsidePanel = focusRingHeight <= panelClipHeight + 1;
    const maxScroll = Math.max(0, panelEl.scrollHeight - panelEl.clientHeight);
    const originalScrollTop = panelEl.scrollTop;

    const visLeft = Math.max(targetRect.left, panelClipLeft, 0);
    const visRight = Math.min(
      targetRect.right,
      panelClipRight,
      window.innerWidth,
    );
    const visTop = Math.max(targetRect.top, panelClipTop, 0);
    const visBottom = Math.min(
      targetRect.bottom,
      panelClipBottom,
      window.innerHeight,
    );
    const hasVisibleArea = visRight - visLeft > 1 && visBottom - visTop > 1;
    const targetHit = hasVisibleArea
      ? document.elementFromPoint(
          (visLeft + visRight) / 2,
          (visTop + visBottom) / 2,
        )
      : null;
    const targetUnobstructed =
      targetHit !== null &&
      (targetHit === targetEl || targetEl.contains(targetHit));
    const isOperable =
      targetEl.tagName === "A"
        ? Boolean(targetEl.getAttribute("href")?.trim())
        : targetEl.tagName === "SUMMARY" || targetEl.tagName === "BUTTON";

    let topReach: ReturnType<typeof measureVertical> | null = null;
    let bottomReach: ReturnType<typeof measureVertical> | null = null;
    if (!fitsInsidePanel) {
      const topDelta = initialVertical.focusRingTop - panelClipTop;
      panelEl.scrollTop = Math.max(
        0,
        Math.min(maxScroll, originalScrollTop + topDelta - 4),
      );
      topReach = measureVertical();

      const bottomDelta = measureVertical().focusRingBottom - panelClipBottom;
      panelEl.scrollTop = Math.max(
        0,
        Math.min(maxScroll, panelEl.scrollTop + bottomDelta + 4),
      );
      bottomReach = measureVertical();

      panelEl.scrollTop = originalScrollTop;
    }

    return {
      isFocused: document.activeElement === targetEl,
      targetUnobstructed,
      isOperable,
      fitsInsidePanel,
      windowScrollY: Math.round(window.scrollY),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      summaryUnobstructed:
        summaryHit !== null && summaryEl.contains(summaryHit),
      summaryBottom: Number(summaryRect.bottom.toFixed(1)),
      panelTop: Number(panelRect.top.toFixed(1)),
      panelBottom: Number(panelRect.bottom.toFixed(1)),
      panelLeft: Number(panelRect.left.toFixed(1)),
      panelRight: Number(panelRect.right.toFixed(1)),
      panelClipTop: Number(panelClipTop.toFixed(1)),
      panelClipBottom: Number(panelClipBottom.toFixed(1)),
      panelClipLeft: Number(panelClipLeft.toFixed(1)),
      panelClipRight: Number(panelClipRight.toFixed(1)),
      scrollTop: Number(originalScrollTop.toFixed(1)),
      maxScroll: Number(maxScroll.toFixed(1)),
      targetLeft: Number(targetRect.left.toFixed(1)),
      targetRight: Number(targetRect.right.toFixed(1)),
      ...initialVertical,
      topReach,
      bottomReach,
    };
  });

  const ctx = `${details} (${JSON.stringify(metrics)})`;
  const lte = (v: number, max: number, msg: string) =>
    expect(v, `${msg} on ${ctx}`).toBeLessThanOrEqual(max);
  const gte = (v: number, min: number, msg: string) =>
    expect(v, `${msg} on ${ctx}`).toBeGreaterThanOrEqual(min);

  expect(metrics.isFocused, `target must hold DOM focus on ${ctx}`).toBe(true);
  expect(
    metrics.targetUnobstructed,
    `visible target area must be unobstructed on ${ctx}`,
  ).toBe(true);
  expect(
    metrics.isOperable,
    `target must be operable (valid href/trigger) on ${ctx}`,
  ).toBe(true);
  expect(
    metrics.summaryUnobstructed,
    `open summary trigger must remain unobstructed on ${ctx}`,
  ).toBe(true);
  lte(metrics.summaryBottom, metrics.panelTop + 1, "summary/panel overlap");

  // Panel bounds against viewport
  gte(metrics.panelTop, -1, "panel top clipped by viewport");
  lte(
    metrics.panelBottom,
    metrics.viewportHeight + 1,
    "panel bottom clipped by viewport",
  );
  gte(metrics.panelLeft, -1, "panel left overflow");
  lte(metrics.panelRight, metrics.viewportWidth + 1, "panel right");

  // Horizontal bounds of focus target inside panel
  gte(metrics.targetLeft, metrics.panelClipLeft - 1, "target left vs panel");
  lte(metrics.targetRight, metrics.panelClipRight + 1, "target right vs panel");

  if (metrics.fitsInsidePanel) {
    // Short/normal target: entire text, outer box, and focus ring must fit simultaneously
    gte(metrics.textTop, metrics.panelClipTop - 1, "text top vs panel clip");
    lte(
      metrics.textBottom,
      metrics.panelClipBottom + 1,
      "text bottom vs panel clip",
    );
    gte(metrics.textTop, -1, "text top vs viewport");
    lte(metrics.textBottom, metrics.viewportHeight + 1, "text bot vs vp");

    gte(
      metrics.targetTop,
      metrics.panelClipTop - 1,
      "outer box top vs panel clip",
    );
    lte(
      metrics.targetBottom,
      metrics.panelClipBottom + 1,
      "outer box bottom vs panel clip",
    );
    gte(metrics.targetTop, -1, "outer box top vs viewport");
    lte(
      metrics.targetBottom,
      metrics.viewportHeight + 1,
      "outer box bottom vs viewport",
    );

    gte(
      metrics.focusRingTop,
      metrics.panelClipTop - 1,
      "focus ring top vs panel clip",
    );
    lte(
      metrics.focusRingBottom,
      metrics.panelClipBottom + 1,
      "focus ring bottom vs panel clip",
    );
    gte(metrics.focusRingTop, -1, "focus ring top vs viewport");
    lte(
      metrics.focusRingBottom,
      metrics.viewportHeight + 1,
      "focus ring bottom vs viewport",
    );

    if (metrics.maxScroll > 0) {
      expect(
        metrics.scrollTop,
        `panel must scroll internally to trigger on ${ctx}`,
      ).toBeGreaterThan(0);
    }
  } else {
    // Genuinely oversized target (taller than panel clip height, e.g. single-locale long CTA at 320x360/32px):
    // verify it intersects the visible panel and both its top and bottom (text + focus ring) are reachable via panel scroll.
    expect(
      metrics.maxScroll,
      `oversized target must make panel scrollable on ${ctx}`,
    ).toBeGreaterThan(0);
    expect(
      metrics.targetBottom,
      `oversized target must intersect panel top on ${ctx}`,
    ).toBeGreaterThan(metrics.panelClipTop + 1);
    expect(
      metrics.targetTop,
      `oversized target must intersect panel bottom on ${ctx}`,
    ).toBeLessThan(metrics.panelClipBottom - 1);

    expect(metrics.topReach, `missing topReach on ${ctx}`).not.toBeNull();
    expect(metrics.bottomReach, `missing bottomReach on ${ctx}`).not.toBeNull();

    if (metrics.topReach && metrics.bottomReach) {
      gte(
        metrics.topReach.textTop,
        metrics.panelClipTop - 1,
        "oversized text top reachable vs panel clip",
      );
      gte(metrics.topReach.textTop, -1, "oversized text top vs viewport");
      gte(
        metrics.topReach.targetTop,
        metrics.panelClipTop - 1,
        "oversized box top reachable vs panel clip",
      );
      gte(
        metrics.topReach.focusRingTop,
        metrics.panelClipTop - 1,
        "oversized focus ring top reachable vs panel clip",
      );
      gte(
        metrics.topReach.focusRingTop,
        -1,
        "oversized focus ring top vs viewport",
      );

      lte(
        metrics.bottomReach.textBottom,
        metrics.panelClipBottom + 1,
        "oversized text bottom reachable vs panel clip",
      );
      lte(
        metrics.bottomReach.textBottom,
        metrics.viewportHeight + 1,
        "oversized text bottom vs viewport",
      );
      lte(
        metrics.bottomReach.targetBottom,
        metrics.panelClipBottom + 1,
        "oversized box bottom reachable vs panel clip",
      );
      lte(
        metrics.bottomReach.focusRingBottom,
        metrics.panelClipBottom + 1,
        "oversized focus ring bottom reachable vs panel clip",
      );
      lte(
        metrics.bottomReach.focusRingBottom,
        metrics.viewportHeight + 1,
        "oversized focus ring bottom vs viewport",
      );
    }
  }

  if (expectedMinScrollY === 0) {
    expect(
      metrics.windowScrollY,
      `must not require manual page scroll on ${ctx}`,
    ).toBe(0);
  } else {
    gte(metrics.windowScrollY, expectedMinScrollY, "pre-scrolled winY");
  }

  return { fitsInsidePanel: metrics.fitsInsidePanel };
}

async function verifyPanelHomeEndScroll(
  page: Page,
  fallbackPanel: Locator,
  isScrollable: boolean,
): Promise<void> {
  await page.keyboard.press("Home");
  if (isScrollable) {
    await expect
      .poll(() => fallbackPanel.evaluate((el) => el.scrollTop))
      .toBe(0);
  }
  const firstPanelItem = fallbackPanel.locator("a[href], summary").first();
  await firstPanelItem.focus();
  await expect(firstPanelItem).toBeFocused();
  await page.keyboard.press("End");
  if (isScrollable) {
    await expect
      .poll(() =>
        fallbackPanel.evaluate((el) =>
          Math.abs(el.scrollTop - (el.scrollHeight - el.clientHeight)),
        ),
      )
      .toBeLessThanOrEqual(2);
  }
}

async function assertKeyboardActivationAndClose(
  page: Page,
  menuSummary: Locator,
  fallbackPanel: Locator,
  focusTarget: Locator,
): Promise<void> {
  const targetTagName = await focusTarget.evaluate((el) => el.tagName);
  if (targetTagName === "SUMMARY") {
    const targetDetails = focusTarget.locator("..");
    await expect(targetDetails).not.toHaveAttribute("open", "");
    await page.keyboard.press("Enter");
    await expect(targetDetails).toHaveAttribute("open", "");
    await page.keyboard.press("Enter");
    await expect(targetDetails).not.toHaveAttribute("open", "");
    await menuSummary.click();
    await expect(fallbackPanel).toBeHidden();
    return;
  }

  await menuSummary.click();
  await expect(fallbackPanel).toBeHidden();
  await menuSummary.focus();
  await page.keyboard.press("Enter");
  await expect(fallbackPanel).toBeVisible();
  await pressTabUntilFocused(page, focusTarget);

  const expectedHref = await focusTarget.getAttribute("href");
  expect(expectedHref).toBeTruthy();
  const expectedPathname = new URL(expectedHref ?? "/", page.url()).pathname;
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.keyboard.press("Enter"),
  ]);
  expect(new URL(page.url()).pathname).toBe(expectedPathname);
}

async function assertEmptyNavPanelControls(
  page: Page,
  fallbackPanel: Locator,
  originalContactLabel: string,
  hasLanguageSwitch: boolean,
): Promise<Locator> {
  const panelInquiryCta = fallbackPanel
    .locator(
      '[data-testid="header-mobile-navigation-fallback-links"] > div > a[href]',
    )
    .first();
  await expect(
    fallbackPanel.locator(
      '[data-testid="header-mobile-navigation-fallback-links"] ul',
    ),
  ).toHaveCount(0);
  await expect(panelInquiryCta).toBeVisible();
  await expect(panelInquiryCta).toHaveText(originalContactLabel);
  if (hasLanguageSwitch) {
    await expect(
      fallbackPanel.getByTestId("mobile-language-trigger"),
    ).toBeVisible();
    await pressTabUntilFocused(page, panelInquiryCta);
  }
  return panelInquiryCta;
}

const NO_JS_SCENARIOS = [
  {
    name: "ordinary-nav home",
    useContact: false,
    wrappedHeader: false,
    emptyNav: false,
    tallTrigger: false,
    preScrollY: 0,
  },
  {
    name: "empty-nav contact",
    useContact: true,
    wrappedHeader: false,
    emptyNav: true,
    tallTrigger: false,
    preScrollY: 0,
  },
  {
    name: "wrapped-header long-owner contact (136px trigger)",
    useContact: true,
    wrappedHeader: true,
    emptyNav: false,
    tallTrigger: true,
    preScrollY: 0,
  },
  {
    name: "wrapped-header pre-scrolled contact",
    useContact: true,
    wrappedHeader: true,
    emptyNav: false,
    tallTrigger: false,
    preScrollY: 240,
  },
] as const;

const VIEWPORTS = [
  { width: 320, height: 360 },
  { width: 320, height: 568 },
  { width: 320, height: 844 },
] as const;

test.describe("No-JS mobile navigation fallback panel bounds (B14)", () => {
  for (const scenario of NO_JS_SCENARIOS) {
    test(`keeps panel and focused trigger unclipped for ${scenario.name} at 320x360, 320x568, and 320x844 (32px root)`, async ({
      browser,
      baseURL,
    }) => {
      const hasLanguageSwitch = LOCALES_CONFIG.locales.length > 1;
      const secondaryOrDefaultLocale =
        LOCALES_CONFIG.locales.find((locale) => locale !== DEFAULT_LOCALE) ??
        DEFAULT_LOCALE;
      const scenarioPath = scenario.useContact
        ? localizePath(secondaryOrDefaultLocale, PATHS_CONFIG.contact)
        : localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
      const scenarioLocale = scenario.useContact
        ? secondaryOrDefaultLocale
        : DEFAULT_LOCALE;
      const originalContactLabel = createLocaleTranslator(scenarioLocale)(
        "navigation.contactSales",
      );
      const wrappedCtaText =
        "Solicitar información & presupuesto <OEM/ODM> '24h' para proyectos industriales";
      const syntheticLogoSvg = `data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32"><rect width="140" height="32" fill="#0f172a"/></svg>',
      )}`;
      const syntheticLogoHtml = `<a aria-label="Synthetic Brand" class="flex max-w-full min-w-0 items-center rounded-sm transition-opacity hover:opacity-80" href="${localizePath(secondaryOrDefaultLocale, PATHS_CONFIG.home)}"><img alt="Synthetic Brand Logo" loading="eager" width="140" height="32" decoding="async" class="h-auto max-h-8 w-auto max-w-full object-contain" src="${syntheticLogoSvg}"/></a>`;

      for (const viewport of VIEWPORTS) {
        const context = await browser.newContext({
          ...(baseURL ? { baseURL } : {}),
          javaScriptEnabled: false,
          viewport,
        });
        const page = await context.newPage();
        const pageErrors = collectBrowserErrors(page);

        try {
          await routeDocumentHtml(page, scenarioPath, (rawHtml) => {
            const extraStyles = scenario.tallTrigger
              ? '[data-testid="mobile-language-trigger"] { min-height: 136px !important; }'
              : "";
            let html = rawHtml.replace(
              "</head>",
              `<style>html { font-size: 32px !important; } ${extraStyles}</style></head>`,
            );
            if (scenario.wrappedHeader) {
              html = replaceUniqueHtmlFragment(
                html,
                /<div class="header-nav-left">[\s\S]*?<\/div>/gu,
                `<div class="header-nav-left">${syntheticLogoHtml}</div>`,
                "header-nav-left slot",
              );
              html = replaceUniqueHtmlFragment(
                html,
                /(<span\b[^>]*\bdata-testid="header-mobile-contact-label"[^>]*>)[\s\S]*?(<\/span>)/gu,
                (_match, openTag, closeTag) =>
                  `${openTag}${escapeHtml(wrappedCtaText)}${closeTag}`,
                "header-mobile-contact-label span",
              );
            }
            if (scenario.emptyNav) {
              html = removeFallbackNavDirectList(html);
            }
            return html;
          });

          const response = await page.goto(scenarioPath, {
            waitUntil: "domcontentloaded",
          });
          expect(response?.status()).toBe(200);

          if (scenario.wrappedHeader) {
            await expect(
              page.getByTestId("header-mobile-contact-label"),
            ).toHaveText(wrappedCtaText);
            await expect(
              page.getByTestId("header-contact-sales-label"),
            ).toHaveText(originalContactLabel);
            await expect(
              page
                .locator(
                  '[data-testid="header-mobile-navigation-fallback-links"] > div > a[href]',
                )
                .first(),
            ).toHaveText(originalContactLabel);
            await expect(
              page.locator('.header-nav-left img[alt="Synthetic Brand Logo"]'),
            ).toBeVisible();
          }

          const appliedPreScroll =
            scenario.preScrollY > 0
              ? viewport.height <= 480
                ? 80
                : scenario.preScrollY
              : 0;
          if (appliedPreScroll > 0) {
            await page.evaluate((y) => window.scrollTo(0, y), appliedPreScroll);
          }

          const menuSummary = page.getByTestId("header-mobile-menu-button");
          await expect(menuSummary).toBeVisible();
          await menuSummary.focus();
          await page.keyboard.press("Enter");

          const fallbackPanel = page.getByTestId(
            "header-mobile-navigation-fallback-panel",
          );
          await expect(fallbackPanel).toBeVisible();

          const panelInquiryCta = scenario.emptyNav
            ? await assertEmptyNavPanelControls(
                page,
                fallbackPanel,
                originalContactLabel,
                hasLanguageSwitch,
              )
            : null;

          const focusTarget = hasLanguageSwitch
            ? fallbackPanel.getByTestId("mobile-language-trigger")
            : fallbackPanel.locator("a[href], summary").last();
          await pressTabUntilFocused(page, focusTarget);

          const baseDetails = `no-JS ${scenario.name} at ${viewport.width}x${viewport.height} (32px)`;
          await measureAndAssertFocus(
            focusTarget,
            `${baseDetails} after Tab`,
            appliedPreScroll,
          );

          const isScrollable = await fallbackPanel.evaluate(
            (el) => el.scrollHeight > el.clientHeight + 1,
          );
          await verifyPanelHomeEndScroll(page, fallbackPanel, isScrollable);
          await menuSummary.focus();
          await pressTabUntilFocused(page, focusTarget);
          await measureAndAssertFocus(
            focusTarget,
            `${baseDetails} after Home/End/Tab`,
            appliedPreScroll,
          );

          await assertKeyboardActivationAndClose(
            page,
            menuSummary,
            fallbackPanel,
            focusTarget,
          );

          if (panelInquiryCta && hasLanguageSwitch) {
            await menuSummary.focus();
            await page.keyboard.press("Enter");
            await expect(fallbackPanel).toBeVisible();
            await pressTabUntilFocused(page, panelInquiryCta);
            await assertKeyboardActivationAndClose(
              page,
              menuSummary,
              fallbackPanel,
              panelInquiryCta,
            );
          }

          expect(pageErrors).toStrictEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }

  test("single-locale tall last inquiry CTA at 320x360 (32px root) reaches both ends via scroll and activates via keyboard without clobbering header CTA", async ({
    browser,
    baseURL,
  }) => {
    const hasLanguageSwitch = LOCALES_CONFIG.locales.length > 1;
    const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
    const originalContactLabel = createLocaleTranslator(DEFAULT_LOCALE)(
      "navigation.contactSales",
    );
    const longPanelCtaText =
      "提交项目图纸和定制尺寸 & <OEM/ODM> '24h'，联系工程团队获取材料规格、交货周期与详细报价";

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      javaScriptEnabled: false,
      viewport: { width: 320, height: 360 },
    });
    const page = await context.newPage();
    const pageErrors = collectBrowserErrors(page);

    try {
      await routeDocumentHtml(page, homePath, (rawHtml) => {
        let html = rawHtml.replace(
          "</head>",
          "<style>html { font-size: 32px !important; }</style></head>",
        );
        html = replaceUniqueHtmlFragment(
          html,
          /<nav\b[^>]*\bdata-testid="header-mobile-navigation-fallback-links"[^>]*>[\s\S]*?<\/nav>/gu,
          (navHtml) => {
            let nextNavHtml = replaceUniqueHtmlFragment(
              navHtml,
              /(<div\b[^>]*class="pt-3"[^>]*>\s*<a\b[^>]*>)([\s\S]*?)(<\/a>\s*<\/div>)/gu,
              (_match, beforeText, _inner, afterText) =>
                `${beforeText}${escapeHtml(longPanelCtaText)}${afterText}`,
              "fallback panel inquiry CTA link",
            );
            if (hasLanguageSwitch) {
              nextNavHtml =
                removeUniqueFallbackLanguageSwitcherBlock(nextNavHtml);
            }
            return nextNavHtml;
          },
          "fallback panel navigation links",
        );
        return html;
      });

      const response = await page.goto(homePath, {
        waitUntil: "domcontentloaded",
      });
      expect(response?.status()).toBe(200);

      // Targeted fixture replacement: only the fallback panel CTA changed; header CTAs stayed intact.
      await expect(page.getByTestId("header-mobile-contact-label")).toHaveText(
        originalContactLabel,
      );
      await expect(page.getByTestId("header-contact-sales-label")).toHaveText(
        originalContactLabel,
      );

      const menuSummary = page.getByTestId("header-mobile-menu-button");
      await expect(menuSummary).toBeVisible();
      await menuSummary.focus();
      await page.keyboard.press("Enter");

      const fallbackPanel = page.getByTestId(
        "header-mobile-navigation-fallback-panel",
      );
      await expect(fallbackPanel).toBeVisible();
      await expect(
        fallbackPanel.getByTestId("mobile-language-trigger"),
      ).toHaveCount(0);

      const focusTarget = fallbackPanel.locator("a[href], summary").last();
      await expect(focusTarget).toHaveText(longPanelCtaText);
      await pressTabUntilFocused(page, focusTarget);

      const afterTab = await measureAndAssertFocus(
        focusTarget,
        "no-JS single-locale tall CTA at 320x360 (32px) after Tab",
        0,
      );
      expect(
        afterTab.fitsInsidePanel,
        "long owner CTA at 320x360 32px must exceed panel clip height to exercise oversized branch",
      ).toBe(false);

      await verifyPanelHomeEndScroll(page, fallbackPanel, true);

      await menuSummary.focus();
      await pressTabUntilFocused(page, focusTarget);
      const afterHomeEndTab = await measureAndAssertFocus(
        focusTarget,
        "no-JS single-locale tall CTA at 320x360 (32px) after Home/End/Tab",
        0,
      );
      expect(afterHomeEndTab.fitsInsidePanel).toBe(false);

      await assertKeyboardActivationAndClose(
        page,
        menuSummary,
        fallbackPanel,
        focusTarget,
      );

      expect(pageErrors).toStrictEqual([]);
    } finally {
      await context.close();
    }
  });
});
