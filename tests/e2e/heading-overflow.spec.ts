import { expect, test, type Page } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { DEFAULT_LOCALE, localizePath } from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const GERMAN_COMPOUND = "Donaudampfschifffahrtsgesellschaftskapitän";
const ENGLISH_COMPOUND = "Electroencephalographically";
const CJK_HEADING = "超长中文工业精密制造与全球供应链合规声明标题测试";
const HEADING_OVERFLOW_PATHS = LOCALES_CONFIG.locales.flatMap((locale) =>
  (["/", "/privacy"] as const).map((path) => localizePath(locale, path)),
);
const DEFAULT_PRIVACY_PATH = localizePath(DEFAULT_LOCALE, "/privacy");

async function openPage(page: Page, path: string, width: number, height = 844) {
  await page.setViewportSize({ width, height });
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(response?.status(), `${path} should return HTTP 200`).toBe(200);
  await page.waitForLoadState("networkidle");
}

async function measureOverflow(page: Page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
}

async function setHeadingAndSectionTexts(page: Page, text: string) {
  await page.evaluate((value) => {
    const h1 = document.querySelector("main#main-content h1");
    if (h1) h1.textContent = value;

    let h2 = document.querySelector<HTMLElement>(
      "main#main-content h2.text-section",
    );
    if (!h2) {
      const container =
        document.querySelector("main#main-content article") ??
        document.querySelector("main#main-content section") ??
        document.querySelector("main#main-content");
      if (container) {
        h2 = document.createElement("h2");
        h2.className = "text-section";
        h2.dataset.testInjectedSection = "true";
        container.appendChild(h2);
      }
    }
    if (h2) h2.textContent = value;
  }, text);
}

test.describe("Heading and subheading horizontal overflow protection", () => {
  for (const path of HEADING_OVERFLOW_PATHS) {
    for (const width of [320, 390, 1440] as const) {
      test(`${path} at ${width}px wraps long compound words and CJK text without overflow`, async ({
        page,
      }) => {
        const pageErrors = collectBrowserErrors(page);
        await openPage(page, path, width);

        for (const word of [GERMAN_COMPOUND, ENGLISH_COMPOUND, CJK_HEADING]) {
          await setHeadingAndSectionTexts(page, word);

          const metrics = await measureOverflow(page);
          expect(
            metrics.scrollWidth,
            `${path} (${width}px) with "${word}" should not overflow horizontally`,
          ).toBeLessThanOrEqual(metrics.innerWidth + 1);

          const styles = await page.evaluate(() => {
            const h1 = document.querySelector("main#main-content h1");
            const h2 = document.querySelector(
              "main#main-content h2.text-section",
            );
            const readStyle = (el: Element | null) => {
              if (!el) return null;
              const computed = getComputedStyle(el);
              return {
                overflowWrap: computed.overflowWrap,
                hyphens: computed.hyphens,
                overflowX: computed.overflowX,
                textOverflow: computed.textOverflow,
              };
            };
            return { h1: readStyle(h1), h2: readStyle(h2) };
          });

          expect(styles.h1).toEqual({
            overflowWrap: "break-word",
            hyphens: "auto",
            overflowX: "visible",
            textOverflow: "clip",
          });

          expect(styles.h2).toEqual({
            overflowWrap: "break-word",
            hyphens: "auto",
            overflowX: "visible",
            textOverflow: "clip",
          });
        }

        expect(pageErrors).toStrictEqual([]);
      });
    }
  }

  for (const rootSize of [16, 20, 24] as const) {
    test(`headings scale with ${rootSize}px root font-size without overflow on narrow and desktop viewports`, async ({
      page,
    }) => {
      const pageErrors = collectBrowserErrors(page);
      const scale = rootSize / 16;

      for (const viewport of [
        { width: 320, isDesktop: false },
        { width: 390, isDesktop: false },
        { width: 1440, isDesktop: true },
      ] as const) {
        await openPage(page, DEFAULT_PRIVACY_PATH, viewport.width);
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${size}px`;
        }, rootSize);
        await setHeadingAndSectionTexts(page, GERMAN_COMPOUND);

        const result = await page.evaluate(() => {
          const h1 = document.querySelector("main#main-content h1");
          const h2 = document.querySelector(
            "main#main-content h2.text-section",
          );
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            h1FontSize: h1
              ? Number.parseFloat(getComputedStyle(h1).fontSize)
              : null,
            h2FontSize: h2
              ? Number.parseFloat(getComputedStyle(h2).fontSize)
              : null,
          };
        });

        expect(
          result.h1FontSize,
          `h1 font-size at ${rootSize}px root (${viewport.width}px viewport)`,
        ).toBeCloseTo((viewport.isDesktop ? 36 : 32) * scale, 1);
        expect(
          result.h2FontSize,
          `h2.text-section font-size at ${rootSize}px root (${viewport.width}px viewport)`,
        ).toBeCloseTo((viewport.isDesktop ? 28 : 24) * scale, 1);
        expect(
          result.scrollWidth,
          `${DEFAULT_PRIVACY_PATH} at ${viewport.width}px with ${rootSize}px root should not overflow`,
        ).toBeLessThanOrEqual(result.innerWidth + 1);
      }

      expect(pageErrors).toStrictEqual([]);
    });
  }
});
