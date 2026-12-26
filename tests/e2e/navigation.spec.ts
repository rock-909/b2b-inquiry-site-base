import { expect, test } from "@playwright/test";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

// 从当前默认语言的真实词典与站点路由配置推导预期文案和路径，避免绑定英文默认模板。
const defaultMessages = getLocaleMessages(DEFAULT_LOCALE);
const homePath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.home);
const contactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
const homeLabel = defaultMessages.navigation.home;
const contactSalesLabel = defaultMessages.navigation.contactSales;
const mobileNavigationLabel = defaultMessages.accessibility.mobileNavigation;

test("shows real pending feedback while a navigation response is delayed", async ({
  page,
}) => {
  let release: () => void = () => undefined;
  const responseGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(homePath);
  await page.route(`**${contactPath}?**`, async (route) => {
    await responseGate;
    await route.continue();
  });
  // 联系页只由头部 CTA 承担；CTA 与导航项共用同一个 pending 反馈。
  const contact = page
    .getByRole("banner")
    .getByRole("link", { name: contactSalesLabel, exact: true });
  try {
    await contact.click();
    await expect(contact.getByTestId("navigation-pending")).toBeVisible();
  } finally {
    release();
  }
  await expect(page).toHaveURL(contactPath);
  await expect(page.getByTestId("navigation-pending")).toHaveCount(0);
});

test("marks the current page in the desktop nav with aria-current", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(homePath);
  await expect(
    page.getByTestId("header-desktop-nav").locator('[aria-current="page"]'),
  ).toHaveText(homeLabel);
});

test.describe("Preserved navigation state", () => {
  test.describe("mobile menu", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test.beforeEach(async ({ page }) => {
      await page.goto(homePath, { waitUntil: "networkidle" });
    });

    test("returns focus to the trigger after Escape", async ({ page }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", {
        name: mobileNavigationLabel,
        exact: true,
      });
      await expect(dialog).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
    });

    test("traps focus and locks keyboard page scrolling while open", async ({
      page,
    }) => {
      await page.goto(contactPath, { waitUntil: "networkidle" });
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", {
        name: mobileNavigationLabel,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await expect
        .poll(() =>
          dialog.evaluate((element) =>
            element.contains(document.activeElement),
          ),
        )
        .toBe(true);

      for (let index = 0; index < 8; index += 1) {
        await page.keyboard.press("Tab");
        await expect
          .poll(() =>
            dialog.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          )
          .toBe(true);
      }

      await page.keyboard.press("PageDown");
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await page.keyboard.press("PageDown");
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
    });

    test("dismisses from the backdrop without moving the page", async ({
      page,
      hasTouch,
    }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", {
        name: mobileNavigationLabel,
        exact: true,
      });
      await expect(dialog).toBeVisible();

      // 使用项目的真实输入能力，不给桌面 Firefox 强行开启触屏。
      if (hasTouch) await page.touchscreen.tap(20, 420);
      else await page.mouse.click(20, 420);
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });

    test("stays closed across route back and forward", async ({ page }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", {
        name: mobileNavigationLabel,
        exact: true,
      });
      await dialog
        .getByRole("link", { exact: true, name: contactSalesLabel })
        .first()
        .click();
      await page.waitForURL((url) => url.pathname === contactPath, {
        waitUntil: "domcontentloaded",
      });
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(homePath);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goForward({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(contactPath);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      // 抽屉打开时直接用浏览器历史离开，不经抽屉链接；回到原页面后必须仍关闭。
      await getHeaderMobileMenuButton(page).click();
      await expect(dialog).toBeVisible();

      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(homePath);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goForward({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(contactPath);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(dialog).not.toBeVisible();
    });
  });
});
