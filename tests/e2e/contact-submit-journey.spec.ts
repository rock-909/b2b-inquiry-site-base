import { expect, test, type Page } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import { checkA11y } from "./helpers/axe";
import {
  DEFAULT_LOCALE,
  getLocaleMessages,
  localizePath,
  SECOND_LOCALE,
} from "./site-page-cases";
import { checkedInquiryStub } from "../helpers/inquiry-contract";
import { acceptCookieBannerIfVisible } from "./test-environment-setup";

function createFormTranslator(locale: Parameters<typeof getLocaleMessages>[0]) {
  return createTranslator({
    locale,
    messages: getLocaleMessages(locale) as Messages,
    namespace: "inquiry.form",
    onError: (error) => {
      throw error;
    },
  });
}

type ContactFormTranslator = ReturnType<typeof createFormTranslator>;

const formTranslator = createFormTranslator(DEFAULT_LOCALE);
const defaultContactPath = localizePath(DEFAULT_LOCALE, PATHS_CONFIG.contact);
const fullNameLabel = formTranslator("fullName");
const emailLabel = formTranslator("email");
const messageLabel = `${formTranslator("message")} (${formTranslator("optional")})`;
const submitLabel = formTranslator("submit");
const successPrefix = formTranslator("success").slice(0, 40);

// 失败后重试成功即完整的买家主路径：填写、提交、成功、reference、字段清空。
test("buyer submits successfully after retrying a failed inquiry without losing the draft", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const submissions: unknown[] = [];
  const draft = {
    fullName: "Retry Buyer",
    email: "retry@example.com",
    message: "Please quote 500 units for our next shipment.",
  };

  // 仅替换 API 响应；保留真实表单、草稿和 test-mode 控件重置链路。
  // 使用确认未投递的 503 TURNSTILE_UNAVAILABLE 证明明确服务端拒绝后的原页重试路径。
  await page.route("**/api/inquiry", async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill(
      checkedInquiryStub(
        submissions.length === 1
          ? {
              status: 503,
              body: { success: false, errorCode: "TURNSTILE_UNAVAILABLE" },
            }
          : {
              status: 200,
              body: { success: true, data: { referenceId: "e2e-retry-ref" } },
            },
      ),
    );
  });
  await page.goto(defaultContactPath);
  const form = page.getByTestId("inquiry-form");
  await form.scrollIntoViewIfNeeded();
  const fullName = form.getByLabel(fullNameLabel, { exact: true });
  const email = form.getByLabel(emailLabel, { exact: true });
  const message = form.getByLabel(messageLabel, { exact: true });
  await fullName.fill(draft.fullName);
  await email.fill(draft.email);
  await message.fill(draft.message);
  const submit = form.getByRole("button", { name: submitLabel, exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();

  const serverError = form.getByText(formTranslator("errors.serverSummary"));
  await expect(serverError).toBeVisible();
  await expect(form.getByText(successPrefix)).toHaveCount(0);
  await expect(fullName).toHaveValue(draft.fullName);
  await expect(email).toHaveValue(draft.email);
  await expect(message).toHaveValue(draft.message);
  expect(submissions).toHaveLength(1);

  // 不刷新、不手工注入令牌：控件必须自行恢复，买家才能原页重试。
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(form.getByText(successPrefix)).toBeVisible();
  await expect(form.getByText(/e2e-retry-ref/)).toBeVisible();
  await expect(serverError).toHaveCount(0);
  expect(submissions).toHaveLength(2);
  for (const submission of submissions) {
    expect(submission).toMatchObject(draft);
  }
  await expect(fullName).toHaveValue("");
  await expect(email).toHaveValue("");
  await expect(message).toHaveValue("");

  // 成功后再次访问也不能恢复旧询盘，避免只清空 DOM 却留下会话草稿。
  await page.reload();
  await form.scrollIntoViewIfNeeded();
  await expect(fullName).toBeEditable();
  await expect(fullName).toHaveValue("");
  await expect(email).toHaveValue("");
  await expect(message).toHaveValue("");
  expect(pageErrors).toEqual([]);
});

