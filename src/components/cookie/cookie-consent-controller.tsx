"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CookieBanner,
  type CookieBannerHandle,
} from "@/components/cookie/cookie-banner";
import { EnterpriseAnalyticsIsland } from "@/components/monitoring/enterprise-analytics-island";
import {
  clearConsent,
  createAcceptAllConsent,
  createRejectAllConsent,
  loadConsent,
  saveConsent,
} from "@/lib/cookie-consent/storage";
import {
  CONSENT_PENDING_DATASET_KEY,
  CONSENT_STORAGE_KEY,
  OPEN_CONSENT_EVENT,
  type CookieConsent,
} from "@/lib/cookie-consent/types";
import { syncClickIdConsent } from "@/lib/marketing/utm";

const MAIN_CONTENT_ID = "main-content";

function restoreFocusAfterBannerClose(opener: HTMLElement | null): void {
  if (opener?.isConnected) {
    opener.focus();
    return;
  }
  const main = document.getElementById(MAIN_CONTENT_ID);
  if (main instanceof HTMLElement) {
    // 首次关闭续接焦点到主容器时禁止自动滚回页顶，避免把键盘用户拉离当前表单位置。
    main.focus({ preventScroll: true });
  }
}

export function CookieConsentController() {
  const [consent, setConsent] = useState<CookieConsent | null | undefined>(
    undefined,
  );
  const bannerHandleRef = useRef<CookieBannerHandle | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const pendingRevealRef = useRef(false);

  useEffect(() => {
    // 读取、撤回和跨标签页变更后，归因里的点击 ID 都按最新的广告同意同步。
    const hydrateConsent = () => {
      pendingRevealRef.current = false;
      openerRef.current = null;
      setConsent(loadConsent()?.consent ?? null);
      syncClickIdConsent();
    };
    queueMicrotask(hydrateConsent);
    const reopen = () => {
      const active = document.activeElement;
      openerRef.current =
        active instanceof HTMLElement &&
        active !== document.body &&
        !bannerHandleRef.current?.contains(active)
          ? active
          : null;
      clearConsent();
      setConsent(null);
      syncClickIdConsent();
      if (bannerHandleRef.current) {
        bannerHandleRef.current.reveal();
      } else {
        // 卡片此前已隐藏卸载时，等本轮挂载完成后在 ref 回调中显露并移焦。
        pendingRevealRef.current = true;
      }
    };
    // 其他标签页改动或撤回选择时，本标签页重新读取，保证撤回立即生效
    const syncFromOtherTab = (event: StorageEvent) => {
      if (event.key === null || event.key === CONSENT_STORAGE_KEY) {
        hydrateConsent();
      }
    };
    window.addEventListener(OPEN_CONSENT_EVENT, reopen);
    window.addEventListener("storage", syncFromOtherTab);
    return () => {
      window.removeEventListener(OPEN_CONSENT_EVENT, reopen);
      window.removeEventListener("storage", syncFromOtherTab);
    };
  }, []);

  // 预绘制脚本没找到有效记录时先显示了卡片；读完存储后由这里决定，同一帧内交还。
  useLayoutEffect(() => {
    if (consent !== undefined) {
      delete document.documentElement.dataset[CONSENT_PENDING_DATASET_KEY];
    }
  }, [consent]);

  const attachBannerHandle = (handle: CookieBannerHandle | null) => {
    bannerHandleRef.current = handle;
    if (handle && pendingRevealRef.current) {
      pendingRevealRef.current = false;
      handle.reveal();
    }
  };

  const choose = (nextConsent: CookieConsent) => {
    // 仅当焦点仍在同意卡片内部时才归还或续接焦点，绝不抢占用户已移至别处的焦点。
    const shouldMoveFocus =
      bannerHandleRef.current?.contains(document.activeElement) ?? false;
    const opener = openerRef.current;
    openerRef.current = null;
    pendingRevealRef.current = false;
    saveConsent(nextConsent);
    setConsent(nextConsent);
    syncClickIdConsent();
    if (shouldMoveFocus) {
      restoreFocusAfterBannerClose(opener);
    }
  };

  // 卡片随服务端 HTML 输出，先隐藏；还没读存储时只有预绘制脚本能让它显示。
  return (
    <>
      {consent === undefined || consent === null ? (
        <CookieBanner
          ref={attachBannerHandle}
          hidden={consent === undefined}
          onAccept={() => choose(createAcceptAllConsent())}
          onReject={() => choose(createRejectAllConsent())}
          onSave={(choice) => choose({ necessary: true, ...choice })}
        />
      ) : null}
      {consent === undefined ? null : (
        <EnterpriseAnalyticsIsland
          analyticsAllowed={consent?.analytics === true}
          advertisingAllowed={consent?.advertising === true}
        />
      )}
    </>
  );
}
