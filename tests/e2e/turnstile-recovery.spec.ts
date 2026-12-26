import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { checkedInquiryStub } from "../helpers/inquiry-contract";
import { checkA11y } from "./helpers/axe";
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
const CONTACT_PATH = localizePath(DEFAULT_LOCALE, "/contact");
const MESSAGES = getLocaleMessages(DEFAULT_LOCALE);
const FORM_COPY = MESSAGES.inquiry.form;
const CONFIGURED_RESCUE_EMAIL = SINGLE_SITE_CONFIG.contact.email || undefined;

const DRAFT = {
  fullName: "Recovery E2E Buyer",
  email: "recovery-e2e@example.com",
  message: "Please preserve this inquiry draft across Turnstile retry.",
} as const;

interface TurnstileStubState {
  renderCalls: number;
  removeCalls: number;
  activeWidgets: number;
  maxConcurrent: number;
  triggerSuccess: (index: number, token: string) => void;
}

interface CapturedScriptRequest {
  onload: string | null;
  render: string | null;
}

declare global {
  interface Window {
    __turnstileStub?: TurnstileStubState;
  }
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
      const response = await fetch(`${baseUrl}${CONTACT_PATH}`);
      if (response.ok) return;
    } catch {
      // 服务器尚未就绪，继续轮询。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for live-mode Turnstile server at ${baseUrl}`,
  );
}

function parseTurnstileScriptRequest(route: Route): CapturedScriptRequest {
  const url = new URL(route.request().url());
  return {
    onload: url.searchParams.get("onload"),
    render: url.searchParams.get("render"),
  };
}

function buildOnloadInvocation(onloadCallbackName: string | null): string {
  if (!onloadCallbackName) {
    return "";
  }
  const encodedName = JSON.stringify(onloadCallbackName);
  return `
  if (typeof window[${encodedName}] === "function") {
    window[${encodedName}]();
  }`;
}

function buildHangingWidgetStubScript(
  onloadCallbackName: string | null,
): string {
  return `
(() => {
  const active = new Set();
  const callbacks = [];
  const state = {
    renderCalls: 0,
    removeCalls: 0,
    activeWidgets: 0,
    maxConcurrent: 0,
    triggerSuccess(index, token) {
      const cb = callbacks[index];
      if (typeof cb === "function") cb(token);
    },
  };
  window.__turnstileStub = state;
  window.turnstile = {
    render(_container, options) {
      state.renderCalls += 1;
      const id = "stub-widget-" + state.renderCalls;
      active.add(id);
      state.activeWidgets = active.size;
      state.maxConcurrent = Math.max(state.maxConcurrent, active.size);
      callbacks.push(options && options.callback);
      return id;
    },
    remove(id) {
      state.removeCalls += 1;
      active.delete(id);
      state.activeWidgets = active.size;
    },
    reset() {},
  };
  ${buildOnloadInvocation(onloadCallbackName)}
})();
`;
}

function buildResolvingScriptStub(
  onloadCallbackName: string | null,
  token: string,
): string {
  return `
(() => {
  window.turnstile = {
    render(_container, options) {
      if (options && typeof options.callback === "function") {
        options.callback(${JSON.stringify(token)});
      }
      return "stub-widget-recovered";
    },
    remove() {},
    reset() {},
  };
  ${buildOnloadInvocation(onloadCallbackName)}
})();
`;
}

async function fillInquiryDraft(page: Page) {
  const form = page.getByTestId("inquiry-form");
  await form.scrollIntoViewIfNeeded();
  const fullName = form.locator('input[name="fullName"]');
  const email = form.locator('input[name="email"]');
  const message = form.locator('textarea[name="message"]');
  await expect(fullName).toBeEditable({ timeout: 15_000 });
  await fullName.fill(DRAFT.fullName);
  await email.fill(DRAFT.email);
  await message.fill(DRAFT.message);
  return { form, fullName, email, message };
}

