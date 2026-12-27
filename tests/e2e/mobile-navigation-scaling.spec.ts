import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import { getLocaleMessages, localizePath } from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const MOBILE_VIEWPORTS = [
  { name: "narrow-320x568", width: 320, height: 568 },
  { name: "mobile-390x844", width: 390, height: 844 },
] as const;

const ROOT_FONT_SIZES = ["16px", "32px"] as const;

const TARGET_ROUTES = [
  { name: "home", path: "/" },
  { name: "contact", path: PATHS_CONFIG.contact },
] as const;

async function setRootFontSize(page: Page, fontSize: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
    return document.documentElement.offsetWidth;
  }, fontSize);
}

async function waitForPanelSettled(panel: Locator) {
  await panel.evaluate(async (el) => {
    const animations = el.getAnimations({ subtree: true });
    await Promise.all(
      animations.map((animation) => animation.finished.catch(() => undefined)),
    );
    return el.getBoundingClientRect().width;
  });
}

async function dismissCookieBannerIfVisible(
  page: Page,
  locale: ConfiguredLocale,
) {
  const { cookie } = getLocaleMessages(locale);
  const rejectButton = page.getByRole("button", { name: cookie.rejectAll });
  if (await rejectButton.isVisible().catch(() => false)) {
    await rejectButton.click();
    await expect(
      page.getByRole("region", { name: cookie.title }),
    ).not.toBeVisible();
  }
}

interface ElementContainment {
  label: string;
  left: number;
  right: number;
  scrollWidth: number;
  clientWidth: number;
}

interface PanelContainmentReport {
  innerWidth: number;
  visualViewportScale: number;
  docScrollWidth: number;
  panelLeft: number;
  panelRight: number;
  panelScrollWidth: number;
  panelClientWidth: number;
  items: ElementContainment[];
}

async function measurePanelContainment(
  panel: Locator,
  contactSalesLabel: string,
): Promise<PanelContainmentReport> {
  return panel.evaluate((panelEl, ctaLabel) => {
    const panelRect = panelEl.getBoundingClientRect();
    const items: ElementContainment[] = [];

    const record = (el: Element | null, label: string) => {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      items.push({
        label,
        left: Number(rect.left.toFixed(1)),
        right: Number(rect.right.toFixed(1)),
        scrollWidth: Math.ceil(el.scrollWidth),
        clientWidth: Math.ceil(el.clientWidth),
      });
    };

    const trigger = panelEl.querySelector(
      '[data-testid="mobile-language-trigger"]',
    );
    if (trigger) {
      record(trigger, "mobile-language-trigger");
      const spans = Array.from(trigger.querySelectorAll("span"));
      for (const [index, span] of spans.entries()) {
        record(
          span,
          `language-trigger-span-${index} (${span.textContent?.trim() ?? ""})`,
        );
      }
      const svgs = Array.from(trigger.querySelectorAll("svg"));
      for (const [index, svg] of svgs.entries()) {
        record(svg, `language-trigger-svg-${index}`);
      }
    }

    const links = Array.from(panelEl.querySelectorAll("nav a"));
    for (const [index, link] of links.entries()) {
      const text = link.textContent?.trim() ?? `link-${index}`;
      const label =
        text === ctaLabel ? `inquiry-cta (${text})` : `nav-link (${text})`;
      record(link, label);
    }

    const languageOptions = Array.from(
      panelEl.querySelectorAll(
        '[data-testid="mobile-language-switcher"] [aria-current="true"], [data-testid^="mobile-language-option-"]',
      ),
    );
    for (const option of languageOptions) {
      record(option, `language-option (${option.textContent?.trim() ?? ""})`);
    }

    return {
      innerWidth: window.innerWidth,
      visualViewportScale: Number(
        (window.visualViewport?.scale ?? 1).toFixed(2),
      ),
      docScrollWidth: document.documentElement.scrollWidth,
      panelLeft: Number(panelRect.left.toFixed(1)),
      panelRight: Number(panelRect.right.toFixed(1)),
      panelScrollWidth: Math.ceil(panelEl.scrollWidth),
      panelClientWidth: Math.ceil(panelEl.clientWidth),
      items,
    };
  }, contactSalesLabel);
}

