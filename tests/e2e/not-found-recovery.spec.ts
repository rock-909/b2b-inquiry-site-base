import { expect, test } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import {
  assertValidIconResponse,
  resolveIconCheckUrls,
} from "./helpers/icon-contract";
import {
  assertRenderedOgMetadata,
  assertValidOgImageResponse,
  isExternalHttpUrl,
  resolveConfiguredSiteOrigin,
  resolveOgImageTarget,
  resolveSameOriginAssetUrl,
} from "./helpers/og-image-contract";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const LOCALE_CASES = LOCALES_CONFIG.locales.map((locale) => {
  const { title, goHome } = getLocaleMessages(locale).errors.notFound;
  return {
    locale,
    title,
    homeLabel: goHome,
    homePath: localizePath(locale, "/"),
  };
});

test.describe("404 recovery without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  for (const { locale, title, homeLabel, homePath } of LOCALE_CASES) {
    // 默认语种既可无前缀访问，也可显式带前缀访问。
    const prefixes =
      locale === DEFAULT_LOCALE ? ["", `/${locale}`] : [`/${locale}`];
    for (const prefix of prefixes) {
      for (const path of [
        "/this-page-does-not-exist",
        "/products/not-real",
        "/random.txt",
        "/images/retired-asset.jpg",
        "/does-not-exist.svg",
        "/__e2e-missing-section/offering",
        "/__not-found-placeholder",
      ]) {
        test(`${prefix}${path} serves a localized recovery document`, async ({
          page,
        }) => {
          const response = await page.goto(`${prefix}${path}`, {
            waitUntil: "domcontentloaded",
          });
          expect(response?.status()).toBe(404);
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
          const main = page.getByRole("main");
          await expect(main.locator("p").first()).toBeVisible();
          await expect(
            main.getByRole("heading", { level: 1, name: title, exact: true }),
          ).toBeVisible();
          const home = main.getByRole("link", {
            name: homeLabel,
            exact: true,
          });
          await expect(home).toBeVisible();
          await expect(home).toHaveAttribute("href", homePath);
          // 404 不应继承页面的分享图片元数据。
          await expect(page.locator('meta[property="og:image"]')).toHaveCount(
            0,
          );
          await expect(page.locator('meta[name="twitter:image"]')).toHaveCount(
            0,
          );
        });
      }
    }
  }
});

for (const { locale, title, homeLabel, homePath } of LOCALE_CASES) {
  const path = localizePath(locale, "/random.txt");
  test(`${path} recovers through client navigation`, async ({
    page,
    baseURL,
  }) => {
    await page.goto(path);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: title })).toBeVisible();
    await main.getByRole("link", { name: homeLabel }).click();
    await expect(page).toHaveURL(new URL(homePath, baseURL).href);
    await expect(
      page.getByRole("main").getByRole("heading", { level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("heading", { name: title }),
    ).toHaveCount(0);
  });
}

