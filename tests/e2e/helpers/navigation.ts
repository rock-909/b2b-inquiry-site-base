import { expect, type Locator, type Page } from "@playwright/test";

const HEADER_MOBILE_MENU_BUTTON_TESTID = "header-mobile-menu-button";

/**
 * Wait for the rendered html[lang] attribute to match the expected locale.
 */
export async function waitForHtmlLang(
  page: Page,
  expectedLang: string,
  timeout = process.env.CI ? 8000 : 10000,
): Promise<void> {
  await page.waitForFunction(
    (lang) => document.documentElement.lang === lang,
    expectedLang,
    { timeout },
  );
}

/**
 * Assert html[lang] after waiting for navigation/render to settle.
 */
export async function expectHtmlLang(
  page: Page,
  expectedLang: string,
): Promise<void> {
  await waitForHtmlLang(page, expectedLang);
  await expect(page.locator("html")).toHaveAttribute("lang", expectedLang);
}

/**
 * Header mobile menu trigger (visible below desktop breakpoint).
 * Uses a stable data-testid to avoid coupling to translated labels.
 */
export function getHeaderMobileMenuButton(page: Page): Locator {
  return page.getByTestId(HEADER_MOBILE_MENU_BUTTON_TESTID).first();
}

// 语言菜单可见时，下一帧的自动聚焦可能尚未完成；方向键必须发给菜单。
export async function expectDesktopLanguageMenuKeyboardReady(
  page: Page,
): Promise<void> {
  const menu = page.getByTestId("language-dropdown-content");
  await expect(menu).toBeVisible();
  await expect
    .poll(() =>
      menu.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
}

// Next.js 在链接进入视口后才排队自动预取，可见后留出固定观察窗口再断言。
const RSC_PREFETCH_OBSERVATION_MS = 1500;

/**
 * 记录页面发出的所有 `_rsc` 请求，返回的数组会随请求实时增长。
 */
export function recordRscRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).searchParams.has("_rsc")) {
      urls.push(request.url());
    }
  });
  return urls;
}

/**
 * 目标链接可见后观察一段固定时间，期间及之前都不应出现 `_rsc` 请求。
 */
export async function expectNoRscPrefetchOnceVisible(
  link: Locator,
  rscRequests: string[],
): Promise<void> {
  await expect(link).toBeVisible();
  await link.page().waitForTimeout(RSC_PREFETCH_OBSERVATION_MS);
  expect(rscRequests).toEqual([]);
}
