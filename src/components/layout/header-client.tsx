"use client";

import {
  useCallback,
  useEffect,
  useSyncExternalStore,
  useRef,
  useState,
  type ComponentType,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { usePathname } from "@/i18n/routing";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { LazyIslandBoundary } from "@/components/errors/lazy-island-boundary";
import { useLocaleSwitchHref } from "@/components/layout/use-locale-switch-href";
import { cn } from "@/lib/utils";
import { MobileNavigationFallback } from "@/components/layout/header-mobile-navigation-fallback";

const loadMobileNavigationInteractive = () =>
  import("@/components/layout/mobile-navigation-interactive").then(
    (mod) => mod.MobileNavigationInteractive,
  );

const loadHeaderLanguageMenu = () =>
  import("@/components/layout/header-language-menu").then(
    (mod) => mod.HeaderLanguageMenu,
  );

type IslandState<P> = { Component: ComponentType<P> } | { error: unknown };

function startIslandLoad<P extends object>(
  load: () => Promise<ComponentType<P>>,
): Promise<IslandState<P>> {
  return load().then(
    (Component): IslandState<P> => ({ Component }),
    (error: unknown): IslandState<P> => ({ error }),
  );
}

// 激活时才 import()，加载完成后用 state 渲染。不使用 React.lazy/Suspense：
// 提交 Suspense fallback 会触发约 300 ms 的重试节流，让首次打开固定变慢。
// 加载失败在渲染期重新抛出，由外层 LazyIslandBoundary 退回静态兜底。
function ActivatedIsland<P extends object>({
  active = true,
  keepPending = false,
  load,
  pending,
  props,
}: {
  active?: boolean;
  keepPending?: boolean;
  load: () => Promise<ComponentType<P>>;
  pending: ReactNode;
  props: P;
}) {
  // 在激活后的首次渲染时就发起 import()，不等 effect 提交后再开始。
  const [pendingIsland, setPendingIsland] = useState<Promise<
    IslandState<P>
  > | null>(() => (active ? startIslandLoad(load) : null));
  if (active && pendingIsland === null) {
    setPendingIsland(startIslandLoad(load));
  }
  const [island, setIsland] = useState<IslandState<P> | null>(null);

  useEffect(() => {
    if (!pendingIsland) return undefined;
    let cancelled = false;
    pendingIsland.then((result) => {
      if (!cancelled) setIsland(result);
    });
    return () => {
      cancelled = true;
    };
  }, [pendingIsland]);

  if (!island || keepPending) return pending;
  if ("error" in island) throw island.error;
  return <island.Component {...props} />;
}

interface MobileNavigationIslandProps {
  children?: ReactNode;
  languageSwitcher?: ReactNode;
  openMenuLabel: string;
  closeMenuLabel: string;
  siteName: string;
}

interface LanguageToggleIslandProps {
  ariaLabel: string;
  locale: ConfiguredLocale;
}

interface LanguageToggleTriggerProps {
  ariaLabel: string;
  isLoading?: boolean;
  locale: ConfiguredLocale;
  onBlur?: (event: FocusEvent<HTMLButtonElement>) => void;
  onClick?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

function LanguageToggleTrigger({
  ariaLabel,
  isLoading = false,
  locale,
  onBlur,
  onClick,
  onKeyDown,
}: LanguageToggleTriggerProps) {
  return (
    <button
      type="button"
      data-testid="language-toggle-button"
      aria-label={ariaLabel}
      aria-busy={isLoading}
      aria-expanded="false"
      aria-haspopup="menu"
      className={cn(
        "inline-flex min-h-8 max-w-full items-center justify-center gap-1.5 rounded-[var(--control-radius)] px-3 py-1 text-sm font-medium [overflow-wrap:anywhere] text-muted-foreground",
        "transition-colors duration-150 ease-out hover:text-foreground data-[popup-open]:text-foreground",
      )}
      onBlur={onBlur}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <Globe aria-hidden="true" className="size-4" />
      <span data-testid="language-current-label" translate="no">
        {LOCALES_CONFIG.displayNames[locale]}
      </span>
      <ChevronDown aria-hidden="true" className="size-4" />
    </button>
  );
}

// 语言菜单分块加载失败时的静态兜底：普通 <a> 触发整页导航，同时让买家拿到新部署。
function LanguageToggleStaticFallback({
  ariaLabel,
  locale,
  detailsRef,
}: Pick<LanguageToggleIslandProps, "ariaLabel" | "locale"> & {
  detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const localeSwitchHref = useLocaleSwitchHref(usePathname());

  return (
    <details ref={detailsRef} className="relative" translate="no">
      <summary
        data-testid="language-toggle-button"
        aria-label={ariaLabel}
        className="inline-flex min-h-8 max-w-full cursor-pointer list-none items-center justify-center gap-1.5 rounded-[var(--control-radius)] px-3 py-1 text-sm font-medium [overflow-wrap:anywhere] text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Globe aria-hidden="true" className="size-4" />
        <span>{LOCALES_CONFIG.displayNames[locale]}</span>
        <ChevronDown aria-hidden="true" className="size-4" />
      </summary>
      <div className="absolute top-full right-0 z-50 mt-2 min-w-40 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg">
        {LOCALES_CONFIG.locales.map((targetLocale) => (
          <a
            key={targetLocale}
            href={localeSwitchHref(targetLocale)}
            hrefLang={targetLocale}
            lang={targetLocale}
            aria-current={targetLocale === locale ? "true" : undefined}
            className="flex min-h-9 items-center rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-visible:text-foreground aria-[current=true]:text-foreground"
          >
            {LOCALES_CONFIG.displayNames[targetLocale]}
            {targetLocale === locale ? (
              <Check aria-hidden="true" className="ml-auto size-4" />
            ) : null}
          </a>
        ))}
      </div>
    </details>
  );
}

export function MobileNavigationIsland({
  children,
  languageSwitcher,
  openMenuLabel,
  closeMenuLabel,
  siteName,
}: MobileNavigationIslandProps) {
  const pathname = usePathname();
  const [activation, setActivation] = useState<{
    pathname: string;
    instant: boolean;
  } | null>(null);
  const fallback = (
    <MobileNavigationFallback
      openMenuLabel={openMenuLabel}
      // 键盘激活按钮时 click 的 detail 为 0；首次键盘打开同样不播放滑动。
      onActivate={(event) =>
        setActivation({ pathname, instant: event.detail === 0 })
      }
    >
      {children}
    </MobileNavigationFallback>
  );

  if (activation !== null) {
    return (
      <LazyIslandBoundary fallback={fallback}>
        <ActivatedIsland
          load={loadMobileNavigationInteractive}
          pending={fallback}
          props={{
            initialOpen: activation.pathname === pathname,
            initialInstant: activation.instant,
            languageSwitcher,
            openMenuLabel,
            closeMenuLabel,
            siteName,
          }}
        />
      </LazyIslandBoundary>
    );
  }

  return fallback;
}

export function LanguageToggleIsland({
  ariaLabel,
  locale,
}: LanguageToggleIslandProps) {
  const pathname = usePathname();
  const [activation, setActivation] = useState<{
    pathname: string;
    open: boolean;
    keepTrigger: boolean;
  } | null>(null);
  const nativeDetails = useRef<HTMLDetailsElement>(null);
  const subscribeToNativeMenu = useCallback((onChange: () => void) => {
    const details = nativeDetails.current;
    if (!details) return () => undefined;
    // focusout 时 activeElement 尚未更新；下一微任务再读取真实焦点。
    const handleFocusOut = () => queueMicrotask(onChange);
    details.addEventListener("toggle", onChange);
    details.addEventListener("focusout", handleFocusOut);
    return () => {
      details.removeEventListener("toggle", onChange);
      details.removeEventListener("focusout", handleFocusOut);
    };
  }, []);
  const isEnhanced = useSyncExternalStore(
    subscribeToNativeMenu,
    () => {
      const details = nativeDetails.current;
      // 水合前的展开和焦点属于用户；空闲后才替换，替换后 ref 为 null。
      return (
        !details || (!details.open && !details.contains(document.activeElement))
      );
    },
    () => false,
  );

  if (!isEnhanced) {
    return (
      <LanguageToggleStaticFallback
        ariaLabel={ariaLabel}
        locale={locale}
        detailsRef={nativeDetails}
      />
    );
  }

  const isActivated = activation !== null;
  const shouldInitialOpen =
    activation !== null && activation.open && activation.pathname === pathname;
  const keepTriggerMounted =
    activation !== null && activation.keepTrigger && !shouldInitialOpen;
  const activate = () =>
    setActivation({ pathname, open: true, keepTrigger: false });
  const fallback = (
    <LanguageToggleTrigger
      ariaLabel={ariaLabel}
      isLoading={isActivated && shouldInitialOpen}
      locale={locale}
      onBlur={(event) => {
        if (!event.currentTarget.isConnected) return;
        if (document.activeElement === event.currentTarget) return;
        // 焦点真正离开触发按钮时取消自动展开，并允许在空闲时替换为真实菜单，避免抢焦。
        if (shouldInitialOpen || keepTriggerMounted) {
          setActivation((current) =>
            current && (current.open || current.keepTrigger)
              ? { ...current, open: false, keepTrigger: false }
              : current,
          );
        }
      }}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          activate();
        } else if (event.key === "Escape" && shouldInitialOpen) {
          // 加载期间按 Escape 取消自动展开，但按钮仍持焦时不替换节点，避免分块就绪后焦点跌落到 body。
          setActivation((current) =>
            current?.open
              ? { ...current, open: false, keepTrigger: true }
              : current,
          );
        }
      }}
    />
  );

  return (
    <div
      className="inline-flex max-w-full min-w-[6.25rem] justify-end"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") {
          activate();
        }
      }}
    >
      {/* 保持边界和 ActivatedIsland 位置稳定，首次激活加载分块时不卸载触发按钮，避免焦点跌落到 body。 */}
      <LazyIslandBoundary
        fallback={
          <LanguageToggleStaticFallback ariaLabel={ariaLabel} locale={locale} />
        }
      >
        <ActivatedIsland
          active={isActivated}
          keepPending={keepTriggerMounted}
          load={loadHeaderLanguageMenu}
          pending={fallback}
          props={{ initialOpen: shouldInitialOpen, locale }}
        />
      </LazyIslandBoundary>
    </div>
  );
}
