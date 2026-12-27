/* eslint-disable security/detect-non-literal-fs-filename -- 仅写入 OS 临时隔离构建目录内的测试配置与词典 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import {
  prepareTurnstileLiveBuild,
  resolveInstalledNextCli,
  type TurnstileLiveBuildHandle,
} from "./helpers/turnstile-live-build";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
} from "./site-page-cases";

const REPO_ROOT = join(__dirname, "../..");
const HOME_PATH = localizePath(DEFAULT_LOCALE, "/");
const CONTACT_PATH = localizePath(DEFAULT_LOCALE, "/contact");
const PRIVACY_PATH = localizePath(DEFAULT_LOCALE, "/privacy");
const DEFAULT_MESSAGES = getLocaleMessages(DEFAULT_LOCALE);
const SECONDARY_LOCALE =
  LOCALES_CONFIG.locales.find((locale) => locale !== DEFAULT_LOCALE) ?? null;

const GROUP_LINK_COUNT = 18;
const TALL_MENU_KEY = "catalog";
const SHORT_MENU_KEY = "quick";

const TALL_MENU_LABEL = "Catalog";
const SHORT_MENU_LABEL = "Quick Links";
const GROUP_A_LABEL = "Primary Series";
const GROUP_B_LABEL = "Secondary Series";
const SHORT_GROUP_LABEL = "Overview";

function padIndex(index: number): string {
  return String(index).padStart(2, "0");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServerReady(baseUrl: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}${HOME_PATH}`);
      if (response.ok) return;
    } catch {
      // 服务器尚未就绪，继续轮询。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for derived-nav fixture server at ${baseUrl}`,
  );
}

function writeDerivedNavigationFixture(buildRoot: string): void {
  const navEntries: [string, string][] = [
    ["catalogMenu", TALL_MENU_LABEL],
    ["catalogGroupA", GROUP_A_LABEL],
    ["catalogGroupB", GROUP_B_LABEL],
    ["quickMenu", SHORT_MENU_LABEL],
    ["quickGroup", SHORT_GROUP_LABEL],
    ["quickPrivacy", "Privacy Overview"],
    ["quickTerms", "Terms Overview"],
  ];

  const groupALinks: { key: string; href: string; messageKey: string }[] = [];
  const groupBLinks: { key: string; href: string; messageKey: string }[] = [];

  for (let i = 1; i <= GROUP_LINK_COUNT; i += 1) {
    const id = padIndex(i);
    const keyA = `catalogA${id}`;
    const keyB = `catalogB${id}`;
    navEntries.push([keyA, `Series A Item ${id}`]);
    navEntries.push([keyB, `Series B Item ${id}`]);
    groupALinks.push({
      key: `series-a-${id}`,
      href: i === GROUP_LINK_COUNT ? "/privacy" : "/terms",
      messageKey: keyA,
    });
    groupBLinks.push({
      key: `series-b-${id}`,
      href: i === GROUP_LINK_COUNT ? "/contact" : "/privacy",
      messageKey: keyB,
    });
  }

  const navMessages = Object.fromEntries(navEntries);

  for (const locale of LOCALES_CONFIG.locales) {
    const messagesPath = join(
      buildRoot,
      "messages",
      "base",
      locale,
      "messages.json",
    );
    const parsed = JSON.parse(readFileSync(messagesPath, "utf8")) as {
      navigation: Record<string, string>;
      languageSuggestion?: {
        label: string;
        message: string;
        switchAction: string;
        dismiss: string;
      };
    };
    parsed.navigation = {
      ...parsed.navigation,
      ...navMessages,
    };
    if (locale === SECONDARY_LOCALE && parsed.languageSuggestion) {
      // 模拟较长的多行折行译文，用于验证放大字号下语言建议条实高扣减。
      parsed.languageSuggestion = {
        ...parsed.languageSuggestion,
        message:
          "Esta página también está disponible en una versión completa traducida al español para compradores industriales internacionales con documentación técnica, especificaciones de productos y formularios de consulta localizados.",
      };
    }
    writeFileSync(messagesPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  }

  const navConfigSource = `import {
  PUBLIC_STATIC_PAGE_DEFINITIONS,
  toNavigationNamespaceKey,
} from "@/config/pages.config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import type { SiteNavigationItem } from "@/config/site-types";

export type { SiteNavigationItem } from "@/config/site-types";

const BASE_ITEMS: readonly SiteNavigationItem[] =
  PUBLIC_STATIC_PAGE_DEFINITIONS.flatMap((definition) =>
    definition.navigationKey && definition.pageType !== "contact"
      ? [
          {
            key: definition.pageType,
            href: PATHS_CONFIG[definition.pageType],
            messageKey: toNavigationNamespaceKey(definition.navigationKey),
          },
        ]
      : [],
  );

export const SINGLE_SITE_NAVIGATION: readonly SiteNavigationItem[] = [
  ...BASE_ITEMS,
  {
    key: ${JSON.stringify(TALL_MENU_KEY)},
    messageKey: "catalogMenu",
    groups: [
      {
        key: "group-a",
        messageKey: "catalogGroupA",
        links: ${JSON.stringify(groupALinks, null, 8)},
      },
      {
        key: "group-b",
        messageKey: "catalogGroupB",
        links: ${JSON.stringify(groupBLinks, null, 8)},
      },
    ],
  },
  {
    key: ${JSON.stringify(SHORT_MENU_KEY)},
    messageKey: "quickMenu",
    groups: [
      {
        key: "quick-group",
        messageKey: "quickGroup",
        links: [
          { key: "quick-privacy", href: "/privacy", messageKey: "quickPrivacy" },
          { key: "quick-terms", href: "/terms", messageKey: "quickTerms" },
        ],
      },
    ],
  },
];
`;

  writeFileSync(
    join(buildRoot, "src", "config", "single-site-navigation.ts"),
    navConfigSource,
    "utf8",
  );
}

async function wheelElementToBottom(
  page: Page,
  element: Locator,
  maxSteps = 40,
): Promise<{
  initialScrollTop: number;
  finalScrollTop: number;
  maxScrollTop: number;
  windowScrollY: number;
}> {
  const box = await element.boundingBox();
  if (!box) {
    throw new Error("Scrollable container has no bounding box");
  }
  const centerX = box.x + Math.min(box.width / 2, 120);
  const centerY = box.y + Math.min(box.height / 2, 120);
  await page.mouse.move(centerX, centerY);

  const initialScrollTop = await element.evaluate((el) => el.scrollTop);
  for (let step = 0; step < maxSteps; step += 1) {
    const state = await element.evaluate((el) => ({
      scrollTop: el.scrollTop,
      maxScrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
    }));
    if (state.maxScrollTop === 0 || state.scrollTop >= state.maxScrollTop - 2) {
      break;
    }
    await page.mouse.wheel(0, 240);
  }

  return element
    .evaluate((el) => ({
      initialScrollTop: 0,
      finalScrollTop: el.scrollTop,
      maxScrollTop: Math.max(0, el.scrollHeight - el.clientHeight),
      windowScrollY: window.scrollY,
    }))
    .then((res) => ({ ...res, initialScrollTop }));
}

async function assertElementInsidePanelViewport(
  element: Locator,
  panelSelector: string,
  label: string,
): Promise<void> {
  const result = await element.evaluate((el, selector) => {
    const rect = el.getBoundingClientRect();
    const panel = el.closest(selector);
    if (!panel) throw new Error(`Panel not found for selector ${selector}`);
    const panelRect = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      top: Number(rect.top.toFixed(2)),
      bottom: Number(rect.bottom.toFixed(2)),
      panelTop: Number(panelRect.top.toFixed(2)),
      panelBottom: Number(panelRect.bottom.toFixed(2)),
      viewportHeight: window.innerHeight,
      hitSelf: hit !== null && el.contains(hit),
    };
  }, panelSelector);

  expect(
    result.top,
    `${label} must be below panel top (${JSON.stringify(result)})`,
  ).toBeGreaterThanOrEqual(result.panelTop - 1);
  expect(
    result.bottom,
    `${label} must be inside viewport (${JSON.stringify(result)})`,
  ).toBeLessThanOrEqual(
    Math.min(result.panelBottom, result.viewportHeight) + 1,
  );
  expect(
    result.hitSelf,
    `${label} must be unobstructed (${JSON.stringify(result)})`,
  ).toBe(true);
}

test.describe("header menu panel vertical scroll on overflowing derived navigation", () => {
  test.describe.configure({ mode: "serial" });

  let buildHandle: TurnstileLiveBuildHandle | null = null;
  let serverProcess: ChildProcess | null = null;
  const fixtureServer = { baseUrl: "" };

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const port = await getFreePort();
    fixtureServer.baseUrl = `http://localhost:${port}`;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      APP_ENV: "preview",
      NEXT_PUBLIC_TEST_MODE: "true",
      NEXT_PUBLIC_BASE_URL: fixtureServer.baseUrl,
      NEXT_PUBLIC_SITE_URL: fixtureServer.baseUrl,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-E2ETEST000",
      RESEND_API_KEY: "",
      AIRTABLE_API_KEY: "",
      NEXT_PUBLIC_SECURITY_MODE: "relaxed",
      SECURITY_HEADERS_ENABLED: "false",
      SKIP_ENV_VALIDATION: "true",
    };

    buildHandle = await prepareTurnstileLiveBuild({
      repoRoot: REPO_ROOT,
      runBuild: ({ buildRoot, distDir }) => {
        writeDerivedNavigationFixture(buildRoot);
        const nextCli = resolveInstalledNextCli(buildRoot);
        const result = spawnSync(
          process.execPath,
          [nextCli, "build", "--turbopack"],
          {
            cwd: buildRoot,
            env: {
              ...env,
              NEXT_DIST_DIR: distDir,
            },
            encoding: "utf8",
          },
        );
        if (result.status !== 0) {
          throw new Error(
            `Derived-nav fixture build failed:\n${result.stdout}\n${result.stderr}`,
          );
        }
      },
    });

    const nextCli = resolveInstalledNextCli(buildHandle.buildRoot);
    serverProcess = spawn(
      process.execPath,
      [nextCli, "start", "-H", "localhost", "-p", String(port)],
      {
        cwd: buildHandle.buildRoot,
        env: {
          ...env,
          NEXT_DIST_DIR: buildHandle.distDir,
        },
        stdio: "pipe",
      },
    );

    await waitForServerReady(fixtureServer.baseUrl);
  });

  test.afterAll(async () => {
    if (serverProcess && !serverProcess.killed) {
      serverProcess.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        serverProcess?.once("exit", () => resolve());
        setTimeout(() => resolve(), 3000);
      });
    }
    buildHandle?.cleanup();
  });

  test.describe("desktop submenu interactions", () => {
    // 桌面滚轮与 hover bridge 必须运行在桌面上下文中，避免 Mobile Safari (isMobile: true) 拒绝 mouse.wheel。
    test.use({
      viewport: { width: 1100, height: 530 },
      isMobile: false,
      hasTouch: false,
    });

    for (const fontSize of [16, 20] as const) {
      test(`desktop submenu scrolls internally at 1100x530 (${fontSize}px font, consent undecided), keeps End focus visible, and activates last link`, async ({
        page,
      }) => {
        await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
          waitUntil: "networkidle",
        });

        if (fontSize !== 16) {
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${size}px`;
          }, fontSize);
        }

        // 同意状态未决：底部 Cookie 横幅应保持可见。
        await expect(page.locator("[data-cookie-banner]")).toBeVisible();

        const trigger = page.locator(
          `header button[data-nav-trigger="${TALL_MENU_KEY}"]`,
        );
        await expect(trigger).toBeVisible();
        await trigger.click();
        await expect(trigger).toHaveAttribute("aria-expanded", "true");

        const outerPanel = page.locator(`#header-nav-panel-${TALL_MENU_KEY}`);
        await expect(outerPanel).toBeVisible();

        // 检查几何尺寸、外层 overflow（必须保持 visible 以免裁切 before:/after:）以及内层滚动容器。
        const metrics = await page.evaluate((menuKey) => {
          const header = document.querySelector<HTMLElement>("body > header");
          const outer = document.getElementById(`header-nav-panel-${menuKey}`);
          const inner = outer?.firstElementChild as HTMLElement | null;
          const links = outer
            ? Array.from(outer.querySelectorAll<HTMLAnchorElement>("a"))
            : [];
          const lastLink = links.at(-1) ?? null;
          if (!header || !outer || !inner || !lastLink) {
            throw new Error("Missing header/panel/link elements");
          }
          const outerStyle = getComputedStyle(outer);
          const beforeStyle = getComputedStyle(outer, "::before");
          const afterStyle = getComputedStyle(outer, "::after");
          const innerStyle = getComputedStyle(inner);
          return {
            viewportHeight: window.innerHeight,
            headerBottom: Number(
              header.getBoundingClientRect().bottom.toFixed(2),
            ),
            outerBottom: Number(
              outer.getBoundingClientRect().bottom.toFixed(2),
            ),
            outerOverflowY: outerStyle.overflowY,
            beforeHeight: Number.parseFloat(beforeStyle.height) || 0,
            afterHeight: Number.parseFloat(afterStyle.height) || 0,
            innerOverflowY: innerStyle.overflowY,
            innerOverscrollY: innerStyle.overscrollBehaviorY,
            innerClientHeight: inner.clientHeight,
            innerScrollHeight: inner.scrollHeight,
            lastLinkInitialBottom: Number(
              lastLink.getBoundingClientRect().bottom.toFixed(2),
            ),
          };
        }, TALL_MENU_KEY);

        expect(
          metrics.outerOverflowY,
          `outer [data-nav-panel] must keep overflowY visible so before:/after: are unclipped (got ${JSON.stringify(metrics)})`,
        ).toBe("visible");
        expect(metrics.beforeHeight).toBeGreaterThanOrEqual(12);
        expect(metrics.afterHeight).toBeGreaterThanOrEqual(400);
        expect(
          metrics.outerBottom,
          `desktop submenu outer panel bottom must fit within viewport (${JSON.stringify(metrics)})`,
        ).toBeLessThanOrEqual(metrics.viewportHeight + 1);
        expect(
          metrics.innerScrollHeight,
          `inner panel must overflow and scroll internally (${JSON.stringify(metrics)})`,
        ).toBeGreaterThan(metrics.innerClientHeight);

        // 在面板上滚动滚轮时应滚动内层容器，不能带动底层页面滚动。
        const scrollContainer = outerPanel.locator("> div").first();
        const wheelResult = await wheelElementToBottom(page, scrollContainer);
        expect(
          wheelResult.finalScrollTop,
          `wheel must scroll inner panel (${JSON.stringify(wheelResult)})`,
        ).toBeGreaterThan(0);
        expect(
          wheelResult.windowScrollY,
          "wheel over submenu panel must not scroll underlying page",
        ).toBe(0);

        // 重置内层滚动到顶部，聚焦首个链接，并验证按 End 键可将末项清晰滚入视口。
        await scrollContainer.evaluate((el) => {
          el.scrollTop = 0;
        });
        const firstLink = outerPanel.locator("a").first();
        const lastLink = outerPanel.locator("a").last();
        await firstLink.focus();
        await expect(firstLink).toBeFocused();

        await page.keyboard.press("End");
        await expect(lastLink).toBeFocused();
        await assertElementInsidePanelViewport(
          lastLink,
          "[data-nav-panel]",
          "End-focused last link",
        );

        // Home 键回到首项，ArrowDown 与 Tab 依次推进焦点并保持在面板可视区域内。
        await page.keyboard.press("Home");
        await expect(firstLink).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(outerPanel.locator("a").nth(1)).toBeFocused();
        await page.keyboard.press("Tab");
        const tabbedLink = outerPanel.locator("a").nth(2);
        await expect(tabbedLink).toBeFocused();
        await assertElementInsidePanelViewport(
          tabbedLink,
          "[data-nav-panel]",
          "Tab-focused link",
        );

        // 按 Escape 关闭面板并将焦点还原到触发按钮。
        await page.keyboard.press("Escape");
        await expect(outerPanel).toBeHidden();
        await expect(trigger).toBeFocused();

        // 重新打开后通过滚轮滚到底部，并真实点击末项触发导航。
        await trigger.click();
        await expect(outerPanel).toBeVisible();
        await wheelElementToBottom(page, scrollContainer);
        await lastLink.click();
        await expect
          .poll(() => new URL(page.url()).pathname)
          .toBe(CONTACT_PATH);
        await expect(outerPanel).toBeHidden();
      });
    }

    test("desktop submenu preserves hover bridge, outside-click dismissal, and compact short menu without scroll distortion", async ({
      page,
    }) => {
      await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
        waitUntil: "networkidle",
      });

      // 1. 短菜单应自然贴合内容高度，无多余滚动条或高度失真。
      const shortTrigger = page.locator(
        `header button[data-nav-trigger="${SHORT_MENU_KEY}"]`,
      );
      await shortTrigger.click();
      const shortPanel = page.locator(`#header-nav-panel-${SHORT_MENU_KEY}`);
      await expect(shortPanel).toBeVisible();

      const shortMetrics = await shortPanel.evaluate((outer) => {
        const inner = outer.firstElementChild as HTMLElement;
        return {
          outerHeight: Number(outer.getBoundingClientRect().height.toFixed(2)),
          innerScrollHeight: inner.scrollHeight,
          innerClientHeight: inner.clientHeight,
        };
      });
      expect(shortMetrics.innerScrollHeight).toBeLessThanOrEqual(
        shortMetrics.innerClientHeight + 1,
      );
      expect(shortMetrics.outerHeight).toBeLessThan(200);

      // 点击面板外部应关闭面板。
      await page.mouse.click(20, 400);
      await expect(shortPanel).toBeHidden();

      // 2. 指针经触发按钮进入面板时，hover bridge 应保持面板展开。
      const triggerBox = await shortTrigger.boundingBox();
      expect(triggerBox).not.toBeNull();
      await page.mouse.move(
        triggerBox!.x + triggerBox!.width / 2,
        triggerBox!.y + triggerBox!.height / 2,
      );
      await expect(shortPanel).toBeVisible();

      const panelBox = await shortPanel.boundingBox();
      expect(panelBox).not.toBeNull();
      // 移入按钮与面板间的垂直空隙（由 ::before hover bridge 覆盖），验证命中目标仍在面板上。
      const bridgeX = triggerBox!.x + triggerBox!.width / 2;
      const bridgeY = panelBox!.y - 4;
      await page.mouse.move(bridgeX, bridgeY);
      const bridgeHitPanel = await page.evaluate(
        ({ x, y, menuKey }) => {
          const panel = document.getElementById(`header-nav-panel-${menuKey}`);
          const hit = document.elementFromPoint(x, y);
          return panel !== null && hit !== null && panel.contains(hit);
        },
        { x: bridgeX, y: bridgeY, menuKey: SHORT_MENU_KEY },
      );
      expect(bridgeHitPanel).toBe(true);

      // 继续移入面板并点击首项，证明 hover bridge 保持面板可交互。
      await shortPanel.locator("a").first().click();
      await expect.poll(() => new URL(page.url()).pathname).toBe(PRIVACY_PATH);
      await expect(shortPanel).toBeHidden();
    });

    test("desktop submenu stays inside viewport and last link passes hit-test with long wrapped LanguageSuggestion at 20px font", async ({
      page,
    }) => {
      test.skip(
        SECONDARY_LOCALE === null,
        "LanguageSuggestion requires at least two configured locales",
      );

      await page.addInitScript((preferredLocale) => {
        window.localStorage.setItem("preferred-locale", preferredLocale);
      }, SECONDARY_LOCALE!);

      await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
        waitUntil: "networkidle",
      });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });

      const suggestionBar = page.locator(
        `#language-suggestion-${SECONDARY_LOCALE}`,
      );
      await expect(suggestionBar).toBeVisible();

      const trigger = page.locator(
        `header button[data-nav-trigger="${TALL_MENU_KEY}"]`,
      );
      await trigger.click();
      const outerPanel = page.locator(`#header-nav-panel-${TALL_MENU_KEY}`);
      await expect(outerPanel).toBeVisible();

      const scrollContainer = outerPanel.locator("> div").first();
      await wheelElementToBottom(page, scrollContainer);

      const metrics = await page.evaluate(
        ({ menuKey, secondaryLocale }) => {
          const bar = document.getElementById(
            `language-suggestion-${secondaryLocale}`,
          );
          const outer = document.getElementById(`header-nav-panel-${menuKey}`);
          if (!bar || !outer) throw new Error("Missing bar or panel");
          return {
            viewportHeight: window.innerHeight,
            barHeight: Number(bar.getBoundingClientRect().height.toFixed(2)),
            outerBottom: Number(
              outer.getBoundingClientRect().bottom.toFixed(2),
            ),
          };
        },
        { menuKey: TALL_MENU_KEY, secondaryLocale: SECONDARY_LOCALE! },
      );

      // 确认长文案确实换行，高度大于单行 2.75rem（20px 字号下为 55px）基线。
      expect(metrics.barHeight).toBeGreaterThan(70);
      expect(
        metrics.outerBottom,
        `submenu panel must stay inside viewport even with wrapped LanguageSuggestion (${JSON.stringify(metrics)})`,
      ).toBeLessThanOrEqual(metrics.viewportHeight + 1);

      const lastLink = outerPanel.locator("a").last();
      await assertElementInsidePanelViewport(
        lastLink,
        "[data-nav-panel]",
        "last link with wrapped LanguageSuggestion",
      );

      await lastLink.click();
      await expect.poll(() => new URL(page.url()).pathname).toBe(CONTACT_PATH);
      await expect(outerPanel).toBeHidden();
    });
  });

  for (const scenario of [
    { name: "portrait 320x568 20px", width: 320, height: 568, fontSize: 20 },
    {
      name: "short landscape 568x320 16px",
      width: 568,
      height: 320,
      fontSize: 16,
    },
  ] as const) {
    test(`mobile no-JS fallback panel scrolls internally on ${scenario.name} and reaches last link and CTA`, async ({
      browser,
      isMobile,
    }) => {
      const context = await browser.newContext({
        javaScriptEnabled: false,
        viewport: { width: scenario.width, height: scenario.height },
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      try {
        if (scenario.fontSize !== 16) {
          await page.route(
            `${fixtureServer.baseUrl}${HOME_PATH}`,
            async (route) => {
              const response = await route.fetch();
              const html = await response.text();
              await route.fulfill({
                response,
                body: html.replace(
                  "</head>",
                  `<style>html { font-size: ${scenario.fontSize}px !important; }</style></head>`,
                ),
              });
            },
          );
        }

        await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
          waitUntil: "domcontentloaded",
        });

        const menuSummary = page.getByTestId("header-mobile-menu-button");
        await expect(menuSummary).toBeVisible();
        await menuSummary.click();

        const fallbackPanel = page.getByTestId(
          "header-mobile-navigation-fallback-panel",
        );
        await expect(fallbackPanel).toBeVisible();

        // 在原生 <details> 回退面板中展开 2×18 长菜单分组。
        const groupSummary = fallbackPanel
          .locator("summary", { hasText: TALL_MENU_LABEL })
          .first();
        await groupSummary.click();

        const panelMetrics = await fallbackPanel.evaluate((panel) => {
          const rect = panel.getBoundingClientRect();
          const style = getComputedStyle(panel);
          return {
            viewportHeight: window.innerHeight,
            top: Number(rect.top.toFixed(2)),
            bottom: Number(rect.bottom.toFixed(2)),
            clientHeight: panel.clientHeight,
            scrollHeight: panel.scrollHeight,
            overflowY: style.overflowY,
            overscrollY: style.overscrollBehaviorY,
          };
        });

        expect(
          panelMetrics.bottom,
          `no-JS fallback panel must fit within viewport (${JSON.stringify(panelMetrics)})`,
        ).toBeLessThanOrEqual(panelMetrics.viewportHeight + 1);
        expect(
          panelMetrics.scrollHeight,
          `no-JS fallback panel must be internally scrollable (${JSON.stringify(panelMetrics)})`,
        ).toBeGreaterThan(panelMetrics.clientHeight);

        // 验证第 2 组末项与移动端 CTA 均位于视口内且未被遮挡。
        const lastGroupLink = fallbackPanel.getByRole("link", {
          name: `Series B Item ${padIndex(GROUP_LINK_COUNT)}`,
          exact: true,
        });
        const ctaLink = fallbackPanel.getByRole("link", {
          name: DEFAULT_MESSAGES.navigation.contactSales,
          exact: true,
        });

        if (isMobile) {
          // Mobile WebKit（isMobile: true）不支持 mouse.wheel，改为验证原生内层容器滚动。
          await ctaLink.scrollIntoViewIfNeeded();
          const mobileScrollState = await fallbackPanel.evaluate((el) => ({
            scrollTop: el.scrollTop,
            windowScrollY: window.scrollY,
          }));
          expect(
            mobileScrollState.scrollTop,
            `no-JS fallback panel must scroll internally on mobile (${JSON.stringify(mobileScrollState)})`,
          ).toBeGreaterThan(0);
          expect(
            mobileScrollState.windowScrollY,
            "scrolling no-JS fallback panel must not scroll underlying page",
          ).toBe(0);
        } else {
          // 在面板内持续滚轮滚动直至底部。
          const wheelResult = await wheelElementToBottom(
            page,
            fallbackPanel,
            60,
          );
          expect(
            wheelResult.finalScrollTop,
            `wheel must scroll no-JS fallback panel (${JSON.stringify(wheelResult)})`,
          ).toBeGreaterThan(0);
        }

        // 滚动到末组最后一个链接，确认其位于视口内且可通过命中测试。
        await lastGroupLink.scrollIntoViewIfNeeded();
        await assertElementInsidePanelViewport(
          lastGroupLink,
          '[data-testid="header-mobile-navigation-fallback-panel"]',
          "no-JS last group link",
        );

        // 验证面板底部的 CTA 同样可达且可通过命中测试。
        await ctaLink.scrollIntoViewIfNeeded();
        await assertElementInsidePanelViewport(
          ctaLink,
          '[data-testid="header-mobile-navigation-fallback-panel"]',
          "no-JS mobile CTA",
        );

        // 真实点击末组最后一个链接并验证导航至 /contact。
        await lastGroupLink.click();
        await expect
          .poll(() => new URL(page.url()).pathname)
          .toBe(CONTACT_PATH);

        // 返回首页后重新打开面板并滚到底部，验证真实点击移动端 CTA 可正常导航。
        await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
          waitUntil: "domcontentloaded",
        });
        await menuSummary.click();
        await expect(fallbackPanel).toBeVisible();
        await groupSummary.click();
        if (isMobile) {
          await ctaLink.scrollIntoViewIfNeeded();
        } else {
          await wheelElementToBottom(page, fallbackPanel, 60);
        }
        await ctaLink.click();
        await expect
          .poll(() => new URL(page.url()).pathname)
          .toBe(CONTACT_PATH);
      } finally {
        await context.close();
      }
    });
  }

  test("mobile JS drawer remains intact with overflowing derived navigation", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${fixtureServer.baseUrl}${HOME_PATH}`, {
      waitUntil: "networkidle",
    });

    const trigger = page.getByTestId("header-mobile-menu-button");
    await trigger.click();

    const dialog = page.getByRole("dialog", {
      name: DEFAULT_MESSAGES.accessibility.mobileNavigation,
      exact: true,
    });
    await expect(dialog).toBeVisible();

    await dialog.locator("summary", { hasText: TALL_MENU_LABEL }).click();
    const lastSeriesALink = dialog.getByRole("link", {
      name: `Series A Item ${padIndex(GROUP_LINK_COUNT)}`,
      exact: true,
    });
    await lastSeriesALink.click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(PRIVACY_PATH);
    await expect(dialog).not.toBeVisible();
  });
});
