import { expect, test, type Locator, type Page } from "@playwright/test";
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
): Promise<void> {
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
    const targetRect = targetEl.getBoundingClientRect();
    const targetStyle = getComputedStyle(targetEl);
    const outlineWidth = Number.parseFloat(targetStyle.outlineWidth) || 0;
    const outlineOffset = Number.parseFloat(targetStyle.outlineOffset) || 0;
    const ringExpand = outlineWidth + outlineOffset;
    const range = document.createRange();
    range.selectNodeContents(targetEl);
    const textRect = range.getBoundingClientRect();

    return {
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
      scrollTop: Number(panelEl.scrollTop.toFixed(1)),
      maxScroll: Number(
        Math.max(0, panelEl.scrollHeight - panelEl.clientHeight).toFixed(1),
      ),
      targetTop: Number(targetRect.top.toFixed(1)),
      targetBottom: Number(targetRect.bottom.toFixed(1)),
      textTop: Number(textRect.top.toFixed(1)),
      textBottom: Number(textRect.bottom.toFixed(1)),
      focusRingTop: Number((targetRect.top - ringExpand).toFixed(1)),
      focusRingBottom: Number((targetRect.bottom + ringExpand).toFixed(1)),
    };
  });

  const ctx = `${details} (${JSON.stringify(metrics)})`;
  const lte = (v: number, max: number, msg: string) =>
    expect(v, `${msg} on ${ctx}`).toBeLessThanOrEqual(max);
  const gte = (v: number, min: number, msg: string) =>
    expect(v, `${msg} on ${ctx}`).toBeGreaterThanOrEqual(min);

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

  // Trigger text against BOTH panel clipping rect AND viewport
  gte(metrics.textTop, metrics.panelClipTop - 1, "text top vs panel clip");
  lte(
    metrics.textBottom,
    metrics.panelClipBottom + 1,
    "text bottom vs panel clip",
  );
  gte(metrics.textTop, -1, "text top vs viewport");
  lte(metrics.textBottom, metrics.viewportHeight + 1, "text bot vs vp");

  // Trigger outer box against BOTH panel clipping rect AND viewport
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

  // Focus ring against BOTH panel clipping rect AND viewport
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

  if (expectedMinScrollY === 0) {
    expect(
      metrics.windowScrollY,
      `must not require manual page scroll on ${ctx}`,
    ).toBe(0);
  } else {
    gte(metrics.windowScrollY, expectedMinScrollY, "pre-scrolled winY");
  }

  if (metrics.maxScroll > 0) {
    expect(
      metrics.scrollTop,
      `panel must scroll internally to trigger on ${ctx}`,
    ).toBeGreaterThan(0);
  }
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
      const wrappedCtaText =
        "Solicitar información técnica y presupuesto para proyectos industriales";
      const syntheticLogoSvg = `data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32"><rect width="140" height="32" fill="#0f172a"/></svg>',
      )}`;
      const syntheticLogoHtml = `<a aria-label="Synthetic Brand" class="flex max-w-full min-w-0 items-center rounded-sm transition-opacity hover:opacity-80" href="${localizePath(secondaryOrDefaultLocale, PATHS_CONFIG.home)}"><img alt="Synthetic Brand Logo" loading="eager" width="140" height="32" decoding="async" class="h-auto max-h-8 w-auto max-w-full object-contain" src="${syntheticLogoSvg}"/></a>`;
      const contactOriginalLabel = createLocaleTranslator(
        secondaryOrDefaultLocale,
      )("navigation.contactSales");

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
              html = html
                .replace(
                  /<div class="header-nav-left">[\s\S]*?<\/div>/u,
                  `<div class="header-nav-left">${syntheticLogoHtml}</div>`,
                )
                .replaceAll(contactOriginalLabel, wrappedCtaText);
            }
            if (scenario.emptyNav) {
              html = html.replace(
                /(<nav[^>]*data-testid="header-mobile-navigation-fallback-links"[^>]*>)<ul[\s\S]*?<\/ul>/u,
                "$1",
              );
            }
            return html;
          });

          const response = await page.goto(scenarioPath, {
            waitUntil: "domcontentloaded",
          });
          expect(response?.status()).toBe(200);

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
          await page.keyboard.press("Home");
          if (isScrollable) {
            await expect
              .poll(() =>
                fallbackPanel.evaluate((el) => Math.round(el.scrollTop)),
              )
              .toBe(0);
          }
          const firstPanelItem = fallbackPanel
            .locator("a[href], summary")
            .first();
          await firstPanelItem.focus();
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
          await menuSummary.focus();
          await pressTabUntilFocused(page, focusTarget);
          await measureAndAssertFocus(
            focusTarget,
            `${baseDetails} after Home/End/Tab`,
            appliedPreScroll,
          );

          await menuSummary.click();
          await expect(fallbackPanel).toBeHidden();

          expect(pageErrors).toStrictEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }
});
