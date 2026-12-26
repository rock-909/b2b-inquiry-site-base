import { expect, test } from "@playwright/test";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { SINGLE_SITE_NAVIGATION } from "@/config/single-site-navigation";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
  SECOND_LOCALE,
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

test.describe("Responsive header logo and wrapping button layout", () => {
  const activeLocales = SECOND_LOCALE
    ? [DEFAULT_LOCALE, SECOND_LOCALE]
    : [DEFAULT_LOCALE];

  test("keeps the header responsive, unclipped, and free of overflow across narrow, tablet, and desktop widths", async ({
    page,
  }) => {
    const viewports = [
      { width: 320, height: 568, expectsDesktop: false },
      { width: 375, height: 667, expectsDesktop: false },
      { width: 840, height: 768, expectsDesktop: false },
      { width: 1024, height: 768, expectsDesktop: true },
      { width: 1280, height: 800, expectsDesktop: true },
    ] as const;

    const hasDesktopNav = SINGLE_SITE_NAVIGATION.length > 0;

    for (const locale of activeLocales) {
      const homePath = localizePath(locale, "/");
      await page.setViewportSize({ width: 1280, height: 800 });
      const response = await page.goto(homePath, { waitUntil: "networkidle" });
      expect(response?.status(), `${homePath} should return HTTP 200`).toBe(
        200,
      );

      for (const viewport of viewports) {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });

        const metrics = await page.evaluate(() => {
          const logoImg = document.querySelector<HTMLImageElement>(
            "header .header-nav-left img",
          );
          const leftSlot = document.querySelector("header .header-nav-left");
          const desktopCta = document.querySelector<HTMLElement>(
            '[data-testid="header-cta"]',
          );
          const mobileCta = document.querySelector<HTMLElement>(
            '[data-testid="header-mobile-cta"]',
          );
          const desktopList = document.querySelector<HTMLElement>(
            '[data-testid="header-desktop-nav"] ul',
          );
          const mobileTrigger = document.querySelector<HTMLElement>(
            '[data-testid="header-mobile-menu-button"]',
          );

          const isVisibleRect = (el: HTMLElement | null) => {
            if (!el) return null;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 ? rect : null;
          };

          const logoRect = isVisibleRect(logoImg);
          const leftRect = isVisibleRect(leftSlot as HTMLElement | null);
          const desktopCtaRect = isVisibleRect(desktopCta);
          const mobileCtaRect = isVisibleRect(mobileCta);
          const activeCta = desktopCtaRect
            ? desktopCta
            : mobileCtaRect
              ? mobileCta
              : null;
          const activeCtaRect = desktopCtaRect ?? mobileCtaRect;

          return {
            overflow:
              document.documentElement.scrollWidth > window.innerWidth + 1,
            logo: logoImg
              ? {
                  complete: logoImg.complete,
                  naturalWidth: logoImg.naturalWidth,
                  naturalHeight: logoImg.naturalHeight,
                  width: logoRect?.width ?? 0,
                  height: logoRect?.height ?? 0,
                  left: logoRect?.left ?? 0,
                  right: logoRect?.right ?? 0,
                }
              : null,
            leftSlotLeft: leftRect?.left ?? 0,
            leftSlotRight: leftRect?.right ?? 0,
            activeCtaLeft: activeCtaRect?.left ?? 0,
            activeCtaVisible: Boolean(activeCtaRect),
            activeCtaComplete: activeCta
              ? activeCta.scrollWidth <= activeCta.clientWidth + 1
              : false,
            desktopNavVisible: Boolean(isVisibleRect(desktopList)),
            mobileMenuVisible: Boolean(isVisibleRect(mobileTrigger)),
          };
        });

        expect(
          metrics.overflow,
          `overflow on ${homePath} at ${viewport.width}px`,
        ).toBe(false);
        expect(metrics.activeCtaVisible).toBe(true);
        expect(metrics.activeCtaComplete).toBe(true);

        // 仅当站点自身配置了已就绪标志时校验等比缩放与无裁切，不向派生站强加固定宽高比或最小宽度。
        if (metrics.logo) {
          expect(metrics.logo.complete).toBe(true);
          expect(metrics.logo.naturalWidth).toBeGreaterThan(0);
          expect(metrics.logo.naturalHeight).toBeGreaterThan(0);
          expect(metrics.logo.width).toBeGreaterThan(0);
          expect(metrics.logo.height).toBeGreaterThan(0);

          const renderedRatio = metrics.logo.width / metrics.logo.height;
          const naturalRatio =
            metrics.logo.naturalWidth / metrics.logo.naturalHeight;
          expect(
            Math.abs(renderedRatio - naturalRatio) / naturalRatio,
            `logo aspect ratio drift on ${homePath} at ${viewport.width}px`,
          ).toBeLessThanOrEqual(0.02);

          expect(metrics.logo.left).toBeGreaterThanOrEqual(
            metrics.leftSlotLeft - 0.5,
          );
          expect(metrics.logo.right).toBeLessThanOrEqual(
            metrics.leftSlotRight + 0.5,
          );
          expect(metrics.logo.right).toBeLessThanOrEqual(
            metrics.activeCtaLeft + 0.5,
          );
        }

        expect(metrics.desktopNavVisible).toBe(
          hasDesktopNav && viewport.expectsDesktop,
        );
        expect(metrics.mobileMenuVisible).toBe(!viewport.expectsDesktop);

        if (!viewport.expectsDesktop) {
          const trigger = getHeaderMobileMenuButton(page);
          await trigger.click();
          const dialog = page.getByRole("dialog");
          await expect(dialog).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(dialog).not.toBeVisible();
        }
      }
    }
  });

  test("wraps a long contact form submit label inside its form container without horizontal overflow", async ({
    page,
  }) => {
    const contactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
    const syntheticLongLabel =
      "Request a tailored technical quotation and specification sheet";

    for (const viewport of [
      { width: 320, height: 568, expectsWrap: true },
      { width: 375, height: 667, expectsWrap: true },
      { width: 1024, height: 768, expectsWrap: false },
    ] as const) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      const response = await page.goto(contactPath, {
        waitUntil: "networkidle",
      });
      expect(response?.status(), `${contactPath} should return HTTP 200`).toBe(
        200,
      );

      const submitButton = page.locator(
        'main#main-content form button[type="submit"]',
      );
      await expect(submitButton).toBeVisible();

      const metrics = await page.evaluate((longLabel) => {
        const submit = document.querySelector<HTMLButtonElement>(
          'main#main-content form button[type="submit"]',
        );
        const form = submit?.closest("form");
        if (!submit || !form) return null;

        const measure = () => {
          const submitRect = submit.getBoundingClientRect();
          const formRect = form.getBoundingClientRect();
          return {
            overflow:
              document.documentElement.scrollWidth > window.innerWidth + 1,
            buttonWidth: submitRect.width,
            buttonHeight: submitRect.height,
            formWidth: formRect.width,
            textComplete: submit.scrollWidth <= submit.clientWidth + 1,
          };
        };

        const defaultMetrics = measure();
        submit.textContent = longLabel;
        const wrappedMetrics = measure();

        return { defaultMetrics, wrappedMetrics };
      }, syntheticLongLabel);

      expect(metrics).not.toBeNull();
      expect(
        metrics!.defaultMetrics.overflow,
        `default overflow on ${contactPath} at ${viewport.width}px`,
      ).toBe(false);
      expect(metrics!.defaultMetrics.buttonWidth).toBeLessThanOrEqual(
        metrics!.defaultMetrics.formWidth + 1,
      );
      expect(metrics!.defaultMetrics.textComplete).toBe(true);

      expect(
        metrics!.wrappedMetrics.overflow,
        `wrapped overflow on ${contactPath} at ${viewport.width}px`,
      ).toBe(false);
      expect(metrics!.wrappedMetrics.buttonWidth).toBeLessThanOrEqual(
        metrics!.wrappedMetrics.formWidth + 1,
      );
      if (viewport.expectsWrap) {
        expect(metrics!.wrappedMetrics.buttonHeight).toBeGreaterThan(40);
      }
      expect(metrics!.wrappedMetrics.textComplete).toBe(true);
    }
  });

  test("breaks a long unbreakable word inside a real submit button at 320px with enlarged root font size without overflow", async ({
    page,
  }) => {
    const contactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
    const unbreakableWord = "Cookieeinstellungenkonfiguration";

    await page.setViewportSize({ width: 320, height: 568 });
    const response = await page.goto(contactPath, {
      waitUntil: "networkidle",
    });
    expect(response?.status(), `${contactPath} should return HTTP 200`).toBe(
      200,
    );

    const submitButton = page.locator(
      'main#main-content form button[type="submit"]',
    );
    await expect(submitButton).toBeVisible();

    // 在 320px 窄屏与 24px 放大根字号下，验证真实按钮内的不可断长词能折行且不溢出按钮或文档宽度。
    const metrics = await page.evaluate((longWord) => {
      const submit = document.querySelector<HTMLButtonElement>(
        'main#main-content form button[type="submit"]',
      );
      const form = submit?.closest("form");
      if (!submit || !form) return null;

      const measure = () => {
        const submitRect = submit.getBoundingClientRect();
        const formRect = form.getBoundingClientRect();
        return {
          overflow:
            document.documentElement.scrollWidth > window.innerWidth + 1,
          buttonWidth: submitRect.width,
          buttonHeight: submitRect.height,
          buttonScrollWidth: submit.scrollWidth,
          buttonClientWidth: submit.clientWidth,
          formWidth: formRect.width,
        };
      };

      document.documentElement.style.fontSize = "24px";
      submit.textContent = "OK";
      const singleLineMetrics = measure();

      submit.textContent = longWord;
      const wrappedMetrics = measure();

      return { singleLineMetrics, wrappedMetrics };
    }, unbreakableWord);

    expect(metrics).not.toBeNull();
    expect(
      metrics!.wrappedMetrics.overflow,
      `unbreakable word overflow on ${contactPath} at 320px with 24px root font size`,
    ).toBe(false);
    expect(metrics!.wrappedMetrics.buttonWidth).toBeLessThanOrEqual(
      metrics!.wrappedMetrics.formWidth + 1,
    );
    expect(metrics!.wrappedMetrics.buttonScrollWidth).toBeLessThanOrEqual(
      metrics!.wrappedMetrics.buttonClientWidth + 1,
    );
    expect(metrics!.wrappedMetrics.buttonHeight).toBeGreaterThan(
      metrics!.singleLineMetrics.buttonHeight,
    );
  });
});
