import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InquiryForm } from "@/components/forms/inquiry-form";
import { InquiryFormStaticFallback } from "@/components/forms/inquiry-form-static-fallback";
import { TurnstileWidget } from "@/components/security/turnstile";
import { captureExpectedConsoleErrors } from "@/test/console";
import { createTestInquiryFormCopy } from "@/test/inquiry-test-messages";

// 这里刻意不 mock `@marsidev/react-turnstile`：脚本注入与 onerror 挂载发生在库内部，
// mock 掉就证明不了买家屏蔽 challenges.cloudflare.com 时会发生什么。
const labels = {
  ...createTestInquiryFormCopy().turnstile,
  loadFailed: "Security check failed to load.",
  rescueBeforeEmail: "Please email us at",
  rescueAfterEmail: "We reply within 12 hours.",
  rescueEmail: "rescue@fieldaxis.test",
  rescueSubject: "Quote request",
};

const SCRIPT_SELECTOR = 'script[src*="challenges.cloudflare.com"]';
// 必须大于组件的等待超时；具体数值不属于契约。
const LONGER_THAN_LOAD_TIMEOUT_MS = 60_000;
// 覆盖库的 MutationObserver 与每 50ms 一次的 window.turnstile 轮询，远小于等待超时。
const WIDGET_RENDER_SETTLE_MS = 200;

type TurnstileGlobal = { turnstile?: unknown };

function findInjectedScript() {
  const script = document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
  expect(script).not.toBeNull();
  return script as HTMLScriptElement;
}

function expectRescueEmailVisible() {
  expect(screen.getByRole("status")).toHaveTextContent(labels.loadFailed);
  expect(
    screen.getByRole("link", { name: labels.rescueEmail }),
  ).toHaveAttribute(
    "href",
    `mailto:${labels.rescueEmail}?subject=${encodeURIComponent(labels.rescueSubject)}`,
  );
}