async function expectAccessibleServerFieldErrors(page: Page, path: string) {
  // 320×568 下横幅会盖住提交按钮；横幅不是本用例的被测对象。
  await acceptCookieBannerIfVisible(page);
  await page.route("**/api/inquiry", (route) =>
    route.fulfill(
      checkedInquiryStub({
        status: 400,
        body: {
          success: false,
          errorCode: "INQUIRY_VALIDATION_FAILED",
          details: [
            "errors.fullName.invalid",
            "errors.email.invalid",
            "errors.message.tooLong",
            "errors.unregistered.invalid",
          ],
        },
      }),
    ),
  );
  await page.goto(path);

  if (path === defaultContactPath) {
    await page
      .getByTestId("contact-form-column")
      .scrollIntoViewIfNeeded({ timeout: 5_000 });
  }

  const form = page.locator('form[data-lead-path="api-inquiry"]');
  await form.scrollIntoViewIfNeeded({ timeout: 15_000 });
  const fullName = form.locator('input[name="fullName"]');
  const email = form.locator('input[name="email"]');
  const message = form.locator('textarea[name="message"]');
  await expect(fullName).toBeEditable({ timeout: 15_000 });
  await fullName.fill("E2E Buyer");
  await email.fill("buyer@example.com");
  await message.fill("Buyer requirements");

  await expect(page.getByTestId("turnstile-mock")).toBeVisible({
    timeout: 15_000,
  });
  const submit = form.getByRole("button", { name: submitLabel, exact: true });
  await expect(submit).toBeEnabled({ timeout: 15_000 });
  await submit.click();

  await expect(
    page.getByText(formTranslator("errors.fieldSummary")),
  ).toBeVisible();
  await expect(
    page.getByText(formTranslator("errors.fullName.invalid")),
  ).toBeVisible();
  await expect(
    page.getByText(formTranslator("errors.email.invalid")),
  ).toBeVisible();
  await expect(
    page.getByText(formTranslator("errors.message.tooLong")),
  ).toBeVisible();
  await expect(page.getByText("errors.unregistered.invalid")).toHaveCount(0);

  await expect(fullName).toHaveAttribute("aria-invalid", "true");
  await expect(fullName).toHaveAttribute(
    "aria-describedby",
    "inquiry-full-name-error",
  );
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAttribute(
    "aria-describedby",
    "inquiry-email-error",
  );
  await expect(message).toHaveAttribute("aria-invalid", "true");
  await expect(message).toHaveAttribute(
    "aria-describedby",
    "inquiry-message-hint inquiry-message-error",
  );

  // 焦点管理合同：服务端字段错误后，第一个无效字段获得焦点，且必须完整落在
  // 视口内（不被 sticky header 遮挡、不滚出屏幕）。jsdom 组件测试只能证明
  // focus 接线，真实视口滚动只能在这里证明。
  await expect(fullName).toBeFocused();
  const errorFieldBox = await fullName.boundingBox();
  expect(
    errorFieldBox,
    "error field must be laid out inside the viewport",
  ).not.toBeNull();
  expect(errorFieldBox!.y).toBeGreaterThanOrEqual(0);
  expect(errorFieldBox!.y + errorFieldBox!.height).toBeLessThanOrEqual(
    page.viewportSize()?.height ?? Number.POSITIVE_INFINITY,
  );

  // sticky header 遮挡证明：header 是 sticky top-0，量它的真实底边，
  // 错误字段顶部不得高于该值。
  // 页面内容区也有语义 header（文章头），sticky 顶栏是唯一的 banner 角色。
  const headerBox = await page.getByRole("banner").boundingBox();
  expect(headerBox, "sticky header must be measurable").not.toBeNull();
  expect(errorFieldBox!.y).toBeGreaterThanOrEqual(
    headerBox!.y + headerBox!.height,
  );

  await checkA11y(page, 'form[data-lead-path="api-inquiry"]', {
    includedImpacts: ["critical", "serious"],
  });
}

for (const path of [defaultContactPath] as const) {
  test(`server field errors on ${path} keep the summary and expose accessible field details`, async ({
    page,
  }) => {
    await expectAccessibleServerFieldErrors(page, path);
  });
}

