"use client";

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/routing";
import { Button } from "@/components/ui/button";

const CSS_VAR_BANNER_HEIGHT = "--cookie-banner-height";
const CATEGORY_PANEL_ID = "cookie-category-choices";
const SHORT_VIEWPORT_MEDIA_QUERY = "(max-height: 480px)";
// 允许长文案或大字号下按钮在卡片宽度内自然换行，不裁切、不缩小字号。
const WRAPPABLE_BUTTON_CLASS =
  "h-auto min-h-[var(--button-height-sm)] min-w-0 max-w-full shrink py-1 text-center whitespace-normal [overflow-wrap:anywhere]";
// 拒绝与允许保持完全一致的按钮样式与伸缩规则：宽度足够时并排，不足时自动折成单列等宽。
const EQUAL_ACTION_BUTTON_CLASS = `${WRAPPABLE_BUTTON_CLASS} flex-[1_0_auto]`;

export interface CookieBannerHandle {
  reveal: () => void;
}

interface CookieBannerProps {
  ref?: Ref<CookieBannerHandle>;
  /** 服务端输出时隐藏，html[data-consent-pending] 可在首帧让它显示。 */
  hidden?: boolean;
  onAccept: () => void;
  onReject: () => void;
  onSave: (choice: { analytics: boolean; advertising: boolean }) => void;
}

function useBannerHeightCssVar(bannerRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return undefined;

    const updateHeight = () => {
      const isSticky = getComputedStyle(banner).position === "sticky";
      document.documentElement.style.setProperty(
        CSS_VAR_BANNER_HEIGHT,
        isSticky ? `${banner.getBoundingClientRect().height}px` : "0px",
      );
    };
    updateHeight();

    const observer = new ResizeObserver(updateHeight);
    observer.observe(banner);
    const shortViewport = window.matchMedia(SHORT_VIEWPORT_MEDIA_QUERY);
    shortViewport.addEventListener("change", updateHeight);
    return () => {
      observer.disconnect();
      shortViewport.removeEventListener("change", updateHeight);
      document.documentElement.style.setProperty(CSS_VAR_BANNER_HEIGHT, "0px");
    };
  }, [bannerRef]);
}

export function CookieBanner({
  ref,
  hidden = false,
  onAccept,
  onReject,
  onSave,
}: CookieBannerProps) {
  const t = useTranslations("cookie");
  const [analytics, setAnalytics] = useState(false);
  const [advertising, setAdvertising] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);

  useBannerHeightCssVar(bannerRef);

  // 短视窗下卡片位于页脚后的普通文档流中，仅在页脚主动重开时滚动显露并移焦，首访不抢焦。
  useImperativeHandle(
    ref,
    () => ({
      reveal: () => {
        const banner = bannerRef.current;
        if (!banner || banner.hidden) return;
        banner.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        firstActionRef.current?.focus();
      },
    }),
    [],
  );

  const save = () => onSave({ analytics, advertising });

  return (
    <div
      ref={bannerRef}
      role="region"
      aria-label={t("title")}
      hidden={hidden}
      data-cookie-banner=""
      // 在 body 的文档流里贴住窗口底部：短页面上卡片自己的盒子把页脚托在它上方，
      // 首帧就占好位置，不再由脚本量高后给页脚加内边距。sm 起 -mt-5/mb-5 抵消，
      // 占位仍等于卡片高度，卡片离窗口底 20px、上沿盖住页脚底部 20px 的留白。
      className="sticky bottom-0 z-40 shrink-0 border-t border-border bg-popover text-popover-foreground shadow-lg animate-in [animation-duration:200ms] [animation-timing-function:var(--ease-out-strong)] fade-in-0 slide-in-from-bottom-2 sm:bottom-5 sm:-mt-5 sm:mr-5 sm:mb-5 sm:w-[30rem] sm:max-w-[calc(100%-2.5rem)] sm:self-end sm:rounded-[var(--card-radius)] sm:border lg:mr-0 lg:ml-5 lg:self-start"
    >
      <div className="flex flex-col gap-2 p-3 sm:gap-3 sm:p-4">
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t("description")}{" "}
          <Link href="/privacy" prefetch={false} className="text-link">
            {t("learnMore")}
          </Link>
        </p>
        {customizing ? (
          <div
            id={CATEGORY_PANEL_ID}
            className="flex flex-wrap items-center justify-between gap-x-2 border-t border-border pt-1"
          >
            <div className="flex flex-wrap gap-x-5">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={analytics}
                  onChange={(event) => setAnalytics(event.target.checked)}
                  className="size-4 accent-[var(--foreground)]"
                />
                {t("analytics")}
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={advertising}
                  onChange={(event) => setAdvertising(event.target.checked)}
                  className="size-4 accent-[var(--foreground)]"
                />
                {t("advertising")}
              </label>
            </div>
            <Button
              variant="outline"
              size="sm"
              className={WRAPPABLE_BUTTON_CLASS}
              onClick={save}
            >
              {t("saveChoices")}
            </Button>
          </div>
        ) : null}
        {/* 拒绝与允许同级同样式（GDPR 要求拒绝和同意一样容易）；分类选择收进「自定义」。 */}
        {/* 手机上「自定义」是行首的文字链接，与两个按钮同一行，卡片少占一行；sm 起恢复描边按钮。 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:justify-between">
          <Button
            ref={firstActionRef}
            variant="outline"
            size="sm"
            className={`${WRAPPABLE_BUTTON_CLASS} max-sm:border-transparent max-sm:px-0 max-sm:underline max-sm:decoration-muted-foreground/70 max-sm:underline-offset-4 max-sm:hover:bg-transparent max-sm:hover:decoration-foreground`}
            aria-controls={CATEGORY_PANEL_ID}
            aria-expanded={customizing}
            onClick={() => setCustomizing((open) => !open)}
          >
            {t("customize")}
          </Button>
          {/* 宽度充足时拒绝与允许并排等比伸缩；窄屏或大字号放不下时自然折成单列满宽，避免横向溢出。 */}
          <div className="flex max-w-full grow flex-wrap gap-2 sm:grow-0">
            <Button
              variant="outline"
              size="sm"
              className={EQUAL_ACTION_BUTTON_CLASS}
              onClick={onReject}
            >
              {t("rejectAll")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={EQUAL_ACTION_BUTTON_CLASS}
              onClick={onAccept}
            >
              {t("acceptAll")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
