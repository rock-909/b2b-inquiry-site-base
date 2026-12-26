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

interface FooterMetrics {
  innerWidth: number;
  pageScrollWidth: number;
  footerScrollWidth: number;
  footerClientWidth: number;
  items: {
    tag: string;
    label: string;
    left: number;
    right: number;
    width: number;
    scrollWidth: number;
    clientWidth: number;
  }[];
}

function assertFooterWithinViewport(
  metrics: FooterMetrics,
  contextLabel: string,
) {
  expect(
    metrics.footerScrollWidth,
    `footer.scrollWidth (${contextLabel})`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(
    metrics.footerScrollWidth,
    `footer.scrollWidth vs footer.clientWidth (${contextLabel})`,
  ).toBeLessThanOrEqual(metrics.footerClientWidth + 1);
  expect(metrics.items.length).toBeGreaterThan(0);

  for (const item of metrics.items) {
    expect(
      item.left,
      `${item.label} left edge (${contextLabel})`,
    ).toBeGreaterThanOrEqual(-0.5);
    expect(
      item.right,
      `${item.label} right edge (${contextLabel})`,
    ).toBeLessThanOrEqual(metrics.innerWidth + 0.5);
    expect(
      item.scrollWidth,
      `${item.label} internal clipping (${contextLabel})`,
    ).toBeLessThanOrEqual(item.clientWidth + 1);
  }
}

async function measureFooterGeometry(page: Page): Promise<FooterMetrics> {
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
    const messages = getLocaleMessages(locale);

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
        const cookieBanner = page.getByRole("region", {
          name: messages.cookie.title,
        });
        await expect(cookieBanner).toBeVisible();
        await page.locator("footer").scrollIntoViewIfNeeded();

        // State A: 首次访问 / 未选择同意（Cookie 横幅可见）——仅断言页脚自身及所有可见交互元素不溢出。
        await test.step("State A: Cookie banner visible (consent unselected)", async () => {
          for (const fontSize of ROOT_FONT_SIZES) {
            await setRootFontSize(page, fontSize);
            const metrics = await measureFooterGeometry(page);
            assertFooterWithinViewport(
              metrics,
              `State A ${viewport.name} ${fontSize}`,
            );
          }
        });

        // 恢复默认字号后关闭同意横幅，再验证 State B。
        await setRootFontSize(page, "16px");
        await dismissCookieBannerIfVisible(page, locale);
        await page.locator("footer").scrollIntoViewIfNeeded();

        // State B: 已选择同意 / Cookie 横幅隐藏——同时断言页脚自身与整页无横向溢出。
        await test.step("State B: Cookie banner hidden (consent selected)", async () => {
          for (const fontSize of ROOT_FONT_SIZES) {
            await setRootFontSize(page, fontSize);
            const metrics = await measureFooterGeometry(page);
            assertFooterWithinViewport(
              metrics,
              `State B ${viewport.name} ${fontSize}`,
            );
            expect(
              metrics.pageScrollWidth,
              `page.scrollWidth (State B ${viewport.name} ${fontSize})`,
            ).toBeLessThanOrEqual(metrics.innerWidth + 1);
          }
        });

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
    assertFooterWithinViewport(metrics, "synthetic-long-word 320x640 24px");
    expect(metrics.pageScrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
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

    // 验证真实键盘 Tab 可达与无遮挡命中：从页面顶部按 Tab 遍历，确认页脚内全部可见可聚焦交互元素按序可达、在视口内且命中自身。
    const expectedFooterControls = await page.evaluate(() => {
      const footerEl = document.querySelector("footer");
      if (!footerEl) return [];
      const controls = Array.from(
        footerEl.querySelectorAll<HTMLElement>("a, button"),
      );
      return controls
        .map((el, index) => {
          const rect = el.getBoundingClientRect();
          const isDisabled =
            el instanceof HTMLButtonElement ? el.disabled : false;
          const isVisible = rect.width > 0 && rect.height > 0;
          if (!isVisible || isDisabled || el.tabIndex < 0) {
            return null;
          }
          return {
            index,
            label:
              el.textContent?.trim() ||
              el.getAttribute("aria-label") ||
              el.tagName.toLowerCase(),
          };
        })
        .filter((item): item is { index: number; label: string } =>
          Boolean(item),
        );
    });
    expect(expectedFooterControls.length).toBeGreaterThan(0);

    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      window.scrollTo(0, 0);
    });

    const reachedIndices: number[] = [];
    const maxTabs = 80;
    for (let step = 0; step < maxTabs; step += 1) {
      await page.keyboard.press("Tab");
      const activeInfo = await page.evaluate(() => {
        const footerEl = document.querySelector("footer");
        const active = document.activeElement;
        if (!footerEl || !(active instanceof HTMLElement)) {
          return null;
        }
        if (!footerEl.contains(active)) {
          return null;
        }
        const controls = Array.from(
          footerEl.querySelectorAll<HTMLElement>("a, button"),
        );
        const index = controls.indexOf(active);
        if (index === -1) {
          return null;
        }
        const rect = active.getBoundingClientRect();
        const hitRect = active.getClientRects()[0] ?? rect;
        const cx = Math.min(
          Math.max(hitRect.left + hitRect.width / 2, 1),
          window.innerWidth - 1,
        );
        const cy = Math.min(
          Math.max(hitRect.top + hitRect.height / 2, 1),
          window.innerHeight - 1,
        );
        const hit = document.elementFromPoint(cx, cy);
        const isHit = hit !== null && (hit === active || active.contains(hit));
        return {
          index,
          label:
            active.textContent?.trim() ||
            active.getAttribute("aria-label") ||
            active.tagName.toLowerCase(),
          left: Number(rect.left.toFixed(1)),
          right: Number(rect.right.toFixed(1)),
          hitTop: Number(hitRect.top.toFixed(1)),
          hitBottom: Number(hitRect.bottom.toFixed(1)),
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          isHit,
          hitTag: hit?.tagName.toLowerCase() ?? null,
        };
      });

      if (!activeInfo) {
        if (reachedIndices.length > 0) {
          break;
        }
        continue;
      }

      if (!reachedIndices.includes(activeInfo.index)) {
        reachedIndices.push(activeInfo.index);
      }

      expect(
        activeInfo.left,
        `${activeInfo.label} left edge on Tab`,
      ).toBeGreaterThanOrEqual(-0.5);
      expect(
        activeInfo.right,
        `${activeInfo.label} right edge on Tab`,
      ).toBeLessThanOrEqual(activeInfo.innerWidth + 0.5);
      expect(
        activeInfo.hitTop,
        `${activeInfo.label} top edge on Tab`,
      ).toBeGreaterThanOrEqual(-0.5);
      expect(
        activeInfo.hitBottom,
        `${activeInfo.label} bottom edge on Tab`,
      ).toBeLessThanOrEqual(activeInfo.innerHeight + 0.5);
      expect(
        activeInfo.isHit,
        `${activeInfo.label} should not be occluded on Tab (hit: ${activeInfo.hitTag})`,
      ).toBe(true);

      if (reachedIndices.length === expectedFooterControls.length) {
        break;
      }
    }

    expect(reachedIndices).toStrictEqual(
      expectedFooterControls.map((control) => control.index),
    );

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
