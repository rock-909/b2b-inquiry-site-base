import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";

const SCRIPT = path.resolve("scripts/quality/checks/translations.js");
const CHECKED_LOCALE = LOCALES_CONFIG.locales.at(-1) ?? "";

interface PageFixture {
  title: string;
  seo?: { title?: string };
}

function writePageModule(filePath: string, slug: string, fixture: PageFixture) {
  const metadata = {
    title: fixture.title,
    slug,
    publishedAt: "2026-08-06",
    ...(fixture.seo !== undefined ? { seo: fixture.seo } : {}),
  };
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具文件
  writeFileSync(
    filePath,
    `export default ${JSON.stringify({ slug, metadata, content: "Body" })};\n`,
  );
}

function runContentCheckFixture(options: {
  pageOverrides?: Partial<Record<string, Partial<Record<string, PageFixture>>>>;
  unenabledPages?: Array<{ locale: string; slug: string; title: string }>;
}) {
  const root = mkdtempSync(path.join(tmpdir(), "content-page-titles-"));
  try {
    for (const locale of LOCALES_CONFIG.locales) {
      const messageDir = path.join(root, "messages", "base", locale);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具目录
      mkdirSync(messageDir, { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具文件
      writeFileSync(
        path.join(messageDir, "messages.json"),
        JSON.stringify({ home: { title: "Home" } }),
      );
    }

    const configDir = path.join(root, "src", "config");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具目录
    mkdirSync(configDir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具文件
    writeFileSync(
      path.join(configDir, "pages.config.ts"),
      `export const PUBLIC_STATIC_PAGE_DEFINITIONS = [
  { pageType: "home", path: "/", navigationKey: "navigation.home", sitemap: { include: true }, contentSlug: null },
  { pageType: "contact", path: "/contact", navigationKey: "navigation.contactSales", sitemap: { include: true }, contentSlug: "contact" },
  { pageType: "privacy", path: "/privacy", navigationKey: null, sitemap: { include: false }, contentSlug: "privacy" },
] as const;\n`,
    );

    for (const locale of LOCALES_CONFIG.locales) {
      const pagesDir = path.join(root, "src", "content", "pages", locale);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具目录
      mkdirSync(pagesDir, { recursive: true });

      for (const slug of ["contact", "privacy"]) {
        const override = options.pageOverrides?.[locale]?.[slug];
        writePageModule(
          path.join(pagesDir, `${slug}.ts`),
          slug,
          override ?? { title: `${slug} (${locale})` },
        );
      }
    }

    for (const extra of options.unenabledPages ?? []) {
      const extraDir = path.join(root, "src", "content", "pages", extra.locale);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录内的夹具目录
      mkdirSync(extraDir, { recursive: true });
      writePageModule(path.join(extraDir, `${extra.slug}.ts`), extra.slug, {
        title: extra.title,
      });
    }

    return spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("content:check enabled non-home page titles", () => {
  it("passes when enabled non-home pages have non-empty titles, even with omitted seo fields and empty unenabled pages", () => {
    const result = runContentCheckFixture({
      pageOverrides: {
        [LOCALES_CONFIG.defaultLocale]: {
          contact: { title: "Contact" },
          privacy: { title: "Privacy", seo: {} },
        },
      },
      unenabledPages: [
        {
          locale: CHECKED_LOCALE,
          slug: "unenabled-draft",
          title: "",
        },
      ],
    });

    expect(result.status).toBe(0);
  });

  it.each(["", "   ", "\t\n"])(
    "fails and names the offending page and locale when metadata.title is %j",
    (invalidTitle) => {
      const result = runContentCheckFixture({
        pageOverrides: {
          [CHECKED_LOCALE]: {
            contact: {
              title: invalidTitle,
              seo: { title: "Explicit SEO title" },
            },
          },
        },
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("contact");
      expect(result.stderr).toContain(CHECKED_LOCALE);
      expect(result.stderr).toContain(
        `src/content/pages/${CHECKED_LOCALE}/contact.ts`,
      );
    },
  );
});
