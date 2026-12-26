"use client";

import { type ComponentProps, useEffect, useRef, useState } from "react";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { useLocale } from "next-intl";
import { resolveTurnstileWidgetMode } from "@/components/security/turnstile-mode";
import { buttonVariants } from "@/components/ui/button-variants";
import {
  INQUIRY_TURNSTILE_ACTION,
  TURNSTILE_DUMMY_TEST_TOKEN,
} from "@/constants/turnstile-constants";
import { logger } from "@/lib/logger";
import {
  getPublicRuntimeEnvBoolean,
  getPublicRuntimeEnvString,
  isPublicRuntimeDevelopment,
  isPublicRuntimeProduction,
} from "@/lib/public-runtime-env";

type TurnstileDegradedKind = "unavailable" | "failed";

/**
 * 开发环境 bypass 模式的占位令牌：只为让提交按钮解锁，服务端不认这个值。
 *
 * 客户端看 `NEXT_PUBLIC_TURNSTILE_BYPASS`，服务端看 `TURNSTILE_BYPASS`，是两个
 * 独立开关，必须一起开。只开客户端那个，按钮会解锁但每次提交都被判
 * `TURNSTILE_REJECTED`——换了个死法而已。想让整条链路走通要用 test 模式的
 * dummy 令牌。
 */
const TURNSTILE_BYPASS_TOKEN = "TURNSTILE_BYPASS_TOKEN";

/**
 * 脚本注入后等多久还没有渲染出控件，就认定买家被拦截并给出页内重试与备用联系提示。
 *
 * 库只在传了 `scriptOptions.onError` 时才监听脚本加载失败，且没有加载超时；
 * 被代理或拦截插件挂起（既不成功也不报错）的请求只能靠这个超时兜底。
 */
const WIDGET_LOAD_TIMEOUT_MS = 10_000;

/**
 * 控件已挂载（`onWidgetLoad`）但迟迟未产生任何验证回调时的有限等待时长。
 *
 * 超时后不销毁或隐藏已挂载控件，慢验证或迟到回调在手动重试前仍可恢复解锁。
 */
const CHALLENGE_HANG_TIMEOUT_MS = 15_000;

/** 与 `@marsidev/react-turnstile` 脚本注入检测一致的选择器，用于手动重试时清理挂起脚本。 */
const TURNSTILE_SCRIPT_SELECTOR =
  'script#cf-turnstile-script, script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"], script[src^="https://challenges.cloudflare-cn.com/turnstile/v0/api.js"]';

/** Turnstile flexible 尺寸的官方最小宽度。 */
const FLEXIBLE_MIN_WIDTH_PX = 300;

interface TurnstileLabels {
  unavailable: string;
  loadFailed: string;
  retry: string;
  devBypass: string;
  testMode: string;
  rescueBeforeEmail: string;
  rescueAfterEmail: string;
  rescueFallback: string;
  rescueEmail: string | undefined;
  rescueSubject: string;
}

interface TurnstileProps {
  onSuccess: (_token: string) => void;
  onError: (_error: string) => void;
  onExpire: () => void;
  /**
   * Receives a widget `reset()` binder. May return an unregister/cleanup
   * function invoked when the widget unmounts or the binder changes.
   */
  onReadyRef: (reset: () => void) => (() => void) | void;
  className?: string;
  labels: TurnstileLabels;
}

interface TurnstileStatusProps {
  className: string | undefined;
  label: string;
}

function getRetryScriptCallbackOption(attempt: number) {
  // 重试时改变 onload 查询参数，避免浏览器把新脚本请求合并到尚未返回的挂起请求上。
  return attempt > 1
    ? { onLoadCallbackName: `onloadTurnstileCallback_${attempt}` }
    : {};
}

function removeStuckTurnstileScripts() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  // 脚本已成功就绪时保留脚本标签，仅重挂控件实例；尚未就绪才移除挂起或报错的旧脚本。
  if ("turnstile" in window && window.turnstile) {
    return;
  }

  for (const node of document.querySelectorAll(TURNSTILE_SCRIPT_SELECTOR)) {
    node.remove();
  }
}

