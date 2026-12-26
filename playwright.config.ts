import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// 加载测试环境配置（loadEnvFile 对缺失文件会抛错，所以先判存在）
if (existsSync(".env.test")) {
  process.loadEnvFile(".env.test");
}

/**
 * @see https://playwright.dev/docs/test-configuration
 */
const isCI = Boolean(process.env.CI);
const isFullCoverage = process.env.CI_FULL_COVERAGE === "true";
const shouldRebuildServer = process.env.PLAYWRIGHT_REBUILD_SERVER === "true";
const isAirtableCanary = process.env.POST_DEPLOY_TEST === "1";
const hasExternalBaseUrl = Boolean(
  process.env.STAGING_URL || process.env.PLAYWRIGHT_BASE_URL,
);
const resolvedBaseUrl =
  process.env.STAGING_URL ||
  process.env.PLAYWRIGHT_BASE_URL ||
  "http://localhost:3000";

// 本地默认不复用已占用端口上的服务器：孤儿 next-server（上次运行未被清理）
// 会被 Playwright 静默信任——它可能缺少测试环境变量（Turnstile 测试 key、
// APP_ENV=preview）或跑着过期构建，导致 contact-submit / embedded
// / no-js 等契约用例集体失败且极具误导性。确需复用时显式开启本开关。
const shouldReuseExistingServer =
  !isCI && process.env.PLAYWRIGHT_REUSE_EXISTING_SERVER === "true";

// HTML reporter may start a local server and wait for Ctrl+C when open is enabled.
// In non-interactive runners (e.g. ClaudeCode/CI logs), this causes the process to hang.
const isInteractiveTerminal = Boolean(
  process.stdout.isTTY && process.stdin.isTTY,
);
const htmlReportOpen: "always" | "never" | "on-failure" =
  isCI || !isInteractiveTerminal ? "never" : "on-failure";

// E2E 构建带假 GA ID 只为渲染同意横幅，任何用例都不该请求 GA。
// 在浏览器启动层把 GA 域名解析掉，所有用例和独立创建的 context 都经过这里。
// Chromium 用通配规则（解析规则在走系统代理时不生效，所以强制直连）；Firefox 只能列出具体主机；WebKit 没有等价开关，
// 那里的保证是点“同意分析”的用例自己用 page.route 中止 GA 请求。
const GA_HOSTS = [
  "googletagmanager.com",
  "www.googletagmanager.com",
  "google-analytics.com",
  "www.google-analytics.com",
  "analytics.google.com",
];
const chromiumBlockGa = {
  launchOptions: {
    args: [
      "--proxy-server=direct://",
      `--host-resolver-rules=${GA_HOSTS.map((host) => `MAP ${host} ~NOTFOUND`).join(", ")}, MAP *.googletagmanager.com ~NOTFOUND, MAP *.google-analytics.com ~NOTFOUND`,
    ],
  },
};
const firefoxBlockGa = {
  launchOptions: {
    firefoxUserPrefs: { "network.dns.localDomains": GA_HOSTS.join(",") },
  },
};

// Live-mode Turnstile recovery builds into its own isolated distDir
// (`.next-e2e-turnstile`) and runs serially in one dedicated project so
// multi-browser matrix projects never overwrite or delete its build.
const AIRTABLE_CANARY_SPEC = /post-deploy-form\.spec\.ts$/u;
const TURNSTILE_LIVE_SPEC = /turnstile-recovery\.spec\.ts$/u;
// Playwright project-level `testIgnore` overrides top-level `testIgnore`, so
// ordinary projects must explicitly retain the Airtable canary exclusion.
const standardProjectTestIgnore = isAirtableCanary
  ? [TURNSTILE_LIVE_SPEC]
  : [AIRTABLE_CANARY_SPEC, TURNSTILE_LIVE_SPEC];

// 全量覆盖任务才打开扩展浏览器矩阵，常规 CI 只跑 Chromium。
const baseProjects = [
  {
    name: "chromium",
    testIgnore: standardProjectTestIgnore,
    use: { ...devices["Desktop Chrome"], ...chromiumBlockGa },
  },
];

const extendedProjects = [
  {
    name: "firefox",
    testIgnore: standardProjectTestIgnore,
    use: { ...devices["Desktop Firefox"], ...firefoxBlockGa },
  },
  {
    name: "webkit",
    testIgnore: standardProjectTestIgnore,
    use: { ...devices["Desktop Safari"] },
  },
  {
    name: "Mobile Chrome",
    testIgnore: standardProjectTestIgnore,
    use: { ...devices["Pixel 5"], ...chromiumBlockGa },
  },
  {
    name: "Mobile Safari",
    testIgnore: standardProjectTestIgnore,
    use: { ...devices["iPhone 12"] },
  },
];

