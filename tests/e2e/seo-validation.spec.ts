import { expect, test } from "@playwright/test";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { getStaticPage } from "@/lib/content/static-pages";
import { resolveStaticPageSeoTitle } from "@/lib/seo-metadata";
import {
  assertRenderedOgMetadata,
  assertValidOgImageResponse,
  isExternalHttpUrl,
  resolveConfiguredSiteOrigin,
  resolveOgImageTarget,
} from "./helpers/og-image-contract";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

function collectSchemaTypes(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function formatDocumentTitle(rawTitle: string): string {
  return SINGLE_SITE_CONFIG.seo.titleTemplate.replaceAll("%s", () => rawTitle);
}

const SEO_PAGE_CASES = PUBLIC_STATIC_PAGE_DEFINITIONS.map(
  ({ path, contentSlug }) => {
    const expectedSeoTitle =
      path === "/"
        ? SINGLE_SITE_CONFIG.name
        : contentSlug === null
          ? undefined
          : resolveStaticPageSeoTitle(
              getStaticPage(contentSlug, DEFAULT_LOCALE).metadata,
            );

    return {
      path: localizePath(DEFAULT_LOCALE, path),
      expectedSeoTitle,
      // Next.js [locale]/layout.tsx 的 title.template 只作用于子路由段，不作用于同级首页 page.tsx。
      expectedDocumentTitle:
        expectedSeoTitle === undefined
          ? undefined
          : path === "/"
            ? expectedSeoTitle
            : formatDocumentTitle(expectedSeoTitle),
    };
  },
);

test.describe("Rendered SEO contract", () => {
  test("the homepage OG image matches config and serves local assets as real images", async ({
    page,
    request,
    baseURL,
  }) => {
    const initialServerOrigin = new URL(baseURL ?? "http://localhost:3000")
      .origin;
    const configuredOgImage = SINGLE_SITE_CONFIG.brandAssets.ogImage;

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

    const image = page.locator('meta[property="og:image"]');
    await expect(image).toHaveCount(1);

    const siteOrigin = resolveConfiguredSiteOrigin(
      SINGLE_SITE_CONFIG.baseUrl,
      actualServerOrigin,
    );

    assertRenderedOgMetadata(
      {
        ogImage: await image.getAttribute("content"),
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

    // 普通 E2E 拦截并禁止任何非本地跨源网络请求（无论是本地相对 OG 图还是外部 CDN OG 图）。
    expect(blockedExternalRequests).toEqual([]);

    const ogTarget = resolveOgImageTarget(
      configuredOgImage,
      actualServerOrigin,
    );
    if (ogTarget.isSameOrigin && ogTarget.localFetchUrl !== null) {
      // 只用严格本地绝对 URL 验证本地构建服务的资源，禁用重定向且保留 query string。
      const fetchUrl = new URL(ogTarget.localFetchUrl);
      expect(fetchUrl.origin).toBe(actualServerOrigin);
      const response = await request.get(fetchUrl.href, {
        maxRedirects: 0,
      });
      expect(response.status()).toBe(200);
      assertValidOgImageResponse(
        response.headers()["content-type"],
        await response.body(),
      );
    }
  });
  for (const {
    path,
    expectedSeoTitle,
    expectedDocumentTitle,
  } of SEO_PAGE_CASES) {
    test(`${path} exposes canonical default-locale metadata and valid JSON-LD`, async ({
      page,
    }) => {
      const response = await page.goto(path, { waitUntil: "domcontentloaded" });
      expect(response?.status()).toBe(200);

      const title = await page.title();
      expect(title.trim().length).toBeGreaterThan(0);
      expect(title).not.toContain("{{");
      if (expectedDocumentTitle !== undefined) {
        expect(title).toBe(expectedDocumentTitle);
      }

      const canonical = page.locator('link[rel="canonical"]');
      await expect(canonical).toHaveCount(1);
      const canonicalUrl = new URL(
        (await canonical.getAttribute("href")) ?? "",
      );
      expect(canonicalUrl.pathname).toBe(path);
      const defaultLocalePrefix = `/${DEFAULT_LOCALE}`;
      const hasDefaultLocalePrefix =
        canonicalUrl.pathname === defaultLocalePrefix ||
        canonicalUrl.pathname.startsWith(`${defaultLocalePrefix}/`);
      expect(hasDefaultLocalePrefix).toBe(false);

      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
        "content",
        expectedSeoTitle ?? /.+/,
      );
      await expect(page.locator('meta[property="og:type"]')).toHaveAttribute(
        "content",
        /.+/,
      );
      await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
        "content",
        /.+/,
      );

      // 每个已配置语种各一条 hreflang 加 x-default，不多不少。
      const alternates = await page
        .locator("link[rel='alternate'][hreflang]")
        .evaluateAll((links) =>
          links.map((link) => [
            link.getAttribute("hreflang"),
            new URL(link.getAttribute("href") ?? "").pathname,
          ]),
        );
      expect(alternates.toSorted()).toEqual(
        [
          ...LOCALES_CONFIG.locales.map((locale) => [
            locale,
            localizePath(locale, path),
          ]),
          ["x-default", path],
        ].toSorted(),
      );

      const scripts = page.locator('script[type="application/ld+json"]');
      expect(await scripts.count()).toBeGreaterThan(0);
      const schemaTypes = new Set<string>();
      for (const raw of await scripts.allTextContents()) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const nodes = Array.isArray(parsed["@graph"])
          ? parsed["@graph"]
          : [parsed];
        for (const node of nodes) {
          if (typeof node !== "object" || node === null) continue;
          for (const type of collectSchemaTypes(
            (node as Record<string, unknown>)["@type"],
          )) {
            schemaTypes.add(type);
          }
        }
      }
      expect(schemaTypes).toContain("WebSite");
    });
  }
});
