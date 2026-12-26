import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InquiryForm } from "@/components/forms/inquiry-form";
import { createInquiryFormCopy } from "@/components/forms/inquiry-form-copy";
import { InquiryFormStaticFallback } from "@/components/forms/inquiry-form-static-fallback";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import { createTestInquiryFormCopy } from "@/test/inquiry-test-messages";
import {
  turnstileLabelsSpy,
  turnstileWidgetResetSpy,
} from "@/test/inquiry-turnstile-mock";
import {
  getFormControls,
  renderInquiryForm,
} from "@/test/inquiry-form-harness";

vi.mock(
  "@/components/security/turnstile",
  async () => await import("@/test/inquiry-turnstile-mock"),
);

const FORBIDDEN_CONTROL_NAMES = [
  "phone",
  "company",
  "subject",
  "quantity",
  "country",
  "port",
  "budget",
] as const;
function assertThreeFieldContract(
  container: HTMLElement,
  copy: ReturnType<typeof createTestInquiryFormCopy>,
) {
  const { fullName, email, message, form } = getFormControls(container);

  expect(fullName).toHaveAttribute("name", "fullName");
  expect(fullName).toHaveAttribute("required");
  expect(fullName).toHaveAttribute("autocomplete", "name");
  expect(fullName).toHaveAttribute("type", "text");

  expect(email).toHaveAttribute("name", "email");
  expect(email).toHaveAttribute("required");
  expect(email).toHaveAttribute("autocomplete", "email");
  expect(email).toHaveAttribute("type", "email");
  expect(email).toHaveAttribute("spellcheck", "false");

  expect(message).toHaveAttribute("name", "message");
  expect(message).not.toHaveAttribute("required");
  expect(within(form).getByText(`(${copy.optional})`)).toBeInTheDocument();

  expect(form.querySelector('input[type="tel"]')).toBeNull();
  for (const name of FORBIDDEN_CONTROL_NAMES) {
    expect(form.querySelector(`[name="${name}"]`)).toBeNull();
  }

  const honeypot = form.querySelector<HTMLInputElement>(
    'input[name="website"]',
  );
  expect(honeypot).not.toBeNull();
  expect(honeypot).toHaveAttribute("type", "text");
  expect(honeypot).not.toHaveAttribute("hidden");
  expect(honeypot).toHaveAttribute("aria-hidden", "true");
  expect(honeypot).toHaveAttribute("autocomplete", "off");
  expect(honeypot).toHaveAttribute("tabIndex", "-1");
  expect(honeypot).toHaveClass("sr-only");
  expect(
    within(form).queryByRole("textbox", { name: /website/i }),
  ).not.toBeInTheDocument();
  expect(within(form).queryAllByRole("textbox")).not.toContain(honeypot);
}

function getFetchBody(): Record<string, unknown> {
  const requestInit = vi.mocked(fetch).mock.calls.at(-1)?.[1];
  expect(requestInit).toBeDefined();
  return JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
}

