import { describe, expect, it } from "vitest";
import { GET } from "@/app/llms.txt/route";
import sitemap from "@/app/sitemap";
import { PUBLIC_STATIC_PAGE_DEFINITIONS } from "@/config/pages.config";
import { LOCALES_CONFIG } from "@/config/paths";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";

describe("llms.txt", () => {
  it("lists exactly the sitemap's indexable URLs", async () => {
    const response = GET();
    const body = await response.text();
    const links = [...body.matchAll(/^- \[[^\]]+\]\(([^)]+)\)/gmu)].map(
      (match) => match[1]!,
    );
    const { defaultLocale, locales } = LOCALES_CONFIG;
    const indexablePages = PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
      (page) => page.sitemap.include,
    );
    const defaultLocaleIndex = locales.indexOf(defaultLocale);
    const homePageIndex = indexablePages.findIndex((page) => page.path === "/");

    expect(response.headers.get("content-type")).toMatch(/^text\/plain/u);
    expect(body.split("\n")[0]).toBe(`# ${SINGLE_SITE_CONFIG.name}`);
    // noindex 页面（如占位法务页）不应出现；纳入 sitemap 后自动列出。
    expect(links).toEqual((await sitemap()).map((entry) => entry.url));
    expect(defaultLocaleIndex).toBeGreaterThanOrEqual(0);
    expect(homePageIndex).toBeGreaterThanOrEqual(0);
    // 独立锚点：默认语言首页位于对应语言分段的首页槽位且不带前缀，其余语言带 /{locale} 前缀。
    for (const [localeIndex, locale] of locales.entries()) {
      const expectedHomePath = locale === defaultLocale ? "/" : `/${locale}`;
      const homeLink =
        links[localeIndex * indexablePages.length + homePageIndex];
      expect(new URL(homeLink!).pathname).toBe(expectedHomePath);
    }
  });
});
