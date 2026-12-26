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
import { cn } from "@/lib/utils";

const CSS_VAR_BANNER_HEIGHT = "--cookie-banner-height";
const FLOW_LAYOUT_DATASET_KEY = "cookieBannerFlow";
const CATEGORY_PANEL_ID = "cookie-category-choices";
const HEADER_SELECTOR = "body > header";
const SHORT_VIEWPORT_MEDIA_QUERY = "(max-height: 480px)";
const DEFAULT_ROOT_FONT_SIZE_PX = 16;
// 粘性页头与同意卡片共存时，至少为正文与表单焦点留出 12rem 可用视口高度，
// 避免两者在边界刚好占满视口或仅剩细缝，迫使用户先关闭同意卡片才能操作询盘表单。
const MIN_USABLE_CONTENT_REM = 12;
// 允许长文案或大字号下按钮在卡片宽度内自然换行，不裁切、不缩小字号；
// 使用 ! 防止按钮基础类名中的 break-words（编译顺序在任意属性之后）覆写为 overflow-wrap: break-word。
const WRAPPABLE_BUTTON_CLASS =
  "h-auto min-h-[var(--button-height-sm)] min-w-0 max-w-full shrink py-1 text-center whitespace-normal [overflow-wrap:anywhere]!";
// 拒绝与允许保持完全一致的按钮样式与伸缩规则：宽度足够时并排，不足时自动折成单列等宽。
const EQUAL_ACTION_BUTTON_CLASS = `${WRAPPABLE_BUTTON_CLASS} flex-[1_0_auto]`;

export interface CookieBannerHandle {
  reveal: () => void;
  contains: (node: Node | null) => boolean;
}

interface CookieBannerProps {
  ref?: Ref<CookieBannerHandle>;
  /** 服务端输出时隐藏，html[data-consent-pending] 可在首帧让它显示。 */
  hidden?: boolean;
  onAccept: () => void;
  onReject: () => void;
  onSave: (choice: { analytics: boolean; advertising: boolean }) => void;
}

// 根据当前视口高度、页头实际高度、卡片实际内容高度与根字号动态决定是否回落到正常文档流，
// 确保正文与询盘表单在任意语言、字号或展开状态下仍保留足够可用与焦点空间。
function syncBannerLayout(
  banner: HTMLDivElement,
  scrollOnFlowTransition: boolean,
) {
  const root = document.documentElement;
  const header = document.querySelector<HTMLElement>(HEADER_SELECTOR);
  const headerHeight = header ? header.getBoundingClientRect().height : 0;
  const bannerHeight = banner.getBoundingClientRect().height;
  const bottomOffset =
    Number.parseFloat(getComputedStyle(banner).marginBottom) || 0;
  const rootFontSize =
    Number.parseFloat(getComputedStyle(root).fontSize) ||
    DEFAULT_ROOT_FONT_SIZE_PX;
  const availableContentHeight =
    window.innerHeight - headerHeight - bannerHeight - bottomOffset;
  const needsFlowLayout =
    bannerHeight > 0 &&
    availableContentHeight < rootFontSize * MIN_USABLE_CONTENT_REM;
  const wasSticky = getComputedStyle(banner).position === "sticky";

  if (needsFlowLayout) {
    root.dataset[FLOW_LAYOUT_DATASET_KEY] = "";
  } else {
    delete root.dataset[FLOW_LAYOUT_DATASET_KEY];
  }

  const isSticky =
    !needsFlowLayout && getComputedStyle(banner).position === "sticky";
  root.style.setProperty(
    CSS_VAR_BANNER_HEIGHT,
    isSticky ? `${bannerHeight}px` : "0px",
  );

  // 用户展开卡片导致其从粘性态切入文档流时，主动滚动显露卡片顶部，避免卡片跳出当前视野。
  if (
    needsFlowLayout &&
    wasSticky &&
    (scrollOnFlowTransition || banner.contains(document.activeElement))
  ) {
    banner.scrollIntoView?.({ block: "start", inline: "nearest" });
  }
}

function useBannerLayout(
  bannerRef: RefObject<HTMLDivElement | null>,
  pendingFlowScrollRef: RefObject<boolean>,
) {
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return undefined;

    const updateLayout = () => {
      const shouldScroll = pendingFlowScrollRef.current;
      pendingFlowScrollRef.current = false;
      syncBannerLayout(banner, shouldScroll);
    };
    updateLayout();

    const observer = new ResizeObserver(updateLayout);
    observer.observe(banner);
    const header = document.querySelector<HTMLElement>(HEADER_SELECTOR);
    if (header) {
      observer.observe(header);
    }
    const shortViewport = window.matchMedia(SHORT_VIEWPORT_MEDIA_QUERY);
    shortViewport.addEventListener("change", updateLayout);
    window.addEventListener("resize", updateLayout);
    return () => {
      observer.disconnect();
      shortViewport.removeEventListener("change", updateLayout);
      window.removeEventListener("resize", updateLayout);
      delete document.documentElement.dataset[FLOW_LAYOUT_DATASET_KEY];
      document.documentElement.style.setProperty(CSS_VAR_BANNER_HEIGHT, "0px");
    };
  }, [bannerRef, pendingFlowScrollRef]);
}

