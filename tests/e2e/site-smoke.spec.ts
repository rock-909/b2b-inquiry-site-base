import { expect, test } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { verifyLocalDownloadLinks } from "./helpers/local-download-links";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  getSitePageCases,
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

const REGISTERED_STATIC_PATHS = PUBLIC_STATIC_PAGE_DEFINITIONS.map(
  ({ path }) => path,
);
const LOCALIZED_SITE_PATHS = LOCALES_CONFIG.locales.flatMap((locale) =>
  getSitePageCases(locale).map(([path]) => path),
);

// 仅检查各配置语种已注册页面主内容区真实渲染出的本地下载链接，不虚构文件、不放行跨源请求。
test.describe("local download links", () => {
  test("rendered local download links across configured locales resolve on the local server", async ({
    page,
    request,
    baseURL,
  }) => {
    const allowedOrigin = new URL(baseURL ?? "http://localhost:3000").origin;

    for (const path of LOCALIZED_SITE_PATHS) {
      const response = await page.goto(path, { waitUntil: "domcontentloaded" });
      expect(response?.status(), `${path} should return HTTP 200`).toBe(200);

      const links = await page
        .locator("#main-content a[href]")
        .evaluateAll((elements) =>
          elements.map((element) => ({
            href: element.getAttribute("href"),
            hasDownloadAttribute: element.hasAttribute("download"),
          })),
        );

      await verifyLocalDownloadLinks({
        links,
        pageUrl: page.url(),
        allowedOrigin,
        registeredPaths: REGISTERED_STATIC_PATHS,
        locales: LOCALES_CONFIG.locales,
        probe: async (url, method) => {
          const probeResponse = await request.fetch(url, {
            method,
            maxRedirects: 0,
          });
          const headers = probeResponse.headers();
          return {
            status: probeResponse.status(),
            location: headers.location ?? null,
            contentType: headers["content-type"] ?? null,
            contentDisposition: headers["content-disposition"] ?? null,
          };
        },
      });
    }
  });
});
