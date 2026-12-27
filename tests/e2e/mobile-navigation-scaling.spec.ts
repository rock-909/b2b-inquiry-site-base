import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import { getLocaleMessages, localizePath } from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const HAS_LANGUAGE_SWITCHER = LOCALES_CONFIG.locales.length > 1;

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

interface SingleWordLabelMeasurement {
  label: string;
  text: string;
  lineCount: number;
  naturalWidth: number;
  availableBudget: number;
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
  singleWordLabels: SingleWordLabelMeasurement[];
}

function getInquiryCtaLink(panel: Locator, locale: ConfiguredLocale): Locator {
  const contactHref = localizePath(locale, PATHS_CONFIG.contact);
  return panel.locator(`nav > div > a[href="${contactHref}"]`);
}

async function measureSingleWordLabels(
  panel: Locator,
): Promise<SingleWordLabelMeasurement[]> {
  return panel.evaluate((panelEl) => {
    const singleWordLabels: SingleWordLabelMeasurement[] = [];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const measureOne = (
      textEl: Element,
      rowEl: Element,
      iconScopeEl: Element,
      label: string,
    ) => {
      const text = textEl.textContent?.trim() ?? "";
      if (!text || /\s/u.test(text)) return;
      const rect = textEl.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const range = document.createRange();
      range.selectNodeContents(textEl);
      const lineTops: number[] = [];
      for (const clientRect of range.getClientRects()) {
        if (clientRect.width <= 0 || clientRect.height <= 0) continue;
        if (!lineTops.some((top) => Math.abs(top - clientRect.top) < 2)) {
          lineTops.push(clientRect.top);
        }
      }

      const style = getComputedStyle(textEl);
      let naturalWidth = rect.width;
      if (ctx) {
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        naturalWidth = ctx.measureText(text).width;
      }

      const rowWidth = rowEl.getBoundingClientRect().width;
      const iconsWidth = Array.from(iconScopeEl.querySelectorAll("svg")).reduce(
        (total, svg) => total + Math.max(0, svg.getBoundingClientRect().width),
        0,
      );
      // 仅扣除同行图标宽度与最小合理内边距/间距预算；在该预算内可容纳的单词不应被中间拆行。
      const availableBudget = rowWidth - iconsWidth - 36;

      singleWordLabels.push({
        label,
        text,
        lineCount: lineTops.length,
        naturalWidth: Number(naturalWidth.toFixed(1)),
        availableBudget: Number(availableBudget.toFixed(1)),
      });
    };

    const trigger = panelEl.querySelector(
      '[data-testid="mobile-language-trigger"]',
    );
    if (trigger) {
      for (const [index, groupRow] of Array.from(trigger.children).entries()) {
        const textSpan = groupRow.querySelector("span");
        if (textSpan) {
          measureOne(
            textSpan,
            trigger,
            groupRow,
            `language-trigger-label-${index}`,
          );
        }
      }
    }

    const languageOptions = panelEl.querySelectorAll(
      '[data-testid="mobile-language-switcher"] [aria-current="true"], [data-testid^="mobile-language-option-"]',
    );
    for (const option of languageOptions) {
      const optionTextSpan = option.querySelector("span") ?? option;
      measureOne(
        optionTextSpan,
        option,
        option,
        `language-option-label (${option.textContent?.trim() ?? ""})`,
      );
    }

    return singleWordLabels;
  });
}

