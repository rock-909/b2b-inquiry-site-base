import { useImperativeHandle, useRef, type Ref } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CookieBannerHandle } from "@/components/cookie/cookie-banner";
import { CookieConsentIsland } from "@/components/cookie/cookie-consent-island";
import { CookieSettingsButton } from "@/components/cookie/cookie-settings-button";
import { storeAttributionData } from "@/lib/marketing/utm";

const { controllerLoaded, revealBanner } = vi.hoisted(() => ({
  controllerLoaded: vi.fn(),
  revealBanner: vi.fn(),
}));

// 工厂只在控制器模块首次被加载时执行，用来证明未配置 GA 时不下载它。
vi.mock(
  "@/components/cookie/cookie-consent-controller",
  async (importOriginal) => {
    controllerLoaded();
    return importOriginal();
  },
);

vi.mock("@/components/cookie/cookie-banner", () => ({
  CookieBanner: ({
    ref,
    hidden,
    onAccept,
    onSave,
  }: {
    ref?: Ref<CookieBannerHandle>;
    hidden: boolean;
    onAccept: () => void;
    onSave: (choice: { analytics: boolean; advertising: boolean }) => void;
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    useImperativeHandle(
      ref,
      () => ({
        reveal: revealBanner,
        contains: (node: Node | null) =>
          Boolean(node && containerRef.current?.contains(node)),
      }),
      [],
    );
    return (
      <div ref={containerRef} hidden={hidden}>
        <button type="button" onClick={onAccept}>
          allow
        </button>
        <button
          type="button"
          onClick={() => onSave({ analytics: true, advertising: false })}
        >
          analytics only
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/monitoring/enterprise-analytics-island", () => ({
  EnterpriseAnalyticsIsland: ({
    analyticsAllowed,
    advertisingAllowed,
  }: {
    analyticsAllowed: boolean;
    advertisingAllowed: boolean;
  }) => (
    <div
      data-testid="analytics"
      data-allowed={String(analyticsAllowed)}
      data-advertising={String(advertisingAllowed)}
    />
  ),
}));

describe("CookieConsentIsland", () => {
  beforeEach(() => {
    localStorage.clear();
    revealBanner.mockClear();
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "");
  });

  // 必须排在已配置用例之前：模块加载后工厂不会再次执行。
  it("renders nothing and never loads the consent code when analytics is not configured", async () => {
    const { container } = render(<CookieConsentIsland />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
    expect(controllerLoaded).not.toHaveBeenCalled();
  });

  it("asks once when GA is configured and enables analytics after acceptance", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(<CookieConsentIsland />);

    const allow = await screen.findByRole("button", { name: "allow" });
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "false",
    );
    fireEvent.click(allow);
    expect(screen.queryByRole("button", { name: "allow" })).toBeNull();
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "true",
    );
  });

  it("keeps advertising denied when the visitor saves analytics only", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(<CookieConsentIsland />);
    fireEvent.click(
      await screen.findByRole("button", { name: "analytics only" }),
    );
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "true",
    );
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-advertising",
      "false",
    );
  });

  it("lets the visitor withdraw a stored analytics choice from the cookie settings button", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(
      <>
        <CookieConsentIsland />
        <CookieSettingsButton label="Cookie settings" />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "allow" }));
    expect(localStorage.getItem("cookie-consent")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cookie settings" }));

    expect(screen.getByRole("button", { name: "allow" })).toBeInTheDocument();
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "false",
    );
    expect(localStorage.getItem("cookie-consent")).toBeNull();
  });

  it("withdraws analytics when another tab clears the stored choice", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(<CookieConsentIsland />);
    fireEvent.click(await screen.findByRole("button", { name: "allow" }));
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "true",
    );

    localStorage.removeItem("cookie-consent");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "cookie-consent",
          oldValue: "{}",
          newValue: null,
        }),
      );
    });

    expect(screen.getByRole("button", { name: "allow" })).toBeInTheDocument();
    expect(screen.getByTestId("analytics")).toHaveAttribute(
      "data-allowed",
      "false",
    );
  });

  it("calls reveal() only on explicit footer reopen, not on first visit or cross-tab withdrawal", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(
      <>
        <CookieConsentIsland />
        <CookieSettingsButton label="Cookie settings" />
      </>,
    );

    const allow = await screen.findByRole("button", { name: "allow" });
    // 首访不调用 reveal。
    expect(revealBanner).not.toHaveBeenCalled();

    // 首次未选时点击页脚按钮，仍会显露并移焦到已挂载卡片。
    fireEvent.click(screen.getByRole("button", { name: "Cookie settings" }));
    expect(revealBanner).toHaveBeenCalledTimes(1);

    // 保存选择后重开会在卡片重新挂载后触发一次 reveal。
    fireEvent.click(allow);
    fireEvent.click(screen.getByRole("button", { name: "Cookie settings" }));
    expect(revealBanner).toHaveBeenCalledTimes(2);

    // 再次保存后若由其他标签页撤回同意，不抢焦。
    fireEvent.click(screen.getByRole("button", { name: "allow" }));
    localStorage.removeItem("cookie-consent");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "cookie-consent",
          oldValue: "{}",
          newValue: null,
        }),
      );
    });
    expect(revealBanner).toHaveBeenCalledTimes(2);
  });

  it("moves focus to main#main-content on first dismissal and restores focus to the footer trigger after reopen", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(
      <>
        <main id="main-content" tabIndex={-1}>
          content
        </main>
        <CookieConsentIsland />
        <CookieSettingsButton label="Cookie settings" />
      </>,
    );

    const main = document.getElementById("main-content");
    expect(main).toBeInstanceOf(HTMLElement);
    const mainFocusSpy = vi.spyOn(main as HTMLElement, "focus");
    const allow = await screen.findByRole("button", { name: "allow" });
    allow.focus();
    fireEvent.click(allow);
    expect(document.activeElement).toBe(main);
    expect(mainFocusSpy).toHaveBeenCalledWith({ preventScroll: true });

    // 从页脚触发器重开后关闭，应精确归还焦点到该触发器并保留自然滚动可见性。
    const settingsButton = screen.getByRole("button", {
      name: "Cookie settings",
    });
    settingsButton.focus();
    fireEvent.click(settingsButton);
    const openerFocusSpy = vi.spyOn(settingsButton, "focus");
    const reopenedAllow = screen.getByRole("button", { name: "allow" });
    reopenedAllow.focus();
    fireEvent.click(reopenedAllow);
    expect(document.activeElement).toBe(settingsButton);
    expect(openerFocusSpy).toHaveBeenCalledWith();
  });

  it("does not steal focus on dismissal when focus has already moved outside the banner", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    render(
      <>
        <main id="main-content" tabIndex={-1}>
          <button type="button">outside control</button>
        </main>
        <CookieConsentIsland />
        <CookieSettingsButton label="Cookie settings" />
      </>,
    );

    const allow = await screen.findByRole("button", { name: "allow" });
    const outside = screen.getByRole("button", { name: "outside control" });
    outside.focus();
    // 焦点位于横幅外时关闭横幅，不得将焦点拉回主容器或页脚触发器。
    fireEvent.click(allow);
    expect(document.activeElement).toBe(outside);
  });

  describe("Google Ads click id from an ad landing", () => {
    function readStoredAttribution(): Record<string, unknown> {
      return JSON.parse(sessionStorage.getItem("inquiry_attribution") ?? "{}");
    }

    beforeEach(() => {
      sessionStorage.clear();
      vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
      window.history.replaceState({}, "", "/?utm_source=google&gclid=Cj0KCQjw");
      storeAttributionData();
      window.history.replaceState({}, "", "/contact");
    });

    it("is stored only after the buyer allows advertising on the card", async () => {
      render(<CookieConsentIsland />);
      const allow = await screen.findByRole("button", { name: "allow" });
      expect(readStoredAttribution()).toEqual(
        expect.not.objectContaining({ gclid: expect.anything() }),
      );

      fireEvent.click(allow);

      expect(readStoredAttribution()).toMatchObject({
        utmSource: "google",
        gclid: "Cj0KCQjw",
      });
    });

    it("is cleared, keeping the source, when the buyer withdraws from cookie settings", async () => {
      render(
        <>
          <CookieConsentIsland />
          <CookieSettingsButton label="Cookie settings" />
        </>,
      );
      fireEvent.click(await screen.findByRole("button", { name: "allow" }));
      expect(readStoredAttribution()).toMatchObject({ gclid: "Cj0KCQjw" });

      fireEvent.click(screen.getByRole("button", { name: "Cookie settings" }));

      expect(readStoredAttribution()).toEqual({
        utmSource: "google",
        landingPage: "/",
        capturedAt: expect.any(String),
      });
    });

    it("is cleared when another tab withdraws the choice", async () => {
      render(<CookieConsentIsland />);
      fireEvent.click(await screen.findByRole("button", { name: "allow" }));
      expect(readStoredAttribution()).toMatchObject({ gclid: "Cj0KCQjw" });

      localStorage.removeItem("cookie-consent");
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "cookie-consent",
            oldValue: "{}",
            newValue: null,
          }),
        );
      });

      expect(readStoredAttribution()).not.toHaveProperty("gclid");
      expect(readStoredAttribution()).toMatchObject({ utmSource: "google" });
    });
  });
});
