import { expect, test, type Locator, type Page } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  expectDesktopLanguageMenuKeyboardReady,
  getHeaderMobileMenuButton,
} from "./helpers/navigation";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
  SECOND_LOCALE,
} from "./site-page-cases";
import { acceptCookieBannerIfVisible } from "./test-environment-setup";

// Windows 高对比度（forced-colors）下 box-shadow 会被系统去掉，Tailwind 的
// `outline-none` 又只输出 `outline-style: none`，键盘焦点和菜单高亮会完全不可见。
// 这里只证明买家按 Tab / 方向键时，真实页面上的焦点指示仍然是可见的 outline。
test.use({ colorScheme: "light" });

const visibleOutline = async (locator: Locator) =>
  locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      style: style.outlineStyle,
      width: Number.parseFloat(style.outlineWidth),
    };
  });

const readSystemHighlightPair = async (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.forcedColorAdjust = "none";
    probe.style.backgroundColor = "Highlight";
    probe.style.color = "HighlightText";
    probe.style.borderColor = "Highlight";
    probe.style.position = "fixed";
    probe.style.opacity = "0";
    probe.style.pointerEvents = "none";
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const pair = {
      background: style.backgroundColor,
      color: style.color,
      borderColor: style.borderTopColor,
    };
    probe.remove();
    return pair;
  });

const waitForTransitionsToSettle = async (locator: Locator) => {
  await locator.evaluate(async (element) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const animations = element.getAnimations();
    await Promise.all(
      animations.map((animation) => animation.finished.catch(() => undefined)),
    );
  });
};

const readVisualColors = async (locator: Locator) => {
  await waitForTransitionsToSettle(locator);
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      color: style.color,
      borderColor: style.borderTopColor,
      borderWidth: Number.parseFloat(style.borderTopWidth),
      forcedColorAdjust: style.forcedColorAdjust,
      matchesFocusVisible: element.matches(":focus-visible"),
      matchesHover: element.matches(":hover"),
    };
  });
};

const pressTabUntilFocused = async (
  page: Page,
  target: Locator,
  maxPresses = 60,
) => {
  for (let i = 0; i < maxPresses; i += 1) {
    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
};

const t = createTranslator({
  locale: DEFAULT_LOCALE,
  messages: getLocaleMessages(DEFAULT_LOCALE) as Messages,
  onError: (error) => {
    throw error;
  },
});
const fullNameLabel = t("inquiry.form.fullName");
const mobileNavigationLabel = t("accessibility.mobileNavigation");
const defaultContactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);

