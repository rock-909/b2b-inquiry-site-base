import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const CONTACT_PATH = localizePath(DEFAULT_LOCALE, "/contact");

// 横幅只在构建时配置了 GA 才渲染；E2E 构建用假 ID 打开它。
test.use({ viewport: { width: 390, height: 844 } });

test("the open mobile menu covers the cookie banner", async ({ page }) => {
  await page.goto("/");
  const { cookie, accessibility } = getLocaleMessages(DEFAULT_LOCALE);
  // 模态菜单打开后页面其余部分被 aria-hidden，定位横幅需要 includeHidden。
  const banner = page.getByRole("region", {
    name: cookie.title,
    includeHidden: true,
  });
  await expect(banner).toBeVisible();

  await getHeaderMobileMenuButton(page).click();
  await expect(
    page.getByRole("dialog", { name: accessibility.mobileNavigation }),
  ).toBeVisible();

  // 菜单打开时，横幅中心点处最上层的元素必须是菜单或遮罩，而不是横幅本身。
  await expect
    .poll(() =>
      banner.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return hit !== null && element.contains(hit);
      }),
    )
    .toBe(false);
});

test.describe("on a small phone", () => {
  // 360×640 上首页一屏放不下页脚：Tab 到页脚链接时浏览器要滚动，滚动落点不能停在卡片后面。
  test.use({ viewport: { width: 360, height: 640 } });

  test("on a first visit, every Tab stop up to the footer links stays clear of the cookie card", async ({
    page,
  }) => {
    await page.goto("/");
    const { cookie } = getLocaleMessages(DEFAULT_LOCALE);
    await expect(
      page.getByRole("region", { name: cookie.title }),
    ).toBeVisible();

    // 每按一次 Tab：焦点元素中心点处最上层的元素必须是它自己（没被卡片或页头盖住）。
    const stops: { name: string; inFooter: boolean; visible: boolean }[] = [];
    for (let press = 0; press < 60; press += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const element = document.activeElement;
        // 焦点进入同意卡片，说明页面里的停点已经走完（不能用泛化的 [role="region"]，以免被顶部语言建议条提前截断）。
        if (!(element instanceof HTMLElement)) return null;
        if (element.closest("[data-cookie-banner]")) return null;
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          name:
            element.getAttribute("aria-label") ??
            element.textContent?.trim() ??
            element.tagName,
          inFooter: element.closest("footer") !== null,
          visible: hit !== null && element.contains(hit),
        };
      });
      if (stop === null) break;
      stops.push(stop);
    }

    expect(stops.filter((stop) => stop.inFooter).length).toBeGreaterThan(0);
    expect(
      stops.filter((stop) => !stop.visible).map((stop) => stop.name),
    ).toEqual([]);
  });
});

test("withdrawing consent in cookie settings removes GA cookies", async ({
  page,
  context,
  baseURL,
}) => {
  // gtag 不得真正联网：所有 Google 请求就地中止，GA cookie 由用例自己种下。
  await page.route(/googletagmanager\.com|google-analytics\.com/u, (route) =>
    route.abort(),
  );
  // 裸 localhost 存不了 Domain cookie；*.localhost 同样解析到回环地址，借子域名覆盖 GA 的两种写法。
  const site = new URL(baseURL!);
  if (site.hostname === "localhost") site.hostname = "www.site.localhost";
  const parentDomain = site.hostname.replace(/^[^.]+\./u, ".");
  await page.goto(site.href);
  const { cookie } = getLocaleMessages(DEFAULT_LOCALE);
  await page.getByRole("button", { name: cookie.acceptAll }).click();

  // GA 默认写在可写的最高一级域名上（Domain=.example.com），也可能是仅主机形式；两种都种。
  await context.addCookies(
    ["_ga", "_ga_E2ETEST000"].flatMap((name) => [
      { name, value: "GA1.1.1.1", url: site.origin },
      { name, value: "GA1.1.1.1", domain: parentDomain, path: "/" },
    ]),
  );
  const gaCookies = async () =>
    (await context.cookies())
      .filter(({ name }) => name === "_ga" || name.startsWith("_ga_"))
      .map(({ name, domain }) => `${name}@${domain}`);
  expect(await gaCookies()).toHaveLength(4);

  await page.getByRole("button", { name: cookie.settings }).click();
  await expect(page.getByRole("region", { name: cookie.title })).toBeVisible();
  await expect.poll(gaCookies).toEqual([]);
});