const turnstileLiveProject = {
  name: "turnstile-live",
  testMatch: TURNSTILE_LIVE_SPEC,
  fullyParallel: false,
  use: { ...devices["Desktop Chrome"], ...chromiumBlockGa },
};

export default defineConfig({
  // 不写 testMatch：testDir 下所有 *.spec.ts 一律跑。之前是一份 5 条的白名单，
  // 结果 14 个用例文件里有 9 个从来没被执行过——新写的 e2e 不加进白名单就等于没写。
  testDir: "./tests/e2e",
  ...(isAirtableCanary ? {} : { testIgnore: AIRTABLE_CANARY_SPEC }),
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: Boolean(process.env.CI),
  /* Retry on CI only */
  // 真实 Airtable canary 每次重试都会写一条询盘、发一封真实邮件，所以不重试。
  retries:
    process.env.CI && !isAirtableCanary
      ? process.env.CI_FLAKE_SAMPLING === "1"
        ? 0
        : 2
      : 0,
  /* Opt out of parallel tests on CI. */
  // CI 上启用 2 个并发以降低整体时长；本地保持 4
  workers: isCI ? 2 : 4,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [
    [
      "html",
      { outputFolder: "reports/playwright-report", open: htmlReportOpen },
    ],
    ["json", { outputFile: "reports/playwright-results.json" }],
    ["junit", { outputFile: "reports/playwright-results.xml" }],
  ],
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: resolvedBaseUrl,

    // 控制动作/导航等待上限，避免无界等待导致整体卡时
    // Increased for CI environment stability (GitHub Actions can be slower)
    actionTimeout: 10_000,
    navigationTimeout: 30_000,

    /* Keep failure traces even in the zero-retry browser lane. */
    trace: "retain-on-failure",

    /* Take screenshot on failure */
    screenshot: "only-on-failure",

    /* Record video on failure */
    video: "retain-on-failure",
  },

  /* Configure projects for major browsers */
  projects: isFullCoverage
    ? [...baseProjects, ...extendedProjects, turnstileLiveProject]
    : [...baseProjects, turnstileLiveProject],

  /* Run your local dev server before starting the tests */
  // 外部 URL 由调用方负责，不启动本地服务器。
  ...(hasExternalBaseUrl
    ? {}
    : {
        webServer: {
          // 统一使用生产模式运行 E2E 测试,消除开发模式的 Hydration mismatch 警告
          // 注意：必须使用 NODE_ENV=production 进行构建，否则 React 19 的某些内部 API
          // （如 captureOwnerStack）在 test 模式下不可用，会导致 sitemap.ts 预渲染失败
          // CI 默认复用 workflow build；release proof 用专用 flag 按 test-mode env 重建
          // 只绑回环地址：本服务器处于 Turnstile 放行模式，不能对局域网开放。
          // 用 localhost 而非 127.0.0.1：Next 16.4 在 -H 127.0.0.1 下给 proxy 的
          // 请求 URL 仍是 localhost，next-intl 的 rewrite 被当成跨源，页面 307 到自身。
          command:
            isCI && !shouldRebuildServer
              ? "pnpm start -H localhost"
              : "pnpm build && pnpm start -H localhost",
          url: "http://localhost:3000",
          reuseExistingServer: shouldReuseExistingServer,
          timeout: isCI && !shouldRebuildServer ? 60 * 1000 : 180 * 1000, // 重建与仅启动分别计时
          // [local/test-mode] Local E2E proof boundary: this webServer uses test-mode services for stable smoke coverage.
          // It proves local rendering and interaction only, not real Turnstile or deployed lead proof.
          // NODE_ENV 必须为 production 以确保 React 19 正常工作
          env: {
            NODE_ENV: "production",
            NEXT_PUBLIC_TEST_MODE: "true",
            NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
            NEXT_PUBLIC_SITE_URL: "http://localhost:3000",

            // Turnstile test keys (always pass mode)
            // See: https://developers.cloudflare.com/turnstile/reference/testing/
            NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
            TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",

            // 假 GA ID 只为渲染同意横幅；GA 域名在浏览器启动层被屏蔽（见 GA_HOSTS）。
            NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-E2ETEST000",

            // 置空即可挡住 .env.local 的同名密钥：本地 E2E 永远不能真实投递。
            RESEND_API_KEY: "",
            AIRTABLE_API_KEY: "",

            NEXT_PUBLIC_SECURITY_MODE: "relaxed",
            SECURITY_HEADERS_ENABLED: "false",
            SKIP_ENV_VALIDATION: "true",
            APP_ENV: "preview",
          },
        },
      }),

  /* Test timeout */
  timeout: 30 * 1000,
  expect: {
    // Increase expect timeout on CI (helps Firefox/Mobile reduce flakes)
    timeout: process.env.CI ? 8 * 1000 : 5 * 1000,
  },

  /* Output directory for test artifacts */
  outputDir: "test-results/",
});