// 普通配色下输入框同样必须走全局 2px 焦点轮廓：曾因 outline-none 加失效的 ring 导致焦点完全不可见。
test("keyboard-focused inquiry input shows the global focus outline", async ({
  page,
}) => {
  const response = await page.goto(defaultContactPath, {
    waitUntil: "domcontentloaded",
  });
  expect(response?.status()).toBe(200);
  await acceptCookieBannerIfVisible(page);

  const fullName = page.getByLabel(fullNameLabel, {
    exact: true,
  });
  await expect(fullName).toBeEditable({ timeout: 15_000 });

  // 只用真实 Tab 键到达姓名字段；超过上限仍未到达即失败。
  const maxTabPresses = 30;
  for (let i = 0; i < maxTabPresses; i += 1) {
    if (
      await fullName.evaluate((element) => element === document.activeElement)
    ) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(fullName).toBeFocused();

  const outline = await visibleOutline(fullName);
  expect(outline.style).not.toBe("none");
  expect(outline.width).toBeGreaterThanOrEqual(2);
});

test.describe("forced-colors keyboard indicators", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const response = await page.goto(defaultContactPath, {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBe(200);
    await acceptCookieBannerIfVisible(page);
  });

  test("keyboard-focused inquiry input keeps a visible outline", async ({
    page,
  }) => {
    const fullName = page.getByLabel(fullNameLabel, {
      exact: true,
    });
    await expect(fullName).toBeEditable({ timeout: 15_000 });

    // 先按一次键盘进入键盘模态，focus() 才会命中 :focus-visible。
    await page.keyboard.press("Tab");
    await fullName.focus();
    await expect(fullName).toBeFocused();

    const outline = await visibleOutline(fullName);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThan(0);
  });

  test("language choice keeps a visible keyboard indicator", async ({
    page,
    browserName,
  }) => {
    test.skip(SECOND_LOCALE === undefined, "单语种站点不渲染语言切换");
    // 跳过后不会执行，回退值只为让类型收窄。
    const second = SECOND_LOCALE ?? DEFAULT_LOCALE;
    const mobileMenuButton = getHeaderMobileMenuButton(page);
    if (await mobileMenuButton.isVisible()) {
      // 手机使用抽屉内的原生 details 和链接，不存在桌面菜单的高亮状态。
      await mobileMenuButton.click();
      const drawer = page.getByRole("dialog", {
        name: mobileNavigationLabel,
      });
      await expect(drawer).toBeVisible();
      const languageTrigger = drawer.getByTestId("mobile-language-trigger");
      await languageTrigger.focus();
      await expect(languageTrigger).toBeFocused();
      await page.keyboard.press("Enter");

      const secondLocale = drawer.getByRole("link", {
        name: LOCALES_CONFIG.displayNames[second],
      });
      await expect(secondLocale).toBeVisible();
      // macOS Safari 默认用 Option-Tab 访问链接；普通 Tab 会跳过链接。
      const nextLinkKey =
        browserName === "webkit" && process.platform === "darwin"
          ? "Alt+Tab"
          : "Tab";
      await page.keyboard.press(nextLinkKey);
      await expect(secondLocale).toBeFocused();
      await expect(secondLocale).toHaveAttribute(
        "href",
        localizePath(second, PATHS_CONFIG.contact),
      );

      const outline = await visibleOutline(secondLocale);
      expect(outline.style).not.toBe("none");
      expect(outline.width).toBeGreaterThanOrEqual(2);
      return;
    }

    const toggle = page.getByTestId("language-toggle-button");
    const menu = page.getByTestId("language-dropdown-content");
    // 等待增强菜单入口后只激活一次，不再重按 Enter 掩盖水合问题。
    await expect(toggle).toHaveAttribute("aria-haspopup", "menu");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expectDesktopLanguageMenuKeyboardReady(page);
    await page.keyboard.press("ArrowDown");

    const highlighted = page
      .getByTestId("language-dropdown-content")
      .locator("[data-highlighted]");
    await expect(highlighted).toHaveCount(1);

    // 无轮廓时才依赖背景差异，避免透明/白底高亮与菜单底色相同而不可见。
    const outline = await visibleOutline(highlighted);
    const background = await highlighted.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    const menuBackground = await page
      .getByTestId("language-dropdown-content")
      .evaluate((element) => getComputedStyle(element).backgroundColor);

    const hasOutline = outline.style !== "none" && outline.width > 0;
    expect(hasOutline || background !== menuBackground).toBe(true);
  });

  test("theme switcher distinguishes the active option with a real border and keeps focus outline", async ({
    page,
  }) => {
    const group = page.getByTestId("footer-theme-toggle");
    const systemButton = group.getByRole("button", {
      name: t("theme.switchToSystem"),
      exact: true,
    });
    const lightButton = group.getByRole("button", {
      name: t("theme.switchToLight"),
      exact: true,
    });
    const darkButton = group.getByRole("button", {
      name: t("theme.switchToDark"),
      exact: true,
    });

    await expect(darkButton).toBeEnabled();

    const readButtonBox = (locator: Locator) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          pressed: element.getAttribute("aria-pressed"),
          borderStyle: style.borderTopStyle,
          borderWidth: Number.parseFloat(style.borderTopWidth),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      });

    // 切换到 dark 后，选中项在 forced-colors 下必须有真实边框，未选中项无边框，且尺寸保持 24×24。
    await darkButton.focus();
    await page.keyboard.press("Enter");
    await expect(darkButton).toHaveAttribute("aria-pressed", "true");
    await expect(lightButton).toHaveAttribute("aria-pressed", "false");
    await expect(systemButton).toHaveAttribute("aria-pressed", "false");

    const darkBox = await readButtonBox(darkButton);
    const lightBox = await readButtonBox(lightButton);
    const systemBox = await readButtonBox(systemButton);

    expect(darkBox.borderStyle).not.toBe("none");
    expect(darkBox.borderWidth).toBeGreaterThanOrEqual(2);
    expect(lightBox.borderWidth).toBe(0);
    expect(systemBox.borderWidth).toBe(0);
    expect(darkBox.width).toBe(24);
    expect(darkBox.height).toBe(24);

    // 选中项聚焦时仍保留可见键盘焦点轮廓，且真实 hover / Tab focus-visible 过渡结束后仍保持系统 Highlight/HighlightText 配对。
    const systemHighlight = await readSystemHighlightPair(page);
    expect(systemHighlight.background).not.toBe(systemHighlight.color);

    await darkButton.hover();
    const hoveredColors = await readVisualColors(darkButton);
    expect(hoveredColors.matchesHover).toBe(true);
    expect(hoveredColors.background).toBe(systemHighlight.background);
    expect(hoveredColors.color).toBe(systemHighlight.color);
    expect(hoveredColors.borderColor).toBe(systemHighlight.borderColor);

    // 移开指针后用真实键盘 Tab/Shift+Tab 回到选中按钮，验证 :focus-visible 不会把文字覆盖回 text-foreground。
    await page.mouse.move(0, 0);
    await lightButton.focus();
    await page.keyboard.press("Tab");
    await expect(darkButton).toBeFocused();
    const focusedColors = await readVisualColors(darkButton);
    expect(focusedColors.matchesFocusVisible).toBe(true);
    expect(focusedColors.background).toBe(systemHighlight.background);
    expect(focusedColors.color).toBe(systemHighlight.color);
    expect(focusedColors.borderColor).toBe(systemHighlight.borderColor);

    const outline = await visibleOutline(darkButton);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
  });
});