test.describe("on a laptop-sized window", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("the open cookie card leaves the contact submit button clickable", async ({
    page,
  }) => {
    await page.goto("/contact");
    const { cookie } = getLocaleMessages(DEFAULT_LOCALE);
    const banner = page.getByRole("region", { name: cookie.title });
    await banner.getByRole("button", { name: cookie.customize }).click();
    await expect(
      banner.getByRole("checkbox", { name: cookie.analytics }),
    ).toBeVisible();

    // 不滚动、不关闭卡片：提交按钮中心点处最上层的元素必须是按钮本身。
    const submit = page.locator("#inquiry button[type=submit]");
    await expect
      .poll(() =>
        submit.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return hit !== null && element.contains(hit);
        }),
      )
      .toBe(true);
  });
});

// 首页较短，页脚贴在窗口底部。同意卡片若在客户端才出现、再把高度加到页脚上，
// 页脚会整体上移（曾测得手机 CLS 0.08、桌面 0.045）。首访和回访都不能有这次位移。
const FOOTER_SHIFT_VIEWPORTS = [
  { name: "phone", viewport: { width: 390, height: 844 } },
  { name: "desktop", viewport: { width: 1350, height: 940 } },
] as const;

interface LayoutShift {
  value: number;
  sources: string[];
}

type ShiftWindow = Window & { layoutShifts?: LayoutShift[] };

// 页面脚本运行前装好观察器，把每次 layout-shift 记到 window 上（每次加载重新开始）。
function recordLayoutShifts() {
  const shifts: LayoutShift[] = [];
  (window as ShiftWindow).layoutShifts = shifts;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & {
      value: number;
      sources?: { node?: Node | null }[];
    })[]) {
      shifts.push({
        value: entry.value,
        sources: (entry.sources ?? []).map(
          (source) => source.node?.nodeName ?? "unknown",
        ),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });
}

// 等两帧和一个任务，让最近一次布局的记录送达观察器，再取出全部记录。
function readLayoutShifts(): Promise<LayoutShift[]> {
  return new Promise((resolve) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        setTimeout(() => resolve((window as ShiftWindow).layoutShifts ?? [])),
      ),
    );
  });
}