describe("InquiryForm contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    turnstileLabelsSpy.mockClear();
    window.localStorage.clear();
    window.sessionStorage.clear();
    delete (window as unknown as Record<string, unknown>).gtag;
    global.fetch = vi.fn(async () =>
      Response.json({
        success: true,
        data: { referenceId: "inq-ref-1" },
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the three-field contract", () => {
    const { container, copy } = renderInquiryForm();
    assertThreeFieldContract(container, copy);
  });

  it("passes inquiry copy to TurnstileWidget", () => {
    const { copy } = renderInquiryForm();

    expect(turnstileLabelsSpy).toHaveBeenCalledWith(copy.turnstile);
  });

  it("restores the current-tab inquiry draft after the form remounts", () => {
    const firstRender = renderInquiryForm();
    const firstControls = getFormControls(firstRender.container);

    fireEvent.input(firstControls.fullName, {
      target: { value: "Ada Buyer" },
    });
    fireEvent.input(firstControls.email, {
      target: { value: "ada@example.com" },
    });
    fireEvent.input(firstControls.message, {
      target: { value: "Keep this inquiry while switching languages" },
    });

    firstRender.unmount();
    const secondRender = renderInquiryForm();
    const restored = getFormControls(secondRender.container);

    expect(restored.fullName).toHaveValue("Ada Buyer");
    expect(restored.email).toHaveValue("ada@example.com");
    expect(restored.message).toHaveValue(
      "Keep this inquiry while switching languages",
    );
  });

  it("ignores invalid inquiry draft data", () => {
    window.sessionStorage.setItem("inquiry-draft", "not-json");

    const { container } = renderInquiryForm();
    const controls = getFormControls(container);

    expect(controls.fullName).toHaveValue("");
    expect(controls.email).toHaveValue("");
    expect(controls.message).toHaveValue("");
  });

  it("deletes the saved inquiry draft once every field is cleared", () => {
    const { container } = renderInquiryForm();
    const { fullName, email, message } = getFormControls(container);

    fireEvent.input(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.input(email, { target: { value: "ada@example.com" } });
    fireEvent.input(message, { target: { value: "Keep this inquiry" } });
    expect(window.sessionStorage.getItem("inquiry-draft")).not.toBeNull();

    fireEvent.input(fullName, { target: { value: "" } });
    fireEvent.input(email, { target: { value: "" } });
    expect(window.sessionStorage.getItem("inquiry-draft")).not.toBeNull();

    fireEvent.input(message, { target: { value: "" } });
    expect(window.sessionStorage.getItem("inquiry-draft")).toBeNull();
  });

  it("serializes a filled website honeypot into the inquiry payload", async () => {
    const { container } = renderInquiryForm();
    const { fullName, email, form } = getFormControls(container);
    const honeypot = form.querySelector<HTMLInputElement>(
      'input[name="website"]',
    );

    expect(honeypot).not.toBeNull();
    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.change(email, { target: { value: "ada@example.com" } });
    fireEvent.change(honeypot!, {
      target: { value: "https://spam.example" },
    });

    await act(async () => {
      fireEvent.submit(form);
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/inquiry",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(getFetchBody()).toMatchObject({
      fullName: "Ada Buyer",
      email: "ada@example.com",
      website: "https://spam.example",
      turnstileToken: "mock-inquiry-turnstile-token",
    });
  });

  it("posts to /api/inquiry with optional blank message", async () => {
    const { container, copy } = renderInquiryForm();
    const { fullName, email, form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.change(email, { target: { value: "ada@example.com" } });

    await act(async () => {
      fireEvent.submit(form);
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/inquiry",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(getFetchBody()).toMatchObject({
      fullName: "Ada Buyer",
      email: "ada@example.com",
      website: "",
      turnstileToken: "mock-inquiry-turnstile-token",
      // 页面语言随询盘提交，业主邮件据此显示买家语言（测试环境 useLocale 为 en）。
      locale: "en",
    });
    expect(getFetchBody()).not.toHaveProperty("message");
    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );
  });

  it("does not post without a Turnstile token", async () => {
    const { container, copy } = renderInquiryForm();
    const { fullName, email, form } = getFormControls(container);

    fireEvent.change(fullName, { target: { value: "No Token" } });
    fireEvent.change(email, { target: { value: "token@example.com" } });

    // 按钮在拿到令牌前必须是禁用的。把 `disabled={isSubmitting || !turnstileReady}`
    // 里的 `!turnstileReady` 去掉，下面两条依然全绿——买家点得动，然后收到一次
    // 假的「安全校验失败」。禁用是第一道，不发请求是第二道，两道都要守。
    expect(screen.getByRole("button", { name: copy.submit })).toBeDisabled();

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByText(copy.errors.securitySummary)).toBeInTheDocument();
  });

  it("renders recognized field errors with aria relationships", async () => {
    const copy = createTestInquiryFormCopy();
    const fallback = <InquiryFormStaticFallback copy={copy} />;
    const { container } = render(
      <InquiryForm copy={copy} fallback={fallback} />,
    );
    const { fullName, email, message, form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.change(email, { target: { value: "ada@example.com" } });
    fireEvent.change(message, { target: { value: "Valid synthetic message" } });

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errorCode: "INQUIRY_VALIDATION_FAILED",
          details: [
            "errors.fullName.invalid",
            "errors.email.invalid",
            "errors.message.tooLong",
            "errors.phone.invalid",
          ],
        }),
        { status: 400 },
      ),
    );

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(
      await screen.findByText(copy.errors.fieldSummary),
    ).toBeInTheDocument();
    expect(screen.queryByText("errors.phone.invalid")).not.toBeInTheDocument();

    // aria-describedby 指向的元素要真正读出该字段的错误文案。
    expect(fullName).toHaveAttribute("aria-invalid", "true");
    expect(fullName).toHaveAttribute(
      "aria-describedby",
      "inquiry-full-name-error",
    );
    expect(
      document.getElementById("inquiry-full-name-error"),
    ).toHaveTextContent(copy.errors.fields["errors.fullName.invalid"]);

    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAttribute("aria-describedby", "inquiry-email-error");
    expect(document.getElementById("inquiry-email-error")).toHaveTextContent(
      copy.errors.fields["errors.email.invalid"],
    );

    expect(message).toHaveAttribute("aria-invalid", "true");
    expect(message).toHaveAttribute(
      "aria-describedby",
      "inquiry-message-hint inquiry-message-error",
    );
    expect(document.getElementById("inquiry-message-error")).toHaveTextContent(
      copy.errors.fields["errors.message.tooLong"],
    );
    expect(document.getElementById("inquiry-message-hint")).toBeTruthy();

    // 焦点管理合同（组件层证明接线；真实视口滚动由 E2E 证明）：
    // 第一个无效字段获得焦点。
    await waitFor(() => expect(document.activeElement).toBe(fullName));

    // 错误摘要走程序化聚焦单通道：不得保留 role="alert"/aria-live，
    // 否则与焦点播报形成双重朗读。role/aria-live 挂在 callout 根元素，
    // 必须定位根元素断言——查内层文本 div 会造成假绿灯。
    const summaryCallout = screen
      .getByText(copy.errors.fieldSummary)
      .closest('[data-slot="status-callout"]');
    expect(summaryCallout).not.toBeNull();
    expect(summaryCallout).not.toHaveAttribute("role", "alert");
    expect(summaryCallout).not.toHaveAttribute("aria-live");
  });

  it("clears fullName, email, and message after contact success while keeping the reference ID", async () => {
    const { container, copy } = renderInquiryForm();
    const { fullName, email, message, form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.change(email, { target: { value: "ada@example.com" } });
    fireEvent.change(message, {
      target: { value: "Need sample offering specs" },
    });
    fireEvent.input(form);

    expect(window.sessionStorage.getItem("inquiry-draft")).not.toBeNull();

    await act(async () => {
      fireEvent.submit(form);
    });

    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );
    expect(fullName).toHaveValue("");
    expect(email).toHaveValue("");
    expect(message).toHaveValue("");
    expect(window.sessionStorage.getItem("inquiry-draft")).toBeNull();
  });

  it("preserves filled fields after validation failure", async () => {
    const { container, copy } = renderInquiryForm();
    const { fullName, email, message, form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Error Buyer" } });
    fireEvent.change(email, { target: { value: "error@example.com" } });
    fireEvent.change(message, { target: { value: "Keep this text" } });

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errorCode: "INQUIRY_VALIDATION_FAILED",
          details: ["errors.email.invalid"],
        }),
        { status: 400 },
      ),
    );

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(
      await screen.findByText(copy.errors.fieldSummary),
    ).toBeInTheDocument();
    expect(fullName).toHaveValue("Error Buyer");
    expect(email).toHaveValue("error@example.com");
    expect(message).toHaveValue("Keep this text");
  });

  it("shows a rate-limit state with cooldown and gates resubmission after HTTP 429", async () => {
    vi.useFakeTimers();
    // 断言失败也不能把假时钟泄漏给后续测试。
    try {
      const { container, copy } = renderInquiryForm();
      const { fullName, email, message, form } = getFormControls(container);

      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      fireEvent.change(fullName, { target: { value: "Retry Buyer" } });
      fireEvent.change(email, { target: { value: "retry@example.com" } });
      fireEvent.change(message, { target: { value: "Retry message" } });

      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            errorCode: "RATE_LIMIT_EXCEEDED",
          }),
          { status: 429, headers: { "Retry-After": "60" } },
        ),
      );

      await act(async () => {
        fireEvent.submit(form);
      });

      // 限流有专属文案，不再伪装成服务器故障；已填内容保留。
      expect(
        screen.getByText(copy.errors.rateLimitSummary),
      ).toBeInTheDocument();
      expect(fullName).toHaveValue("Retry Buyer");
      expect(email).toHaveValue("retry@example.com");
      expect(message).toHaveValue("Retry message");

      // 冷却期内按钮门控，Enter 提交不发第二次请求，也不覆盖限流反馈。
      const submitButton = within(form).getByRole("button", {
        name: copy.submit,
      });
      expect(submitButton).toBeDisabled();

      await act(async () => {
        fireEvent.submit(form);
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(copy.errors.rateLimitSummary),
      ).toBeInTheDocument();

      // 冷却期内即使取得新 token，限流门控仍然优先：按钮不允许提前解锁。
      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      expect(submitButton).toBeDisabled();

      await act(async () => {
        fireEvent.submit(form);
      });
      expect(fetch).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      // 冷却结束有 ready 提示；冷却期内已取得的新令牌此刻生效，按钮解锁。
      expect(screen.getByText(copy.errors.rateLimitReady)).toBeInTheDocument();
      expect(submitButton).toBeEnabled();

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(getFetchBody()).toMatchObject({
        fullName: "Retry Buyer",
        email: "retry@example.com",
        message: "Retry message",
        turnstileToken: "mock-inquiry-turnstile-token",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains Turnstile expiry without stealing focus and recovers on a fresh token", async () => {
    const { container, copy } = renderInquiryForm();
    const { form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    const submitButton = within(form).getByRole("button", {
      name: copy.submit,
    });
    expect(submitButton).toBeEnabled();
    expect(screen.queryByText(copy.turnstile.expired)).not.toBeInTheDocument();

    // 买家填了几分钟长文后令牌过期：按钮禁用，但出现解释性提示。
    // 过期提示不得抢走当前输入焦点（polite 提示 + 不移动焦点）。
    const messageBox = container.querySelector(
      'textarea[name="message"]',
    ) as HTMLTextAreaElement;
    messageBox.focus();
    fireEvent.click(screen.getByTestId("inquiry-turnstile-expire"));

    expect(await screen.findByText(copy.turnstile.expired)).toBeVisible();
    expect(document.activeElement).toBe(messageBox);

    // 新令牌到达后提示消失、按钮恢复，不需要任何手动刷新。
    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    expect(screen.queryByText(copy.turnstile.expired)).not.toBeInTheDocument();
    expect(submitButton).toBeEnabled();
  });

  it("keeps summary-only behavior for unknown field details", async () => {
    const copy = createTestInquiryFormCopy();
    const fallback = <InquiryFormStaticFallback copy={copy} />;
    const { container } = render(
      <InquiryForm copy={copy} fallback={fallback} />,
    );
    const { fullName, email, message, form } = getFormControls(container);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
    fireEvent.change(email, { target: { value: "ada@example.com" } });

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errorCode: "INQUIRY_VALIDATION_FAILED",
          details: ["errors.phone.invalid", "errors.company.tooLong"],
        }),
        { status: 400 },
      ),
    );

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(
      await screen.findByText(copy.errors.fieldSummary),
    ).toBeInTheDocument();
    expect(screen.queryByText("errors.phone.invalid")).not.toBeInTheDocument();
    expect(fullName).not.toHaveAttribute("aria-invalid");
    expect(email).not.toHaveAttribute("aria-invalid");
    expect(message).not.toHaveAttribute("aria-invalid");
    expect(message).toHaveAttribute("aria-describedby", "inquiry-message-hint");

    // 无可识别字段错误时，聚焦降级目标：错误摘要（tabIndex=-1，可程序聚焦
    // 但不进入 Tab 序）。
    // ref 挂在 callout 根元素上，文本是其子节点：定位到根再比较。
    const summaryCallout = screen
      .getByText(copy.errors.fieldSummary)
      .closest('[data-slot="status-callout"]');
    await waitFor(() => expect(document.activeElement).toBe(summaryCallout));
  });

  it("declares noValidate on the form while keeping semantic input attributes", () => {
    const { container } = renderInquiryForm();
    const { form, fullName, email, message } = getFormControls(container);

    expect(form).toHaveAttribute("novalidate");
    expect(fullName).toHaveAttribute("required");
    expect(email).toHaveAttribute("required");
    expect(email).toHaveAttribute("type", "email");
    expect(email).toHaveAttribute("inputmode", "email");
    expect(message).toHaveAttribute("maxlength", "2000");
  });

  it.each([
    {
      label: "empty required fields",
      fullName: "",
      email: "",
      expectedFullNameError: "errors.fullName.required" as const,
      expectedEmailError: "errors.email.required" as const,
      expectedFocusField: "fullName" as const,
    },
    {
      label: "whitespace-only fullName",
      fullName: "   ",
      email: "alex@example.com",
      expectedFullNameError: "errors.fullName.required" as const,
      expectedEmailError: null,
      expectedFocusField: "fullName" as const,
    },
    {
      label: "malformed email",
      fullName: "Alex Rivera",
      email: "not-an-email",
      expectedFullNameError: null,
      expectedEmailError: "errors.email.invalid" as const,
      expectedFocusField: "email" as const,
    },
    {
      label: "dotless domain email",
      fullName: "Alex Rivera",
      email: "buyer@localhost",
      expectedFullNameError: null,
      expectedEmailError: "errors.email.invalid" as const,
      expectedFocusField: "email" as const,
    },
    {
      label: "equals-prefixed email",
      fullName: "Alex Rivera",
      email: "=lead@example.com",
      expectedFullNameError: null,
      expectedEmailError: "errors.email.invalid" as const,
      expectedFocusField: "email" as const,
    },
    {
      label: "plus-prefixed email",
      fullName: "Alex Rivera",
      email: "+lead@example.com",
      expectedFullNameError: null,
      expectedEmailError: "errors.email.invalid" as const,
      expectedFocusField: "email" as const,
    },
    {
      label: "minus-prefixed email",
      fullName: "Alex Rivera",
      email: "-lead@example.com",
      expectedFullNameError: null,
      expectedEmailError: "errors.email.invalid" as const,
      expectedFocusField: "email" as const,
    },
  ])(
    "blocks $label client-side with 0 POST requests and 0 Turnstile resets",
    async ({
      fullName: fullNameValue,
      email: emailValue,
      expectedFullNameError,
      expectedEmailError,
      expectedFocusField,
    }) => {
      const { container, copy } = renderInquiryForm();
      const { fullName, email, message, form } = getFormControls(container);

      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      fireEvent.change(fullName, { target: { value: fullNameValue } });
      fireEvent.change(email, { target: { value: emailValue } });
      fireEvent.change(message, { target: { value: "Keep draft intact" } });

      const submitButton = within(form).getByRole("button", {
        name: copy.submit,
      });
      expect(submitButton).toBeEnabled();

      await act(async () => {
        fireEvent.submit(form);
      });

      // 本地拦截不得发网络请求，也不得重置尚未消耗的 Turnstile 令牌。
      expect(fetch).not.toHaveBeenCalled();
      expect(turnstileWidgetResetSpy).not.toHaveBeenCalled();
      expect(submitButton).toBeEnabled();

      // 草稿内容必须原样保留。
      expect(fullName).toHaveValue(fullNameValue);
      expect(email).toHaveValue(emailValue);
      expect(message).toHaveValue("Keep draft intact");

      // 展示站内本地化错误摘要与字段级无障碍绑定。
      expect(screen.getByText(copy.errors.fieldSummary)).toBeInTheDocument();
      if (expectedFullNameError) {
        expect(fullName).toHaveAttribute("aria-invalid", "true");
        expect(fullName).toHaveAttribute(
          "aria-describedby",
          "inquiry-full-name-error",
        );
        expect(
          document.getElementById("inquiry-full-name-error"),
        ).toHaveTextContent(copy.errors.fields[expectedFullNameError]);
      } else {
        expect(fullName).not.toHaveAttribute("aria-invalid");
      }

      if (expectedEmailError) {
        expect(email).toHaveAttribute("aria-invalid", "true");
        expect(email).toHaveAttribute(
          "aria-describedby",
          "inquiry-email-error",
        );
        expect(
          document.getElementById("inquiry-email-error"),
        ).toHaveTextContent(copy.errors.fields[expectedEmailError]);
      } else {
        expect(email).not.toHaveAttribute("aria-invalid");
      }

      const expectedFocusControl =
        expectedFocusField === "fullName" ? fullName : email;
      await waitFor(() =>
        expect(document.activeElement).toBe(expectedFocusControl),
      );
    },
  );

  it("renders Spanish inline errors when locale copy is es and lets the buyer resubmit with the same Turnstile token", async () => {
    const esMessages = getSourceMessages("es");
    const esFormMessages = (
      esMessages.inquiry as { form: Record<string, unknown> }
    ).form;
    const readEsMessage = (keyPath: string): string => {
      const value = keyPath.split(".").reduce<unknown>((current, key) => {
        if (typeof current !== "object" || current === null) return undefined;
        return (current as Record<string, unknown>)[key];
      }, esFormMessages);
      if (typeof value !== "string") {
        throw new Error(`Missing es inquiry message: ${keyPath}`);
      }
      return value;
    };
    const copy = createInquiryFormCopy(
      readEsMessage,
      "sales@example.invalid",
      readEsMessage("privacyNotice"),
    );
    const fallback = <InquiryFormStaticFallback copy={copy} />;
    const { container } = render(
      <InquiryForm copy={copy} fallback={fallback} />,
    );
    const form = within(container).getByTestId("inquiry-form");
    const fullName = within(form).getByLabelText(copy.fullName);
    const email = within(form).getByLabelText(copy.email);

    fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
    fireEvent.change(fullName, { target: { value: "   " } });
    fireEvent.change(email, { target: { value: "not-an-email" } });

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(turnstileWidgetResetSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText("Revisa los campos resaltados e inténtalo de nuevo."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("El nombre completo es obligatorio"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Introduce una dirección de correo válida"),
    ).toBeInTheDocument();

    // 修正输入后直接复用现有 Turnstile 令牌完成一次提交。
    fireEvent.change(fullName, { target: { value: "Alex Rivera" } });
    fireEvent.change(email, { target: { value: "alex@example.com" } });

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );
  });
});

