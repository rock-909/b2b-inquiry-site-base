import { expect, test, type Page } from "@playwright/test";
import {
  DEFAULT_LOCALE,
  SECOND_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const ACTIVE_LOCALES = SECOND_LOCALE
  ? ([DEFAULT_LOCALE, SECOND_LOCALE] as const)
  : ([DEFAULT_LOCALE] as const);

interface TextLineHitResult {
  index: number;
  top: number;
  bottom: number;
  inViewport: boolean;
  hitInBanner: boolean;
  hitInHeader: boolean;
  hitTag: string | null;
}

interface ControlHitResult {
  label: string;
  inViewport: boolean;
  hitSelf: boolean;
  hitInHeader: boolean;
}

// 逐行验证同意说明文案的顶部、中部、底部（以及每个文本行矩形）均在视口内可读，
// 且 document.elementFromPoint 命中卡片内部而非粘性页头，同时验证卡片无嵌套滚动陷阱。
async function assertBannerDescriptionAndControlsReadable(
  page: Page,
  contextLabel: string,
) {
  // 检查无嵌套滚动陷阱，并将卡片顶部滚入视口以便逐行检查说明文本。
  const trapCheck = await page.evaluate(() => {
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    if (!banner) throw new Error("Cookie banner element not found");
    const isSticky = getComputedStyle(banner).position === "sticky";
    if (!isSticky) {
      banner.scrollIntoView({ block: "start", inline: "nearest" });
    }
    return {
      isSticky,
      scrollHeight: banner.scrollHeight,
      clientHeight: banner.clientHeight,
    };
  });

  expect(
    trapCheck.scrollHeight,
    `${contextLabel} 不应产生嵌套滚动陷阱`,
  ).toBeLessThanOrEqual(trapCheck.clientHeight + 1);

  // 采样说明段落 <p> 的所有文本行（含首行、中行、末行），必要时自然滚动页面后做真实命中检测。
  const lineResults = await page.evaluate((): TextLineHitResult[] => {
    const header = document.querySelector<HTMLElement>("body > header");
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    const paragraph = banner?.querySelector<HTMLParagraphElement>("p");
    if (!banner || !paragraph) {
      throw new Error("Cookie banner description paragraph not found");
    }

    const readTextRects = () => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      return Array.from(range.getClientRects()).filter(
        (rect) => rect.width >= 2 && rect.height >= 2,
      );
    };

    // 按垂直位置去重为视觉行，同时覆盖首行、中间行与末行。
    const lineOffsets: number[] = [];
    for (const rect of readTextRects()) {
      const midY = rect.top + rect.height / 2 + window.scrollY;
      if (!lineOffsets.some((existing) => Math.abs(existing - midY) < 4)) {
        lineOffsets.push(midY);
      }
    }

    const stickyHeaderHeight =
      header && getComputedStyle(header).position === "sticky"
        ? header.getBoundingClientRect().height
        : 0;
    const safeTop = stickyHeaderHeight + 4;

    return lineOffsets.flatMap((targetDocY, index) => {
      const currentViewportY = targetDocY - window.scrollY;
      if (
        currentViewportY < safeTop ||
        currentViewportY > window.innerHeight - 4
      ) {
        window.scrollTo(0, Math.max(0, targetDocY - window.innerHeight / 2));
      }

      const freshRects = readTextRects();
      const matchedRect =
        freshRects.find(
          (rect) =>
            Math.abs(rect.top + rect.height / 2 + window.scrollY - targetDocY) <
            4,
        ) ?? freshRects[0];
      if (!matchedRect) return [];

      const sampleX = Math.min(
        Math.max(matchedRect.left + Math.min(12, matchedRect.width / 2), 1),
        window.innerWidth - 1,
      );
      const sampleY = matchedRect.top + matchedRect.height / 2;
      const inViewport =
        matchedRect.top >= -1 && matchedRect.bottom <= window.innerHeight + 1;
      const hit = inViewport
        ? document.elementFromPoint(sampleX, sampleY)
        : null;

      return [
        {
          index,
          top: Number(matchedRect.top.toFixed(2)),
          bottom: Number(matchedRect.bottom.toFixed(2)),
          inViewport,
          hitInBanner: hit !== null && banner.contains(hit),
          hitInHeader: hit !== null && header !== null && header.contains(hit),
          hitTag: hit?.tagName ?? null,
        },
      ];
    });
  });

  expect(lineResults.length, contextLabel).toBeGreaterThan(0);
  for (const line of lineResults) {
    const detail = `${contextLabel} -> description line #${line.index} (y=${line.top}..${line.bottom}, hit=${line.hitTag})`;
    expect(line.inViewport, detail).toBe(true);
    expect(line.hitInHeader, detail).toBe(false);
    expect(line.hitInBanner, detail).toBe(true);
  }

  // 验证卡片内全部链接、复选框与操作按钮均可滚动到达、未被页头遮挡且可键盘聚焦。
  const controlResults = await page.evaluate((): ControlHitResult[] => {
    const header = document.querySelector<HTMLElement>("body > header");
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    if (!banner) throw new Error("Cookie banner element not found");

    const controls = Array.from(
      banner.querySelectorAll<HTMLElement>(
        "a[href], input[type='checkbox'], button",
      ),
    ).filter((el) => {
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden";
    });

    return controls.map((control) => {
      control.scrollIntoView({ block: "center", inline: "nearest" });
      const rawRects = Array.from(control.getClientRects()).filter(
        (rect) => rect.width >= 1 && rect.height >= 1,
      );
      const boxes =
        rawRects.length > 0 ? rawRects : [control.getBoundingClientRect()];
      let inViewport = false;
      let hitSelf = false;
      let hitInHeader = false;

      for (const rect of boxes) {
        const left = Math.max(rect.left, 0);
        const right = Math.min(rect.right, window.innerWidth);
        const top = Math.max(rect.top, 0);
        const bottom = Math.min(rect.bottom, window.innerHeight);
        const boxInViewport =
          rect.top >= -1 &&
          rect.bottom <= window.innerHeight + 1 &&
          right - left >= 1 &&
          bottom - top >= 1;
        if (!boxInViewport) continue;
        inViewport = true;
        const hit = document.elementFromPoint(
          (left + right) / 2,
          (top + bottom) / 2,
        );
        if (hit !== null && header !== null && header.contains(hit)) {
          hitInHeader = true;
        }
        if (
          hit !== null &&
          (control.contains(hit) ||
            (control.closest("label")?.contains(hit) ?? false))
        ) {
          hitSelf = true;
        }
      }

      const label =
        control.textContent?.trim() ||
        control.closest("label")?.textContent?.trim() ||
        control.tagName;
      return {
        label,
        inViewport,
        hitSelf,
        hitInHeader,
      };
    });
  });

  expect(controlResults.length, contextLabel).toBeGreaterThanOrEqual(4);
  for (const control of controlResults) {
    const detail = `${contextLabel} -> control "${control.label}"`;
    expect(control.inViewport, detail).toBe(true);
    expect(control.hitInHeader, detail).toBe(false);
    expect(control.hitSelf, detail).toBe(true);
  }
}