async function measurePanelContainment(
  panel: Locator,
  contactSalesLabel: string,
): Promise<PanelContainmentReport> {
  const [layout, singleWordLabels] = await Promise.all([
    panel.evaluate((panelEl, ctaLabel) => {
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
        const isCta = !link.closest("ul");
        const label =
          isCta && text === ctaLabel
            ? `inquiry-cta (${text})`
            : `nav-link (${text})`;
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
    }, contactSalesLabel),
    measureSingleWordLabels(panel),
  ]);

  return { ...layout, singleWordLabels };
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

  for (const labelMetric of report.singleWordLabels) {
    if (
      labelMetric.availableBudget > 0 &&
      labelMetric.naturalWidth <= labelMetric.availableBudget
    ) {
      expect(
        labelMetric.lineCount,
        `${labelMetric.label} ("${labelMetric.text}", naturalWidth=${labelMetric.naturalWidth}px <= budget=${labelMetric.availableBudget}px) should stay on a single line (${contextLabel})`,
      ).toBe(1);
    }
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

async function assertLanguageSwitcherState(
  panel: Locator,
  locale: ConfiguredLocale,
  languageLabel: string,
) {
  const switcher = panel.getByTestId("mobile-language-switcher");
  const trigger = panel.getByTestId("mobile-language-trigger");

  if (!HAS_LANGUAGE_SWITCHER) {
    await expect(switcher).toHaveCount(0);
    await expect(trigger).toHaveCount(0);
    return;
  }

  await expect(switcher).toBeVisible();
  await expect(trigger).toBeVisible();
  await expect(trigger).toContainText(languageLabel);
  await expect(trigger).toContainText(LOCALES_CONFIG.displayNames[locale]);
}

async function traverseDrawerFocusByTab(
  page: Page,
  drawer: Locator,
  ctaLink: Locator,
  contactPath: string,
) {
  const maxTabSteps = await drawer.evaluate((drawerEl) => {
    const focusables = drawerEl.querySelectorAll(
      'a[href], button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    return Math.max(focusables.length * 2 + 20, 50);
  });

  let reachedCta = false;
  let reachedLanguageTrigger = false;

  const visitedKey = "__mobileNavFocusVisited";
  await drawer.evaluate((drawerEl, key) => {
    const visited = new Set<Element>();
    if (
      document.activeElement instanceof HTMLElement &&
      drawerEl.contains(document.activeElement) &&
      document.activeElement !== drawerEl
    ) {
      visited.add(document.activeElement);
    }
    Reflect.set(drawerEl, key, visited);
  }, visitedKey);

  try {
    for (let step = 0; step < maxTabSteps; step += 1) {
      await page.keyboard.press("Tab");
      const stepState = await drawer.evaluate(
        (drawerEl, { expectedHref, key }) => {
          const active = document.activeElement;
          if (!(active instanceof HTMLElement) || !drawerEl.contains(active)) {
            return { status: "escaped" as const };
          }

          const visited = Reflect.get(drawerEl, key) as
            Set<Element> | undefined;
          if (visited?.has(active)) {
            return { status: "cycled" as const };
          }
          visited?.add(active);

          const expectedCta = drawerEl.querySelector(
            `nav > div > a[href="${expectedHref}"]`,
          );
          const expectedLanguageTrigger = drawerEl.querySelector(
            '[data-testid="mobile-language-trigger"]',
          );

          return {
            status: "visited" as const,
            isInquiryCta: expectedCta !== null && active === expectedCta,
            isLanguageTrigger:
              expectedLanguageTrigger !== null &&
              active === expectedLanguageTrigger,
          };
        },
        { expectedHref: contactPath, key: visitedKey },
      );

      if (stepState.status !== "visited") {
        break;
      }

      if (stepState.isInquiryCta) {
        await expect(ctaLink).toBeFocused();
        reachedCta = true;
        await assertFocusedOutlineWithinBounds(drawer, "CTA focus 32px");
        if (!HAS_LANGUAGE_SWITCHER) {
          break;
        }
      }

      if (stepState.isLanguageTrigger) {
        await expect(
          drawer.getByTestId("mobile-language-trigger"),
        ).toBeFocused();
        reachedLanguageTrigger = true;
        await assertFocusedOutlineWithinBounds(
          drawer,
          "language trigger focus 32px",
        );
        if (reachedCta) {
          break;
        }
      }
    }
  } finally {
    await drawer.evaluate((drawerEl, key) => {
      Reflect.deleteProperty(drawerEl, key);
    }, visitedKey);
  }

  return { reachedCta, reachedLanguageTrigger };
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
            const ctaLink = getInquiryCtaLink(drawer, locale);
            await expect(ctaLink).toBeVisible();
            await expect(ctaLink).toHaveText(messages.navigation.contactSales);
            await assertLanguageSwitcherState(
              drawer,
              locale,
              messages.navigation.language,
            );
          }

          expect(pageErrors).toStrictEqual([]);
        });
      }
    }
  }

  test("supports keyboard Enter, Tab, language expand when multi-locale, focus-visible outline containment, and Escape focus return at 320x568 (32px)", async ({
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

    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
    const ctaLink = getInquiryCtaLink(drawer, locale);
    await expect(ctaLink).toBeVisible();
    await expect(ctaLink).toHaveText(messages.navigation.contactSales);
    await assertLanguageSwitcherState(
      drawer,
      locale,
      messages.navigation.language,
    );

    const { reachedCta, reachedLanguageTrigger } =
      await traverseDrawerFocusByTab(page, drawer, ctaLink, contactPath);

    expect(reachedCta, "Tab should reach inquiry CTA").toBe(true);

    if (HAS_LANGUAGE_SWITCHER) {
      expect(reachedLanguageTrigger, "Tab should reach language trigger").toBe(
        true,
      );

      // 通过键盘 Enter 展开语言面板，验证展开后选项仍完全收纳于抽屉内。
      await page.keyboard.press("Enter");
      await expect(
        drawer.getByTestId("mobile-language-switcher"),
      ).toHaveAttribute("open", "");
      await waitForPanelSettled(drawer);
      const expandedReport = await measurePanelContainment(
        drawer,
        messages.navigation.contactSales,
      );
      assertPanelContainment(
        expandedReport,
        "JS drawer keyboard expanded 32px",
      );
    } else {
      expect(
        reachedLanguageTrigger,
        "single-locale drawer should not expose language trigger",
      ).toBe(false);
    }

    // 按 Escape 关闭抽屉并将焦点返回至移动端菜单触发按钮。
    await page.keyboard.press("Escape");
    await expect(drawer).not.toBeVisible();
    await expect(menuButton).toBeFocused();
    if (HAS_LANGUAGE_SWITCHER) {
      await expect(
        drawer.getByTestId("mobile-language-trigger"),
      ).not.toBeVisible();
    }

    expect(pageErrors).toStrictEqual([]);
  });

  test("allows touch tap and vertical scroll access to drawer actions at 320x568 (32px)", async ({
    browser,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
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
      await assertLanguageSwitcherState(
        drawer,
        locale,
        messages.navigation.language,
      );

      if (HAS_LANGUAGE_SWITCHER) {
        const languageTrigger = drawer.getByTestId("mobile-language-trigger");
        await languageTrigger.scrollIntoViewIfNeeded();
        await languageTrigger.tap();
        await expect(
          drawer.getByTestId("mobile-language-switcher"),
        ).toHaveAttribute("open", "");

        const otherLocale = LOCALES_CONFIG.locales.find((l) => l !== locale);
        expect(
          otherLocale,
          "multi-locale config must include a secondary locale",
        ).toBeDefined();
        const option = drawer.getByTestId(
          `mobile-language-option-${otherLocale!}`,
        );
        await option.scrollIntoViewIfNeeded();
        await expect(option).toBeVisible();
      }

      const ctaLink = getInquiryCtaLink(drawer, locale);
      await ctaLink.scrollIntoViewIfNeeded();
      await expect(ctaLink).toBeVisible();
      await expect(ctaLink).toHaveText(messages.navigation.contactSales);

      await waitForPanelSettled(drawer);
      const report = await measurePanelContainment(
        drawer,
        messages.navigation.contactSales,
      );
      assertPanelContainment(report, "touch tap 320x568 32px");

      await ctaLink.tap();
      await expect.poll(() => new URL(page.url()).pathname).toBe(contactPath);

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
    await assertLanguageSwitcherState(
      drawer,
      locale,
      messages.navigation.language,
    );

    if (HAS_LANGUAGE_SWITCHER) {
      await drawer.getByTestId("mobile-language-trigger").click();
      await expect(
        drawer.getByTestId("mobile-language-switcher"),
      ).toHaveAttribute("open", "");
    }

    const longUnbreakable =
      "IndustrialPrecisionManufacturingSolutionsCatalogSpecification";
    const longMultiWord =
      "International Enterprise Procurement & Custom Engineering Consultation";
    const longCtaLabel = `${longMultiWord} ${longUnbreakable}`;

    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
    const mutationResult = await drawer.evaluate(
      (
        drawerEl,
        {
          unbreakable,
          multiWord,
          ctaText,
          expectLanguageSwitcher,
          expectedHref,
        },
      ) => {
        const navLinks = Array.from(drawerEl.querySelectorAll("nav ul a"));
        for (const [index, link] of navLinks.entries()) {
          link.textContent = index % 2 === 0 ? unbreakable : multiWord;
        }

        const ctaLink = drawerEl.querySelector(
          `nav > div > a[href="${expectedHref}"]`,
        );
        if (ctaLink) {
          ctaLink.textContent = ctaText;
        }

        let mutatedLanguageTrigger = false;
        let mutatedLanguageOptions = 0;
        if (expectLanguageSwitcher) {
          const triggerSpans = drawerEl.querySelectorAll(
            '[data-testid="mobile-language-trigger"] span > span',
          );
          if (triggerSpans[0]) {
            triggerSpans[0].textContent = multiWord;
            mutatedLanguageTrigger = true;
          }
          if (triggerSpans[1]) {
            triggerSpans[1].textContent = unbreakable;
            mutatedLanguageTrigger = true;
          }
          const options = drawerEl.querySelectorAll(
            '[data-testid="mobile-language-switcher"] [aria-current="true"], [data-testid^="mobile-language-option-"]',
          );
          for (const option of options) {
            const textNode = option.querySelector("span") ?? option;
            if (textNode === option && option.querySelector("svg")) {
              // 若为纯文本节点，仅替换文本并保留勾选图标。
              const firstChild = option.firstChild;
              if (firstChild) {
                firstChild.textContent = unbreakable;
              }
            } else {
              textNode.textContent = unbreakable;
            }
            mutatedLanguageOptions += 1;
          }
        }

        return {
          mutatedCta: Boolean(ctaLink),
          mutatedLanguageTrigger,
          mutatedLanguageOptions,
        };
      },
      {
        unbreakable: longUnbreakable,
        multiWord: longMultiWord,
        ctaText: longCtaLabel,
        expectLanguageSwitcher: HAS_LANGUAGE_SWITCHER,
        expectedHref: contactPath,
      },
    );

    expect(mutationResult.mutatedCta, "inquiry CTA should be present").toBe(
      true,
    );
    if (HAS_LANGUAGE_SWITCHER) {
      expect(
        mutationResult.mutatedLanguageTrigger,
        "language trigger spans should be present in multi-locale mode",
      ).toBe(true);
      expect(
        mutationResult.mutatedLanguageOptions,
        "language options should be present in multi-locale mode",
      ).toBeGreaterThanOrEqual(LOCALES_CONFIG.locales.length);
    }

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    const report = await measurePanelContainment(drawer, longCtaLabel);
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
          const fallbackCtaLink = getInquiryCtaLink(fallbackPanel, locale);
          await expect(fallbackCtaLink).toBeVisible();
          await expect(fallbackCtaLink).toHaveText(
            messages.navigation.contactSales,
          );
          await assertLanguageSwitcherState(
            fallbackPanel,
            locale,
            messages.navigation.language,
          );
          if (HAS_LANGUAGE_SWITCHER) {
            const trigger = fallbackPanel.getByTestId(
              "mobile-language-trigger",
            );
            const switcher = fallbackPanel.getByTestId(
              "mobile-language-switcher",
            );
            await trigger.click();
            await expect(switcher).toHaveAttribute("open", "");
            const expandedReport = await measurePanelContainment(
              fallbackPanel,
              messages.navigation.contactSales,
            );
            assertPanelContainment(
              expandedReport,
              `No-JS fallback expanded ${locale} ${viewport.name} ${fontSize}`,
            );
            await trigger.click();
            await expect(switcher).not.toHaveAttribute("open", "");
          }
        }
      });
    }
  }
});