interface CookieCategoryPanelProps {
  analytics: boolean;
  advertising: boolean;
  analyticsLabel: string;
  advertisingLabel: string;
  saveChoicesLabel: string;
  onAnalyticsChange: (checked: boolean) => void;
  onAdvertisingChange: (checked: boolean) => void;
  onSave: () => void;
}

function CookieCategoryPanel({
  analytics,
  advertising,
  analyticsLabel,
  advertisingLabel,
  saveChoicesLabel,
  onAnalyticsChange,
  onAdvertisingChange,
  onSave,
}: CookieCategoryPanelProps) {
  return (
    <div
      id={CATEGORY_PANEL_ID}
      className="flex flex-wrap items-center justify-between gap-x-2 border-t border-border pt-1 forced-colors:border-y forced-colors:border-[CanvasText]"
    >
      <div className="flex flex-wrap gap-x-5">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={analytics}
            onChange={(event) => onAnalyticsChange(event.target.checked)}
            className="size-4 accent-[var(--foreground)]"
          />
          {analyticsLabel}
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={advertising}
            onChange={(event) => onAdvertisingChange(event.target.checked)}
            className="size-4 accent-[var(--foreground)]"
          />
          {advertisingLabel}
        </label>
      </div>
      <Button
        variant="outline"
        size="sm"
        className={WRAPPABLE_BUTTON_CLASS}
        onClick={onSave}
      >
        {saveChoicesLabel}
      </Button>
    </div>
  );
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
  const pendingFlowScrollRef = useRef(false);

  useBannerLayout(bannerRef, pendingFlowScrollRef);

  // 短视窗或可用高度不足时卡片位于页脚后的普通文档流中，仅在页脚主动重开时滚动显露并移焦，首访不抢焦。
  useImperativeHandle(
    ref,
    () => ({
      reveal: () => {
        const banner = bannerRef.current;
        if (!banner || banner.hidden) return;
        syncBannerLayout(banner, false);
        banner.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        firstActionRef.current?.focus();
      },
      contains: (node: Node | null) =>
        Boolean(node && bannerRef.current?.contains(node)),
    }),
    [],
  );

  const save = () => onSave({ analytics, advertising });
  const toggleCustomizing = () => {
    const nextOpen = !customizing;
    pendingFlowScrollRef.current = nextOpen;
    setCustomizing(nextOpen);
  };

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
        {/* 拒绝与允许同级同样式（GDPR 要求拒绝和同意一样容易）；分类选择收进「自定义」。 */}
        {/* 手机上「自定义」是行首的文字链接，与两个按钮同一行，卡片少占一行；sm 起恢复描边按钮。 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:justify-between">
          <Button
            ref={firstActionRef}
            variant="outline"
            size="sm"
            className={cn(
              WRAPPABLE_BUTTON_CLASS,
              "max-sm:border-transparent max-sm:px-0 max-sm:underline max-sm:decoration-muted-foreground/70 max-sm:underline-offset-4 max-sm:hover:bg-transparent max-sm:hover:decoration-foreground",
              customizing &&
                "forced-colors:border-2 forced-colors:border-[Highlight] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:[forced-color-adjust:none] forced-colors:hover:bg-[Highlight] forced-colors:hover:text-[HighlightText] forced-colors:focus-visible:bg-[Highlight] forced-colors:focus-visible:text-[HighlightText] forced-colors:max-sm:border-[Highlight] forced-colors:max-sm:decoration-[HighlightText] forced-colors:max-sm:hover:bg-[Highlight] forced-colors:max-sm:hover:text-[HighlightText] forced-colors:max-sm:hover:decoration-[HighlightText]",
            )}
            aria-controls={CATEGORY_PANEL_ID}
            aria-expanded={customizing}
            onClick={toggleCustomizing}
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
        {/* 分类面板放在操作按钮行之后，确保键盘展开「自定义」后前向 Tab 依次进入复选框与保存按钮。 */}
        {customizing ? (
          <CookieCategoryPanel
            analytics={analytics}
            advertising={advertising}
            analyticsLabel={t("analytics")}
            advertisingLabel={t("advertising")}
            saveChoicesLabel={t("saveChoices")}
            onAnalyticsChange={setAnalytics}
            onAdvertisingChange={setAdvertising}
            onSave={save}
          />
        ) : null}
      </div>
    </div>
  );
}
