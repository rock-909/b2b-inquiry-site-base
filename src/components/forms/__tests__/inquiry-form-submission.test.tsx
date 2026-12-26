import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths";
import {
  getFormControls,
  renderInquiryForm,
} from "@/test/inquiry-form-harness";
import { turnstileWidgetResetSpy } from "@/test/inquiry-turnstile-mock";
import { AIRTABLE_REQUEST_TIMEOUT_MS } from "@/lib/airtable/service";
import { DEFAULT_RESEND_TIMEOUT_MS } from "@/lib/email/resend-http-client";
import { TURNSTILE_VERIFY_TIMEOUT_MS } from "@/lib/security/turnstile";
import { UPSTASH_OPERATION_TIMEOUT_MS } from "@/lib/security/stores/rate-limit-store";

vi.mock(
  "@/components/security/turnstile",
  async () => await import("@/test/inquiry-turnstile-mock"),
);

/**
 * 提交生命周期的行为证明：提交锁、令牌一次性、widget 重置、网络异常降级。
 *
 * 这些以前由一个共用提交 hook 的测试守着，测的是那个 hook 的内部状态机；逻辑
 * 内联回表单后，守的是买家真正看得见的东西。
 * 字段契约与错误文案在 `inquiry-form.test.tsx`，装备两边共用。
 */

function successResponse() {
  return Response.json({ success: true, data: { referenceId: "inq-ref-1" } });
}

function fillRequiredFields(container: HTMLElement) {
  const controls = getFormControls(container);
  fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
  fireEvent.change(controls.fullName, { target: { value: "Ada Buyer" } });
  fireEvent.change(controls.email, { target: { value: "ada@example.com" } });
  return controls;
}