function focusTurnstileContainer(container: HTMLDivElement | null) {
  if (!container) return;
  container.hidden = false;
  container.focus();
}

function TurnstileBypassStatus({ className, label }: TurnstileStatusProps) {
  return (
    <output
      className={`turnstile-bypass ${className ?? ""}`}
      data-testid="turnstile-bypass"
      aria-live="polite"
    >
      <div className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-muted)] p-3 text-sm text-[var(--warning-foreground)]">
        {label}
      </div>
    </output>
  );
}

function TurnstileMockStatus({ className, label }: TurnstileStatusProps) {
  return (
    <div
      className={`turnstile-mock ${className ?? ""}`}
      data-testid="turnstile-mock"
    >
      <div className="text-sm text-muted-foreground">{label}</div>
    </div>
  );
}

function TurnstileRescueStatus({
  kind,
  labels,
  onRetry,
}: {
  kind: TurnstileDegradedKind;
  labels: TurnstileLabels;
  onRetry?: () => void;
}) {
  return (
    <div className="turnstile-rescue space-y-3">
      <div role="status" aria-live="polite">
        <div className="text-sm text-[var(--error-foreground)]">
          {kind === "unavailable" ? labels.unavailable : labels.loadFailed}
        </div>
        {labels.rescueEmail ? (
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {labels.rescueBeforeEmail}{" "}
            <a
              className="text-link"
              href={`mailto:${labels.rescueEmail}?subject=${encodeURIComponent(labels.rescueSubject)}`}
            >
              {labels.rescueEmail}
            </a>
            . {labels.rescueAfterEmail}
          </p>
        ) : (
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {labels.rescueFallback}
          </p>
        )}
      </div>
      {kind === "failed" && onRetry ? (
        <button
          className={buttonVariants({ variant: "outline", size: "sm" })}
          onClick={onRetry}
          type="button"
        >
          {labels.retry}
        </button>
      ) : null}
    </div>
  );
}

interface WidgetLoadFallbackParams {
  rendersWidget: boolean;
  onSuccess: (_token: string) => void;
  onError: (_error: string) => void;
  onExpire: () => void;
  resetLiveStateRef: { current: () => void };
}

/**
 * 真实控件的降级与手动重试生命周期：
 * - 覆盖脚本加载挂起与挂载后挑战挂起两种有限等待超时；
 * - 超时不销毁正常控件，手动重试前迟到的有效回调仍可恢复并清除降级提示；
 * - 手动重试递增 attempt 并同步更新 ref，隔离被替代尝试的过期回调。
 */
