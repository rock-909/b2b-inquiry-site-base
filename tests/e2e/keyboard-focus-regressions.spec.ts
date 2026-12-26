import { expect, test, type Locator, type Page } from "@playwright/test";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import type { ConfiguredLocale } from "@/config/paths/locales-config";
import {
  DEFAULT_LOCALE,
  SECOND_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const ACTIVE_LOCALES: readonly ConfiguredLocale[] = SECOND_LOCALE
  ? [DEFAULT_LOCALE, SECOND_LOCALE]
  : [DEFAULT_LOCALE];

const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
] as const;

const SKIP_LINK_PATHS = [
  "/",
  PATHS_CONFIG.contact,
  PATHS_CONFIG.privacy,
] as const;

const MAX_BANNER_TAB_STEPS = 12;
const MAX_CONTACT_TAB_STEPS = 80;
const SCROLL_SETTLE_TOLERANCE_PX = 4;

async function tabUntilFocused(
  page: Page,
  target: Locator,
  maxSteps: number,
): Promise<boolean> {
  for (let step = 0; step < maxSteps; step += 1) {
    await page.keyboard.press("Tab");
    if (await isActiveElementEqual(target)) {
      return true;
    }
  }
  return false;
}

async function waitForClientReady(
  page: Page,
  locale: ConfiguredLocale,
): Promise<void> {
  const { theme } = getLocaleMessages(locale);
  await expect(
    page.getByRole("button", { name: theme.switchToSystem }),
  ).toBeEnabled();
}

async function isActiveElementEqual(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => element === document.activeElement);
}

test.describe("cookie banner keyboard focus regressions", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const viewport of VIEWPORTS) {
      test(`traverses expanded choices with forward Tab without focus trap, restores reopen focus, and continues to main#main-content (${locale}, ${viewport.name})`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(localizePath(locale, "/"));
        await waitForClientReady(page, locale);

        const { cookie } = getLocaleMessages(locale);
        const banner = page.getByRole("region", { name: cookie.title });
        await expect(banner).toBeVisible();

        // 绝不自动同意：用户未操作前不应写入本地同意记录。
        expect(
          await page.evaluate(() =>
            window.localStorage.getItem("cookie-consent"),
          ),
        ).toBeNull();

        // 1. 展开「自定义」后前向 Tab 依次经过拒绝、允许、分析复选框、广告复选框、保存按钮并顺畅离开横幅。
        const customizeButton = banner.getByRole("button", {
          name: cookie.customize,
        });
        const rejectButton = banner.getByRole("button", {
          name: cookie.rejectAll,
        });
        const acceptButton = banner.getByRole("button", {
          name: cookie.acceptAll,
        });
        const analyticsCheckbox = banner.getByRole("checkbox", {
          name: cookie.analytics,
        });
        const advertisingCheckbox = banner.getByRole("checkbox", {
          name: cookie.advertising,
        });
        const saveButton = banner.getByRole("button", {
          name: cookie.saveChoices,
        });

        await customizeButton.focus();
        await page.keyboard.press("Enter");
        await expect(customizeButton).toHaveAttribute("aria-expanded", "true");
        await expect(analyticsCheckbox).toBeVisible();

        const expectedOrder = [
          rejectButton,
          acceptButton,
          analyticsCheckbox,
          advertisingCheckbox,
          saveButton,
        ];
        for (const target of expectedOrder) {
          await page.keyboard.press("Tab");
          await expect(target).toBeFocused();
        }

        // 继续按 Tab 应离开同意横幅，不得形成焦点陷阱。
        let exitedBanner = false;
        for (let step = 0; step < MAX_BANNER_TAB_STEPS; step += 1) {
          await page.keyboard.press("Tab");
          const insideBanner = await page.evaluate(
            () =>
              document.activeElement?.closest("[data-cookie-banner]") !== null,
          );
          if (!insideBanner) {
            exitedBanner = true;
            break;
          }
        }
        expect(exitedBanner).toBe(true);

        // 2. 首访键盘保存关闭后，焦点落到 main#main-content，不跌落至 document.body。
        await saveButton.focus();
        await page.keyboard.press("Enter");
        await expect(banner).toBeHidden();
        await expect(page.locator("main#main-content")).toBeFocused();

        // 3. 从页脚实际触发按钮键盘重开并拒绝关闭后，焦点精确归还给该触发按钮。
        const settingsButton = page.getByRole("button", {
          name: cookie.settings,
        });
        await settingsButton.focus();
        await page.keyboard.press("Enter");
        await expect(banner).toBeVisible();
        await expect(customizeButton).toBeFocused();

        await page.keyboard.press("Tab");
        await expect(rejectButton).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(banner).toBeHidden();
        await expect(settingsButton).toBeFocused();
      });

      test(`does not steal focus when the cookie banner is dismissed while focus is outside (${locale}, ${viewport.name})`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(localizePath(locale, PATHS_CONFIG.contact));
        await waitForClientReady(page, locale);

        const { cookie } = getLocaleMessages(locale);
        const banner = page.getByRole("region", { name: cookie.title });
        await expect(banner).toBeVisible();

        const fullNameInput = page.locator('input[name="fullName"]');
        await expect(fullNameInput).toBeEditable({ timeout: 15_000 });
        await fullNameInput.focus();
        await expect(fullNameInput).toBeFocused();

        // 模拟焦点仍在正文表单时卡片收到关闭点击事件：不得抢占用户焦点。
        await banner
          .getByRole("button", { name: cookie.rejectAll })
          .evaluate((button) => {
            button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          });
        await expect(banner).toBeHidden();
        await expect(fullNameInput).toBeFocused();
      });

      test(`preserves viewport scroll position without upward overshoot on first keyboard Save (${locale}, ${viewport.name})`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(localizePath(locale, PATHS_CONFIG.contact));
        await waitForClientReady(page, locale);

        const { cookie } = getLocaleMessages(locale);
        const banner = page.getByRole("region", { name: cookie.title });
        await expect(banner).toBeVisible();
        await expect(page.locator('input[name="fullName"]')).toBeEditable({
          timeout: 15_000,
        });

        // 从页面顶部自然按 Tab 进入底部同意横幅并展开「自定义」，再前向 Tab 到「保存选择」。
        const customizeButton = banner.getByRole("button", {
          name: cookie.customize,
        });
        const saveButton = banner.getByRole("button", {
          name: cookie.saveChoices,
        });
        expect(
          await tabUntilFocused(page, customizeButton, MAX_CONTACT_TAB_STEPS),
        ).toBe(true);
        await page.keyboard.press("Enter");
        await expect(customizeButton).toHaveAttribute("aria-expanded", "true");
        expect(
          await tabUntilFocused(page, saveButton, MAX_BANNER_TAB_STEPS),
        ).toBe(true);

        const previousY = await page.evaluate(() => window.scrollY);
        expect(previousY).toBeGreaterThan(0);

        // 首次保存关闭后焦点落到 main#main-content，且滚动位置停在自然夹紧位置附近，不向上回拉。
        await page.keyboard.press("Enter");
        await expect(banner).toBeHidden();
        await expect(page.locator("main#main-content")).toBeFocused();

        const settled = await page.evaluate(() => ({
          scrollY: window.scrollY,
          maxY: Math.max(
            0,
            document.documentElement.scrollHeight - window.innerHeight,
          ),
        }));
        const expectedY = Math.min(previousY, settled.maxY);
        expect(Math.abs(settled.scrollY - expectedY)).toBeLessThanOrEqual(
          SCROLL_SETTLE_TOLERANCE_PX,
        );
      });
    }
  }
});