describe("InquiryForm hydration", () => {
  it("SSR renders the static fallback without a live form", () => {
    const copy = createTestInquiryFormCopy();
    const fallback = <InquiryFormStaticFallback copy={copy} />;
    const html = renderToString(
      <InquiryForm copy={copy} fallback={fallback} />,
    );

    expect(html).toContain('data-testid="inquiry-form-static-fallback"');
    expect(html).toContain(copy.noJsExplanation);
    expect(html).not.toMatch(/<form[\s>]/);
    expect(html).not.toContain('data-testid="inquiry-form"');
  });
});

describe("InquiryFormStaticFallback", () => {
  const templateEmail = SINGLE_SITE_CONFIG.contact.email;

  afterEach(() => {
    SINGLE_SITE_CONFIG.contact.email = templateEmail;
  });

  // 公开邮箱留空时不展示 mailto；派生站填了邮箱后无 JS 买家才有可点的联系方式。
  it.each([
    { email: "", expectedHref: null },
    { email: "sales@acme.example", expectedHref: "mailto:sales@acme.example" },
  ])(
    "shows the no-JS explanation without a form when the public email is $email",
    ({ email, expectedHref }) => {
      SINGLE_SITE_CONFIG.contact.email = email;
      const copy = createTestInquiryFormCopy();
      const { container } = render(<InquiryFormStaticFallback copy={copy} />);

      expect(screen.getByText(copy.noJsExplanation)).toBeInTheDocument();
      expect(screen.queryByRole("link")?.getAttribute("href") ?? null).toBe(
        expectedHref,
      );
      expect(container.querySelector("form")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );
});
