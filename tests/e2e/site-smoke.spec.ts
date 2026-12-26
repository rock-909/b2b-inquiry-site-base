import { expect, test } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  SITE_PAGE_CASES,
} from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const t = createTranslator({
  locale: DEFAULT_LOCALE,
  messages: getLocaleMessages(DEFAULT_LOCALE) as Messages,
  namespace: "theme",
  onError: (error) => {
    throw error;
  },
});
const switchToSystemLabel = t("switchToSystem");

test.describe("site smoke", () => {
  for (const [path, heading] of SITE_PAGE_CASES) {
    test(`${path} renders current site content`, async ({ page }) => {
      const pageErrors = collectBrowserErrors(page);

      const response = await page.goto(path, { waitUntil: "domcontentloaded" });

      expect(response?.status(), `${path} should return HTTP 200`).toBe(200);
      if (heading !== undefined) {
        await expect(
          page.getByRole("heading", { level: 1, name: heading }),
        ).toBeVisible();
      }
      // domcontentloaded 和 load 都不能保证 hydration 已完成；等待页脚主题按钮
      // 在自身 hydration 后启用，再检查截至此时收集到的客户端错误。
      await expect(
        page.getByRole("button", {
          name: switchToSystemLabel,
          exact: true,
        }),
      ).toBeEnabled();
      expect(
        pageErrors,
        `${path} should not throw in the browser`,
      ).toStrictEqual([]);
    });
  }
});

// 全站 Link 都关了预取：页面打开后不应再向 Worker 请求 RSC 数据（`?_rsc=`）。
test.describe("router prefetch", () => {
  for (const [path] of SITE_PAGE_CASES) {
    test(`${path} makes no RSC prefetch requests after load`, async ({
      page,
    }) => {
      const rscRequests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).searchParams.has("_rsc")) {
          rscRequests.push(request.url());
        }
      });

      await page.goto(path, { waitUntil: "domcontentloaded" });
      // 预取在 hydration 后、链接进入视口时发出；等主题按钮启用，再滚到底让所有链接进入视口。
      await expect(
        page.getByRole("button", {
          name: switchToSystemLabel,
          exact: true,
        }),
      ).toBeEnabled();
      await page.keyboard.press("End");
      await page.waitForLoadState("networkidle");

      expect(rscRequests).toStrictEqual([]);
    });
  }
});