for (const { name, viewport } of FOOTER_SHIFT_VIEWPORTS) {
  test.describe(`home page layout on ${name}`, () => {
    test.use({ viewport });

    test("nothing shifts on a first visit with the cookie card or on a returning visit", async ({
      page,
    }) => {
      const messages = getLocaleMessages(DEFAULT_LOCALE);
      const banner = page.getByRole("region", { name: messages.cookie.title });
      const themeButton = page.getByRole("button", {
        name: messages.theme.switchToSystem,
      });
      const readShifts = () => page.evaluate(readLayoutShifts);
      const totalShift = (shifts: LayoutShift[]) =>
        shifts.reduce((sum, shift) => sum + shift.value, 0);

      await page.addInitScript(recordLayoutShifts);
      await page.goto("/");
      await expect(banner).toBeVisible();
      // 等客户端接管（主题按钮在 hydration 后启用），卡片此时已按存储状态定下来。
      await expect(themeButton).toBeEnabled();
      const firstVisit = await readShifts();
      expect(totalShift(firstVisit), JSON.stringify(firstVisit)).toBeLessThan(
        0.01,
      );

      await banner
        .getByRole("button", { name: messages.cookie.rejectAll })
        .click();
      await page.reload();
      await expect(themeButton).toBeEnabled();
      await expect(banner).toBeHidden();
      const returningVisit = await readShifts();
      expect(
        totalShift(returningVisit),
        JSON.stringify(returningVisit),
      ).toBeLessThan(0.01);
    });

    // 同意版本升级后，回访者存着旧版本记录：客户端读到后会丢弃它并重新显示卡片，
    // 预绘制脚本必须同样把它当作无效记录，让卡片从首帧占位。
    test("nothing shifts on a returning visit with an older consent version stored", async ({
      page,
    }) => {
      const messages = getLocaleMessages(DEFAULT_LOCALE);
      const banner = page.getByRole("region", { name: messages.cookie.title });
      const themeButton = page.getByRole("button", {
        name: messages.theme.switchToSystem,
      });

      await page.addInitScript(() => {
        // 版本 2 的记录还没有 advertising 字段。
        window.localStorage.setItem(
          "cookie-consent",
          JSON.stringify({
            consent: { necessary: true, analytics: true },
            updatedAt: "2026-01-01T00:00:00.000Z",
            version: 2,
          }),
        );
      });
      await page.addInitScript(recordLayoutShifts);
      await page.goto("/");
      await expect(themeButton).toBeEnabled();
      await expect(banner).toBeVisible();
      // 控制器读过存储并删掉了旧记录，卡片的去留此时已定。
      await expect
        .poll(() =>
          page.evaluate(() => window.localStorage.getItem("cookie-consent")),
        )
        .toBeNull();
      const shifts = await page.evaluate(readLayoutShifts);
      const total = shifts.reduce((sum, shift) => sum + shift.value, 0);
      expect(total, JSON.stringify(shifts)).toBeLessThan(0.01);
    });
  });
}

// Workers 流式输出 HTML，浏览器可能在页脚已到、同意卡片还没到时先绘制一帧。
// 这里用本地代理把首页 HTML 在 </footer> 之后切成两块、间隔发送，复现那一帧。
test.describe("home page streamed in two chunks split after the footer", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  let proxy: Server;
  let proxyUrl = "";

  test.beforeAll(async () => {
    const upstream = String(test.info().project.use.baseURL);
    proxy = createServer(async (request, response) => {
      const upstreamResponse = await fetch(
        new URL(request.url ?? "/", upstream),
        {
          headers: { accept: request.headers.accept ?? "*/*" },
          redirect: "manual",
        },
      );
      const body = Buffer.from(await upstreamResponse.arrayBuffer());
      const headers: Record<string, string> = {};
      upstreamResponse.headers.forEach((value, key) => {
        if (
          !["content-length", "content-encoding", "transfer-encoding"].includes(
            key,
          )
        ) {
          headers[key] = value;
        }
      });
      response.writeHead(upstreamResponse.status, headers);
      const html = body.toString("utf8");
      const split = html.indexOf("</footer>");
      if (request.url !== "/" || split === -1) {
        response.end(body);
        return;
      }
      const cut = split + "</footer>".length;
      response.write(html.slice(0, cut));
      await new Promise((resolve) => setTimeout(resolve, 500));
      response.end(html.slice(cut));
    });
    await new Promise<void>((resolve) => proxy.listen(0, "localhost", resolve));
    proxyUrl = `http://localhost:${(proxy.address() as AddressInfo).port}`;
  });

  test.afterAll(async () => {
    await new Promise((resolve) => proxy.close(resolve));
  });

  test("the footer does not shift when the cookie card arrives in the second chunk", async ({
    page,
  }) => {
    const messages = getLocaleMessages(DEFAULT_LOCALE);
    await page.addInitScript(recordLayoutShifts);
    await page.goto(`${proxyUrl}/`);
    await expect(
      page.getByRole("region", { name: messages.cookie.title }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: messages.theme.switchToSystem }),
    ).toBeEnabled();
    const shifts = await page.evaluate(readLayoutShifts);
    const total = shifts.reduce((sum, shift) => sum + shift.value, 0);
    expect(total, JSON.stringify(shifts)).toBeLessThan(0.01);
  });
});