function useWidgetLoadFallback({
  rendersWidget,
  onSuccess,
  onError,
  onExpire,
  resetLiveStateRef,
}: WidgetLoadFallbackParams) {
  const [attempt, setAttempt] = useState(1);
  const [resetCycle, setResetCycle] = useState(0);
  const [widgetRendered, setWidgetRendered] = useState(false);
  const [verified, setVerified] = useState(false);
  const [degradedKind, setDegradedKind] =
    useState<TurnstileDegradedKind | null>(null);

  const activeAttemptRef = useRef(1);
  const widgetRenderedRef = useRef(false);
  const verifiedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!rendersWidget || verified || degradedKind !== null) {
      return undefined;
    }

    const currentAttempt = attempt;
    const timeoutMs = widgetRendered
      ? CHALLENGE_HANG_TIMEOUT_MS
      : WIDGET_LOAD_TIMEOUT_MS;

    const timeoutId = window.setTimeout(() => {
      if (activeAttemptRef.current !== currentAttempt || verifiedRef.current) {
        return;
      }
      logger.warn(
        widgetRenderedRef.current
          ? "Turnstile verification did not complete before timeout"
          : "Turnstile widget did not render before timeout",
      );
      setDegradedKind("failed");
    }, timeoutMs);

    return () => window.clearTimeout(timeoutId);
  }, [
    attempt,
    degradedKind,
    rendersWidget,
    resetCycle,
    verified,
    widgetRendered,
  ]);

  const currentAttempt = attempt;
  const isActiveAttempt = () => activeAttemptRef.current === currentAttempt;

  const handleManualRetry = () => {
    const nextAttempt = activeAttemptRef.current + 1;
    activeAttemptRef.current = nextAttempt;
    widgetRenderedRef.current = false;
    verifiedRef.current = false;
    removeStuckTurnstileScripts();
    setWidgetRendered(false);
    setVerified(false);
    setDegradedKind(null);
    setAttempt(nextAttempt);
    focusTurnstileContainer(containerRef.current);
  };

  const scriptHandlers = {
    onWidgetLoad: () => {
      if (!isActiveAttempt()) return;
      widgetRenderedRef.current = true;
      setWidgetRendered(true);
    },
    scriptOptions: {
      ...getRetryScriptCallbackOption(currentAttempt),
      onError: () => {
        if (!isActiveAttempt()) return;
        logger.error("Turnstile script failed to load");
        setDegradedKind("failed");
      },
    },
  };

  const widgetHandlers = {
    onSuccess: (token: string) => {
      if (!isActiveAttempt()) return;
      verifiedRef.current = true;
      setVerified(true);
      setDegradedKind(null);
      onSuccess(token);
    },
    onError: (error: string) => {
      if (!isActiveAttempt()) return;
      verifiedRef.current = false;
      setVerified(false);
      setDegradedKind("failed");
      logger.error("Turnstile error:", error);
      onError(error);
    },
    onExpire: () => {
      if (!isActiveAttempt()) return;
      verifiedRef.current = false;
      setVerified(false);
      logger.warn("Turnstile token expired");
      onExpire();
    },
  };

  useEffect(() => {
    resetLiveStateRef.current = () => {
      verifiedRef.current = false;
      setVerified(false);
      setDegradedKind(null);
      setResetCycle((cycle) => cycle + 1);
    };
  }, [resetLiveStateRef]);

  // 控件没渲染出来时容器只是一块 65px 空白，降级时收起；控件已渲染或之后渲染出来保持展开。
  const collapsed = degradedKind !== null && !widgetRendered;

  return {
    attempt: currentAttempt,
    containerRef,
    degradedKind,
    collapsed,
    scriptHandlers,
    widgetHandlers,
    handleManualRetry,
  };
}

/**
 * 真实控件：语言跟随页面（默认 auto 跟的是浏览器语言，不是页面语言）；
 * 容器放得下官方 flexible 的 300px 最小宽度时通栏显示，否则用 compact。
 */
function LiveTurnstile({
  attempt,
  className,
  collapsed,
  containerRef,
  ...props
}: ComponentProps<typeof Turnstile> & {
  attempt: number;
  className: string | undefined;
  collapsed: boolean;
  containerRef: { current: HTMLDivElement | null };
}) {
  const locale = useLocale();
  const [fitsFlexible, setFitsFlexible] = useState<boolean | null>(null);

  return (
    <div
      ref={(element) => {
        containerRef.current = element;
        if (element && fitsFlexible === null) {
          setFitsFlexible(element.clientWidth >= FLEXIBLE_MIN_WIDTH_PX);
        }
      }}
      className={`turnstile-container ${className || ""}`}
      hidden={collapsed}
      tabIndex={-1}
    >
      {fitsFlexible === null ? null : (
        <Turnstile
          key={attempt}
          {...props}
          options={{
            theme: "auto",
            language: locale,
            size: fitsFlexible ? "flexible" : "compact",
            action: INQUIRY_TURNSTILE_ACTION,
          }}
        />
      )}
    </div>
  );
}

