import { expect, test, type Page } from "@playwright/test";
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
  cookieBannerVisible: boolean;
  cookieBannerDisplay: string;
  cookieBannerOverlapsFooter: boolean;
  skipLinkVisible: boolean;
  skipLinkDisplay: string;
  footerThemeToggleVisible: boolean;
  footerCookieSettingsVisible: boolean;
  headerUtilityControlsVisible: boolean;
  headerDesktopNavVisible: boolean;
  legalTocVisible: boolean;
  languageSuggestionVisible: boolean;
  scrollableTableOverflowX: string | null;
}

async function auditPrintContrast(page: Page): Promise<ContrastAudit> {
  return page.evaluate(() => {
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
        (p) => (p.textContent?.trim().length ?? 0) > 20,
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
  });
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
      cookieBannerVisible: isVisible(banner),
      cookieBannerDisplay: displayOf(banner),
      cookieBannerOverlapsFooter: overlaps(banner, footer),
      skipLinkVisible: isVisible(skipLink),
      skipLinkDisplay: displayOf(skipLink),
      footerThemeToggleVisible: isVisible(
        document.querySelector("[data-testid='footer-theme-toggle']"),
      ),
      footerCookieSettingsVisible: isVisible(
        document.querySelector("footer nav button"),
      ),
      headerUtilityControlsVisible: isVisible(
        document.querySelector("[data-testid='header-utility-controls']"),
      ),
      headerDesktopNavVisible: isVisible(
        document.querySelector("[data-testid='header-desktop-nav']"),
      ),
      legalTocVisible: isVisible(document.querySelector("main aside")),
      languageSuggestionVisible: langBars.some((bar) => isVisible(bar)),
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

function assertOverlayAudit(overlays: OverlayAudit) {
  expect(overlays.headerPosition).toBe("static");
  expect(overlays.headerOverlapsMain).toBe(false);
  expect(overlays.headerOverlapsFooter).toBe(false);
  expect(overlays.cookieBannerVisible).toBe(false);
  expect(overlays.cookieBannerDisplay).toBe("none");
  expect(overlays.cookieBannerOverlapsFooter).toBe(false);
  expect(overlays.skipLinkVisible).toBe(false);
  expect(overlays.skipLinkDisplay).toBe("none");
  expect(overlays.footerThemeToggleVisible).toBe(false);
  expect(overlays.footerCookieSettingsVisible).toBe(false);
  expect(overlays.headerUtilityControlsVisible).toBe(false);
  expect(overlays.headerDesktopNavVisible).toBe(false);
  expect(overlays.legalTocVisible).toBe(false);
  expect(overlays.languageSuggestionVisible).toBe(false);
  if (overlays.scrollableTableOverflowX !== null) {
    expect(overlays.scrollableTableOverflowX).toBe("visible");
  }
}

test.describe("print media styles and A4 PDF output", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const screenTheme of ["dark", "light"] as const) {
      test(`renders legible high-contrast white-paper print output without interactive overlays (${locale} /privacy, ${screenTheme} screen theme)`, async ({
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
          const response = await page.goto(localizePath(locale, "/privacy"), {
            waitUntil: "domcontentloaded",
          });
          expect(response?.status()).toBe(200);

          const cookieBanner = page.getByRole("region", { name: cookie.title });
          await expect(cookieBanner).toBeVisible();
          await setScreenTheme(page, screenTheme);

          if (alternateLocale) {
            await expect(
              page.locator(`#language-suggestion-${alternateLocale}`),
            ).toBeVisible();
          }

          await page.emulateMedia({ media: "print" });
          await expect(async () => {
            assertContrastAudit(await auditPrintContrast(page));
          }).toPass();
          assertOverlayAudit(await auditPrintOverlays(page));
          expect(await readPendingBannerPrintDisplay(page)).toBe("none");

          // Playwright's page.pdf() is only supported in headless Chromium.
          if (browserName === "chromium" && headless) {
            const pdfBuffer = await page.pdf({
              format: "A4",
              printBackground: false,
            });
            expect(pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
            expect(pdfBuffer.byteLength).toBeGreaterThan(1000);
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

  for (const screenTheme of ["dark", "light"] as const) {
    test(`preserves derived theme.css brand tokens in print without falling back to template blue (${screenTheme} screen theme)`, async ({
      page,
    }) => {
      const response = await page.goto(
        localizePath(DEFAULT_LOCALE, "/contact"),
        { waitUntil: "domcontentloaded" },
      );
      expect(response?.status()).toBe(200);

      const submitButton = page.locator("main button[type='submit']").first();
      await expect(submitButton).toBeVisible();

      // Mutate the light :root CSSStyleRule directly inside document.styleSheets
      // (same cascade layer & source order as src/app/theme.css, not inline style)
      // to simulate a derived site replacing theme.css with a non-blue brand scale.
      const patchedRuleCount = await page.evaluate(() => {
        const derivedBrand: Record<string, string> = {
          "--brand-9": "#1a8a4a",
          "--brand-11": "#116b38",
          "--brand-12": "#0a4424",
        };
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
              rule.style.getPropertyValue("--brand-11").trim().length > 0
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
            // Skip cross-origin stylesheets if any.
          }
        }
        return patched;
      });
      expect(patchedRuleCount).toBeGreaterThan(0);

      const readColorChannels = async (cssExpression: string) =>
        page.evaluate((expr) => {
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

      const readBrandState = async () =>
        page.evaluate(() => {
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

      const expectedDerivedButtonRgb = await readColorChannels("#116b38");
      const expectedDerivedPrimaryRgb = await readColorChannels("#1a8a4a");

      await setScreenTheme(page, screenTheme);
      let beforePrintScreenButtonRgb: readonly [number, number, number] = [
        0, 0, 0,
      ];
      await expect(async () => {
        const beforePrintScreen = await readBrandState();
        beforePrintScreenButtonRgb = await readColorChannels(
          beforePrintScreen.buttonBg,
        );
        const settledTokenRgb = await readColorChannels(
          beforePrintScreen.buttonPrimaryBgToken,
        );
        expect(beforePrintScreenButtonRgb).toEqual(settledTokenRgb);
        if (screenTheme === "light") {
          expect(beforePrintScreenButtonRgb).toEqual(expectedDerivedButtonRgb);
        } else {
          expect(beforePrintScreen.isDarkClass).toBe(true);
          expect(beforePrintScreenButtonRgb).not.toEqual(
            expectedDerivedButtonRgb,
          );
        }
      }).toPass();

      await page.emulateMedia({ media: "print" });
      await expect(async () => {
        const printState = await readBrandState();
        expect(printState.colorScheme).toBe("light");
        expect(await readColorChannels(printState.buttonBg)).toEqual(
          expectedDerivedButtonRgb,
        );
        expect(await readColorChannels(printState.primary)).toEqual(
          expectedDerivedPrimaryRgb,
        );
        expect(await readColorChannels(printState.primaryText)).toEqual(
          expectedDerivedButtonRgb,
        );
        assertContrastAudit(await auditPrintContrast(page));
      }).toPass();

      await page.emulateMedia({ media: "screen" });
      await expect(async () => {
        const afterPrintScreen = await readBrandState();
        expect(afterPrintScreen.isDarkClass).toBe(screenTheme === "dark");
        expect(await readColorChannels(afterPrintScreen.buttonBg)).toEqual(
          beforePrintScreenButtonRgb,
        );
      }).toPass();
    });
  }

  test("hides open mobile navigation sheet portal and backdrop in print while preserving screen drawer state", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();

    try {
      const response = await page.goto(
        localizePath(DEFAULT_LOCALE, "/privacy"),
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