test.describe("cookie banner vertical occlusion when available height is insufficient", () => {
  for (const locale of ACTIVE_LOCALES) {
    for (const route of ["/privacy", "/contact"] as const) {
      test(`keeps description text and all controls unoccluded at 320x568 24px (${locale} ${route}, first-visit expanded, save, and footer-reopen expanded)`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 320, height: 568 });
        const { cookie, theme } = getLocaleMessages(locale);
        await page.goto(localizePath(locale, route));
        const banner = page.getByRole("region", { name: cookie.title });
        await expect(banner).toBeVisible();
        await expect(
          page.getByRole("button", { name: theme.switchToSystem }),
        ).toBeEnabled();

        await page.evaluate(() => {
          document.documentElement.style.fontSize = "24px";
        });

        // 首访展开偏好面板，验证说明文字每一行与全部控件未被页头遮挡。
        await banner.getByRole("button", { name: cookie.customize }).click();
        const analyticsCheckbox = banner.getByRole("checkbox", {
          name: cookie.analytics,
        });
        await expect(analyticsCheckbox).toBeVisible();
        await assertBannerDescriptionAndControlsReadable(
          page,
          `${locale} ${route} 320x568 24px first-visit expanded`,
        );

        // 勾选并保存偏好。
        await analyticsCheckbox.check();
        await banner.getByRole("button", { name: cookie.saveChoices }).click();
        await expect(banner).toBeHidden();

        // 从页脚重开同意卡片并再次展开，验证同样完全可读且可键盘操作。
        await page.getByRole("button", { name: cookie.settings }).click();
        await expect(banner).toBeVisible();
        const customizeButton = banner.getByRole("button", {
          name: cookie.customize,
        });
        await expect(customizeButton).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(
          banner.getByRole("checkbox", { name: cookie.advertising }),
        ).toBeVisible();

        await assertBannerDescriptionAndControlsReadable(
          page,
          `${locale} ${route} 320x568 24px footer-reopen expanded`,
        );
      });
    }
  }

  // 覆盖 480 临界上下（479 / 481）、568 与更高视口，以及 320 / 390 宽度和 20px / 24px 根字号。
  const MATRIX_CASES = [
    { width: 320, height: 479, fontSize: 20 },
    { width: 320, height: 481, fontSize: 24 },
    { width: 390, height: 481, fontSize: 24 },
    { width: 390, height: 568, fontSize: 24 },
    { width: 320, height: 568, fontSize: 20 },
    { width: 390, height: 720, fontSize: 24 },
  ] as const;

  for (const locale of ACTIVE_LOCALES) {
    test(`keeps expanded banner readable across height/width/font-size matrix (${locale})`, async ({
      page,
    }) => {
      const { cookie, theme } = getLocaleMessages(locale);
      await page.goto(localizePath(locale, "/privacy"));
      const banner = page.getByRole("region", { name: cookie.title });
      await expect(banner).toBeVisible();
      await expect(
        page.getByRole("button", { name: theme.switchToSystem }),
      ).toBeEnabled();

      await banner.getByRole("button", { name: cookie.customize }).click();
      await expect(
        banner.getByRole("checkbox", { name: cookie.analytics }),
      ).toBeVisible();

      for (const scenario of MATRIX_CASES) {
        await page.setViewportSize({
          width: scenario.width,
          height: scenario.height,
        });
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${size}px`;
        }, scenario.fontSize);

        await assertBannerDescriptionAndControlsReadable(
          page,
          `${locale} ${scenario.width}x${scenario.height} ${scenario.fontSize}px expanded`,
        );
      }
    });
  }

  test("dynamically adapts to extra-long description copy without relying on language or fixed height", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 640 });
    const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
    await page.goto(localizePath(DEFAULT_LOCALE, "/privacy"));
    const banner = page.getByRole("region", { name: cookie.title });
    await expect(banner).toBeVisible();
    await expect(
      page.getByRole("button", { name: theme.switchToSystem }),
    ).toBeEnabled();

    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeVisible();

    // 注入超长说明文案使展开后的卡片高度超过 640px 视口剩余空间，验证自动切入文档流且全文可读。
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
      const paragraph = document.querySelector<HTMLParagraphElement>(
        "[data-cookie-banner] p",
      );
      const link = paragraph?.querySelector("a");
      if (paragraph && link) {
        const extra =
          "We use essential cookies to keep this site working, and optional analytics and advertising cookies to measure performance, diagnose delivery issues, and tailor B2B product guidance across regions. ";
        paragraph.firstChild!.textContent = extra.repeat(4);
      }
    });

    await assertBannerDescriptionAndControlsReadable(
      page,
      "long-copy 390x640 20px expanded",
    );
  });

  test("transitions cleanly between sticky and flow layouts across viewport resize and expand/collapse", async ({
    page,
  }) => {
    const locale = SECOND_LOCALE ?? DEFAULT_LOCALE;
    const { cookie, theme } = getLocaleMessages(locale);
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto(localizePath(locale, "/privacy"));
    const banner = page.getByRole("region", { name: cookie.title });
    await expect(banner).toBeVisible();
    await expect(
      page.getByRole("button", { name: theme.switchToSystem }),
    ).toBeEnabled();

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "24px";
    });

    // 760px 高度下折叠与展开都能与页头共存，保持粘性布局。
    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(() => ({
          headerPos: getComputedStyle(document.querySelector("body > header")!)
            .position,
          bannerPos: getComputedStyle(
            document.querySelector("[data-cookie-banner]")!,
          ).position,
        })),
      )
      .toEqual({ headerPos: "sticky", bannerPos: "sticky" });

    // 缩小视口高度到 568px：页头与展开卡片放不下，动态回落到正常文档流，全文无遮挡。
    await page.setViewportSize({ width: 320, height: 568 });
    await expect
      .poll(() =>
        page.evaluate(() => ({
          headerPos: getComputedStyle(document.querySelector("body > header")!)
            .position,
          bannerPos: getComputedStyle(
            document.querySelector("[data-cookie-banner]")!,
          ).position,
          bannerHeightVar: getComputedStyle(document.documentElement)
            .getPropertyValue("--cookie-banner-height")
            .trim(),
        })),
      )
      .toEqual({
        headerPos: "relative",
        bannerPos: "static",
        bannerHeightVar: "0px",
      });

    await assertBannerDescriptionAndControlsReadable(
      page,
      `${locale} resized 320x568 24px expanded`,
    );

    // 收起「自定义」面板后卡片变矮，能重新与页头共存，恢复粘性布局。
    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeHidden();

    await expect
      .poll(() =>
        page.evaluate(() => ({
          headerPos: getComputedStyle(document.querySelector("body > header")!)
            .position,
          bannerPos: getComputedStyle(
            document.querySelector("[data-cookie-banner]")!,
          ).position,
        })),
      )
      .toEqual({ headerPos: "sticky", bannerPos: "sticky" });

    // 再次展开并拉高视口回到 760px：应切回粘性布局。
    await banner.getByRole("button", { name: cookie.customize }).click();
    await page.setViewportSize({ width: 320, height: 760 });
    await expect
      .poll(() =>
        page.evaluate(() => ({
          headerPos: getComputedStyle(document.querySelector("body > header")!)
            .position,
          bannerPos: getComputedStyle(
            document.querySelector("[data-cookie-banner]")!,
          ).position,
        })),
      )
      .toEqual({ headerPos: "sticky", bannerPos: "sticky" });
  });
});
