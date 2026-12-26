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

interface InquiryTabStopResult {
  label: string;
  tag: string;
  inViewport: boolean;
  hitSelf: boolean;
  hitInHeader: boolean;
  hitInBanner: boolean;
}

interface LayoutMeasurements {
  headerHeight: number;
  bannerHeight: number;
  bottomOffset: number;
  rootFontSize: number;
}

async function measureLayoutHeights(page: Page): Promise<LayoutMeasurements> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("body > header");
    const banner = document.querySelector<HTMLElement>("[data-cookie-banner]");
    if (!header || !banner) {
      throw new Error("Header or cookie banner element not found");
    }
    return {
      headerHeight: header.getBoundingClientRect().height,
      bannerHeight: banner.getBoundingClientRect().height,
      bottomOffset:
        Number.parseFloat(getComputedStyle(banner).marginBottom) || 0,
      rootFontSize:
        Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ) || 16,
    };
  });
}

// 从页面顶部开始真实按 Tab 依次进入询盘表单字段，验证在不关闭同意卡片时，
// 每个获焦字段都落在视窗内且通过中心命中测试（未被页头或同意卡片遮挡）。
async function assertInquiryFieldsReachableByTab(
  page: Page,
  contextLabel: string,
) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    window.scrollTo(0, 0);
  });

  const stops: InquiryTabStopResult[] = [];
  let enteredInquiry = false;

  for (let press = 0; press < 80; press += 1) {
    await page.keyboard.press("Tab");
    const step = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) {
        return { inInquiry: false, isSubmit: false, result: null };
      }
      const inInquiry = element.closest("#inquiry") !== null;
      if (!inInquiry) {
        return { inInquiry: false, isSubmit: false, result: null };
      }
      const header = document.querySelector<HTMLElement>("body > header");
      const banner = document.querySelector<HTMLElement>(
        "[data-cookie-banner]",
      );
      const rect = element.getBoundingClientRect();
      const left = Math.max(rect.left, 0);
      const right = Math.min(rect.right, window.innerWidth);
      const top = Math.max(rect.top, 0);
      const bottom = Math.min(rect.bottom, window.innerHeight);
      // 浏览器按 Tab 聚焦多行 textarea 时可能只将其上半部分滚入视口；
      // 要求至少有一个完整可操作高度（>= min(自身高度, 24px)）落在视口内，且可见区域中心命中控件自身。
      const inViewport =
        right - left >= 1 && bottom - top >= Math.min(rect.height, 24) - 1;
      const hit = inViewport
        ? document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        : null;
      const hitSelf =
        hit !== null &&
        (element.contains(hit) ||
          (element.closest("label")?.contains(hit) ?? false));
      const hitInHeader =
        hit !== null && header !== null && header.contains(hit);
      const hitInBanner =
        hit !== null && banner !== null && banner.contains(hit);

      return {
        inInquiry: true,
        isSubmit:
          element.tagName === "BUTTON" &&
          element.getAttribute("type") === "submit",
        result: {
          label:
            element.getAttribute("name") ||
            element.id ||
            element.textContent?.trim() ||
            element.tagName,
          tag: element.tagName,
          inViewport,
          hitSelf,
          hitInHeader,
          hitInBanner,
        },
      };
    });

    if (step.inInquiry && step.result) {
      enteredInquiry = true;
      stops.push(step.result);
      if (step.isSubmit) break;
    } else if (enteredInquiry) {
      break;
    }
  }

  expect(
    stops.length,
    `${contextLabel} 应能通过 Tab 访问询盘表单字段`,
  ).toBeGreaterThanOrEqual(4);
  expect(
    stops.some((stop) => stop.tag === "INPUT"),
    `${contextLabel} 应包含可聚焦输入框`,
  ).toBe(true);
  expect(
    stops.some((stop) => stop.tag === "TEXTAREA"),
    `${contextLabel} 应包含可聚焦文本域`,
  ).toBe(true);
  expect(
    stops.some((stop) => stop.tag === "BUTTON"),
    `${contextLabel} 应包含可聚焦提交按钮`,
  ).toBe(true);

  for (const stop of stops) {
    const detail = `${contextLabel} -> inquiry field "${stop.label}" (${stop.tag})`;
    expect(stop.inViewport, detail).toBe(true);
    expect(stop.hitInHeader, detail).toBe(false);
    expect(stop.hitInBanner, detail).toBe(false);
    expect(stop.hitSelf, detail).toBe(true);
  }
}