for (const failure of ["turnstile", "rate-limit"] as const) {
  test(`${failure} rejection preserves the draft and permits only a manual retry`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const submissions: unknown[] = [];
    const rejected = checkedInquiryStub(
      failure === "turnstile"
        ? {
            status: 400,
            body: { success: false, errorCode: "TURNSTILE_REJECTED" },
          }
        : {
            status: 429,
            headers: { "Retry-After": "2" },
            body: { success: false, errorCode: "RATE_LIMIT_EXCEEDED" },
          },
    );
    const accepted = checkedInquiryStub({
      status: 200,
      body: {
        success: true,
        data: { referenceId: "e2e-recovered-ref" },
      },
    });
    await page.route("**/api/inquiry", async (route) => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill(submissions.length === 1 ? rejected : accepted);
    });
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.goto(defaultContactPath);
    const form = page.getByTestId("inquiry-form");
    await form.scrollIntoViewIfNeeded();
    const [fullName, email, message] = [
      form.getByLabel(fullNameLabel, { exact: true }),
      form.getByLabel(emailLabel, { exact: true }),
      form.getByLabel(messageLabel, { exact: true }),
    ] as const;
    const draft = {
      fullName: "Recovery Buyer",
      email: "recover@example.com",
      message: "Please quote our next order.",
    };
    await fullName.fill(draft.fullName);
    await email.fill(draft.email);
    await message.fill(draft.message);
    const submit = form.getByRole("button", { name: submitLabel, exact: true });
    await expect(submit).toBeEnabled();
    // 控件就绪后固定时钟，避免自动时间流逝掩盖两秒冷却门控。
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await submit.click();
    const summary = form.getByText(
      failure === "turnstile"
        ? formTranslator("errors.securitySummary")
        : formTranslator("errors.rateLimitSummary"),
    );
    await expect(summary).toBeVisible();
    await expect(form.getByText(successPrefix)).toHaveCount(0);
    await expect(fullName).toHaveValue(draft.fullName);
    await expect(email).toHaveValue(draft.email);
    await expect(message).toHaveValue(draft.message);
    if (failure === "rate-limit") {
      await expect(submit).toBeDisabled();
      await page.clock.runFor(1000);
      await expect(submit).toBeDisabled();
      await fullName.press("Enter");
      expect(submissions).toHaveLength(1);
      await page.clock.runFor(1000);
      await expect(
        form.getByText(formTranslator("errors.rateLimitReady")),
      ).toBeVisible();
    } else {
      // 只推进控件自身的恢复定时器，不写入 token，也不刷新页面。
      await page.clock.runFor(1000);
    }
    await expect(submit).toBeEnabled();
    expect(submissions).toHaveLength(1);
    await submit.click();
    await expect(form.getByText(/e2e-recovered-ref/)).toBeVisible();
    await expect(summary).toHaveCount(0);
    expect(submissions).toHaveLength(2);
    for (const submission of submissions) {
      expect(submission).toMatchObject({
        ...draft,
        turnstileToken: expect.any(String),
      });
    }
    await page.reload();
    await form.scrollIntoViewIfNeeded();
    await expect(fullName).toBeEditable();
    for (const field of [fullName, email, message]) {
      await expect(field).toHaveValue("");
    }
    expect(pageErrors).toEqual([]);
  });
}

