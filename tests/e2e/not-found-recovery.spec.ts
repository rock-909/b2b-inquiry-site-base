import { expect, test } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import {
  assertRenderedOgMetadata,
  assertValidOgImageResponse,
  resolveOgImageTarget,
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
  for (const [path, mime, marker] of [
    ["/.well-known/security.txt", "text/plain", "Contact:"],
    ["/robots.txt", "text/plain", "User-Agent:"],
    ["/sitemap.xml", "application/xml", "<urlset"],
    ["/icon.svg", "image/svg+xml", "<svg"],
    ["/api/health", "application/json", "status"],
  ]) {
    const response = await request.get(path!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(mime);
    expect(await response.text()).toContain(marker);
  }

  const serverBaseUrl = baseURL ?? "http://localhost:3000";
  const serverOrigin = new URL(serverBaseUrl).origin;
  const configuredOgImage = SINGLE_SITE_CONFIG.brandAssets.ogImage;
  const ogTarget = resolveOgImageTarget(configuredOgImage, serverBaseUrl);

  const externalRequests: string[] = [];
  page.on("request", (req) => {
    const reqUrl = new URL(req.url());
    if (
      (reqUrl.protocol === "http:" || reqUrl.protocol === "https:") &&
      reqUrl.origin !== serverOrigin
    ) {
      externalRequests.push(req.url());
    }
  });

  await page.goto("/");

  const canonicalHref =
    (await page.locator('link[rel="canonical"]').getAttribute("href")) ??
    serverBaseUrl;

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
      serverBaseUrl,
      metadataBaseUrl: canonicalHref,
      siteName: SINGLE_SITE_CONFIG.name,
      expectedPageTitle: getLocaleMessages(DEFAULT_LOCALE).home.title,
    },
  );

  // 普通 E2E 零外部请求（无论是本地相对 OG 图还是跨源 CDN 地址）。
  expect(externalRequests).toEqual([]);

  if (ogTarget.isSameOrigin && ogTarget.localFetchPath !== null) {
    const image = await request.get(ogTarget.localFetchPath, {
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
    const path = await page.locator(selector!).first().getAttribute(attribute!);
    expect(path).toBeTruthy();
    const response = await request.get(path!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(mime);
    expect((await response.body()).length).toBeGreaterThan(0);
    expect(await response.text()).not.toContain("<!DOCTYPE html>");
  }
});