function assertPanelContainment(
  report: PanelContainmentReport,
  contextLabel: string,
) {
  expect(
    report.visualViewportScale,
    `visualViewport.scale (${contextLabel})`,
  ).toBe(1);
  expect(
    report.docScrollWidth,
    `documentElement.scrollWidth (${contextLabel})`,
  ).toBeLessThanOrEqual(report.innerWidth + 1);
  expect(
    report.panelScrollWidth,
    `panel.scrollWidth vs panel.clientWidth (${contextLabel})`,
  ).toBeLessThanOrEqual(report.panelClientWidth + 1);
  expect(
    report.panelLeft,
    `panel.left (${contextLabel})`,
  ).toBeGreaterThanOrEqual(-0.5);
  expect(
    report.panelRight,
    `panel.right (${contextLabel})`,
  ).toBeLessThanOrEqual(report.innerWidth + 0.5);
  expect(
    report.items.length,
    `measured items (${contextLabel})`,
  ).toBeGreaterThan(0);

  for (const item of report.items) {
    expect(
      item.left,
      `${item.label} left within viewport (${contextLabel})`,
    ).toBeGreaterThanOrEqual(-0.5);
    expect(
      item.right,
      `${item.label} right within viewport (${contextLabel})`,
    ).toBeLessThanOrEqual(report.innerWidth + 0.5);
    expect(
      item.left,
      `${item.label} left within panel (${contextLabel})`,
    ).toBeGreaterThanOrEqual(report.panelLeft - 0.5);
    expect(
      item.right,
      `${item.label} right within panel (${contextLabel})`,
    ).toBeLessThanOrEqual(report.panelRight + 0.5);
    expect(
      item.scrollWidth,
      `${item.label} internal horizontal overflow (${contextLabel})`,
    ).toBeLessThanOrEqual(item.clientWidth + 1);
  }
}

async function assertFocusedOutlineWithinBounds(
  panel: Locator,
  contextLabel: string,
) {
  const result = await panel.evaluate((panelEl) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !panelEl.contains(active)) {
      return null;
    }
    const panelRect = panelEl.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    const style = getComputedStyle(active);
    const outlineWidth =
      style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth) || 0;
    const outlineOffset =
      style.outlineStyle === "none" ? 0 : parseFloat(style.outlineOffset) || 0;
    const expand = Math.max(0, outlineWidth + outlineOffset);

    return {
      label:
        active.textContent?.trim() ||
        active.getAttribute("aria-label") ||
        active.tagName.toLowerCase(),
      outlineStyle: style.outlineStyle,
      outlineWidth,
      outlineLeft: Number((rect.left - expand).toFixed(1)),
      outlineRight: Number((rect.right + expand).toFixed(1)),
      panelLeft: Number(panelRect.left.toFixed(1)),
      panelRight: Number(panelRect.right.toFixed(1)),
      innerWidth: window.innerWidth,
    };
  });

  expect(
    result,
    `focused element inside panel (${contextLabel})`,
  ).not.toBeNull();
  if (!result) return;

  expect(
    result.outlineLeft,
    `${result.label} focus outline left within panel (${contextLabel})`,
  ).toBeGreaterThanOrEqual(result.panelLeft - 0.5);
  expect(
    result.outlineRight,
    `${result.label} focus outline right within panel (${contextLabel})`,
  ).toBeLessThanOrEqual(result.panelRight + 0.5);
  expect(
    result.outlineLeft,
    `${result.label} focus outline left within viewport (${contextLabel})`,
  ).toBeGreaterThanOrEqual(-0.5);
  expect(
    result.outlineRight,
    `${result.label} focus outline right within viewport (${contextLabel})`,
  ).toBeLessThanOrEqual(result.innerWidth + 0.5);
}