for (const path of [defaultContactPath] as const) {
  test(`server field errors on a short mobile viewport keep the first invalid field visible and focused on ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await expectAccessibleServerFieldErrors(page, path);
  });
}

function getMismatchedBrowserLocale(locale: string): string {
  return locale === "en" ? "es-ES" : "en-US";
}

async function expectEmptyFieldsBlocked(
  form: ReturnType<Page["getByTestId"]>,
  translateForm: ContactFormTranslator,
  submissions: unknown[],
) {
  const fullName = form.locator('input[name="fullName"]');
  const email = form.locator('input[name="email"]');
  const submit = form.getByRole("button", {
    name: translateForm("submit"),
    exact: true,
  });

  await submit.click();
  expect(submissions).toHaveLength(0);
  await expect(
    form.getByText(translateForm("errors.fieldSummary"), { exact: true }),
  ).toBeVisible();
  await expect(
    form.getByText(translateForm("errors.fullName.required"), { exact: true }),
  ).toBeVisible();
  await expect(
    form.getByText(translateForm("errors.email.required"), { exact: true }),
  ).toBeVisible();
  await expect(fullName).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(fullName).toBeFocused();
  await expect(submit).toBeEnabled();
}

async function expectInvalidEmailBlocked(
  form: ReturnType<Page["getByTestId"]>,
  translateForm: ContactFormTranslator,
  invalidEmail: string,
  submissions: unknown[],
) {
  const fullName = form.locator('input[name="fullName"]');
  const email = form.locator('input[name="email"]');
  const submit = form.getByRole("button", {
    name: translateForm("submit"),
    exact: true,
  });

  await email.fill(invalidEmail);
  await submit.click();
  expect(submissions).toHaveLength(0);
  await expect(
    form.getByText(translateForm("errors.email.invalid"), { exact: true }),
  ).toBeVisible();
  await expect(fullName).not.toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toBeFocused();
  await expect(email).toHaveValue(invalidEmail);
  await expect(submit).toBeEnabled();
}

if (SECOND_LOCALE !== undefined) {
  const secondLocale = SECOND_LOCALE;
  const secondContactPath = localizePath(secondLocale, "/contact");
  const browserLocale = getMismatchedBrowserLocale(secondLocale);

  test.describe(`client-side pre-submit validation in ${browserLocale} browser on ${secondContactPath}`, () => {
    test.use({ locale: browserLocale });

    test(`shows ${secondLocale} inline errors with 0 requests for empty fields and malformed email`, async ({
      page,
    }) => {
      const secondFormTranslator = createFormTranslator(secondLocale);
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      const submissions: unknown[] = [];

      await acceptCookieBannerIfVisible(page);
      await page.route("**/api/inquiry", async (route) => {
        submissions.push(route.request().postDataJSON());
        await route.fulfill(
          checkedInquiryStub({
            status: 200,
            body: { success: true, data: { referenceId: "unexpected" } },
          }),
        );
      });

      await page.goto(secondContactPath);
      const form = page.getByTestId("inquiry-form");
      await form.scrollIntoViewIfNeeded();
      const fullName = form.locator('input[name="fullName"]');
      const submit = form.getByRole("button", {
        name: secondFormTranslator("submit"),
        exact: true,
      });
      await expect(submit).toBeEnabled({ timeout: 15_000 });

      // 空字段提交：不触发浏览器原生语言气泡，0 次网络请求，展示当前站点语种摘要与内联错误。
      await expectEmptyFieldsBlocked(form, secondFormTranslator, submissions);

      // 非法邮箱提交：同样 0 次网络请求，焦点移到邮箱字段，草稿与提交按钮保持可用。
      await fullName.fill("Alex Rivera");
      await expectInvalidEmailBlocked(
        form,
        secondFormTranslator,
        "not-an-email",
        submissions,
      );
      await expect(fullName).toHaveValue("Alex Rivera");
      expect(pageErrors).toEqual([]);
    });
  });
}

test("blocks empty, malformed, whitespace-only, dotless, and formula-prefixed inputs client-side without resetting Turnstile, then submits cleanly once fixed", async ({
  page,
}) => {
  const contactPath = localizePath(DEFAULT_LOCALE, "/contact");
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const submissions: unknown[] = [];

  await acceptCookieBannerIfVisible(page);
  await page.route("**/api/inquiry", async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill(
      checkedInquiryStub({
        status: 200,
        body: {
          success: true,
          data: { referenceId: "e2e-client-valid-ref" },
        },
      }),
    );
  });

  await page.goto(contactPath);
  const form = page.getByTestId("inquiry-form");
  await form.scrollIntoViewIfNeeded();
  const fullName = form.locator('input[name="fullName"]');
  const email = form.locator('input[name="email"]');
  const message = form.locator('textarea[name="message"]');
  const submit = form.getByRole("button", {
    name: submitLabel,
    exact: true,
  });
  await expect(submit).toBeEnabled({ timeout: 15_000 });

  // 空字段提交：单语种站点也完整覆盖空值前置校验、摘要与首个错误字段聚焦。
  await expectEmptyFieldsBlocked(form, formTranslator, submissions);

  await message.fill("Synthetic inquiry draft");

  // 空白姓名：HTML5 原生 required 会放行，但客户端校验必须在发请求前拦截。
  await fullName.fill("   ");
  await email.fill("alex@example.com");
  await submit.click();
  expect(submissions).toHaveLength(0);
  await expect(
    form.getByText(formTranslator("errors.fullName.required"), { exact: true }),
  ).toBeVisible();
  await expect(fullName).toHaveAttribute("aria-invalid", "true");
  await expect(fullName).toBeFocused();
  await expect(fullName).toHaveValue("   ");
  await expect(message).toHaveValue("Synthetic inquiry draft");
  await expect(submit).toBeEnabled();

  // 非法格式、无点号域名与表格公式前缀邮箱：均在本地拦截，0 次请求，Turnstile 不重置。
  await fullName.fill("Alex Rivera");
  for (const invalidEmail of [
    "not-an-email",
    "buyer@localhost",
    "=lead@example.com",
    "+lead@example.com",
    "-lead@example.com",
  ]) {
    await expectInvalidEmailBlocked(
      form,
      formTranslator,
      invalidEmail,
      submissions,
    );
  }

  // 修正为合法合成数据后，直接复用当前有效 Turnstile 令牌完成唯一一次提交。
  await email.fill("alex@example.com");
  await submit.click();
  expect(submissions).toHaveLength(1);
  await expect(form.getByText(successPrefix)).toBeVisible();
  await expect(form.getByText(/e2e-client-valid-ref/)).toBeVisible();
  await expect(fullName).toHaveValue("");
  await expect(email).toHaveValue("");
  await expect(message).toHaveValue("");
  expect(pageErrors).toEqual([]);
});

// 直接拦截原始响应（不经过 checkedInquiryStub 归一化），在真实浏览器中验证所有歧义响应：
// 保留输入与 sessionStorage 草稿、不触发 generate_lead、不自动重发，并展示 unknownSummary。
test("preserves inputs, draft, and blocks conversion tracking for raw ambiguous inquiry responses", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const rawAmbiguousCases = [
    {
      label: "200 empty referenceId",
      status: 200,
      contentType: "application/json",
      body: '{"success":true,"data":{"referenceId":""}}',
    },
    {
      label: "200 whitespace referenceId",
      status: 200,
      contentType: "application/json",
      body: '{"success":true,"data":{"referenceId":"   "}}',
    },
    {
      label: "202 accepted success shape",
      status: 202,
      contentType: "application/json",
      body: '{"success":true,"data":{"referenceId":"e2e-202-ref"}}',
    },
    {
      label: "500 contradictory success shape",
      status: 500,
      contentType: "application/json",
      body: '{"success":true,"data":{"referenceId":"e2e-500-ref"}}',
    },
    {
      label: "500 proxy plain JSON",
      status: 500,
      contentType: "application/json",
      body: '{"error":"Internal Server Error"}',
    },
    {
      label: "524 proxy HTML",
      status: 524,
      contentType: "text/html",
      body: "<html>524 A Timeout Occurred</html>",
    },
    {
      label: "500 INQUIRY_PROCESSING_ERROR",
      status: 500,
      contentType: "application/json",
      body: '{"success":false,"errorCode":"INQUIRY_PROCESSING_ERROR"}',
    },
  ] as const;

  let caseIndex = 0;
  let requestCount = 0;
  await page.route("**/api/inquiry", async (route) => {
    requestCount += 1;
    const current = rawAmbiguousCases[caseIndex];
    if (!current) {
      throw new Error(`Unexpected inquiry request #${requestCount}`);
    }
    await route.fulfill({
      status: current.status,
      contentType: current.contentType,
      body: current.body,
    });
  });

  await page.addInitScript(() => {
    const events: unknown[][] = [];
    (window as unknown as Record<string, unknown>).__leadEvents = events;
    (window as unknown as Record<string, unknown>).gtag = (
      ...args: unknown[]
    ) => {
      events.push(args);
    };
  });

  await page.goto(defaultContactPath);
  const form = page.getByTestId("inquiry-form");
  await form.scrollIntoViewIfNeeded();
  const fullName = form.getByLabel(fullNameLabel, { exact: true });
  const email = form.getByLabel(emailLabel, { exact: true });
  const message = form.getByLabel(messageLabel, { exact: true });
  const submit = form.getByRole("button", { name: submitLabel, exact: true });

  await fullName.fill("Ambiguous Case Buyer");
  await email.fill("ambiguous@example.com");
  await message.fill("Keep this inquiry draft on ambiguous outcomes.");

  const unknownSummary = formTranslator("errors.unknownSummary");
  const serverSummary = formTranslator("errors.serverSummary");

  for (let index = 0; index < rawAmbiguousCases.length; index += 1) {
    caseIndex = index;
    const beforeCount = requestCount;
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await submit.click();

    await expect(form.getByText(unknownSummary, { exact: true })).toBeVisible();
    await expect(form.getByText(serverSummary, { exact: true })).toHaveCount(0);
    await expect(form.getByText(successPrefix)).toHaveCount(0);
    await expect(fullName).toHaveValue("Ambiguous Case Buyer");
    await expect(email).toHaveValue("ambiguous@example.com");
    await expect(message).toHaveValue(
      "Keep this inquiry draft on ambiguous outcomes.",
    );

    const draftAndEvents = await page.evaluate(() => ({
      draft: window.sessionStorage.getItem("inquiry-draft"),
      events:
        ((window as unknown as Record<string, unknown>)
          .__leadEvents as unknown[][]) ?? [],
    }));
    expect(draftAndEvents.draft).toContain(
      "Keep this inquiry draft on ambiguous outcomes.",
    );
    expect(draftAndEvents.events).toEqual([]);
    expect(requestCount).toBe(beforeCount + 1);
  }

  expect(pageErrors).toEqual([]);
});