async function expectConfiguredRescueGuidance(status: Locator) {
  await expect(status).toContainText(FORM_COPY.turnstile.loadFailed);
  if (CONFIGURED_RESCUE_EMAIL) {
    const mailtoLink = status.getByRole("link", {
      name: CONFIGURED_RESCUE_EMAIL,
    });
    await expect(mailtoLink).toBeVisible();
    await expect(mailtoLink).toHaveAttribute(
      "href",
      `mailto:${CONFIGURED_RESCUE_EMAIL}?subject=${encodeURIComponent(FORM_COPY.turnstile.rescueSubject)}`,
    );
    await expect(status).not.toContainText(FORM_COPY.turnstile.rescueFallback);
  } else {
    await expect(status).toContainText(FORM_COPY.turnstile.rescueFallback);
    await expect(status.locator('a[href^="mailto:"]')).toHaveCount(0);
  }
}

test.describe("Turnstile in-page recovery on /contact (live mode)", () => {
  test.describe.configure({ mode: "serial" });

  let baseUrl = "";
  let serverProcess: ChildProcess | null = null;
  let buildHandle: TurnstileLiveBuildHandle | null = null;

  test.beforeAll(async () => {
    test.setTimeout(180_000);

    const port = await getFreePort();
    baseUrl = `http://localhost:${port}`;
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      APP_ENV: "preview",
      NEXT_PUBLIC_TEST_MODE: "false",
      NEXT_PUBLIC_TURNSTILE_BYPASS: "false",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      NEXT_PUBLIC_BASE_URL: baseUrl,
      NEXT_PUBLIC_SITE_URL: baseUrl,
      NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-E2ETEST000",
      RESEND_API_KEY: "",
      AIRTABLE_API_KEY: "",
      NEXT_PUBLIC_SECURITY_MODE: "relaxed",
      SECURITY_HEADERS_ENABLED: "false",
      SKIP_ENV_VALIDATION: "true",
    };

    // 在 OS 临时目录的独立可写构建根内直接调用已安装的 Next 二进制执行 build / start，
    // 绝不改写共享仓库根配置，也不触发 pnpm 重新配置或网络请求。
    buildHandle = await prepareTurnstileLiveBuild({
      repoRoot: REPO_ROOT,
      runBuild: ({ buildRoot, distDir }) => {
        const nextCli = resolveInstalledNextCli(buildRoot);
        const build = spawnSync(
          process.execPath,
          [nextCli, "build", "--turbopack"],
          {
            cwd: buildRoot,
            env: { ...baseEnv, NEXT_DIST_DIR: distDir },
            stdio: "pipe",
            encoding: "utf8",
          },
        );
        if (build.status !== 0) {
          throw new Error(
            `Live-mode Turnstile build failed:\n${build.stdout}\n${build.stderr}`,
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
        env: { ...baseEnv, NEXT_DIST_DIR: buildHandle.distDir },
        stdio: "ignore",
      },
    );
    await waitForServerReady(baseUrl);
  });

  test.afterAll(async () => {
    if (serverProcess && serverProcess.exitCode === null) {
      serverProcess.kill("SIGTERM");
      await new Promise((resolve) => {
        serverProcess?.once("exit", resolve);
        setTimeout(resolve, 5_000);
      });
    }
    buildHandle?.cleanup();
    buildHandle = null;
  });

  test("recovers from a hung Turnstile script via keyboard manual retry with contract-verified reload and preserved draft", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const submissions: unknown[] = [];
    await page.route("**/api/inquiry", async (route) => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill(
        checkedInquiryStub({
          status: 200,
          body: {
            success: true,
            data: { referenceId: "e2e-script-retry-ref" },
          },
        }),
      );
    });

    const capturedRequests: CapturedScriptRequest[] = [];
    const pendingRoutes: Route[] = [];
    await page.route("**/turnstile/v0/api.js*", async (route) => {
      const request = parseTurnstileScriptRequest(route);
      capturedRequests.push(request);
      if (capturedRequests.length === 1) {
        // 首次脚本请求永久挂起，模拟网络或拦截插件既不返回也不报错。
        pendingRoutes.push(route);
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: buildResolvingScriptStub(
          request.onload,
          "e2e-retry-script-token",
        ),
      });
    });

    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.goto(`${baseUrl}${CONTACT_PATH}`);
    const { form, fullName, email, message } = await fillInquiryDraft(page);

    const submit = form.getByRole("button", { name: FORM_COPY.submit });
    await expect(submit).toBeDisabled();
    expect(capturedRequests).toEqual([
      { onload: "onloadTurnstileCallback", render: "explicit" },
    ]);

    // 推进超过脚本加载有限等待时间，触发降级提示；绝不自动重试。
    await page.clock.runFor(11_000);
    expect(capturedRequests).toHaveLength(1);

    const status = form.getByRole("status");
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expectConfiguredRescueGuidance(status);

    const retryButton = form.getByRole("button", {
      name: FORM_COPY.turnstile.retry,
    });
    await expect(retryButton).toBeVisible();
    await expect(retryButton).toHaveAttribute("type", "button");

    await checkA11y(page, 'form[data-lead-path="api-inquiry"]', {
      includedImpacts: ["critical", "serious"],
    });

    // 通过键盘触发页内手动重试，焦点留在验证容器内，草稿不得丢失且不得误提交。
    await retryButton.focus();
    await expect(retryButton).toBeFocused();
    await page.keyboard.press("Enter");
    await page.clock.resume();

    await expect(form.locator(".turnstile-container")).toBeFocused();
    await expect(submit).toBeEnabled({ timeout: 10_000 });
    expect(capturedRequests).toEqual([
      { onload: "onloadTurnstileCallback", render: "explicit" },
      { onload: "onloadTurnstileCallback_2", render: "explicit" },
    ]);
    await expect(status).toHaveCount(0);
    await expect(fullName).toHaveValue(DRAFT.fullName);
    await expect(email).toHaveValue(DRAFT.email);
    await expect(message).toHaveValue(DRAFT.message);
    expect(submissions).toHaveLength(0);

    await submit.click();
    await expect(form.getByText(/e2e-script-retry-ref/)).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      ...DRAFT,
      turnstileToken: "e2e-retry-script-token",
    });

    for (const route of pendingRoutes) {
      await route.abort().catch(() => undefined);
    }
    expect(pageErrors).toEqual([]);
  });

  test("recovers from an explicit Turnstile script load failure via manual retry without relying on the initial callback", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const submissions: unknown[] = [];
    await page.route("**/api/inquiry", async (route) => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill(
        checkedInquiryStub({
          status: 200,
          body: {
            success: true,
            data: { referenceId: "e2e-script-error-retry-ref" },
          },
        }),
      );
    });

    const capturedRequests: CapturedScriptRequest[] = [];
    await page.route("**/turnstile/v0/api.js*", async (route) => {
      const request = parseTurnstileScriptRequest(route);
      capturedRequests.push(request);
      if (capturedRequests.length === 1) {
        // 首次脚本加载明确失败，触发 script.onerror 并清理初始 onload 回调。
        await route.abort("failed");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: buildResolvingScriptStub(
          request.onload,
          "e2e-retry-after-error-token",
        ),
      });
    });

    await page.goto(`${baseUrl}${CONTACT_PATH}`);
    const { form, fullName, email, message } = await fillInquiryDraft(page);

    const status = form.getByRole("status");
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expectConfiguredRescueGuidance(status);
    expect(capturedRequests).toEqual([
      { onload: "onloadTurnstileCallback", render: "explicit" },
    ]);

    const submit = form.getByRole("button", { name: FORM_COPY.submit });
    await expect(submit).toBeDisabled();

    const retryButton = form.getByRole("button", {
      name: FORM_COPY.turnstile.retry,
    });
    await retryButton.focus();
    await expect(retryButton).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(form.locator(".turnstile-container")).toBeFocused();
    await expect(submit).toBeEnabled({ timeout: 10_000 });
    expect(capturedRequests).toEqual([
      { onload: "onloadTurnstileCallback", render: "explicit" },
      { onload: "onloadTurnstileCallback_2", render: "explicit" },
    ]);
    await expect(status).toHaveCount(0);
    await expect(fullName).toHaveValue(DRAFT.fullName);
    await expect(email).toHaveValue(DRAFT.email);
    await expect(message).toHaveValue(DRAFT.message);
    expect(submissions).toHaveLength(0);

    await submit.click();
    await expect(form.getByText(/e2e-script-error-retry-ref/)).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      ...DRAFT,
      turnstileToken: "e2e-retry-after-error-token",
    });
    expect(pageErrors).toEqual([]);
  });

  test("recovers from a late callback after post-mount challenge hang without destroying the mounted widget", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const submissions: unknown[] = [];
    await page.route("**/api/inquiry", async (route) => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill(
        checkedInquiryStub({
          status: 200,
          body: { success: true, data: { referenceId: "e2e-late-cb-ref" } },
        }),
      );
    });

    await page.route("**/turnstile/v0/api.js*", async (route) => {
      const request = parseTurnstileScriptRequest(route);
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: buildHangingWidgetStubScript(request.onload),
      });
    });

    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.goto(`${baseUrl}${CONTACT_PATH}`);
    const { form } = await fillInquiryDraft(page);

    await expect
      .poll(() => page.evaluate(() => window.__turnstileStub?.renderCalls ?? 0))
      .toBe(1);

    const submit = form.getByRole("button", { name: FORM_COPY.submit });
    await expect(submit).toBeDisabled();

    // 推进超过挂载后挑战等待时间：展示降级提示，但不销毁已挂载的控件。
    await page.clock.runFor(16_000);
    const status = form.getByRole("status");
    await expect(status).toBeVisible();
    await expectConfiguredRescueGuidance(status);
    await expect(
      form.getByRole("button", { name: FORM_COPY.turnstile.retry }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => window.__turnstileStub?.removeCalls ?? -1),
    ).toBe(0);

    // 手动重试前迟到的有效回调仍可清除降级提示并解锁提交。
    await page.evaluate(() => {
      window.__turnstileStub?.triggerSuccess(0, "e2e-late-valid-token");
    });

    await expect(status).toHaveCount(0);
    await expect(submit).toBeEnabled();

    await submit.click();
    await expect(form.getByText(/e2e-late-cb-ref/)).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      ...DRAFT,
      turnstileToken: "e2e-late-valid-token",
    });
    expect(pageErrors).toEqual([]);
  });

  test("isolates stale callbacks and avoids duplicate widgets or submissions after manual retry", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const submissions: unknown[] = [];
    await page.route("**/api/inquiry", async (route) => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill(
        checkedInquiryStub({
          status: 200,
          body: { success: true, data: { referenceId: "e2e-isolated-ref" } },
        }),
      );
    });

    await page.route("**/turnstile/v0/api.js*", async (route) => {
      const request = parseTurnstileScriptRequest(route);
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: buildHangingWidgetStubScript(request.onload),
      });
    });

    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.goto(`${baseUrl}${CONTACT_PATH}`);
    const { form, fullName, email, message } = await fillInquiryDraft(page);

    await expect
      .poll(() => page.evaluate(() => window.__turnstileStub?.renderCalls ?? 0))
      .toBe(1);

    await page.clock.runFor(16_000);
    const retryButton = form.getByRole("button", {
      name: FORM_COPY.turnstile.retry,
    });
    await expect(retryButton).toBeVisible();

    // 空格键触发手动重试：卸载旧控件再挂新控件，焦点留在验证容器内，始终最多 1 个并发实例。
    await retryButton.focus();
    await page.keyboard.press("Space");

    await expect(form.locator(".turnstile-container")).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.__turnstileStub?.renderCalls ?? 0))
      .toBe(2);

    const stubMetrics = await page.evaluate(() => ({
      removeCalls: window.__turnstileStub?.removeCalls,
      activeWidgets: window.__turnstileStub?.activeWidgets,
      maxConcurrent: window.__turnstileStub?.maxConcurrent,
    }));
    expect(stubMetrics).toEqual({
      removeCalls: 1,
      activeWidgets: 1,
      maxConcurrent: 1,
    });

    const submit = form.getByRole("button", { name: FORM_COPY.submit });
    // 旧尝试迟到回调必须被忽略，按钮保持禁用。
    await page.evaluate(() => {
      window.__turnstileStub?.triggerSuccess(0, "e2e-stale-token-1");
    });
    await expect(submit).toBeDisabled();
    expect(submissions).toHaveLength(0);

    // 新尝试有效回调解锁，保留草稿并只提交一次。
    await page.evaluate(() => {
      window.__turnstileStub?.triggerSuccess(1, "e2e-fresh-token-2");
    });
    await expect(submit).toBeEnabled();
    await expect(fullName).toHaveValue(DRAFT.fullName);
    await expect(email).toHaveValue(DRAFT.email);
    await expect(message).toHaveValue(DRAFT.message);

    await submit.click();
    await expect(form.getByText(/e2e-isolated-ref/)).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      ...DRAFT,
      turnstileToken: "e2e-fresh-token-2",
    });
    expect(pageErrors).toEqual([]);
  });
});