test.describe("Mobile navigation 200% text scaling and long-label regression", () => {
  for (const locale of LOCALES_CONFIG.locales) {
    const messages = getLocaleMessages(locale);

    for (const route of TARGET_ROUTES) {
      const url = localizePath(locale, route.path);

      for (const viewport of MOBILE_VIEWPORTS) {
        test(`${locale} ${route.name} (${url}) at ${viewport.name} keeps JS mobile drawer contained across 16px and 32px`, async ({
          page,
        }) => {
          const pageErrors = collectBrowserErrors(page);
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(url, { waitUntil: "load" });
          await dismissCookieBannerIfVisible(page, locale);

          const menuButton = getHeaderMobileMenuButton(page);
          await menuButton.click();

          const drawer = page.getByTestId("mobile-menu-content");
          await expect(drawer).toBeVisible();
          await waitForPanelSettled(drawer);

          for (const fontSize of ROOT_FONT_SIZES) {
            await setRootFontSize(page, fontSize);
            const report = await measurePanelContainment(
              drawer,
              messages.navigation.contactSales,
            );
            assertPanelContainment(
              report,
              `JS drawer ${locale} ${route.name} ${viewport.name} ${fontSize}`,
            );

            // Verify language trigger displays the configured label and current locale display name.
            const languageTrigger = drawer.getByTestId(
              "mobile-language-trigger",
            );
            await expect(languageTrigger).toContainText(
              messages.navigation.language,
            );
            await expect(languageTrigger).toContainText(
              LOCALES_CONFIG.displayNames[locale],
            );
          }

          expect(pageErrors).toStrictEqual([]);
        });
      }
    }
  }

  test("supports keyboard Enter, Tab, language expand, focus-visible outline containment, and Escape focus return at 320x568 (32px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const pageErrors = collectBrowserErrors(page);

    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "32px");

    const menuButton = getHeaderMobileMenuButton(page);
    await menuButton.focus();
    await page.keyboard.press("Enter");

    const drawer = page.getByTestId("mobile-menu-content");
    await expect(drawer).toBeVisible();
    await waitForPanelSettled(drawer);

    const languageTrigger = drawer.getByTestId("mobile-language-trigger");
    const ctaLink = drawer.getByRole("link", {
      name: messages.navigation.contactSales,
    });

    let reachedCta = false;
    let reachedLanguageTrigger = false;

    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press("Tab");
      const activeTestId = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLElement)) return null;
        return {
          testId: el.getAttribute("data-testid"),
          text: el.textContent?.trim() ?? "",
        };
      });

      if (activeTestId?.text === messages.navigation.contactSales) {
        reachedCta = true;
        await assertFocusedOutlineWithinBounds(drawer, "CTA focus 32px");
      }

      if (activeTestId?.testId === "mobile-language-trigger") {
        reachedLanguageTrigger = true;
        await assertFocusedOutlineWithinBounds(
          drawer,
          "language trigger focus 32px",
        );
        break;
      }
    }

    expect(reachedCta, "Tab should reach inquiry CTA").toBe(true);
    expect(reachedLanguageTrigger, "Tab should reach language trigger").toBe(
      true,
    );
    await expect(ctaLink).toBeVisible();

    // Expand language disclosure via keyboard Enter and verify options stay contained.
    await page.keyboard.press("Enter");
    await expect(
      drawer.locator('[data-testid="mobile-language-switcher"]'),
    ).toHaveAttribute("open", "");
    await waitForPanelSettled(drawer);
    const expandedReport = await measurePanelContainment(
      drawer,
      messages.navigation.contactSales,
    );
    assertPanelContainment(expandedReport, "JS drawer keyboard expanded 32px");

    // Escape closes the drawer and returns focus to the mobile menu button.
    await page.keyboard.press("Escape");
    await expect(drawer).not.toBeVisible();
    await expect(menuButton).toBeFocused();
    await expect(languageTrigger).not.toBeVisible();

    expect(pageErrors).toStrictEqual([]);
  });

  test("allows touch tap and vertical scroll access to drawer actions at 320x568 (32px)", async ({
    browser,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const context = await browser.newContext({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const pageErrors = collectBrowserErrors(page);

    try {
      await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
      await dismissCookieBannerIfVisible(page, locale);
      await setRootFontSize(page, "32px");

      const menuButton = getHeaderMobileMenuButton(page);
      await menuButton.tap();

      const drawer = page.getByTestId("mobile-menu-content");
      await expect(drawer).toBeVisible();
      await waitForPanelSettled(drawer);

      const languageTrigger = drawer.getByTestId("mobile-language-trigger");
      await languageTrigger.scrollIntoViewIfNeeded();
      await languageTrigger.tap();
      await expect(
        drawer.locator('[data-testid="mobile-language-switcher"]'),
      ).toHaveAttribute("open", "");

      const otherLocale = LOCALES_CONFIG.locales.find((l) => l !== locale);
      if (otherLocale) {
        const option = drawer.getByTestId(
          `mobile-language-option-${otherLocale}`,
        );
        await option.scrollIntoViewIfNeeded();
        await expect(option).toBeVisible();
      }

      await waitForPanelSettled(drawer);
      const report = await measurePanelContainment(
        drawer,
        messages.navigation.contactSales,
      );
      assertPanelContainment(report, "touch tap expanded 320x568 32px");

      expect(pageErrors).toStrictEqual([]);
    } finally {
      await context.close();
    }
  });

  test("wraps long multi-word and unbreakable owner labels without horizontal overflow at 320x568 (32px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const pageErrors = collectBrowserErrors(page);

    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "32px");

    await getHeaderMobileMenuButton(page).click();
    const drawer = page.getByTestId("mobile-menu-content");
    await expect(drawer).toBeVisible();
    await waitForPanelSettled(drawer);

    // Expand language switcher before injecting long owner labels.
    await drawer.getByTestId("mobile-language-trigger").click();
    await expect(
      drawer.locator('[data-testid="mobile-language-switcher"]'),
    ).toHaveAttribute("open", "");

    const longUnbreakable =
      "IndustrialPrecisionManufacturingSolutionsCatalogSpecification";
    const longMultiWord =
      "International Enterprise Procurement & Custom Engineering Consultation";

    await drawer.evaluate(
      (drawerEl, { unbreakable, multiWord }) => {
        const navLinks = Array.from(drawerEl.querySelectorAll("nav ul a"));
        for (const [index, link] of navLinks.entries()) {
          link.textContent = index % 2 === 0 ? unbreakable : multiWord;
        }
        const triggerSpans = drawerEl.querySelectorAll(
          '[data-testid="mobile-language-trigger"] span > span',
        );
        if (triggerSpans[0]) {
          triggerSpans[0].textContent = multiWord;
        }
        if (triggerSpans[1]) {
          triggerSpans[1].textContent = unbreakable;
        }
        const options = drawerEl.querySelectorAll(
          '[data-testid="mobile-language-switcher"] [aria-current="true"], [data-testid^="mobile-language-option-"]',
        );
        for (const option of options) {
          const textNode = option.querySelector("span") ?? option;
          if (textNode === option && option.querySelector("svg")) {
            // Preserve check icon if raw text node.
            const firstChild = option.firstChild;
            if (firstChild) {
              firstChild.textContent = unbreakable;
            }
          } else {
            textNode.textContent = unbreakable;
          }
        }
      },
      { unbreakable: longUnbreakable, multiWord: longMultiWord },
    );

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    const report = await measurePanelContainment(
      drawer,
      messages.navigation.contactSales,
    );
    assertPanelContainment(report, "long owner labels 320x568 32px");

    expect(pageErrors).toStrictEqual([]);
  });
});

test.describe("Mobile navigation no-JS fallback 200% text scaling", () => {
  test.use({ javaScriptEnabled: false });

  for (const locale of LOCALES_CONFIG.locales) {
    const messages = getLocaleMessages(locale);

    for (const viewport of MOBILE_VIEWPORTS) {
      test(`${locale} home at ${viewport.name} keeps no-JS fallback panel contained across 16px and 32px`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(localizePath(locale, "/"), {
          waitUntil: "domcontentloaded",
        });

        await getHeaderMobileMenuButton(page).click();
        const fallbackPanel = page.getByTestId(
          "header-mobile-navigation-fallback-panel",
        );
        await expect(fallbackPanel).toBeVisible();

        for (const fontSize of ROOT_FONT_SIZES) {
          await setRootFontSize(page, fontSize);
          const report = await measurePanelContainment(
            fallbackPanel,
            messages.navigation.contactSales,
          );
          assertPanelContainment(
            report,
            `No-JS fallback ${locale} ${viewport.name} ${fontSize}`,
          );
        }
      });
    }
  }
});
