import { expect, test, type Page } from "@playwright/test";
import {
  DEFAULT_LOCALE,
  SECOND_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

// 校验同意卡片自身及其内部所有可见按钮元素与文字节点范围均未超出视口宽度。
async function assertBannerButtonsStayInsideViewport(
  page: Page,
  contextLabel: string,
) {
  const metrics = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    if (!banner) {
      throw new Error("Cookie banner element not found");
    }
    const bannerRect = banner.getBoundingClientRect();
    const buttons = Array.from(
      banner.querySelectorAll<HTMLButtonElement>("button"),
    )
      .filter((button) => {
        const style = getComputedStyle(button);
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          button.getBoundingClientRect().width > 0
        );
      })
      .map((button) => {
        const rect = button.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button);
        const textRect = range.getBoundingClientRect();
        return {
          text: button.textContent?.trim() ?? "",
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          clientWidth: button.clientWidth,
          scrollWidth: button.scrollWidth,
          textLeft: textRect.left,
          textRight: textRect.right,
          textWidth: textRect.width,
          textHeight: textRect.height,
        };
      });

    return {
      viewportWidth,
      bannerLeft: bannerRect.left,
      bannerRight: bannerRect.right,
      bannerClientWidth: banner.clientWidth,
      bannerScrollWidth: banner.scrollWidth,
      buttons,
    };
  });

  // 卡片本身不允许产生横向滚动溢出，且边界落在视口内。
  expect(metrics.bannerScrollWidth, contextLabel).toBeLessThanOrEqual(
    metrics.bannerClientWidth,
  );
  expect(metrics.bannerLeft, contextLabel).toBeGreaterThanOrEqual(0);
  expect(metrics.bannerRight, contextLabel).toBeLessThanOrEqual(
    metrics.viewportWidth,
  );
  expect(metrics.buttons.length, contextLabel).toBeGreaterThanOrEqual(3);

  for (const button of metrics.buttons) {
    const detail = `${contextLabel} -> button "${button.text}"`;
    expect(button.left, detail).toBeGreaterThanOrEqual(0);
    expect(button.right, detail).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(button.scrollWidth, detail).toBeLessThanOrEqual(button.clientWidth);
    expect(button.textLeft, detail).toBeGreaterThanOrEqual(0);
    expect(button.textRight, detail).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(button.textWidth, detail).toBeGreaterThan(0);
    expect(button.textHeight, detail).toBeGreaterThan(0);
  }
}

const ACTIVE_LOCALES = SECOND_LOCALE
  ? ([DEFAULT_LOCALE, SECOND_LOCALE] as const)
  : ([DEFAULT_LOCALE] as const);

const BUTTON_OVERFLOW_VIEWPORTS = [
  { name: "320x568", width: 320, height: 568 },
  { name: "320x480", width: 320, height: 480 },
  { name: "640x360", width: 640, height: 360 },
  { name: "1280x800", width: 1280, height: 800 },
] as const;

const ROOT_FONT_SIZES = [16, 20, 24] as const;

test.describe("cookie banner button group responsive overflow boundaries", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const viewport of BUTTON_OVERFLOW_VIEWPORTS) {
      test(`keeps all cookie buttons and text inside viewport at ${viewport.name} (${locale}, 16px/20px/24px, collapsed and expanded)`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        const { cookie, theme } = getLocaleMessages(locale);
        await page.goto(localizePath(locale, "/contact"));
        const banner = page.getByRole("region", { name: cookie.title });
        await expect(banner).toBeVisible();
        await expect(
          page.getByRole("button", { name: theme.switchToSystem }),
        ).toBeEnabled();

        // 首访折叠态：依次放大根字号至 16px / 20px / 24px，校验所有按钮与文字均不越界。
        for (const fontSize of ROOT_FONT_SIZES) {
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${size}px`;
          }, fontSize);
          await assertBannerButtonsStayInsideViewport(
            page,
            `${locale} ${viewport.name} ${fontSize}px collapsed`,
          );
        }

        // 展开「自定义」偏好面板后，再次校验 16px / 20px / 24px 下全部按钮与文字均不越界。
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "16px";
        });
        await banner.getByRole("button", { name: cookie.customize }).click();
        await expect(
          banner.getByRole("checkbox", { name: cookie.analytics }),
        ).toBeVisible();

        for (const fontSize of ROOT_FONT_SIZES) {
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${size}px`;
          }, fontSize);
          await assertBannerButtonsStayInsideViewport(
            page,
            `${locale} ${viewport.name} ${fontSize}px expanded`,
          );
        }

        // 确认拒绝与允许在大字号下仍具备同等可见性与键盘/点击可操作性。
        const rejectButton = banner.getByRole("button", {
          name: cookie.rejectAll,
        });
        const acceptButton = banner.getByRole("button", {
          name: cookie.acceptAll,
        });
        await expect(rejectButton).toBeVisible();
        await expect(acceptButton).toBeVisible();
        await rejectButton.focus();
        await expect(rejectButton).toBeFocused();
        await acceptButton.focus();
        await expect(acceptButton).toBeFocused();
      });
    }
  }

  for (const viewport of [
    { name: "320x568", width: 320, height: 568 },
    { name: "320x480", width: 320, height: 480 },
  ] as const) {
    test(`wraps extra-long labels and unbreakable words inside ${viewport.name} at 24px root font-size`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
      await page.goto(localizePath(DEFAULT_LOCALE, "/contact"));
      const banner = page.getByRole("region", { name: cookie.title });
      await expect(banner).toBeVisible();
      await expect(
        page.getByRole("button", { name: theme.switchToSystem }),
      ).toBeEnabled();

      await banner.getByRole("button", { name: cookie.customize }).click();
      await expect(
        banner.getByRole("checkbox", { name: cookie.analytics }),
      ).toBeVisible();

      // 注入派生站可能出现的超长多词文案与超长无空格复合词，确认按钮不会撑破 320px 视口。
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "24px";
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            "[data-cookie-banner] button",
          ),
        );
        const longLabels = [
          "Guardar preferencias seleccionadas",
          "Cookieeinstellungenkonfiguration",
          "Rechazar todas las cookies opcionales",
          "Permitir todas las cookies opcionales",
        ];
        buttons.forEach((button, index) => {
          const replacement = longLabels[index];
          if (replacement) {
            button.textContent = replacement;
          }
        });
      });

      await assertBannerButtonsStayInsideViewport(
        page,
        `long-labels ${viewport.name} 24px expanded`,
      );
    });
  }
});