describe("InquiryForm submission lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    delete (window as unknown as Record<string, unknown>).gtag;
    global.fetch = vi.fn(async () => successResponse());
  });

  it("locks the submit button while the request is in flight", async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { container, copy } = renderInquiryForm();
    const { form } = fillRequiredFields(container);
    const submit = within(form).getByRole("button", { name: copy.submit });

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(submit).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);

    // 按钮禁用不等于关门：回车仍然能提交。不锁住的话买家连点两下，
    // 业主收到两条一模一样的询盘。
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch(successResponse());
    });
    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );
  });

  it("keeps the fields unchangeable while the request is in flight", async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const user = userEvent.setup();
    const { container, copy } = renderInquiryForm();
    const { form, fullName, email, message } = fillRequiredFields(container);

    await act(async () => {
      fireEvent.submit(form);
    });

    // 等待期间补写的内容不会进入已发出的请求；若还能改，成功后被清空的
    // 就是买家以为发出、实际没发的文字。
    await user.type(message, " Also need CE certificates");
    await user.type(fullName, " Jr");
    await user.type(email, "x");
    expect(message).toHaveValue("");
    expect(fullName).toHaveValue("Ada Buyer");
    expect(email).toHaveValue("ada@example.com");
    expect(window.sessionStorage.getItem("inquiry-draft")).toBeNull();

    await act(async () => {
      resolveFetch(successResponse());
    });
    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );

    // 落定后重新可编辑。
    expect(fullName).toHaveValue("");
    await user.type(fullName, "Grace");
    expect(fullName).toHaveValue("Grace");
  });

  it("keeps a newer draft when an earlier form's request succeeds late", async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    // 买家提交后在请求落定前离开联系页，再回来写一段新的、尚未发送的需求。
    const oldForm = renderInquiryForm();
    const { form } = fillRequiredFields(oldForm.container);
    await act(async () => {
      fireEvent.submit(form);
    });
    oldForm.unmount();

    const newForm = renderInquiryForm();
    fireEvent.input(getFormControls(newForm.container).message, {
      target: { value: "New unsent requirements" },
    });

    // 旧请求的成功只能清掉它自己发出的那份草稿，不能清掉新写的。
    await act(async () => {
      resolveFetch(successResponse());
    });
    newForm.unmount();

    const returned = renderInquiryForm();
    expect(getFormControls(returned.container).message).toHaveValue(
      "New unsent requirements",
    );
  });

  it("requires a fresh Turnstile token for the next submit", async () => {
    const { container, copy } = renderInquiryForm();
    const { form } = fillRequiredFields(container);

    await act(async () => {
      fireEvent.submit(form);
    });
    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );

    // 令牌是一次性的。提交落定后不清掉，第二次提交会带着废令牌被服务端拒，
    // 买家看到的是一条无从下手的安全错误。
    await act(async () => {
      fireEvent.submit(form);
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(copy.errors.securitySummary)).toBeInTheDocument();
  });

  it("finishes a successful inquiry when analytics throws", async () => {
    window.gtag = vi.fn(() => {
      throw new Error("analytics unavailable");
    });

    const { container, copy } = renderInquiryForm();
    const { form, fullName, email } = fillRequiredFields(container);

    await act(async () => {
      fireEvent.submit(form);
    });

    await screen.findByText(
      `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
    );
    expect(fullName).toHaveValue("");
    expect(email).toHaveValue("");
    expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
  });

  it("resets the Turnstile widget after a failed submit", async () => {
    // 使用确认未投递的服务端前置错误（503 TURNSTILE_UNAVAILABLE）验证 reset 链路；
    // 500 INQUIRY_PROCESSING_ERROR 属于结果未知，在下方专门断言。
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          errorCode: "TURNSTILE_UNAVAILABLE",
        }),
        { status: 503 },
      ),
    );

    const { container, copy } = renderInquiryForm();
    const { form } = fillRequiredFields(container);

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(await screen.findByText(copy.errors.serverSummary)).toBeVisible();
    // 不让 widget 重新出题，买家就再也拿不到令牌，提交按钮永远禁用。
    expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
  });

  it("recovers when the inquiry request never settles", async () => {
    vi.useFakeTimers();
    // jsdom 的 `AbortSignal.timeout` 走真实计时器，假时钟推不动它。换一个语义
    // 相同、但用可控计时器的实现，才能在测试里把整个请求预算跑完。
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
          () =>
            controller.abort(
              new DOMException("The operation timed out.", "TimeoutError"),
            ),
          ms,
        );
        return controller.signal;
      });

    // 永不 settle 的请求。连接或 Worker 被中间盒吞掉时就是这个形状：fetch 既不
    // resolve 也不 reject，`mockRejectedValueOnce` 那条测试证明不了这一种。
    vi.mocked(fetch).mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );

    try {
      const { container, copy } = renderInquiryForm();
      const { form } = fillRequiredFields(container);

      await act(async () => {
        fireEvent.submit(form);
      });

      const budgetMs = timeoutSpy.mock.calls[0]?.[0];
      // 没有预算就没有出路：这一行在加超时之前就会红。
      expect(budgetMs).toBeTypeOf("number");
      // 限流、验证串行，两个交付通道并行。
      const serverWorstCaseMs =
        UPSTASH_OPERATION_TIMEOUT_MS +
        TURNSTILE_VERIFY_TIMEOUT_MS +
        Math.max(DEFAULT_RESEND_TIMEOUT_MS, AIRTABLE_REQUEST_TIMEOUT_MS);
      expect(Number(budgetMs)).toBeGreaterThan(serverWorstCaseMs);
      // 也要有上界：预算调到五分钟同样是死路，买家只会看着按钮一直转。
      expect(Number(budgetMs)).toBeLessThanOrEqual(serverWorstCaseMs * 2);

      await act(async () => {
        vi.advanceTimersByTime(Number(budgetMs));
      });

      // 超时后结果未知：不能断言失败或成功，必须保留输入且不自动发起第二次请求。
      expect(
        screen.queryByText(copy.errors.serverSummary),
      ).not.toBeInTheDocument();
      expect(screen.getByText(copy.errors.unknownSummary)).toBeVisible();
      expect(fetch).toHaveBeenCalledTimes(1);
      // 令牌一次性，落定后必须让 widget 重新出题，否则按钮永远禁用。
      expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      expect(
        within(form).getByRole("button", { name: copy.submit }),
      ).toBeEnabled();
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("still submits on browsers without AbortSignal", async () => {
    // 支持范围外的老浏览器连 `AbortSignal` 全局都没有。探测写成
    // `typeof AbortSignal.timeout` 会抛 ReferenceError，异常逃出去之后表单永远
    // 停在「提交中」——为了加预算反而造出一条更死的路。宁可退回没有预算的老行为。
    const original = globalThis.AbortSignal;
    Reflect.deleteProperty(globalThis, "AbortSignal");

    try {
      const { container, copy } = renderInquiryForm();
      const { form } = fillRequiredFields(container);

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      await screen.findByText(
        `${copy.success} ${copy.referenceLabel}: inq-ref-1`,
      );
    } finally {
      globalThis.AbortSignal = original;
    }
  });

  it("shows an unknown-outcome warning and preserves inputs when the network request throws", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const { container, copy } = renderInquiryForm();
    const { form, fullName, email, message } = fillRequiredFields(container);
    fireEvent.change(message, {
      target: { value: "Synthetic quote request" },
    });
    fireEvent.input(form);

    await act(async () => {
      fireEvent.submit(form);
    });

    expect(
      screen.queryByText(copy.errors.serverSummary),
    ).not.toBeInTheDocument();
    const callout = (
      await screen.findByText(copy.errors.unknownSummary)
    ).closest('[data-slot="status-callout"]');
    expect(callout).not.toBeNull();
    expect(callout).not.toHaveAttribute("role", "alert");
    expect(callout).not.toHaveAttribute("aria-live");
    // 断网不该顺手清空表单或草稿，也不自动重发第二次请求。
    expect(fullName).toHaveValue("Ada Buyer");
    expect(email).toHaveValue("ada@example.com");
    expect(message).toHaveValue("Synthetic quote request");
    expect(window.sessionStorage.getItem("inquiry-draft")).not.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps visible inputs without auto-retrying when the server accepted the request but the client lost the response, then allows manual retry", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
          () =>
            controller.abort(
              new DOMException("The operation timed out.", "TimeoutError"),
            ),
          ms,
        );
        return controller.signal;
      });

    try {
      // 模拟服务端已接收请求并继续投递，但浏览器在收到响应前超时断开。
      let serverAcceptedCount = 0;
      vi.mocked(fetch)
        .mockImplementationOnce((_input, init) => {
          serverAcceptedCount += 1;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            );
          });
        })
        .mockImplementationOnce(async () => {
          serverAcceptedCount += 1;
          return Response.json({
            success: true,
            data: { referenceId: "inq-ref-2" },
          });
        });

      const { container, copy } = renderInquiryForm();
      const { form, fullName, email, message } = fillRequiredFields(container);
      fireEvent.change(message, {
        target: { value: "Synthetic spec inquiry" },
      });
      fireEvent.input(form);

      await act(async () => {
        fireEvent.submit(form);
      });

      const budgetMs = Number(timeoutSpy.mock.calls[0]?.[0]);
      await act(async () => {
        vi.advanceTimersByTime(budgetMs);
      });

      expect(serverAcceptedCount).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(screen.getByText(copy.errors.unknownSummary)).toBeVisible();
      expect(fullName).toHaveValue("Ada Buyer");
      expect(email).toHaveValue("ada@example.com");
      expect(message).toHaveValue("Synthetic spec inquiry");
      expect(window.sessionStorage.getItem("inquiry-draft")).not.toBeNull();
      expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);

      // 焦点移至状态提示框（无无效字段时降级到 errorSummaryRef）。
      const callout = screen
        .getByText(copy.errors.unknownSummary)
        .closest('[data-slot="status-callout"]');
      await act(async () => {
        vi.runAllTimers();
      });
      expect(document.activeElement).toBe(callout);

      // 未重新验证前按钮保持禁用，不自动发起第二次请求。
      const submitButton = within(form).getByRole("button", {
        name: copy.submit,
      });
      expect(submitButton).toBeDisabled();

      // 买家重新完成验证后手动重试。
      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      expect(submitButton).toBeEnabled();

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(serverAcceptedCount).toBe(2);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText(`${copy.success} ${copy.referenceLabel}: inq-ref-2`),
      ).toBeVisible();
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(LOCALES_CONFIG.locales)(
    "renders %s unknown-outcome copy with rescue mailto link for non-JSON 504 HTML",
    async (locale) => {
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response("<html>504 Gateway Timeout</html>", { status: 504 }),
      );

      const { container, copy } = renderInquiryForm({
        locale,
        rescueEmail: "sales@example.invalid",
      });
      const { form, fullName, email } = getFormControls(container, copy);
      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
      fireEvent.change(email, { target: { value: "ada@example.com" } });

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(await screen.findByText(copy.errors.unknownSummary)).toBeVisible();
      expect(
        screen.queryByText(copy.errors.serverSummary),
      ).not.toBeInTheDocument();

      const rescueLink = screen.getByRole("link", {
        name: "sales@example.invalid",
      });
      expect(rescueLink).toHaveAttribute(
        "href",
        `mailto:sales@example.invalid?subject=${encodeURIComponent(copy.turnstile.rescueSubject)}`,
      );
      expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
    },
  );

  it("omits the rescue mailto link when unconfigured and remains accurate when sessionStorage is unavailable", async () => {
    const getItemSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage blocked");
      });
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage blocked");
      });

    try {
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response("<html>502 Bad Gateway</html>", { status: 502 }),
      );

      const { container, copy } = renderInquiryForm({
        rescueEmail: undefined,
      });
      const { form, fullName, email, message } = getFormControls(
        container,
        copy,
      );
      fireEvent.click(screen.getByTestId("inquiry-turnstile-success"));
      fireEvent.change(fullName, { target: { value: "Ada Buyer" } });
      fireEvent.change(email, { target: { value: "ada@example.com" } });
      fireEvent.change(message, { target: { value: "Synthetic details" } });
      fireEvent.input(form);

      await act(async () => {
        fireEvent.submit(form);
      });

      const summary = await screen.findByText(copy.errors.unknownSummary);
      expect(summary).toBeVisible();
      const callout = summary.closest('[data-slot="status-callout"]');
      expect(callout).not.toBeNull();
      expect(
        within(callout as HTMLElement).queryByRole("link"),
      ).not.toBeInTheDocument();
      expect(fullName).toHaveValue("Ada Buyer");
      expect(email).toHaveValue("ada@example.com");
      expect(message).toHaveValue("Synthetic details");
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });

  it.each([
    [
      "200 carrying RATE_LIMIT_EXCEEDED",
      200,
      { success: false, errorCode: "RATE_LIMIT_EXCEEDED" },
    ],
    [
      "503 carrying an unregistered errorCode",
      503,
      { success: false, errorCode: "UPSTREAM_MAINTENANCE" },
    ],
  ])(
    "treats %s as an unknown outcome without auto-retrying or clearing inputs",
    async (_label, status, body) => {
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status }),
      );

      const { container, copy } = renderInquiryForm();
      const { form, fullName, email, message } = fillRequiredFields(container);
      fireEvent.change(message, {
        target: { value: "Synthetic protocol mismatch inquiry" },
      });
      fireEvent.input(form);

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(await screen.findByText(copy.errors.unknownSummary)).toBeVisible();
      expect(
        screen.queryByText(copy.errors.rateLimitSummary),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(copy.errors.serverSummary),
      ).not.toBeInTheDocument();
      expect(fullName).toHaveValue("Ada Buyer");
      expect(email).toHaveValue("ada@example.com");
      expect(message).toHaveValue("Synthetic protocol mismatch inquiry");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
    },
  );

  // 直接用原始 Response 验证真实表单 UI，不经归一化夹具：
  // 所有歧义响应必须保留输入与草稿、不触发 generate_lead、不自动重发，并展示 unknownSummary。
  it.each([
    [
      "200 missing referenceId",
      200,
      '{"success":true,"data":{}}',
      "application/json",
    ],
    [
      "200 empty referenceId",
      200,
      '{"success":true,"data":{"referenceId":""}}',
      "application/json",
    ],
    [
      "200 whitespace-only referenceId",
      200,
      '{"success":true,"data":{"referenceId":"   \\t\\n "}}',
      "application/json",
    ],
    [
      "202 accepted with success-shaped body",
      202,
      '{"success":true,"data":{"referenceId":"inq-202-accepted"}}',
      "application/json",
    ],
    [
      "contradictory 500 success-shaped body",
      500,
      '{"success":true,"data":{"referenceId":"inq-500-contradictory"}}',
      "application/json",
    ],
    [
      "proxy plain JSON 500",
      500,
      '{"error":"Internal Server Error"}',
      "application/json",
    ],
    [
      "proxy HTML 500",
      500,
      "<html>500 Internal Server Error</html>",
      "text/html",
    ],
    [
      "proxy plain JSON 524",
      524,
      '{"error":"A Timeout Occurred"}',
      "application/json",
    ],
    ["proxy HTML 524", 524, "<html>524 A Timeout Occurred</html>", "text/html"],
    [
      "500 INQUIRY_PROCESSING_ERROR",
      500,
      '{"success":false,"errorCode":"INQUIRY_PROCESSING_ERROR"}',
      "application/json",
    ],
  ])(
    "preserves inputs and draft, skips generate_lead, and shows unknownSummary for raw %s",
    async (_label, status, body, contentType) => {
      const gtagSpy = vi.fn();
      window.gtag = gtagSpy;
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(body, {
          status,
          headers: { "Content-Type": contentType },
        }),
      );

      const { container, copy } = renderInquiryForm();
      const { form, fullName, email, message } = fillRequiredFields(container);
      fireEvent.change(message, {
        target: { value: "Ambiguous response preservation inquiry" },
      });
      fireEvent.input(form);

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(await screen.findByText(copy.errors.unknownSummary)).toBeVisible();
      expect(
        screen.queryByText(copy.errors.serverSummary),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(copy.success)).not.toBeInTheDocument();
      expect(fullName).toHaveValue("Ada Buyer");
      expect(email).toHaveValue("ada@example.com");
      expect(message).toHaveValue("Ambiguous response preservation inquiry");
      expect(window.sessionStorage.getItem("inquiry-draft")).toContain(
        "Ambiguous response preservation inquiry",
      );
      expect(gtagSpy).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(turnstileWidgetResetSpy).toHaveBeenCalledTimes(1);
    },
  );
});