export function TurnstileWidget({
  onSuccess,
  onError,
  onExpire,
  onReadyRef,
  className,
  labels,
}: TurnstileProps) {
  const siteKey = getPublicRuntimeEnvString("NEXT_PUBLIC_TURNSTILE_SITE_KEY");
  const mode = resolveTurnstileWidgetMode({
    siteKey,
    isDevelopment: isPublicRuntimeDevelopment(),
    devBypassEnabled:
      getPublicRuntimeEnvBoolean("NEXT_PUBLIC_TURNSTILE_BYPASS") === true,
    testModeEnabled:
      getPublicRuntimeEnvBoolean("NEXT_PUBLIC_TEST_MODE") === true,
    appEnv: getPublicRuntimeEnvString("NEXT_PUBLIC_APP_ENV"),
    isProductionBuild: isPublicRuntimeProduction(),
  });
  const isBypassMode = mode === "bypass";
  const isTestMode = mode === "test";
  const isUnavailable = mode === "unavailable";
  const autoResolveTriggeredRef = useRef(false);
  const turnstileRef = useRef<TurnstileInstance | null>(null);
  const resetLiveStateRef = useRef<() => void>(() => undefined);
  const fallback = useWidgetLoadFallback({
    rendersWidget: mode === "live",
    onSuccess,
    onError,
    onExpire,
    resetLiveStateRef,
  });

  /**
   * reset 意味着上一个令牌已作废，控件要重新出题。
   *
   * 测试/预览模式下压根没渲染 `<Turnstile>`，`turnstileRef` 永远是 null，只调
   * 它等于什么也没做；自动发令牌的 effect 又已经发过一次不会再发。结果是第一次
   * 提交之后再也拿不到令牌，按钮永久禁用。所以这里补发一次替身令牌，跟真实控件
   * reset 后会出新挑战对齐。本地 E2E 跑在这个模式下；线上 preview 用真实控件。
   */
  useEffect(() => {
    const handleReset = () => {
      if (isBypassMode) {
        onSuccess(TURNSTILE_BYPASS_TOKEN);
        return;
      }
      if (isTestMode) {
        onSuccess(TURNSTILE_DUMMY_TEST_TOKEN);
        return;
      }
      resetLiveStateRef.current();
      turnstileRef.current?.reset();
    };

    return onReadyRef(handleReset);
  }, [isBypassMode, isTestMode, onReadyRef, onSuccess]);

  // All hooks must be called before any conditional returns. Dev bypass and
  // test mode both replace the real widget, so they share one settle-once
  // effect instead of two near-identical ones. Bypass wins if both are on.
  useEffect(() => {
    if (autoResolveTriggeredRef.current) return;
    if (isBypassMode) {
      autoResolveTriggeredRef.current = true;
      logger.warn("[DEV] Turnstile bypass mode enabled");
      onSuccess(TURNSTILE_BYPASS_TOKEN);
    } else if (isTestMode) {
      autoResolveTriggeredRef.current = true;
      onSuccess(TURNSTILE_DUMMY_TEST_TOKEN);
    }
  }, [isBypassMode, isTestMode, onSuccess]);

  useEffect(() => {
    if (isUnavailable) {
      logger.warn(
        "Turnstile site key not configured. Bot protection is disabled.",
      );
      onError("Turnstile site key not configured");
    }
  }, [isUnavailable, onError]);

  if (isBypassMode) {
    return (
      <TurnstileBypassStatus className={className} label={labels.devBypass} />
    );
  }

  if (isTestMode) {
    return (
      <TurnstileMockStatus className={className} label={labels.testMode} />
    );
  }

  if (!siteKey) {
    return isUnavailable ? (
      <TurnstileRescueStatus kind="unavailable" labels={labels} />
    ) : null;
  }

  return (
    <>
      <LiveTurnstile
        attempt={fallback.attempt}
        containerRef={fallback.containerRef}
        ref={turnstileRef}
        siteKey={siteKey}
        className={className}
        collapsed={fallback.collapsed}
        {...fallback.widgetHandlers}
        {...fallback.scriptHandlers}
      />
      {fallback.degradedKind ? (
        <TurnstileRescueStatus
          kind={fallback.degradedKind}
          labels={labels}
          onRetry={fallback.handleManualRetry}
        />
      ) : null}
    </>
  );
}