test.describe("cookie banner vertical occlusion when available height is insufficient", () => {
  for (const locale of ACTIVE_LOCALES) {
    test(`switches to flow layout and keeps inquiry fields Tab-reachable at exact sum and narrow-slit heights (${locale})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const { cookie, theme } = getLocaleMessages(locale);
      await page.goto(localizePath(locale, "/contact"));
      const banner = page.getByRole("region", { name: cookie.title });
      await expect(banner).toBeVisible();
      await expect(
        page.getByRole("button", { name: theme.switchToSystem }),
      ).toBeEnabled();

      await page.evaluate(() => {
        document.documentElement.style.fontSize = "24px";
      });

      await banner.getByRole("button", { name: cookie.customize }).click();
      await expect(
        banner.getByRole("checkbox", { name: cookie.analytics }),
      ).toBeVisible();

      const { headerHeight, bannerHeight, bottomOffset } =
        await measureLayoutHeights(page);
      const exactSumHeight = Math.ceil(
        headerHeight + bannerHeight + bottomOffset,
      );

      // 分别在「刚好等于页头+展开卡片高度和」及「仅多出 48px 细缝」两处验证：
      // 必须回落到普通流，且用户无需先关闭 Cookie 卡片即可真实 Tab 操作全部询盘字段。
      for (const extraHeight of [0, 48] as const) {
        const viewportHeight = exactSumHeight + extraHeight;
        await page.setViewportSize({ width: 320, height: viewportHeight });

        await expect
          .poll(() =>
            page.evaluate(() => ({
              headerPos: getComputedStyle(
                document.querySelector("body > header")!,
              ).position,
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

        const label = `${locale} /contact 320x${viewportHeight} (+${extraHeight}px) 24px expanded`;
        await assertBannerDescriptionAndControlsReadable(page, label);
        await assertInquiryFieldsReachableByTab(page, label);
      }
    });
  }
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
    await page.setViewportSize({ width: 320, height: 1200 });
    await page.goto(localizePath(locale, "/contact"));
    const banner = page.getByRole("region", { name: cookie.title });
    await expect(banner).toBeVisible();
    await expect(
      page.getByRole("button", { name: theme.switchToSystem }),
    ).toBeEnabled();

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "24px";
    });

    // 先按当前站点实际文案测量折叠与展开高度，动态选出对应窗口高度，避免合法长文案派生站误红。
    const collapsedMetrics = await measureLayoutHeights(page);

    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeVisible();
    const expandedMetrics = await measureLayoutHeights(page);

    const minContentHeight = expandedMetrics.rootFontSize * 12;
    const collapsedStickyThreshold = Math.ceil(
      collapsedMetrics.headerHeight +
        collapsedMetrics.bannerHeight +
        collapsedMetrics.bottomOffset +
        minContentHeight,
    );
    const expandedStickyThreshold = Math.ceil(
      expandedMetrics.headerHeight +
        expandedMetrics.bannerHeight +
        expandedMetrics.bottomOffset +
        minContentHeight,
    );
    expect(expandedStickyThreshold).toBeGreaterThan(
      collapsedStickyThreshold + 16,
    );

    // 足够高时（超出展开阈值 64px）：展开态保持粘性布局，且卡片与询盘表单均可操作。
    const comfortableExpandedHeight = expandedStickyThreshold + 64;
    await page.setViewportSize({
      width: 320,
      height: comfortableExpandedHeight,
    });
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

    await assertInquiryFieldsReachableByTab(
      page,
      `${locale} sticky 320x${comfortableExpandedHeight} 24px expanded`,
    );

    // 处于「折叠够放、展开不够放」的中间高度：展开态动态回落到正常文档流，全文无遮挡。
    const midHeight = Math.floor(
      (collapsedStickyThreshold + expandedStickyThreshold) / 2,
    );
    await page.setViewportSize({ width: 320, height: midHeight });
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
      `${locale} resized 320x${midHeight} 24px expanded`,
    );

    // 在同一中间高度收起「自定义」面板后卡片变矮，留出足够正文空间，自动恢复粘性布局。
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

    // 再次展开并拉高视口回到 comfortableExpandedHeight：应切回粘性布局。
    await banner.getByRole("button", { name: cookie.customize }).click();
    await page.setViewportSize({
      width: 320,
      height: comfortableExpandedHeight,
    });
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

  test("switches between sticky and flow at the same viewport height for controlled short vs long derived copy", async ({
    page,
  }) => {
    const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
    await page.setViewportSize({ width: 320, height: 1200 });
    await page.goto(localizePath(DEFAULT_LOCALE, "/privacy"));
    const banner = page.getByRole("region", { name: cookie.title });
    await expect(banner).toBeVisible();
    await expect(
      page.getByRole("button", { name: theme.switchToSystem }),
    ).toBeEnabled();

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "24px";
    });
    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeVisible();

    const setBannerCopy = async (text: string) => {
      await page.evaluate((copy) => {
        const paragraph = document.querySelector<HTMLParagraphElement>(
          "[data-cookie-banner] p",
        );
        if (paragraph?.firstChild) {
          paragraph.firstChild.textContent = copy;
        }
      }, text);
    };

    const shortCopy = "We use cookies. ";
    const longCopy =
      "We use essential cookies to keep this site working, and optional analytics and advertising cookies to measure performance, diagnose delivery issues, and tailor B2B product guidance across regions. ".repeat(
        3,
      );

    // 受控短文案：依据实测高度选定足够共存的窗口，验证保持 sticky。
    await setBannerCopy(shortCopy);
    const shortMetrics = await measureLayoutHeights(page);
    const fixedHeight = Math.ceil(
      shortMetrics.headerHeight +
        shortMetrics.bannerHeight +
        shortMetrics.bottomOffset +
        shortMetrics.rootFontSize * 12 +
        48,
    );
    await page.setViewportSize({ width: 320, height: fixedHeight });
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

    // 同一窗口高度下切换为受控长文案：空间不足，自动切入 flow 且说明与控件均无遮挡。
    await setBannerCopy(longCopy);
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
      `controlled-long-copy 320x${fixedHeight} 24px expanded`,
    );

    // 同一窗口高度下恢复受控短文案：自动切回 sticky。
    await setBannerCopy(shortCopy);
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
