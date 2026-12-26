"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CSS_VAR_BANNER_HEIGHT = "--cookie-banner-height";
const CATEGORY_PANEL_ID = "cookie-category-choices";

export function CookieBanner({
  hidden = false,
  onAccept,
  onReject,
  onSave,
}: {
  /** 服务端输出时隐藏，html[data-consent-pending] 可在首帧让它显示。 */
  hidden?: boolean;
  onAccept: () => void;
  onReject: () => void;
  onSave: (choice: { analytics: boolean; advertising: boolean }) => void;
}) {
  const t = useTranslations("cookie");
  const [analytics, setAnalytics] = useState(false);
  const [advertising, setAdvertising] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return undefined;

    const updateHeight = () => {
      document.documentElement.style.setProperty(
        CSS_VAR_BANNER_HEIGHT,
        `${banner.getBoundingClientRect().height}px`,
      );
    };
    updateHeight();

    const observer = new ResizeObserver(updateHeight);
    observer.observe(banner);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty(CSS_VAR_BANNER_HEIGHT, "0px");
    };
  }, []);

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
      className="sticky bottom-0 z-40 shrink-0 border-t border-border bg-popover text-popover-foreground shadow-lg animate-in [animation-duration:200ms] [animation-timing-function:var(--ease-out-strong)] fade-in-0 slide-in-from-bottom-2 sm:bottom-5 sm:-mt-5 sm:mr-5 sm:mb-5 sm:w-[30rem] sm:self-end sm:rounded-[var(--card-radius)] sm:border lg:mr-0 lg:ml-5 lg:self-start"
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
            className="flex flex-wrap items-center justify-between gap-x-2 border-t border-border pt-1 forced-colors:border-y forced-colors:border-[CanvasText]"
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
            <Button variant="outline" size="sm" onClick={save}>
              {t("saveChoices")}
            </Button>
          </div>
        ) : null}
        {/* 拒绝与允许同级同样式（GDPR 要求拒绝和同意一样容易）；分类选择收进「自定义」。 */}
        {/* 手机上「自定义」是行首的文字链接，与两个按钮同一行，卡片少占一行；sm 起恢复描边按钮。 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:flex-nowrap sm:justify-between">
          <Button
            variant="outline"
            size="sm"
            className={cn(
              "max-sm:border-transparent max-sm:px-0 max-sm:underline max-sm:decoration-muted-foreground/70 max-sm:underline-offset-4 max-sm:hover:bg-transparent max-sm:hover:decoration-foreground",
              customizing &&
                "forced-colors:border-2 forced-colors:border-[Highlight] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:[forced-color-adjust:none] forced-colors:hover:bg-[Highlight] forced-colors:hover:text-[HighlightText] forced-colors:focus-visible:bg-[Highlight] forced-colors:focus-visible:text-[HighlightText] forced-colors:max-sm:border-[Highlight] forced-colors:max-sm:decoration-[HighlightText] forced-colors:max-sm:hover:bg-[Highlight] forced-colors:max-sm:hover:text-[HighlightText] forced-colors:max-sm:hover:decoration-[HighlightText]",
            )}
            aria-controls={CATEGORY_PANEL_ID}
            aria-expanded={customizing}
            onClick={() => setCustomizing((open) => !open)}
          >
            {t("customize")}
          </Button>
          {/* 两列等宽且不窄于较长的按钮文字；一行放不下时整组换到下一行。 */}
          <div className="grid flex-1 grid-cols-[1fr_1fr] gap-2 sm:flex-none">
            <Button variant="outline" size="sm" onClick={onReject}>
              {t("rejectAll")}
            </Button>
            <Button variant="outline" size="sm" onClick={onAccept}>
              {t("acceptAll")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
