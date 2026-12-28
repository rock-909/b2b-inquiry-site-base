import { expect, type Locator, type Page } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { getLocaleMessages, localizePath } from "../site-page-cases";

export const HAS_LANGUAGE_SWITCHER = LOCALES_CONFIG.locales.length > 1;

// 使用 next-intl 按语种格式化源文案，避免合法 ICU 转义（如 "RFQ '{A}'"）在断言时误红。
function createLocaleTranslator<Namespace extends "navigation" | "cookie">(
  locale: ConfiguredLocale,
  namespace: Namespace,
) {
  return createTranslator({
    locale,
    messages: getLocaleMessages(locale) as Messages,
    namespace,
    onError: (error) => {
      throw error;
    },
  });
}

export function getFormattedNavigationLabels(locale: ConfiguredLocale) {
  const t = createLocaleTranslator(locale, "navigation");
  return {
    contactSales: t("contactSales"),
    language: t("language"),
  };
}

export async function setRootFontSize(page: Page, fontSize: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
    return document.documentElement.offsetWidth;
  }, fontSize);
}

async function settlePanelLayout(
  panel: Locator,
  options?: { waitForFrames?: boolean },
) {
  const waitForFrames = options?.waitForFrames ?? true;
  await panel.evaluate(async (el, shouldWaitForFrames) => {
    if ("fonts" in document) {
      await document.fonts.ready.catch(() => undefined);
    }

    const getFiniteAnimations = () =>
      el.getAnimations({ subtree: true }).filter((animation) => {
        const iterations = animation.effect?.getComputedTiming().iterations;
        return iterations !== Infinity;
      });

    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    // 先推进一帧，确保紧接交互后的异步 toggle/React 提交已启动有限 CSS 过渡。
    if (shouldWaitForFrames) {
      await nextFrame();
    }

    for (let pass = 0; pass < 4; pass += 1) {
      el.getBoundingClientRect();
      const animations = getFiniteAnimations();
      if (animations.length > 0) {
        await Promise.allSettled(
          animations.map((animation) => animation.finished),
        );
      }
      if (!shouldWaitForFrames) {
        break;
      }
      await nextFrame();
      el.getBoundingClientRect();
      if (
        getFiniteAnimations().every(
          (animation) => animation.playState !== "running",
        )
      ) {
        break;
      }
    }

    if (shouldWaitForFrames) {
      await nextFrame();
    }
    return el.getBoundingClientRect().width;
  }, waitForFrames);
}

export async function dismissCookieBannerIfVisible(
  page: Page,
  locale: ConfiguredLocale,
) {
  const tCookie = createLocaleTranslator(locale, "cookie");
  const rejectButton = page.getByRole("button", { name: tCookie("rejectAll") });
  if (await rejectButton.isVisible().catch(() => false)) {
    await rejectButton.click();
    await expect(
      page.getByRole("region", { name: tCookie("title") }),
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

export interface PanelContainmentReport {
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

export function getInquiryCtaLink(
  panel: Locator,
  locale: ConfiguredLocale,
): Locator {
  const contactHref = localizePath(locale, PATHS_CONFIG.contact);
  return panel.locator(`nav > div > a[href="${contactHref}"]`);
}

async function measureSingleWordLabels(
  panel: Locator,
): Promise<SingleWordLabelMeasurement[]> {
  return panel.evaluate((panelEl) => {
    const singleWordLabels: SingleWordLabelMeasurement[] = [];
    const probe = document.createElement("span");
    probe.style.position = "fixed";
    probe.style.top = "-9999px";
    probe.style.left = "-9999px";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.whiteSpace = "nowrap";
    probe.style.padding = "0";
    probe.style.border = "0";
    probe.style.margin = "0";
    document.body.appendChild(probe);

    const parsePx = (value: string) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const horizontalBoxInset = (style: CSSStyleDeclaration) =>
      parsePx(style.paddingLeft) +
      parsePx(style.paddingRight) +
      parsePx(style.borderLeftWidth) +
      parsePx(style.borderRightWidth);

    const measureOne = (
      textEl: Element,
      rowEl: Element,
      groupEl: Element,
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

      const textStyle = getComputedStyle(textEl);
      probe.style.fontFamily = textStyle.fontFamily;
      probe.style.fontSize = textStyle.fontSize;
      probe.style.fontWeight = textStyle.fontWeight;
      probe.style.fontStyle = textStyle.fontStyle;
      probe.style.fontVariant = textStyle.fontVariant;
      probe.style.letterSpacing = textStyle.letterSpacing;
      probe.style.wordSpacing = textStyle.wordSpacing;
      probe.style.textTransform = textStyle.textTransform;
      const lang =
        textEl.getAttribute("lang") ?? groupEl.getAttribute("lang") ?? "";
      if (lang) {
        probe.setAttribute("lang", lang);
      } else {
        probe.removeAttribute("lang");
      }
      probe.textContent = text;
      const naturalWidth = probe.getBoundingClientRect().width;

      // 按浏览器实际计算的边距、边框、gap 与同行图标/兄弟元素宽度推导文字真实可用宽度。
      const rowStyle = getComputedStyle(rowEl);
      const rowContentWidth =
        rowEl.getBoundingClientRect().width - horizontalBoxInset(rowStyle);
      const groupStyle =
        groupEl === rowEl ? rowStyle : getComputedStyle(groupEl);
      const groupInset = groupEl === rowEl ? 0 : horizontalBoxInset(groupStyle);

      const visibleChildren = Array.from(groupEl.children).filter((child) => {
        const childRect = child.getBoundingClientRect();
        return childRect.width > 0 || childRect.height > 0;
      });
      const siblingsWidth = visibleChildren.reduce((total, child) => {
        if (child === textEl || child.contains(textEl)) return total;
        const childStyle = getComputedStyle(child);
        return (
          total +
          Math.max(0, child.getBoundingClientRect().width) +
          parsePx(childStyle.marginLeft) +
          parsePx(childStyle.marginRight)
        );
      }, 0);
      const gapWidth =
        parsePx(groupStyle.columnGap) * Math.max(0, visibleChildren.length - 1);
      const textInset =
        textEl === groupEl
          ? 0
          : horizontalBoxInset(textStyle) +
            parsePx(textStyle.marginLeft) +
            parsePx(textStyle.marginRight);

      const availableBudget =
        rowContentWidth - groupInset - siblingsWidth - gapWidth - textInset;

      singleWordLabels.push({
        label,
        text,
        lineCount: lineTops.length,
        naturalWidth: Number(naturalWidth.toFixed(1)),
        availableBudget: Number(availableBudget.toFixed(1)),
      });
    };

    try {
      const trigger = panelEl.querySelector(
        '[data-testid="mobile-language-trigger"]',
      );
      if (trigger) {
        for (const [index, groupRow] of Array.from(
          trigger.children,
        ).entries()) {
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
    } finally {
      probe.remove();
    }
  });
}

export async function measurePanelContainment(
  panel: Locator,
  contactSalesLabel: string,
  options?: { waitForFrames?: boolean },
): Promise<PanelContainmentReport> {
  await settlePanelLayout(panel, options);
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

export function assertPanelContainment(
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
      labelMetric.availableBudget > 1 &&
      labelMetric.naturalWidth <= labelMetric.availableBudget - 1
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

export async function assertLanguageSwitcherState(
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

export async function traverseDrawerFocusByTab(
  page: Page,
  drawer: Locator,
  ctaLink: Locator,
  contactPath: string,
) {
  await settlePanelLayout(drawer);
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
