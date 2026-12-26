import { expect, test, type Page } from "@playwright/test";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { getLocaleMessages, localizePath } from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const VIEWPORTS = [
  { name: "narrow-320", width: 320, height: 640 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "desktop-1280", width: 1280, height: 800 },
  { name: "desktop-1440", width: 1440, height: 900 },
] as const;

const ROOT_FONT_SIZES = ["16px", "20px", "24px"] as const;

// 从真实页面注册表推导法务页面路径，避免派生站调整路由时写死路径。
const PRIVACY_PATH =
  PUBLIC_STATIC_PAGE_DEFINITIONS.find((page) => page.pageType === "privacy")
    ?.path ?? "/privacy";
const TERMS_PATH = PUBLIC_STATIC_PAGE_DEFINITIONS.find(
  (page) => page.pageType === "terms",
)?.path;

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

async function setRootFontSize(page: Page, fontSize: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, fontSize);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function measureFooterGeometry(page: Page) {
  return page.evaluate(() => {
    const docEl = document.documentElement;
    const footer = document.querySelector("footer");
    if (!footer) {
      throw new Error("Footer element not found");
    }
    const items = Array.from(footer.querySelectorAll("a, button"))
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          label:
            el.textContent?.trim() ||
            el.getAttribute("aria-label") ||
            el.tagName,
          left: Number(rect.left.toFixed(1)),
          right: Number(rect.right.toFixed(1)),
          width: Number(rect.width.toFixed(1)),
          scrollWidth: Math.ceil(el.scrollWidth),
          clientWidth: Math.ceil(el.clientWidth),
        };
      });

    return {
      innerWidth: window.innerWidth,
      pageScrollWidth: docEl.scrollWidth,
      footerScrollWidth: footer.scrollWidth,
      footerClientWidth: footer.clientWidth,
      items,
    };
  });
}

test.describe("Footer responsive overflow regression", () => {
  for (const locale of LOCALES_CONFIG.locales) {
    const privacyUrl = localizePath(locale, PRIVACY_PATH);

    for (const viewport of VIEWPORTS) {
      test(`${locale} ${privacyUrl} at ${viewport.name} stays within viewport across 16px/20px/24px root font sizes`, async ({
        page,
      }) => {
        const pageErrors = collectBrowserErrors(page);
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(privacyUrl, { waitUntil: "load" });
        await dismissCookieBannerIfVisible(page, locale);
        await page.locator("footer").scrollIntoViewIfNeeded();

        for (const fontSize of ROOT_FONT_SIZES) {
          await setRootFontSize(page, fontSize);
          const metrics = await measureFooterGeometry(page);

          expect(
            metrics.footerScrollWidth,
            `footer.scrollWidth at ${viewport.name} (${fontSize})`,
          ).toBeLessThanOrEqual(metrics.innerWidth + 1);
          expect(
            metrics.pageScrollWidth,
            `page.scrollWidth at ${viewport.name} (${fontSize})`,
          ).toBeLessThanOrEqual(metrics.innerWidth + 1);
          expect(metrics.items.length).toBeGreaterThan(0);

          for (const item of metrics.items) {
            expect(
              item.left,
              `${item.label} left edge at ${viewport.name} (${fontSize})`,
            ).toBeGreaterThanOrEqual(-0.5);
            expect(
              item.right,
              `${item.label} right edge at ${viewport.name} (${fontSize})`,
            ).toBeLessThanOrEqual(metrics.innerWidth + 0.5);
            expect(
              item.scrollWidth,
              `${item.label} internal clipping at ${viewport.name} (${fontSize})`,
            ).toBeLessThanOrEqual(item.clientWidth + 1);
          }
        }

        expect(pageErrors).toStrictEqual([]);
      });
    }
  }

  test("wraps synthetic unbreakable long words in footer without overflow at 320x640 (24px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const privacyUrl = localizePath(locale, PRIVACY_PATH);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(privacyUrl, { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "24px");

    // 注入超长不可断词，验证派生站替换长文案或长品牌名时不会撑破窄视口。
    await page.evaluate(() => {
      const footer = document.querySelector("footer");
      if (!footer) return;
      const longToken = "SupercalifragilisticexpialidociousConfigurationToken";
      const firstLink = footer.querySelector("nav a");
      const cookieButton = footer.querySelector("nav button");
      const brandText = footer.querySelector("p");
      if (firstLink) firstLink.textContent = longToken;
      if (cookieButton) cookieButton.textContent = longToken;
      if (brandText) brandText.textContent = longToken;
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    const metrics = await measureFooterGeometry(page);
    expect(metrics.footerScrollWidth).toBeLessThanOrEqual(
      metrics.innerWidth + 1,
    );
    expect(metrics.pageScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    for (const item of metrics.items) {
      expect(item.right).toBeLessThanOrEqual(metrics.innerWidth + 0.5);
    }
  });

  test("keeps footer links keyboard-focusable and functional at 320x640 (24px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const privacyUrl = localizePath(locale, PRIVACY_PATH);
    const homeUrl = localizePath(locale, "/");

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(privacyUrl, { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "24px");

    const footer = page.locator("footer");
    const nav = footer.getByRole("navigation", {
      name: messages.accessibility.footerNavigation,
    });

    // 验证键盘可达与焦点可见：依次聚焦页脚导航中的链接和 Cookie 设置按钮。
    const focusables = nav.locator("a, button");
    const count = await focusables.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const target = focusables.nth(index);
      await target.focus();
      await expect(target).toBeFocused();
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320.5);
    }

    // 验证 Cookie 设置按钮仍能重新打开同意横幅。
    const cookieButton = nav.getByRole("button", {
      name: messages.cookie.settings,
    });
    await cookieButton.click();
    await expect(
      page.getByRole("region", { name: messages.cookie.title }),
    ).toBeVisible();
    await dismissCookieBannerIfVisible(page, locale);

    // 验证隐私链接与条款链接（若配置启用）仍可正常跳转。
    if (TERMS_PATH) {
      const termsUrl = localizePath(locale, TERMS_PATH);
      await nav
        .getByRole("link", { name: messages.footer.sections.support.terms })
        .click();
      await expect(page).toHaveURL((url) => url.pathname === termsUrl);
    }

    await nav
      .getByRole("link", { name: messages.footer.sections.support.privacy })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === privacyUrl);

    // 验证页脚首页/品牌导航链接仍可正常返回首页。
    await nav
      .getByRole("link", { name: messages.footer.sections.navigation.home })
      .click();
    await expect(page).toHaveURL((url) => url.pathname === homeUrl);
  });
});