test("real resources retain their response bodies and MIME types", async ({
  page,
  request,
  baseURL,
}) => {
  const initialServerOrigin = new URL(baseURL ?? "http://localhost:3000")
    .origin;
  const configuredOgImage = SINGLE_SITE_CONFIG.brandAssets.ogImage;

  for (const [path, mime, marker] of [
    ["/.well-known/security.txt", "text/plain", "Contact:"],
    ["/robots.txt", "text/plain", "User-Agent:"],
    ["/sitemap.xml", "application/xml", "<urlset"],
    ["/api/health", "application/json", "status"],
  ]) {
    const assetUrl = resolveSameOriginAssetUrl(path!, initialServerOrigin);
    expect(new URL(assetUrl).origin).toBe(initialServerOrigin);
    const response = await request.get(assetUrl, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(mime);
    expect(await response.text()).toContain(marker);
  }

  const blockedExternalRequests: string[] = [];
  await page.context().route("**/*", async (route) => {
    const requestUrl = route.request().url();
    if (isExternalHttpUrl(requestUrl, initialServerOrigin)) {
      blockedExternalRequests.push(requestUrl);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  await page.goto("/");

  const actualServerOrigin = new URL(page.url()).origin;
  expect(actualServerOrigin).toBe(initialServerOrigin);

  const siteOrigin = resolveConfiguredSiteOrigin(
    SINGLE_SITE_CONFIG.baseUrl,
    actualServerOrigin,
  );

  assertRenderedOgMetadata(
    {
      ogImage: await page
        .locator('meta[property="og:image"]')
        .getAttribute("content"),
      ogTitle: await page
        .locator('meta[property="og:title"]')
        .getAttribute("content"),
      ogSiteName: await page
        .locator('meta[property="og:site_name"]')
        .getAttribute("content"),
      pageTitle: await page.title(),
    },
    {
      configuredOgImage,
      siteOrigin,
      siteName: SINGLE_SITE_CONFIG.name,
      expectedPageTitle: getLocaleMessages(DEFAULT_LOCALE).home.title,
    },
  );

  // 普通 E2E 拦截并禁止任何非本地跨源网络请求（无论是本地相对 OG 图还是跨源 CDN 地址）。
  expect(blockedExternalRequests).toEqual([]);

  const ogTarget = resolveOgImageTarget(configuredOgImage, actualServerOrigin);
  if (ogTarget.isSameOrigin && ogTarget.localFetchUrl !== null) {
    const fetchUrl = new URL(ogTarget.localFetchUrl);
    expect(fetchUrl.origin).toBe(actualServerOrigin);
    const image = await request.get(fetchUrl.href, {
      maxRedirects: 0,
    });
    expect(image.status()).toBe(200);
    assertValidOgImageResponse(
      image.headers()["content-type"],
      await image.body(),
    );
  }
  for (const [selector, attribute, mime] of [
    ['link[rel="stylesheet"]', "href", "text/css"],
    ['script[src^="/_next/"]', "src", "javascript"],
  ]) {
    const rawAssetUrl = await page
      .locator(selector!)
      .first()
      .getAttribute(attribute!);
    expect(rawAssetUrl).toBeTruthy();
    const assetUrl = resolveSameOriginAssetUrl(
      rawAssetUrl!,
      actualServerOrigin,
    );
    expect(new URL(assetUrl).origin).toBe(actualServerOrigin);
    const response = await request.get(assetUrl, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(mime);
    expect((await response.body()).length).toBeGreaterThan(0);
    expect(await response.text()).not.toContain("<!DOCTYPE html>");
  }
});

test("declared or fallback site icon serves a valid supported format without external requests", async ({
  page,
  request,
  baseURL,
}) => {
  const initialServerOrigin = new URL(baseURL ?? "http://localhost:3000")
    .origin;
  const blockedExternalRequests: string[] = [];

  await page.context().route("**/*", async (route) => {
    const requestUrl = route.request().url();
    if (isExternalHttpUrl(requestUrl, initialServerOrigin)) {
      blockedExternalRequests.push(requestUrl);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  await page.goto("/");

  const actualServerOrigin = new URL(page.url()).origin;
  expect(actualServerOrigin).toBe(initialServerOrigin);
  expect(blockedExternalRequests).toEqual([]);

  // 独立校验页面实际声明的图标（rel 含 icon，如 icon / shortcut icon）；
  // 若页面未声明任何图标链接，则回退校验标准 /favicon.ico。
  const iconLinks = page.locator('head link[rel~="icon" i]');
  const iconCount = await iconLinks.count();
  const declaredHrefs: (string | null)[] = [];
  for (let index = 0; index < iconCount; index += 1) {
    declaredHrefs.push(await iconLinks.nth(index).getAttribute("href"));
  }

  const iconUrls = resolveIconCheckUrls(declaredHrefs, actualServerOrigin);
  expect(iconUrls.length).toBeGreaterThan(0);

  for (const iconUrl of iconUrls) {
    expect(new URL(iconUrl).origin).toBe(actualServerOrigin);
    const response = await request.get(iconUrl, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    assertValidIconResponse(
      response.headers()["content-type"],
      await response.body(),
    );
  }
});
