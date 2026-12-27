import { expect, test, type Page } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const ROUTE_CASES = LOCALES_CONFIG.locales.flatMap((locale) => {
  const messages = getLocaleMessages(locale);
  const contactLabel = messages.navigation.contactSales;
  const mobileNavigationLabel = messages.accessibility.mobileNavigation;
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

interface ClosedMobileHeaderMetrics {
  scrollWidth: number;
  innerWidth: number;
  headerHeight: number;
  ctaWidth: number;
  ctaHeight: number;
  ctaFontSize: number;
  ctaLineCount: number;
  midWordBreaks: { word: string; lineCount: number }[];
  menuButtonWidth: number;
  menuButtonHeight: number;
  leftSlotDisplay: string;
  leftSlotWidth: number;
  rightSlotRight: number;
}

async function applyRootFontSize(
  page: Page,
  path: string,
  fontSize: number,
  jsEnabled: boolean,
): Promise<void> {
  if (fontSize === 16) return;

  if (!jsEnabled) {
    await page.route(`**${path}`, async (route) => {
      const request = route.request();
      if (request.resourceType() !== "document") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const html = await response.text();
      await route.fulfill({
        response,
        body: html.replace(
          "</head>",
          `<style>html { font-size: ${fontSize}px !important; }</style></head>`,
        ),
      });
    });
  }
}

async function setJsRootFontSize(page: Page, fontSize: number): Promise<void> {
  if (fontSize === 16) return;
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}px`;
  }, fontSize);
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
        const matched = lineTops.some((top) => Math.abs(top - rect.top) <= 4);
        if (!matched) lineTops.push(rect.top);
      }
      return lineTops.length;
    };

    const fullRange = document.createRange();
    fullRange.selectNodeContents(textNode);
    const ctaLineCount = collectDistinctLines(fullRange.getClientRects());

    const text = textNode.textContent;
    const midWordBreaks: { word: string; lineCount: number }[] = [];
    const wordRegex = /\S+/gu;
    for (const match of text.matchAll(wordRegex)) {
      const word = match[0];
      const start = match.index;
      if (start === undefined) continue;
      const wordRange = document.createRange();
      wordRange.setStart(textNode, start);
      wordRange.setEnd(textNode, start + word.length);
      const lineCount = collectDistinctLines(wordRange.getClientRects());
      if (lineCount > 1) {
        midWordBreaks.push({ word, lineCount });
      }
    }

    const headerRect = header.getBoundingClientRect();
    const ctaRect = cta.getBoundingClientRect();
    const menuRect = menuButton.getBoundingClientRect();
    const leftRect = leftSlot.getBoundingClientRect();
    const rightRect = rightSlot.getBoundingClientRect();

    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      headerHeight: Number(headerRect.height.toFixed(1)),
      ctaWidth: Number(ctaRect.width.toFixed(1)),
      ctaHeight: Number(ctaRect.height.toFixed(1)),
      ctaFontSize: Number(
        Number.parseFloat(getComputedStyle(cta).fontSize).toFixed(1),
      ),
      ctaLineCount,
      midWordBreaks,
      menuButtonWidth: Number(menuRect.width.toFixed(1)),
      menuButtonHeight: Number(menuRect.height.toFixed(1)),
      leftSlotDisplay: getComputedStyle(leftSlot).display,
      leftSlotWidth: Number(leftRect.width.toFixed(1)),
      rightSlotRight: Number(rightRect.right.toFixed(1)),
    };
  });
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
            const menuButton = page.getByTestId("header-mobile-menu-button");
            await expect(cta).toBeVisible();
            await expect(cta).toHaveText(routeCase.contactLabel);
            await expect(menuButton).toBeVisible();

            const metrics = await measureClosedMobileHeader(page);

            // No horizontal overflow at any viewport or text scale.
            expect(
              metrics.scrollWidth,
              `horizontal overflow on ${routeCase.path} (${JSON.stringify(metrics)})`,
            ).toBeLessThanOrEqual(metrics.innerWidth + 1);

            // Text size must still scale with root font size (text-sm = 0.875rem).
            const expectedFontSize = viewport.fontSize * 0.875;
            expect(metrics.ctaFontSize).toBeGreaterThanOrEqual(
              expectedFontSize - 0.5,
            );

            // Menu button stays within WCAG touch target ceiling (40px at 16px root, <=44px at 32px root).
            expect(metrics.menuButtonWidth).toBeGreaterThanOrEqual(39.5);
            expect(metrics.menuButtonWidth).toBeLessThanOrEqual(45);
            expect(metrics.menuButtonHeight).toBeGreaterThanOrEqual(39.5);
            expect(metrics.menuButtonHeight).toBeLessThanOrEqual(45);

            // Empty .header-nav-left collapses on mobile when no logo is configured.
            const hasLogo =
              (await page.locator("header .header-nav-left a").count()) > 0;
            if (!hasLogo) {
              expect(metrics.leftSlotDisplay).toBe("none");
              expect(metrics.leftSlotWidth).toBe(0);
              expect(metrics.rightSlotRight).toBeGreaterThan(
                viewport.width - 30,
              );
            }

            if (viewport.fontSize === 32) {
              // At 200% text scaling on 320px/390px, horizontal space is reclaimed, header stays compact, and CTA words do not break mid-word.
              if (!hasLogo && metrics.ctaLineCount > 1) {
                expect(
                  metrics.ctaWidth,
                  `wrapped mobile CTA must reclaim horizontal width when no logo is rendered (${JSON.stringify(metrics)})`,
                ).toBeGreaterThanOrEqual(200);
              }
              expect(
                metrics.headerHeight,
                `closed header too tall at 200% (${JSON.stringify(metrics)})`,
              ).toBeLessThanOrEqual(165);
              expect(
                metrics.midWordBreaks,
                `CTA broke mid-word at 200% (${JSON.stringify(metrics)})`,
              ).toEqual([]);
            } else {
              // At 100% text scaling, header height remains compact and single-line.
              expect(metrics.headerHeight).toBeLessThanOrEqual(72);
              expect(metrics.midWordBreaks).toEqual([]);
            }

            expect(pageErrors).toStrictEqual([]);
          } finally {
            await context.close();
          }
        });
      }
    }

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

          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 1,
          );
          expect(overflow).toBe(false);
          expect(pageErrors).toStrictEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }

  test("preserves logo-left-of-CTA layout when a logo is rendered and wraps long owner CTA labels without overflow at 320x568 200%", async ({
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
      leftSlot.appendChild(link);
    });

    const withLogo = await page.evaluate(() => {
      const leftSlot = document.querySelector<HTMLElement>(
        "header .header-nav-left",
      );
      const logoLink = document.querySelector<HTMLElement>(
        "header .header-nav-left a",
      );
      const cta = document.querySelector<HTMLElement>(
        '[data-testid="header-mobile-cta"]',
      );
      if (!leftSlot || !logoLink || !cta) {
        throw new Error("Missing logo or CTA");
      }
      const logoRect = logoLink.getBoundingClientRect();
      const ctaRect = cta.getBoundingClientRect();
      return {
        leftDisplay: getComputedStyle(leftSlot).display,
        logoRight: Number(logoRect.right.toFixed(1)),
        ctaLeft: Number(ctaRect.left.toFixed(1)),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    expect(withLogo.leftDisplay).toBe("flex");
    expect(withLogo.logoRight).toBeLessThanOrEqual(withLogo.ctaLeft + 1);
    expect(withLogo.scrollWidth).toBeLessThanOrEqual(withLogo.innerWidth + 1);

    // 2. Long unbreakable and multi-word owner CTA labels still wrap safely without horizontal overflow.
    for (const syntheticLabel of [
      "UltraLongUnbreakableTechnicalSpecificationRequestLabel",
      "Request comprehensive custom industrial fabrication quotation today",
    ]) {
      await page.evaluate((text) => {
        const label = document.querySelector(
          '[data-testid="header-mobile-contact-label"]',
        );
        if (!label) throw new Error("Missing CTA label");
        label.textContent = text;
      }, syntheticLabel);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        overflow.scrollWidth,
        `overflow with synthetic CTA "${syntheticLabel}"`,
      ).toBeLessThanOrEqual(overflow.innerWidth + 1);
    }

    expect(pageErrors).toStrictEqual([]);
  });

  test("supports keyboard Tab navigation and touch tap interaction on mobile CTA and menu button at 320x568 200%", async ({
    browser,
    baseURL,
  }) => {
    const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
    const contactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
    const mobileNavigationLabel =
      getLocaleMessages(DEFAULT_LOCALE).accessibility.mobileNavigation;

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

      // Tab from start of document reaches mobile CTA then mobile menu button.
      const mobileCta = page.getByTestId("header-mobile-cta");
      const menuButton = page.getByTestId("header-mobile-menu-button");

      let reachedCta = false;
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press("Tab");
        if (await mobileCta.evaluate((el) => document.activeElement === el)) {
          reachedCta = true;
          break;
        }
      }
      expect(reachedCta, "Tab must reach header-mobile-cta").toBe(true);

      await page.keyboard.press("Tab");
      await expect(menuButton).toBeFocused();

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
});
