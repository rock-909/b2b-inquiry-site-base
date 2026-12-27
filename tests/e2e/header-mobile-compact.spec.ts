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

const ROUTE_CASES = LOCALES_CONFIG.locales.flatMap((locale) => {
  const t = createLocaleTranslator(locale);
  const contactLabel = t("navigation.contactSales");
  const mobileNavigationLabel = t("accessibility.mobileNavigation");
  return [PATHS_CONFIG.home, PATHS_CONFIG.contact].map((basePath) => ({
    locale,
    basePath,
    path: localizePath(locale, basePath),
    contactPath: localizePath(locale, PATHS_CONFIG.contact),
    contactLabel,
    mobileNavigationLabel,
  }));
});

const MOBILE_MATRIX = [
  { width: 320, height: 568, fontSize: 16 },
  { width: 320, height: 568, fontSize: 32 },
  { width: 390, height: 844, fontSize: 16 },
  { width: 390, height: 844, fontSize: 32 },
] as const;

const FIXED_SHORT_CTA_FIXTURES = [
  "Start an inquiry",
  "Iniciar una consulta",
] as const;

interface ClosedMobileHeaderMetrics {
  scrollWidth: number;
  innerWidth: number;
  headerHeight: number;
  headerTop: number;
  headerBottom: number;
  headerScrollWidth: number;
  headerClientWidth: number;
  ctaWidth: number;
  ctaHeight: number;
  ctaTop: number;
  ctaBottom: number;
  ctaLeft: number;
  ctaRight: number;
  ctaScrollWidth: number;
  ctaClientWidth: number;
  ctaScrollHeight: number;
  ctaClientHeight: number;
  ctaFontSize: number;
  ctaLineCount: number;
  labelScrollWidth: number;
  labelClientWidth: number;
  labelScrollHeight: number;
  labelClientHeight: number;
  labelVisibility: string;
  labelOpacity: number;
  textLeft: number;
  textRight: number;
  textTop: number;
  textBottom: number;
  midWordBreaks: { word: string; lineCount: number }[];
  menuButtonWidth: number;
  menuButtonHeight: number;
  menuButtonTop: number;
  menuButtonBottom: number;
  menuButtonLeft: number;
  menuButtonRight: number;
  leftSlotDisplay: string;
  leftSlotWidth: number;
  logoLeft: number | null;
  logoRight: number | null;
  logoTop: number | null;
  logoBottom: number | null;
  logoWidth: number | null;
  logoHeight: number | null;
  rightSlotRight: number;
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

async function applyRootFontSize(
  page: Page,
  path: string,
  fontSize: number,
  jsEnabled: boolean,
): Promise<void> {
  if (fontSize === 16 || jsEnabled) return;
  await routeDocumentHtml(page, path, (html) =>
    html.replace(
      "</head>",
      `<style>html { font-size: ${fontSize}px !important; }</style></head>`,
    ),
  );
}

async function setJsRootFontSize(page: Page, fontSize: number): Promise<void> {
  if (fontSize === 16) return;
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}px`;
  }, fontSize);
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

async function measureClosedMobileHeader(
  page: Page,
): Promise<ClosedMobileHeaderMetrics> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("body > header");
    const cta = document.querySelector<HTMLElement>(
      '[data-testid="header-mobile-cta"]',
    );
    const label = document.querySelector<HTMLElement>(
      '[data-testid="header-mobile-contact-label"]',
    );
    const menuButton = document.querySelector<HTMLElement>(
      '[data-testid="header-mobile-menu-button"]',
    );
    const leftSlot = document.querySelector<HTMLElement>(
      "header .header-nav-left",
    );
    const rightSlot = document.querySelector<HTMLElement>(
      "header .header-nav-right",
    );
    if (!header || !cta || !label || !menuButton || !leftSlot || !rightSlot) {
      throw new Error("Missing expected header elements");
    }

    const textNode = Array.from(label.childNodes).find(
      (node): node is Text =>
        node.nodeType === Node.TEXT_NODE &&
        Boolean(node.textContent && node.textContent.trim().length > 0),
    );
    if (!textNode || !textNode.textContent) {
      throw new Error("Missing CTA label text node");
    }

    const collectDistinctLines = (rects: DOMRectList): number => {
      const lineTops: number[] = [];
      for (const rect of Array.from(rects)) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!lineTops.some((top) => Math.abs(top - rect.top) <= 4)) {
          lineTops.push(rect.top);
        }
      }
      return lineTops.length;
    };

    const measureSegmentLineCount = (start: number, length: number): number => {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, start + length);
      return collectDistinctLines(range.getClientRects());
    };

    const fullRange = document.createRange();
    fullRange.selectNodeContents(textNode);
    const ctaLineCount = collectDistinctLines(fullRange.getClientRects());
    const textRect = fullRange.getBoundingClientRect();

    const text = textNode.textContent;
    const midWordBreaks: { word: string; lineCount: number }[] = [];
    for (const match of text.matchAll(/\S+/gu)) {
      const lineCount = measureSegmentLineCount(
        match.index ?? 0,
        match[0].length,
      );
      if (lineCount > 1) midWordBreaks.push({ word: match[0], lineCount });
    }

    const ctaStyle = getComputedStyle(cta);
    const labelStyle = getComputedStyle(label);
    const headerRect = header.getBoundingClientRect();
    const ctaRect = cta.getBoundingClientRect();
    const menuRect = menuButton.getBoundingClientRect();
    const leftRect = leftSlot.getBoundingClientRect();
    const rightRect = rightSlot.getBoundingClientRect();
    const logoLink = leftSlot.querySelector<HTMLElement>("a");
    const logoImg = leftSlot.querySelector<HTMLElement>("img");
    const logoRect = logoLink ? logoLink.getBoundingClientRect() : null;
    const logoImgRect = logoImg ? logoImg.getBoundingClientRect() : logoRect;
    const logoLeft = logoRect ? Number(logoRect.left.toFixed(1)) : null;
    const logoRight = logoRect ? Number(logoRect.right.toFixed(1)) : null;
    const logoTop = logoRect ? Number(logoRect.top.toFixed(1)) : null;
    const logoBottom = logoRect ? Number(logoRect.bottom.toFixed(1)) : null;
    const logoWidth = logoImgRect ? Number(logoImgRect.width.toFixed(1)) : null;
    const logoHeight = logoImgRect
      ? Number(logoImgRect.height.toFixed(1))
      : null;

    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      headerHeight: Number(headerRect.height.toFixed(1)),
      headerTop: Number(headerRect.top.toFixed(1)),
      headerBottom: Number(headerRect.bottom.toFixed(1)),
      headerScrollWidth: header.scrollWidth,
      headerClientWidth: header.clientWidth,
      ctaWidth: Number(ctaRect.width.toFixed(1)),
      ctaHeight: Number(ctaRect.height.toFixed(1)),
      ctaTop: Number(ctaRect.top.toFixed(1)),
      ctaBottom: Number(ctaRect.bottom.toFixed(1)),
      ctaLeft: Number(ctaRect.left.toFixed(1)),
      ctaRight: Number(ctaRect.right.toFixed(1)),
      ctaScrollWidth: cta.scrollWidth,
      ctaClientWidth: cta.clientWidth,
      ctaScrollHeight: cta.scrollHeight,
      ctaClientHeight: cta.clientHeight,
      ctaFontSize: Number(Number.parseFloat(ctaStyle.fontSize).toFixed(1)),
      ctaLineCount,
      labelScrollWidth: label.scrollWidth,
      labelClientWidth: label.clientWidth,
      labelScrollHeight: label.scrollHeight,
      labelClientHeight: label.clientHeight,
      labelVisibility: labelStyle.visibility,
      labelOpacity: Number(Number.parseFloat(labelStyle.opacity).toFixed(3)),
      textLeft: Number(textRect.left.toFixed(1)),
      textRight: Number(textRect.right.toFixed(1)),
      textTop: Number(textRect.top.toFixed(1)),
      textBottom: Number(textRect.bottom.toFixed(1)),
      midWordBreaks,
      menuButtonWidth: Number(menuRect.width.toFixed(1)),
      menuButtonHeight: Number(menuRect.height.toFixed(1)),
      menuButtonTop: Number(menuRect.top.toFixed(1)),
      menuButtonBottom: Number(menuRect.bottom.toFixed(1)),
      menuButtonLeft: Number(menuRect.left.toFixed(1)),
      menuButtonRight: Number(menuRect.right.toFixed(1)),
      leftSlotDisplay: getComputedStyle(leftSlot).display,
      leftSlotWidth: Number(leftRect.width.toFixed(1)),
      logoLeft,
      logoRight,
      logoTop,
      logoBottom,
      logoWidth,
      logoHeight,
      rightSlotRight: Number(rightRect.right.toFixed(1)),
    };
  });
}

function assertReadableNoOverflowNoOverlap(
  m: ClosedMobileHeaderMetrics,
  contextLabel: string,
): void {
  const details = `${contextLabel} (${JSON.stringify(m)})`;
  const lte = (v: number, max: number, msg: string) =>
    expect(v, `${msg} on ${details}`).toBeLessThanOrEqual(max);
  const gte = (v: number, min: number, msg: string) =>
    expect(v, `${msg} on ${details}`).toBeGreaterThanOrEqual(min);

  lte(m.scrollWidth, m.innerWidth + 1, "horizontal overflow");
  lte(m.headerScrollWidth, m.headerClientWidth + 1, "header overflow");
  gte(m.ctaLeft, -1, "CTA clipped on left");
  lte(m.ctaRight, m.innerWidth + 1, "CTA overflows viewport right");
  lte(m.menuButtonRight, m.innerWidth + 1, "menu button overflows right");
  expect(m.labelVisibility, `CTA label hidden on ${details}`).toBe("visible");
  expect(m.labelOpacity, `CTA label invisible on ${details}`).toBeGreaterThan(
    0,
  );
  lte(m.ctaScrollWidth, m.ctaClientWidth + 1, "CTA text clipped X");
  lte(m.ctaScrollHeight, m.ctaClientHeight + 1, "CTA text clipped Y");
  lte(m.labelScrollWidth, m.labelClientWidth + 1, "CTA label clipped X");
  lte(m.labelScrollHeight, m.labelClientHeight + 1, "CTA label clipped Y");
  gte(m.textLeft, m.ctaLeft - 1, "CTA text extends left of CTA");
  lte(m.textRight, m.ctaRight + 1, "CTA text extends right of CTA");
  gte(m.textTop, m.ctaTop - 1, "CTA text extends above CTA");
  lte(m.textBottom, m.ctaBottom + 1, "CTA text extends below CTA");
  gte(m.textLeft, -1, "CTA text clipped off viewport left");
  lte(m.textRight, m.innerWidth + 1, "CTA text clipped off viewport right");
  lte(m.ctaRight, m.menuButtonLeft + 1, "CTA overlaps menu button");
  if (
    m.logoLeft !== null &&
    m.logoRight !== null &&
    m.logoTop !== null &&
    m.logoBottom !== null
  ) {
    const overlap =
      m.logoRight > m.ctaLeft + 1 &&
      m.logoLeft < m.ctaRight - 1 &&
      m.logoBottom > m.ctaTop + 1 &&
      m.logoTop < m.ctaBottom - 1;
    expect(overlap, `logo overlaps CTA on ${details}`).toBe(false);
    gte(m.logoTop, m.headerTop - 1, "logo overflows header top");
    lte(m.logoBottom, m.headerBottom + 1, "logo overflows header bottom");
  }
  gte(m.ctaTop, m.headerTop - 1, "CTA overflows header top");
  lte(m.ctaBottom, m.headerBottom + 1, "CTA overflows header bottom");
  gte(m.menuButtonTop, m.headerTop - 1, "menu button overflows header top");
  lte(
    m.menuButtonBottom,
    m.headerBottom + 1,
    "menu button overflows header bottom",
  );
}

test.describe("Closed mobile header compact scaling (B14)", () => {
  for (const jsEnabled of [true, false] as const) {
    const modeLabel = jsEnabled ? "JS on" : "JS off";

    for (const routeCase of ROUTE_CASES) {
      for (const viewport of MOBILE_MATRIX) {
        test(`${modeLabel} ${routeCase.path} at ${viewport.width}x${viewport.height} (${viewport.fontSize}px root)`, async ({
          browser,
          baseURL,
        }) => {
          const context = await browser.newContext({
            ...(baseURL ? { baseURL } : {}),
            javaScriptEnabled: jsEnabled,
            viewport: { width: viewport.width, height: viewport.height },
          });
          const page = await context.newPage();
          const pageErrors = collectBrowserErrors(page);

          try {
            await applyRootFontSize(
              page,
              routeCase.path,
              viewport.fontSize,
              jsEnabled,
            );
            const response = await page.goto(routeCase.path, {
              waitUntil: jsEnabled ? "networkidle" : "domcontentloaded",
            });
            expect(response?.status()).toBe(200);

            if (jsEnabled) {
              await setJsRootFontSize(page, viewport.fontSize);
            }

            const cta = page.getByTestId("header-mobile-cta");
            const ctaLabel = page.getByTestId("header-mobile-contact-label");
            const menuButton = page.getByTestId("header-mobile-menu-button");
            await expect(cta).toBeVisible();
            await expect(ctaLabel).toBeVisible();
            await expect(cta).toHaveText(routeCase.contactLabel);
            await expect(menuButton).toBeVisible();

            const metrics = await measureClosedMobileHeader(page);
            const caseLabel = `${modeLabel} ${routeCase.path} ${viewport.width}x${viewport.height} (${viewport.fontSize}px)`;

            // Real derived-site CTA copy must remain fully readable, non-overlapping, and free of horizontal overflow.
            assertReadableNoOverflowNoOverlap(metrics, caseLabel);

            // Text size must still scale with root font size (text-sm = 0.875rem).
            const expectedFontSize = viewport.fontSize * 0.875;
            expect(metrics.ctaFontSize).toBeGreaterThanOrEqual(
              expectedFontSize - 0.5,
            );

            // CTA maintains a real interactive hit target.
            expect(metrics.ctaWidth).toBeGreaterThanOrEqual(24);
            expect(metrics.ctaHeight).toBeGreaterThanOrEqual(31.5);

            // Menu button stays within WCAG touch target ceiling (40px at 16px root, <=44px at 32px root).
            expect(metrics.menuButtonWidth).toBeGreaterThanOrEqual(39.5);
            expect(metrics.menuButtonWidth).toBeLessThanOrEqual(45);
            expect(metrics.menuButtonHeight).toBeGreaterThanOrEqual(39.5);
            expect(metrics.menuButtonHeight).toBeLessThanOrEqual(45);

            // Empty .header-nav-left collapses on mobile when no logo is configured; otherwise stays visible left of CTA.
            const hasLogo = metrics.logoRight !== null;
            if (!hasLogo) {
              expect(metrics.leftSlotDisplay).toBe("none");
              expect(metrics.leftSlotWidth).toBe(0);
              expect(metrics.rightSlotRight).toBeGreaterThan(
                viewport.width - 30,
              );
            } else {
              expect(metrics.leftSlotDisplay).toBe("flex");
              expect(metrics.leftSlotWidth).toBeGreaterThan(0);
            }

            expect(pageErrors).toStrictEqual([]);
          } finally {
            await context.close();
          }
        });
      }
    }

    test(`${modeLabel} fixed short CTA fixtures stay compact with zero mid-word breaks at 320x568 (16px and 32px root)`, async ({
      browser,
      baseURL,
    }) => {
      const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);

      for (const fixtureLabel of FIXED_SHORT_CTA_FIXTURES) {
        for (const fontSize of [16, 32] as const) {
          const context = await browser.newContext({
            ...(baseURL ? { baseURL } : {}),
            javaScriptEnabled: jsEnabled,
            viewport: { width: 320, height: 568 },
          });
          const page = await context.newPage();
          const pageErrors = collectBrowserErrors(page);

          try {
            if (!jsEnabled) {
              await routeDocumentHtml(page, homePath, (rawHtml) => {
                let html = rawHtml;
                if (fontSize !== 16) {
                  html = html.replace(
                    "</head>",
                    `<style>html { font-size: ${fontSize}px !important; }</style></head>`,
                  );
                }
                return html
                  .replace(
                    /<div class="header-nav-left">[\s\S]*?<\/div>/u,
                    '<div class="header-nav-left"></div>',
                  )
                  .replace(
                    /(<span[^>]*data-testid="header-mobile-contact-label"[^>]*>)[\s\S]*?(<\/span>)/u,
                    `$1${fixtureLabel}$2`,
                  );
              });
            }

            const response = await page.goto(homePath, {
              waitUntil: jsEnabled ? "networkidle" : "domcontentloaded",
            });
            expect(response?.status()).toBe(200);

            if (jsEnabled) {
              await setJsRootFontSize(page, fontSize);
              await page.evaluate((text) => {
                const leftSlot = document.querySelector(
                  "header .header-nav-left",
                );
                if (leftSlot) leftSlot.replaceChildren();
                const label = document.querySelector(
                  '[data-testid="header-mobile-contact-label"]',
                );
                if (!label) throw new Error("Missing CTA label");
                label.textContent = text;
              }, fixtureLabel);
            }

            const metrics = await measureClosedMobileHeader(page);
            const caseLabel = `${modeLabel} fixed short fixture "${fixtureLabel}" (${fontSize}px)`;

            assertReadableNoOverflowNoOverlap(metrics, caseLabel);
            expect(metrics.logoRight).toBeNull();
            expect(metrics.leftSlotDisplay).toBe("none");
            expect(
              metrics.midWordBreaks,
              `fixed short CTA broke mid-word on ${caseLabel} (${JSON.stringify(metrics)})`,
            ).toEqual([]);

            if (fontSize === 32) {
              if (metrics.ctaLineCount > 1) {
                expect(
                  metrics.ctaWidth,
                  `wrapped fixed short CTA must reclaim horizontal width on ${caseLabel} (${JSON.stringify(metrics)})`,
                ).toBeGreaterThanOrEqual(200);
              }
              expect(
                metrics.headerHeight,
                `fixed short CTA header too tall at 200% on ${caseLabel} (${JSON.stringify(metrics)})`,
              ).toBeLessThanOrEqual(140);
            } else {
              expect(
                metrics.headerHeight,
                `fixed short CTA header too tall at 100% on ${caseLabel} (${JSON.stringify(metrics)})`,
              ).toBeLessThanOrEqual(72);
            }

            expect(pageErrors).toStrictEqual([]);
          } finally {
            await context.close();
          }
        }
      }
    });

    test(`${modeLabel} desktop 1280x800 preserves desktop layout at 16px and 32px root`, async ({
      browser,
      baseURL,
    }) => {
      const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
      for (const fontSize of [16, 32] as const) {
        const context = await browser.newContext({
          ...(baseURL ? { baseURL } : {}),
          javaScriptEnabled: jsEnabled,
          viewport: { width: 1280, height: 800 },
        });
        const page = await context.newPage();
        const pageErrors = collectBrowserErrors(page);

        try {
          await applyRootFontSize(page, homePath, fontSize, jsEnabled);
          const response = await page.goto(homePath, {
            waitUntil: jsEnabled ? "networkidle" : "domcontentloaded",
          });
          expect(response?.status()).toBe(200);
          if (jsEnabled) {
            await setJsRootFontSize(page, fontSize);
          }

          await expect(page.getByTestId("header-cta")).toBeVisible();
          await expect(page.getByTestId("header-mobile-cta")).toBeHidden();
          await expect(
            page.getByTestId("header-mobile-menu-button"),
          ).toBeHidden();

          const desktopLayout = await page.evaluate(() => {
            const leftSlot = document.querySelector<HTMLElement>(
              "header .header-nav-left",
            );
            const rightSlot = document.querySelector<HTMLElement>(
              "header .header-nav-right",
            );
            if (!leftSlot || !rightSlot) {
              throw new Error("Missing desktop header slots");
            }
            return {
              leftDisplay: getComputedStyle(leftSlot).display,
              rightMarginLeft: Number.parseFloat(
                getComputedStyle(rightSlot).marginLeft,
              ),
            };
          });
          expect(desktopLayout.leftDisplay).toBe("flex");
          expect(desktopLayout.rightMarginLeft).toBe(0);
          expect(pageErrors).toStrictEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }

  test("preserves logo-left-of-CTA layout when a logo is rendered and wraps long/CJK owner CTA labels without overflow at 320x568 200%", async ({
    page,
  }) => {
    const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
    const pageErrors = collectBrowserErrors(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(homePath, { waitUntil: "networkidle" });
    await setJsRootFontSize(page, 32);

    // 1. Synthetic logo inserted into .header-nav-left must un-collapse it and stay left of CTA without overflow.
    await page.evaluate(() => {
      const leftSlot = document.querySelector("header .header-nav-left");
      if (!leftSlot) throw new Error("Missing .header-nav-left");
      const link = document.createElement("a");
      link.href = "/";
      link.className =
        "flex max-w-full min-w-0 items-center rounded-sm transition-opacity hover:opacity-80";
      link.setAttribute("aria-label", "Synthetic Brand");
      const svgData = `data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32"><rect width="140" height="32" fill="#0f172a"/></svg>',
      )}`;
      const img = document.createElement("img");
      img.src = svgData;
      img.alt = "Synthetic Brand Logo";
      img.width = 140;
      img.height = 32;
      img.className = "h-auto max-h-8 w-auto max-w-full object-contain";
      link.appendChild(img);
      leftSlot.replaceChildren(link);
    });

    const withLogo = await measureClosedMobileHeader(page);
    expect(withLogo.leftSlotDisplay).toBe("flex");
    expect(withLogo.logoRight).not.toBeNull();
    expect(withLogo.logoWidth).toBeGreaterThanOrEqual(100);
    expect(withLogo.logoHeight).toBeGreaterThanOrEqual(22);
    assertReadableNoOverflowNoOverlap(
      withLogo,
      "synthetic logo at 320x568 200%",
    );

    // 2. Long compound, CJK, and multi-word owner CTA labels still wrap safely without overflow, clipping, or overlap,
    // while keeping the 140x32 brand logo legible instead of squeezing it down to an unreadable strip.
    for (const syntheticLabel of [
      "UltraLongUnbreakableTechnicalSpecificationRequestLabel",
      "联系工程师获取报价",
      "Request comprehensive custom industrial fabrication quotation today",
      "Solicitar información técnica y presupuesto para proyectos industriales",
    ]) {
      await page.evaluate((text) => {
        const label = document.querySelector(
          '[data-testid="header-mobile-contact-label"]',
        );
        if (!label) throw new Error("Missing CTA label");
        label.textContent = text;
      }, syntheticLabel);

      const metrics = await measureClosedMobileHeader(page);
      assertReadableNoOverflowNoOverlap(
        metrics,
        `synthetic CTA "${syntheticLabel}"`,
      );
      expect(metrics.logoWidth).toBeGreaterThanOrEqual(100);
      expect(metrics.logoHeight).toBeGreaterThanOrEqual(22);
      if (
        syntheticLabel ===
        "Solicitar información técnica y presupuesto para proyectos industriales"
      ) {
        expect(metrics.midWordBreaks).toEqual([]);
      }
    }

    expect(pageErrors).toStrictEqual([]);
  });

  test("supports keyboard Tab navigation and touch tap interaction on mobile CTA and menu button at 320x568 200%", async ({
    browser,
    baseURL,
  }) => {
    const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
    const contactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
    const mobileNavigationLabel = createLocaleTranslator(DEFAULT_LOCALE)(
      "accessibility.mobileNavigation",
    );

    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const pageErrors = collectBrowserErrors(page);

    try {
      await page.goto(homePath, { waitUntil: "networkidle" });
      await setJsRootFontSize(page, 32);

      // Tab from start of document reaches mobile CTA then mobile menu button without fixed Tab-count assumptions.
      const mobileCta = page.getByTestId("header-mobile-cta");
      const menuButton = page.getByTestId("header-mobile-menu-button");

      await pressTabUntilFocused(page, mobileCta);
      await pressTabUntilFocused(page, menuButton);

      // Touch tap on menu button opens mobile navigation drawer.
      await menuButton.tap();
      const dialog = page.getByRole("dialog", {
        name: mobileNavigationLabel,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      // Touch tap on mobile CTA navigates to localized contact page.
      await mobileCta.tap();
      await expect.poll(() => new URL(page.url()).pathname).toBe(contactPath);
      expect(pageErrors).toStrictEqual([]);
    } finally {
      await context.close();
    }
  });

  test("keeps no-JS fallback panel within viewport bounds and keeps focused mobile-language-trigger reachable at 320x360, 320x568, and 320x844 (32px root)", async ({
    browser,
    baseURL,
  }) => {
    const hasLanguageSwitch = LOCALES_CONFIG.locales.length > 1;
    const secondaryOrDefaultLocale =
      LOCALES_CONFIG.locales.find((locale) => locale !== DEFAULT_LOCALE) ??
      DEFAULT_LOCALE;
    const defaultHomePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
    const contactPath = localizePath(
      secondaryOrDefaultLocale,
      PATHS_CONFIG.contact,
    );
    const wrappedCtaText =
      "Solicitar información técnica y presupuesto para proyectos industriales";
    const syntheticLogoSvg = `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32"><rect width="140" height="32" fill="#0f172a"/></svg>',
    )}`;
    const syntheticLogoHtml = `<a aria-label="Synthetic Brand" class="flex max-w-full min-w-0 items-center rounded-sm transition-opacity hover:opacity-80" href="${localizePath(secondaryOrDefaultLocale, PATHS_CONFIG.home)}"><img alt="Synthetic Brand Logo" loading="eager" width="140" height="32" decoding="async" class="h-auto max-h-8 w-auto max-w-full object-contain" src="${syntheticLogoSvg}"/></a>`;
    const contactOriginalLabel = createLocaleTranslator(
      secondaryOrDefaultLocale,
    )("navigation.contactSales");

    const scenarios = [
      {
        name: "default-copy home",
        path: defaultHomePath,
        wrappedHeader: false,
      },
      { name: "default-copy contact", path: contactPath, wrappedHeader: false },
      {
        name: "wrapped-header contact",
        path: contactPath,
        wrappedHeader: true,
      },
    ] as const;

    const viewports = [
      { width: 320, height: 360 },
      { width: 320, height: 568 },
      { width: 320, height: 844 },
    ] as const;

    for (const scenario of scenarios) {
      for (const viewport of viewports) {
        const context = await browser.newContext({
          ...(baseURL ? { baseURL } : {}),
          javaScriptEnabled: false,
          viewport,
        });
        const page = await context.newPage();
        const pageErrors = collectBrowserErrors(page);

        try {
          await routeDocumentHtml(page, scenario.path, (rawHtml) => {
            let html = rawHtml.replace(
              "</head>",
              "<style>html { font-size: 32px !important; }</style></head>",
            );
            if (scenario.wrappedHeader) {
              html = html
                .replace(
                  /<div class="header-nav-left">[\s\S]*?<\/div>/u,
                  `<div class="header-nav-left">${syntheticLogoHtml}</div>`,
                )
                .replaceAll(contactOriginalLabel, wrappedCtaText);
            }
            return html;
          });

          const response = await page.goto(scenario.path, {
            waitUntil: "domcontentloaded",
          });
          expect(response?.status()).toBe(200);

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

          const metrics = await focusTarget.evaluate((targetEl) => {
            const panelEl = document.querySelector<HTMLElement>(
              '[data-testid="header-mobile-navigation-fallback-panel"]',
            );
            if (!panelEl) throw new Error("Missing fallback panel");
            const panelRect = panelEl.getBoundingClientRect();
            const targetRect = targetEl.getBoundingClientRect();
            const targetStyle = getComputedStyle(targetEl);
            const outlineWidth =
              Number.parseFloat(targetStyle.outlineWidth) || 0;
            const outlineOffset =
              Number.parseFloat(targetStyle.outlineOffset) || 0;
            const ringExpand = outlineWidth + outlineOffset;
            const range = document.createRange();
            range.selectNodeContents(targetEl);
            const textRect = range.getBoundingClientRect();

            return {
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              panelTop: Number(panelRect.top.toFixed(1)),
              panelBottom: Number(panelRect.bottom.toFixed(1)),
              panelLeft: Number(panelRect.left.toFixed(1)),
              panelRight: Number(panelRect.right.toFixed(1)),
              scrollTop: Number(panelEl.scrollTop.toFixed(1)),
              maxScroll: Number(
                Math.max(
                  0,
                  panelEl.scrollHeight - panelEl.clientHeight,
                ).toFixed(1),
              ),
              textTop: Number(textRect.top.toFixed(1)),
              textBottom: Number(textRect.bottom.toFixed(1)),
              focusRingTop: Number((targetRect.top - ringExpand).toFixed(1)),
              focusRingBottom: Number(
                (targetRect.bottom + ringExpand).toFixed(1),
              ),
            };
          });

          const details = `no-JS ${scenario.name} at ${viewport.width}x${viewport.height} (32px) (${JSON.stringify(metrics)})`;
          const visibleBottom = Math.min(
            metrics.panelBottom,
            metrics.viewportHeight,
          );
          const lte = (v: number, max: number, msg: string) =>
            expect(v, `${msg} on ${details}`).toBeLessThanOrEqual(max);
          const gte = (v: number, min: number, msg: string) =>
            expect(v, `${msg} on ${details}`).toBeGreaterThanOrEqual(min);
          gte(metrics.panelTop, -1, "panel top clipped");
          lte(metrics.panelBottom, metrics.viewportHeight + 1, "panel bottom");
          gte(metrics.panelLeft, -1, "panel left overflow");
          lte(metrics.panelRight, metrics.viewportWidth + 1, "panel right");
          gte(metrics.textTop, metrics.panelTop - 1, "trigger text top");
          lte(metrics.textBottom, visibleBottom + 1, "trigger text bottom");
          gte(
            metrics.focusRingTop,
            Math.max(0, metrics.panelTop) - 1,
            "focus ring top",
          );
          lte(metrics.focusRingBottom, visibleBottom + 1, "focus ring bottom");
          if (metrics.maxScroll > 0) {
            expect(
              metrics.scrollTop,
              `panel must scroll to trigger on ${details}`,
            ).toBeGreaterThan(0);
          }

          expect(pageErrors).toStrictEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  });
});