test.describe("forced-colors cookie banner expanded state", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const response = await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
  });

  test("expanding customize shows non-color boundary and expanded toggle cue on desktop", async ({
    page,
  }) => {
    const banner = page.getByRole("region", {
      name: t("cookie.title"),
      exact: true,
    });
    await expect(banner).toBeVisible();

    const customizeButton = banner.getByRole("button", {
      name: t("cookie.customize"),
      exact: true,
    });
    const rejectButton = banner.getByRole("button", {
      name: t("cookie.rejectAll"),
      exact: true,
    });

    const readBorders = (locator: Locator) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          topStyle: style.borderTopStyle,
          topWidth: Number.parseFloat(style.borderTopWidth),
          bottomStyle: style.borderBottomStyle,
          bottomWidth: Number.parseFloat(style.borderBottomWidth),
          background: style.backgroundColor,
          color: style.color,
        };
      });

    const collapsedBorders = await readBorders(customizeButton);
    expect(collapsedBorders.topWidth).toBe(1);

    await customizeButton.focus();
    await page.keyboard.press("Enter");
    await expect(customizeButton).toHaveAttribute("aria-expanded", "true");

    const panel = banner.locator("#cookie-category-choices");
    await expect(panel).toBeVisible();

    // 展开态切换按钮必须有更粗的真实边框（2px）以区别于折叠态及同级按钮，并关闭 backplate 避免高亮文字被白底盖住。
    const expandedBorders = await readBorders(customizeButton);
    const siblingBorders = await readBorders(rejectButton);
    const forcedColorAdjust = await customizeButton.evaluate(
      (element) => getComputedStyle(element).forcedColorAdjust,
    );
    expect(expandedBorders.topStyle).not.toBe("none");
    expect(expandedBorders.topWidth).toBeGreaterThanOrEqual(2);
    expect(expandedBorders.topWidth).toBeGreaterThan(siblingBorders.topWidth);
    expect(forcedColorAdjust).toBe("none");

    // 展开后的分类面板上下边界均有真实边框，与说明文案及底部按钮区分隔。
    const panelBorders = await readBorders(panel);
    expect(panelBorders.topStyle).not.toBe("none");
    expect(panelBorders.topWidth).toBeGreaterThanOrEqual(1);
    expect(panelBorders.bottomStyle).not.toBe("none");
    expect(panelBorders.bottomWidth).toBeGreaterThanOrEqual(1);

    // 展开按钮聚焦与真实悬浮后，过渡结束仍保持系统 Highlight/HighlightText 成对配色与可见键盘焦点轮廓。
    const systemHighlight = await readSystemHighlightPair(page);
    expect(systemHighlight.background).not.toBe(systemHighlight.color);

    await rejectButton.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(customizeButton).toBeFocused();
    const focusedColors = await readVisualColors(customizeButton);
    expect(focusedColors.matchesFocusVisible).toBe(true);
    expect(focusedColors.background).toBe(systemHighlight.background);
    expect(focusedColors.color).toBe(systemHighlight.color);
    expect(focusedColors.borderColor).toBe(systemHighlight.borderColor);

    const outline = await visibleOutline(customizeButton);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);

    await customizeButton.hover();
    const hoveredColors = await readVisualColors(customizeButton);
    expect(hoveredColors.matchesHover).toBe(true);
    expect(hoveredColors.background).toBe(systemHighlight.background);
    expect(hoveredColors.color).toBe(systemHighlight.color);
    expect(hoveredColors.borderColor).toBe(systemHighlight.borderColor);
  });

  test("expanding customize shows non-color cue on mobile viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const banner = page.getByRole("region", {
      name: t("cookie.title"),
      exact: true,
    });
    await expect(banner).toBeVisible();

    const customizeButton = banner.getByRole("button", {
      name: t("cookie.customize"),
      exact: true,
    });
    await pressTabUntilFocused(page, customizeButton);
    await page.keyboard.press("Enter");
    await expect(customizeButton).toHaveAttribute("aria-expanded", "true");

    const panel = banner.locator("#cookie-category-choices");
    await expect(panel).toBeVisible();

    const systemHighlight = await readSystemHighlightPair(page);
    expect(systemHighlight.background).not.toBe(systemHighlight.color);

    const focusedColors = await readVisualColors(customizeButton);
    expect(focusedColors.matchesFocusVisible).toBe(true);
    expect(focusedColors.borderWidth).toBeGreaterThanOrEqual(2);
    expect(focusedColors.background).toBe(systemHighlight.background);
    expect(focusedColors.color).toBe(systemHighlight.color);
    expect(focusedColors.borderColor).toBe(systemHighlight.borderColor);

    const outline = await visibleOutline(customizeButton);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);

    // 窄屏下展开态悬浮时，max-sm:hover:bg-transparent 不得把背景洗成透明（露出画布）而保留白色 HighlightText。
    await customizeButton.hover();
    const hoveredColors = await readVisualColors(customizeButton);
    expect(hoveredColors.matchesHover).toBe(true);
    expect(hoveredColors.background).toBe(systemHighlight.background);
    expect(hoveredColors.color).toBe(systemHighlight.color);
    expect(hoveredColors.borderColor).toBe(systemHighlight.borderColor);

    const panelBottomWidth = await panel.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).borderBottomWidth),
    );
    expect(panelBottomWidth).toBeGreaterThanOrEqual(1);
  });
});