async function assertShortViewportTabTraversal(
  page: import("@playwright/test").Page,
) {
  const obscuredStops: string[] = [];
  let reachedMain = false;
  let reachedFooter = false;
  let reachedBanner = false;

  for (let press = 0; press < 80; press += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || focused === document.body) {
        return null;
      }
      const rects = Array.from(focused.getClientRects());
      const boxes =
        rects.length > 0 ? rects : [focused.getBoundingClientRect()];
      const unoccluded = boxes.some((rect) => {
        const left = Math.max(rect.left, 0);
        const right = Math.min(rect.right, window.innerWidth);
        const top = Math.max(rect.top, 0);
        const bottom = Math.min(rect.bottom, window.innerHeight);
        if (right - left < 1 || bottom - top < 1) return false;
        const hit = document.elementFromPoint(
          (left + right) / 2,
          (top + bottom) / 2,
        );
        return hit !== null && focused.contains(hit);
      });
      return {
        inMain: focused.closest("main") !== null,
        inFooter: focused.closest("footer") !== null,
        inBanner: focused.closest("[data-cookie-banner]") !== null,
        name: `${focused.tagName} ${focused.getAttribute("aria-label") || focused.getAttribute("name") || focused.textContent?.trim() || ""}`,
        unoccluded,
      };
    });
    if (!stop) continue;
    if (stop.inMain) reachedMain = true;
    if (stop.inFooter) reachedFooter = true;
    if (stop.inBanner) reachedBanner = true;
    if (!stop.unoccluded) obscuredStops.push(stop.name);
    if (reachedBanner && !stop.inBanner) break;
  }

  expect(reachedMain).toBe(true);
  expect(reachedFooter).toBe(true);
  expect(reachedBanner).toBe(true);
  expect(obscuredStops).toEqual([]);
}