describe("TurnstileWidget when the Cloudflare script cannot load", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "test-site-key-12345");
    vi.stubEnv("NEXT_PUBLIC_TEST_MODE", "false");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_BYPASS", "false");
  });

  afterEach(() => {
    // 先卸载控件：它的清理逻辑会调用 window.turnstile.remove。
    cleanup();
    document.querySelectorAll(SCRIPT_SELECTOR).forEach((node) => node.remove());
    delete (window as TurnstileGlobal).turnstile;
    vi.useRealTimers();
  });

  it("offers the email fallback when the script is blocked, without granting a token", async () => {
    const consoleError = captureExpectedConsoleErrors("Turnstile");
    const onSuccess = vi.fn();
    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={onSuccess}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );
    // 库靠 MutationObserver 发现脚本标签，让它的状态更新在 act 内落地。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    expect(screen.queryByRole("link", { name: labels.rescueEmail })).toBeNull();

    act(() => {
      findInjectedScript().dispatchEvent(new Event("error"));
    });

    expectRescueEmailVisible();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });

  it("collapses the empty widget slot once the script fails", async () => {
    captureExpectedConsoleErrors("Turnstile");
    const { container } = render(
      <TurnstileWidget
        labels={labels}
        onSuccess={vi.fn()}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    const widgetSlot = container.querySelector(".turnstile-container");
    expect(widgetSlot).toBeVisible();

    act(() => {
      findInjectedScript().dispatchEvent(new Event("error"));
    });

    expect(widgetSlot).not.toBeVisible();
    expect(screen.getByRole("status")).toBeVisible();
  });

  it("offers the email fallback when the script never settles and no widget renders", async () => {
    const onSuccess = vi.fn();
    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={onSuccess}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    expectRescueEmailVisible();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("does not interrupt a rendered widget whose challenge is still in progress", async () => {
    const renderWidget = vi.fn(() => "widget-1");
    const removeWidget = vi.fn();
    (window as TurnstileGlobal).turnstile = {
      render: renderWidget,
      remove: removeWidget,
    };
    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={vi.fn()}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );

    // 先让库发现 window.turnstile 并渲染控件，再让等待超时走完。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    // 控件已挂载但挑战挂起：不得自动销毁已渲染控件，同时给出可访问降级提示与手动重试入口。
    expect(renderWidget).toHaveBeenCalledTimes(1);
    expect(removeWidget).not.toHaveBeenCalled();
    expectRescueEmailVisible();
    expect(screen.getByRole("button", { name: labels.retry })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("allows a late callback before manual retry to recover and clear the degraded notice", async () => {
    let capturedCallback: ((token: string) => void) | undefined;
    const renderWidget = vi.fn(
      (
        _container: HTMLElement,
        options: { callback?: (token: string) => void },
      ) => {
        capturedCallback = options.callback;
        return "widget-1";
      },
    );
    const removeWidget = vi.fn();
    const onSuccess = vi.fn();
    (window as TurnstileGlobal).turnstile = {
      render: renderWidget,
      remove: removeWidget,
    };

    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={onSuccess}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    expectRescueEmailVisible();
    expect(removeWidget).not.toHaveBeenCalled();

    // 手动重试前迟到的有效回调仍可恢复并清除降级提示。
    act(() => {
      capturedCallback?.("late-valid-token");
    });

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith("late-valid-token");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: labels.retry })).toBeNull();
  });

  it("isolates stale callbacks and avoids concurrent duplicate widgets after manual retry", async () => {
    const callbacks: Array<{
      callback?: (token: string) => void;
      "error-callback"?: (error: string) => void;
      "expired-callback"?: () => void;
    }> = [];
    let nextWidgetNumber = 0;
    const activeWidgets = new Set<string>();
    let maxConcurrentWidgets = 0;

    const renderWidget = vi.fn(
      (
        _container: HTMLElement,
        options: {
          callback?: (token: string) => void;
          "error-callback"?: (error: string) => void;
          "expired-callback"?: () => void;
        },
      ) => {
        nextWidgetNumber += 1;
        const id = `widget-${nextWidgetNumber}`;
        activeWidgets.add(id);
        maxConcurrentWidgets = Math.max(
          maxConcurrentWidgets,
          activeWidgets.size,
        );
        callbacks.push(options);
        return id;
      },
    );
    const removeWidget = vi.fn((id: string) => {
      activeWidgets.delete(id);
    });
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onExpire = vi.fn();

    (window as TurnstileGlobal).turnstile = {
      render: renderWidget,
      remove: removeWidget,
    };

    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={onSuccess}
        onError={onError}
        onExpire={onExpire}
        onReadyRef={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    // 不自动重试，只有用户点击手动重试按钮才切换新尝试。
    expect(renderWidget).toHaveBeenCalledTimes(1);
    const retryButton = screen.getByRole("button", { name: labels.retry });
    act(() => {
      retryButton.click();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });

    expect(removeWidget).toHaveBeenCalledWith("widget-1");
    expect(renderWidget).toHaveBeenCalledTimes(2);
    expect(maxConcurrentWidgets).toBe(1);
    expect(activeWidgets.size).toBe(1);

    // 被替代尝试的过期成功/失败/过期回调全部被隔离，不得解锁提交或污染状态。
    act(() => {
      callbacks[0]?.callback?.("stale-token-1");
      callbacks[0]?.["error-callback"]?.("stale-error-1");
      callbacks[0]?.["expired-callback"]?.();
    });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onExpire).not.toHaveBeenCalled();

    // 只有当前尝试的有效回调才能解锁。
    act(() => {
      callbacks[1]?.callback?.("fresh-token-2");
    });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith("fresh-token-2");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("removes a hung script tag and injects a fresh script on manual retry", async () => {
    const onSuccess = vi.fn();
    render(
      <TurnstileWidget
        labels={labels}
        onSuccess={onSuccess}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });
    const firstScript = findInjectedScript();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    expectRescueEmailVisible();
    // 不自动重试：未点击前仍只有最初那一条脚本。
    expect(document.querySelectorAll(SCRIPT_SELECTOR)).toHaveLength(1);

    const retryButton = screen.getByRole("button", { name: labels.retry });
    retryButton.focus();
    act(() => {
      retryButton.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
    });

    const scriptsAfterRetry = document.querySelectorAll(SCRIPT_SELECTOR);
    expect(scriptsAfterRetry).toHaveLength(1);
    expect(scriptsAfterRetry[0]).not.toBe(firstScript);
    expect(scriptsAfterRetry[0]?.getAttribute("src")).toContain(
      "onload=onloadTurnstileCallback_2",
    );
    expect(document.activeElement).toHaveClass("turnstile-container");
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("points to existing page contact options without fabricating an email when rescueEmail is empty", async () => {
    render(
      <TurnstileWidget
        labels={{ ...labels, rescueEmail: undefined }}
        onSuccess={vi.fn()}
        onError={vi.fn()}
        onExpire={vi.fn()}
        onReadyRef={vi.fn()}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
    });

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent(labels.loadFailed);
    expect(status).toHaveTextContent(labels.rescueFallback);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: labels.retry })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("preserves the inquiry draft across manual retry and submits once with the active token", async () => {
    const callbacks: Array<(token: string) => void> = [];
    let widgetSeq = 0;
    const renderWidget = vi.fn(
      (
        _container: HTMLElement,
        options: { callback?: (token: string) => void },
      ) => {
        widgetSeq += 1;
        if (options.callback) {
          callbacks.push(options.callback);
        }
        return `widget-${widgetSeq}`;
      },
    );
    const removeWidget = vi.fn();
    (window as TurnstileGlobal).turnstile = {
      render: renderWidget,
      remove: removeWidget,
    };

    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ success: true, data: { referenceId: "inq-retry-1" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    window.sessionStorage.clear();

    try {
      const copy = createTestInquiryFormCopy();
      const { container } = render(
        <InquiryForm
          copy={copy}
          fallback={<InquiryFormStaticFallback copy={copy} />}
        />,
      );

      const form = container.querySelector("form") as HTMLFormElement;
      const fullName = container.querySelector(
        'input[name="fullName"]',
      ) as HTMLInputElement;
      const email = container.querySelector(
        'input[name="email"]',
      ) as HTMLInputElement;
      const message = container.querySelector(
        'textarea[name="message"]',
      ) as HTMLTextAreaElement;

      fireEvent.change(fullName, { target: { value: "Draft Buyer" } });
      fireEvent.input(fullName);
      fireEvent.change(email, { target: { value: "draft@example.com" } });
      fireEvent.input(email);
      fireEvent.change(message, {
        target: { value: "Keep this draft during Turnstile retry." },
      });
      fireEvent.input(message);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LONGER_THAN_LOAD_TIMEOUT_MS);
      });

      const submitButton = screen.getByRole("button", { name: copy.submit });
      expect(submitButton).toBeDisabled();

      // 手动重试不得清空草稿，也不得误触发表单提交。
      const retryButton = screen.getByRole("button", {
        name: copy.turnstile.retry,
      });
      act(() => {
        fireEvent.click(retryButton);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WIDGET_RENDER_SETTLE_MS);
      });

      expect(fullName).toHaveValue("Draft Buyer");
      expect(email).toHaveValue("draft@example.com");
      expect(message).toHaveValue("Keep this draft during Turnstile retry.");
      expect(fetchMock).not.toHaveBeenCalled();

      // 旧尝试的迟到令牌必须被忽略，提交按钮保持禁用。
      act(() => {
        callbacks[0]?.("stale-token-1");
      });
      expect(submitButton).toBeDisabled();

      // 新尝试的令牌解锁提交，整条流程只发送一次询盘。
      act(() => {
        callbacks[1]?.("active-token-2");
      });
      expect(submitButton).toBeEnabled();

      await act(async () => {
        fireEvent.submit(form);
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse(
        String(fetchMock.mock.calls[0]?.[1]?.body),
      ) as Record<string, unknown>;
      expect(body).toMatchObject({
        fullName: "Draft Buyer",
        email: "draft@example.com",
        message: "Keep this draft during Turnstile retry.",
        turnstileToken: "active-token-2",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