test("normal mode keeps theme switcher and expanded cookie banner free of forced-colors border overrides", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);

  const group = page.getByTestId("footer-theme-toggle");
  const darkButton = group.getByRole("button", {
    name: t("theme.switchToDark"),
    exact: true,
  });
  await expect(darkButton).toBeEnabled();
  await darkButton.click();
  await expect(darkButton).toHaveAttribute("aria-pressed", "true");

  // 普通模式下选中态沿用 ring/shadow，不附加 forced-colors 的 2px 实边框。
  const themeButtonBorderWidth = await darkButton.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).borderTopWidth),
  );
  expect(themeButtonBorderWidth).toBe(0);

  const banner = page.getByRole("region", {
    name: t("cookie.title"),
    exact: true,
  });
  await expect(banner).toBeVisible();
  const customizeButton = banner.getByRole("button", {
    name: t("cookie.customize"),
    exact: true,
  });
  await customizeButton.click();
  await expect(customizeButton).toHaveAttribute("aria-expanded", "true");

  const panel = banner.locator("#cookie-category-choices");
  await expect(panel).toBeVisible();

  // 普通模式下不叠加 forced-colors 专用粗边框与面板底边框，悬停时也维持普通配色行为。
  await customizeButton.hover();
  const customizeHoverState = await readVisualColors(customizeButton);
  const panelBottomWidth = await panel.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).borderBottomWidth),
  );
  expect(customizeHoverState.matchesHover).toBe(true);
  expect(customizeHoverState.borderWidth).toBe(1);
  expect(customizeHoverState.forcedColorAdjust).toBe("auto");
  expect(panelBottomWidth).toBe(0);
});