test.describe("short-viewport usability and normal-height preservation", () => {
  for (const viewport of [
    // 640x360 等效 1280x720 下 200% 缩放；568x320 为低高度横屏手机。
    { name: "640x360 (200% zoom equivalent)", width: 640, height: 360 },
    { name: "568x320 (short landscape mobile)", width: 568, height: 320 },
  ] as const) {
    test(`unsticks header and cookie banner at ${viewport.name} so preferences, form, and Tab focus stay unoccluded`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.goto(CONTACT_PATH);
      const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
      const banner = page.getByRole("region", { name: cookie.title });
      await expect(banner).toBeVisible();
      await expect(
        page.getByRole("button", { name: theme.switchToSystem }),
      ).toBeEnabled();

      // 首访不抢焦：初始加载后焦点不应落入同意卡片。
      const initialFocusInBanner = await page.evaluate(
        () => document.activeElement?.closest("[data-cookie-banner]") !== null,
      );
      expect(initialFocusInBanner).toBe(false);

      await expect
        .poll(() =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--cookie-banner-height")
              .trim(),
          ),
        )
        .toBe("0px");

      const layout = await page.evaluate(() => {
        const html = getComputedStyle(document.documentElement);
        const header = getComputedStyle(document.querySelector("header")!);
        const bannerEl = document.querySelector<HTMLElement>(
          "[data-cookie-banner]",
        )!;
        const bannerStyle = getComputedStyle(bannerEl);
        return {
          headerPosition: header.position,
          bannerPosition: bannerStyle.position,
          bannerOverflowY: bannerStyle.overflowY,
          bannerMarginTop: bannerStyle.marginTop,
          scrollPaddingTop: html.scrollPaddingTop,
          scrollPaddingBottom: html.scrollPaddingBottom,
          hasHorizontalOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
        };
      });

      expect(layout.headerPosition).toBe("relative");
      expect(layout.bannerPosition).toBe("static");
      expect(layout.bannerOverflowY).toBe("visible");
      expect(layout.bannerMarginTop).toBe("0px");
      expect(layout.scrollPaddingTop).toBe("0px");
      expect(layout.scrollPaddingBottom).toBe("0px");
      expect(layout.hasHorizontalOverflow).toBe(false);

      // 展开偏好设置并验证所有控件可见、可到达，且无嵌套滚动陷阱。
      await banner.getByRole("button", { name: cookie.customize }).click();
      const analyticsCheckbox = banner.getByRole("checkbox", {
        name: cookie.analytics,
      });
      const advertisingCheckbox = banner.getByRole("checkbox", {
        name: cookie.advertising,
      });
      await expect(analyticsCheckbox).toBeVisible();
      await expect(advertisingCheckbox).toBeVisible();

      const expandedMetrics = await page.evaluate(() => {
        const bannerEl = document.querySelector<HTMLElement>(
          "[data-cookie-banner]",
        )!;
        const bannerStyle = getComputedStyle(bannerEl);
        return {
          overflowY: bannerStyle.overflowY,
          hasNestedScrollTrap:
            bannerEl.scrollHeight > bannerEl.clientHeight + 1,
          hasHorizontalOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(expandedMetrics.overflowY).toBe("visible");
      expect(expandedMetrics.hasNestedScrollTrap).toBe(false);
      expect(expandedMetrics.hasHorizontalOverflow).toBe(false);

      const controls = [
        banner.getByRole("link", { name: cookie.learnMore }),
        analyticsCheckbox,
        advertisingCheckbox,
        banner.getByRole("button", { name: cookie.saveChoices }),
        banner.getByRole("button", { name: cookie.customize }),
        banner.getByRole("button", { name: cookie.rejectAll }),
        banner.getByRole("button", { name: cookie.acceptAll }),
      ];
      for (const control of controls) {
        await control.focus();
        const visibleInViewport = await control.evaluate((element) => {
          const rects = Array.from(element.getClientRects());
          const boxes =
            rects.length > 0 ? rects : [element.getBoundingClientRect()];
          return boxes.some((rect) => {
            const left = Math.max(rect.left, 0);
            const right = Math.min(rect.right, window.innerWidth);
            const top = Math.max(rect.top, 0);
            const bottom = Math.min(rect.bottom, window.innerHeight);
            if (right - left < 1 || bottom - top < 1) return false;
            const hit = document.elementFromPoint(
              (left + right) / 2,
              (top + bottom) / 2,
            );
            return hit !== null && element.contains(hit);
          });
        });
        expect(visibleInViewport).toBe(true);
      }

      // 首访按 Tab 依次经过页头、主表单、页脚与同意卡片：
      // 每个获焦控件都必须落在视窗内并通过中心命中测试。
      await page.goto(CONTACT_PATH);
      await expect(banner).toBeVisible();
      await assertShortViewportTabTraversal(page);

      // 切换开关、保存同意、验证持久化，并在两种状态下从页脚重开。
      await banner.getByRole("button", { name: cookie.customize }).click();
      await banner.getByRole("checkbox", { name: cookie.analytics }).check();
      await banner.getByRole("button", { name: cookie.saveChoices }).click();
      await expect(banner).toBeHidden();

      const storedConsent = await page.evaluate(() =>
        JSON.parse(window.localStorage.getItem("cookie-consent") ?? "null"),
      );
      expect(storedConsent?.consent).toEqual({
        necessary: true,
        analytics: true,
        advertising: false,
      });

      await page.getByRole("button", { name: cookie.settings }).click();
      await expect(banner).toBeVisible();
    });

    for (const activation of ["Enter", "click"] as const) {
      test(`reveals and focuses cookie controls when reopened via ${activation} at ${viewport.name} (unselected and saved)`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(CONTACT_PATH);
        const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
        const banner = page.getByRole("region", { name: cookie.title });
        const settingsButton = page.getByRole("button", {
          name: cookie.settings,
        });
        const customizeButton = banner.getByRole("button", {
          name: cookie.customize,
        });
        await expect(banner).toBeVisible();
        await expect(
          page.getByRole("button", { name: theme.switchToSystem }),
        ).toBeEnabled();

        // 首访不抢焦：初始加载后焦点不应落入同意卡片。
        const initialFocusInBanner = await page.evaluate(
          () =>
            document.activeElement?.closest("[data-cookie-banner]") !== null,
        );
        expect(initialFocusInBanner).toBe(false);

        const positionSettingsAtViewportBottom = async (
          expectBannerOffscreenBelow: boolean,
        ) => {
          const state = await settingsButton.evaluate((button, checkBanner) => {
            const buttonRect = button.getBoundingClientRect();
            const targetScrollY =
              window.scrollY + buttonRect.bottom - window.innerHeight + 8;
            window.scrollTo(0, Math.max(0, targetScrollY));
            const afterButton = button.getBoundingClientRect();
            const buttonInViewport =
              afterButton.top >= 0 && afterButton.bottom <= window.innerHeight;
            const hit = buttonInViewport
              ? document.elementFromPoint(
                  afterButton.left + afterButton.width / 2,
                  afterButton.top + afterButton.height / 2,
                )
              : null;
            const bannerEl = document.querySelector<HTMLElement>(
              "[data-cookie-banner]",
            );
            const bannerOffscreenBelow =
              checkBanner && bannerEl !== null
                ? bannerEl.getBoundingClientRect().top >= window.innerHeight
                : null;
            return {
              buttonInViewport,
              buttonHitSelf: hit !== null && button.contains(hit),
              bannerOffscreenBelow,
            };
          }, expectBannerOffscreenBelow);
          expect(state.buttonInViewport).toBe(true);
          expect(state.buttonHitSelf).toBe(true);
          if (expectBannerOffscreenBelow) {
            expect(state.bannerOffscreenBelow).toBe(true);
          }
        };

        const activateSettingsButton = async () => {
          if (activation === "Enter") {
            await settingsButton.evaluate((button) => {
              (button as HTMLElement).focus({ preventScroll: true });
            });
            await page.keyboard.press("Enter");
            return;
          }
          // 鼠标点击：页脚按钮已在视窗下缘且可命中，直接点击触发重开。
          await settingsButton.click();
        };

        const assertFocusedCustomizeInViewportAndOperable = async () => {
          await expect(customizeButton).toBeFocused();
          const state = await customizeButton.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const left = Math.max(rect.left, 0);
            const right = Math.min(rect.right, window.innerWidth);
            const top = Math.max(rect.top, 0);
            const bottom = Math.min(rect.bottom, window.innerHeight);
            const inViewport =
              rect.top >= 0 &&
              rect.bottom <= window.innerHeight &&
              right - left >= 1 &&
              bottom - top >= 1;
            const hit = inViewport
              ? document.elementFromPoint(
                  (left + right) / 2,
                  (top + bottom) / 2,
                )
              : null;
            return {
              inViewport,
              hitSelf: hit !== null && element.contains(hit),
            };
          });
          expect(state.inViewport).toBe(true);
          expect(state.hitSelf).toBe(true);

          // 获焦后按对应方式激活「自定义」，验证分类偏好复选框展开且可见。
          if (activation === "Enter") {
            await page.keyboard.press("Enter");
          } else {
            await customizeButton.click();
          }
          await expect(
            banner.getByRole("checkbox", { name: cookie.analytics }),
          ).toBeVisible();
        };

        // 场景 1：首次未选，把页脚「Cookie settings」滚到视窗下缘、卡片仍在屏外时触发重开。
        await positionSettingsAtViewportBottom(true);
        await activateSettingsButton();
        await assertFocusedCustomizeInViewportAndOperable();

        // 场景 2：已有选择后重开，把页脚「Cookie settings」滚到视窗下缘时触发重开。
        await banner.getByRole("button", { name: cookie.acceptAll }).click();
        await expect(banner).toBeHidden();

        await positionSettingsAtViewportBottom(false);
        await activateSettingsButton();
        await expect(banner).toBeVisible();
        await assertFocusedCustomizeInViewportAndOperable();
      });
    }
  }

  for (const viewport of [
    { name: "narrow mobile (320px)", width: 320, minHeight: 568 },
    { name: "normal desktop (1280px)", width: 1280, minHeight: 800 },
  ] as const) {
    test(`preserves sticky header and cookie banner layout when space is sufficient on ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.minHeight,
      });
      await page.goto(CONTACT_PATH);
      const { cookie, theme } = getLocaleMessages(DEFAULT_LOCALE);
      const banner = page.getByRole("region", { name: cookie.title });
      await expect(banner).toBeVisible();
      await expect(
        page.getByRole("button", { name: theme.switchToSystem }),
      ).toBeEnabled();

      // 按当前站点实际文案渲染后的页头与卡片高度动态确定足以保持粘性布局的最小视口高度，
      // 避免派生站配置更长说明文案时因正确回落文档流而在固定 568px/800px 高度误红。
      const requiredStickyHeight = await page.evaluate(() => {
        const root = document.documentElement;
        const header = document.querySelector<HTMLElement>("body > header");
        const bannerEl = document.querySelector<HTMLElement>(
          "[data-cookie-banner]",
        )!;
        const headerHeight = header ? header.getBoundingClientRect().height : 0;
        const bannerHeight = bannerEl.getBoundingClientRect().height;
        const bottomOffset =
          Number.parseFloat(getComputedStyle(bannerEl).marginBottom) || 0;
        const rootFontSize =
          Number.parseFloat(getComputedStyle(root).fontSize) || 16;
        return Math.ceil(
          headerHeight + bannerHeight + bottomOffset + rootFontSize * 12 + 32,
        );
      });
      const targetHeight = Math.max(viewport.minHeight, requiredStickyHeight);
      if (targetHeight > viewport.minHeight) {
        await page.setViewportSize({
          width: viewport.width,
          height: targetHeight,
        });
      }

      await expect
        .poll(() =>
          page.evaluate(() =>
            Number.parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue(
                "--cookie-banner-height",
              ),
            ),
          ),
        )
        .toBeGreaterThan(0);

      const layout = await page.evaluate(() => {
        const html = getComputedStyle(document.documentElement);
        const header = getComputedStyle(document.querySelector("header")!);
        const bannerEl = document.querySelector<HTMLElement>(
          "[data-cookie-banner]",
        )!;
        const bannerStyle = getComputedStyle(bannerEl);
        return {
          headerPosition: header.position,
          bannerPosition: bannerStyle.position,
          scrollPaddingTop: Number.parseFloat(html.scrollPaddingTop),
          scrollPaddingBottom: Number.parseFloat(html.scrollPaddingBottom),
          hasHorizontalOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
        };
      });

      expect(layout.headerPosition).toBe("sticky");
      expect(layout.bannerPosition).toBe("sticky");
      expect(layout.scrollPaddingTop).toBeGreaterThan(0);
      expect(layout.scrollPaddingBottom).toBeGreaterThan(0);
      expect(layout.hasHorizontalOverflow).toBe(false);

      await banner.getByRole("button", { name: cookie.customize }).click();
      await expect(
        banner.getByRole("checkbox", { name: cookie.analytics }),
      ).toBeVisible();
      const overflowAfterExpand = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(overflowAfterExpand).toBe(false);
    });
  }
});