test.describe("skip link keyboard focus continuation", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const path of SKIP_LINK_PATHS) {
      test(`moves focus to main#main-content when activating skip link on ${localizePath(locale, path)}`, async ({
        page,
      }) => {
        const route = localizePath(locale, path);
        await page.goto(route);
        await waitForClientReady(page, locale);

        const skipLink = page.locator("a.skip-link");
        await page.keyboard.press("Tab");
        await expect(skipLink).toBeFocused();
        await page.keyboard.press("Enter");

        await expect(page.locator("main#main-content")).toBeFocused();
      });
    }
  }
});

test.describe("language suggestion bar keyboard dismissal", () => {
  // 单语种站点没有可建议的其他语言，跳过注册避免两个方向退化为重复标题。
  if (SECOND_LOCALE === undefined) {
    return;
  }

  const secondLocale = SECOND_LOCALE;
  const suggestionCases: readonly {
    browserLocale: ConfiguredLocale;
    pageLocale: ConfiguredLocale;
    suggestedLocale: ConfiguredLocale;
  }[] = [
    {
      browserLocale: secondLocale,
      pageLocale: DEFAULT_LOCALE,
      suggestedLocale: secondLocale,
    },
    {
      browserLocale: DEFAULT_LOCALE,
      pageLocale: secondLocale,
      suggestedLocale: DEFAULT_LOCALE,
    },
  ];

  for (const scenario of suggestionCases) {
    test.describe(`browser=${scenario.browserLocale} on page=${scenario.pageLocale}`, () => {
      test.use({ locale: scenario.browserLocale });

      for (const viewport of VIEWPORTS) {
        test(`moves focus to the first visible header control on keyboard dismiss and never steals outside focus (${viewport.name})`, async ({
          page,
        }) => {
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(
            localizePath(scenario.pageLocale, PATHS_CONFIG.contact),
          );
          await waitForClientReady(page, scenario.pageLocale);

          const copy = getLocaleMessages(
            scenario.suggestedLocale,
          ).languageSuggestion;
          const bar = page.getByRole("region", { name: copy.label });
          await expect(bar).toBeVisible();

          const dismissButton = bar.getByRole("button", { name: copy.dismiss });
          await dismissButton.focus();
          await page.keyboard.press("Enter");
          await expect(bar).toHaveCount(0);

          // 关闭后焦点必须进入页头内的可见控件，不能跌落至 document.body。
          const activeAfterDismiss = await page.evaluate(() => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement)) {
              return { isBody: true, inHeader: false, visible: false };
            }
            const rect = active.getBoundingClientRect();
            return {
              isBody: active === document.body,
              inHeader: active.closest("body > header") !== null,
              visible: rect.width > 0 && rect.height > 0,
            };
          });
          expect(activeAfterDismiss).toEqual({
            isBody: false,
            inHeader: true,
            visible: true,
          });

          // 清除已记住偏好后重开页面，验证焦点在建议条外时关闭不会抢占焦点。
          await page.evaluate(() => window.localStorage.clear());
          await page.reload();
          await waitForClientReady(page, scenario.pageLocale);
          await expect(bar).toBeVisible();

          const fullNameInput = page.locator('input[name="fullName"]');
          await expect(fullNameInput).toBeEditable({ timeout: 15_000 });
          await fullNameInput.focus();
          expect(await isActiveElementEqual(fullNameInput)).toBe(true);

          await bar
            .getByRole("button", { name: copy.dismiss })
            .evaluate((button) => {
              button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            });
          await expect(bar).toHaveCount(0);
          await expect(fullNameInput).toBeFocused();
        });
      }
    });
  }
});
