import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CookieBanner,
  type CookieBannerHandle,
} from "@/components/cookie/cookie-banner";
import { createMockTranslations } from "@/test/utils";

// 文案取自真实消息包：断言的是每个 key 落在了哪个控件上。
const t = createMockTranslations();

describe("CookieBanner", () => {
  function renderBanner() {
    const handlers = { onAccept: vi.fn(), onReject: vi.fn(), onSave: vi.fn() };
    render(<CookieBanner {...handlers} />);
    return handlers;
  }
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it("links to the privacy policy and offers equal accept and reject buttons", () => {
    const { onAccept, onReject } = renderBanner();

    expect(
      screen.getByRole("region", { name: t("cookie.title") }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: t("cookie.learnMore") }),
    ).toHaveAttribute("href", "/privacy");

    const accept = screen.getByRole("button", { name: t("cookie.acceptAll") });
    const reject = screen.getByRole("button", { name: t("cookie.rejectAll") });
    expect(accept.className).toBe(reject.className);

    click(t("cookie.acceptAll"));
    click(t("cookie.rejectAll"));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it("keeps the category choices behind an expandable Customize button", () => {
    renderBanner();
    const customize = screen.getByRole("button", {
      name: t("cookie.customize"),
    });
    expect(customize).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox")).toBeNull();

    click(t("cookie.customize"));
    expect(customize).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);

    // 展开后的复选框与保存按钮必须位于操作按钮之后，确保前向 Tab 顺序自然经过所有选项。
    const accept = screen.getByRole("button", { name: t("cookie.acceptAll") });
    const analytics = screen.getByRole("checkbox", {
      name: t("cookie.analytics"),
    });
    const advertising = screen.getByRole("checkbox", {
      name: t("cookie.advertising"),
    });
    const saveChoices = screen.getByRole("button", {
      name: t("cookie.saveChoices"),
    });
    expect(
      Boolean(
        accept.compareDocumentPosition(analytics) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        analytics.compareDocumentPosition(advertising) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        advertising.compareDocumentPosition(saveChoices) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it("reports whether a node is contained inside the banner via handle.contains()", () => {
    const handleRef = createRef<CookieBannerHandle>();
    const outsideButton = document.createElement("button");
    document.body.append(outsideButton);
    try {
      render(
        <CookieBanner
          ref={handleRef}
          onAccept={vi.fn()}
          onReject={vi.fn()}
          onSave={vi.fn()}
        />,
      );
      const customize = screen.getByRole("button", {
        name: t("cookie.customize"),
      });
      expect(handleRef.current?.contains(customize)).toBe(true);
      expect(handleRef.current?.contains(outsideButton)).toBe(false);
      expect(handleRef.current?.contains(null)).toBe(false);
    } finally {
      outsideButton.remove();
    }
  });

  it("starts with both categories unchecked and saves nothing granted by default", () => {
    const { onSave } = renderBanner();
    click(t("cookie.customize"));
    expect(
      screen.getByRole("checkbox", { name: t("cookie.analytics") }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: t("cookie.advertising") }),
    ).not.toBeChecked();

    click(t("cookie.saveChoices"));
    expect(onSave).toHaveBeenCalledWith({
      analytics: false,
      advertising: false,
    });
  });

  it("lets the visitor grant analytics without advertising", () => {
    const { onSave } = renderBanner();
    click(t("cookie.customize"));
    fireEvent.click(
      screen.getByRole("checkbox", { name: t("cookie.analytics") }),
    );
    click(t("cookie.saveChoices"));
    expect(onSave).toHaveBeenCalledWith({
      analytics: true,
      advertising: false,
    });
  });

  it("lets the visitor grant advertising without analytics", () => {
    const { onSave } = renderBanner();
    click(t("cookie.customize"));
    fireEvent.click(
      screen.getByRole("checkbox", { name: t("cookie.advertising") }),
    );
    click(t("cookie.saveChoices"));
    expect(onSave).toHaveBeenCalledWith({
      analytics: false,
      advertising: true,
    });
  });

  it("publishes --cookie-banner-height only while sticky and updates on short-viewport media changes", () => {
    const listeners = new Set<() => void>();
    vi.mocked(window.matchMedia).mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn((_event: string, listener: EventListener) => {
        if (typeof listener === "function") {
          listeners.add(listener as () => void);
        }
      }),
      removeEventListener: vi.fn((_event: string, listener: EventListener) => {
        if (typeof listener === "function") {
          listeners.delete(listener as () => void);
        }
      }),
      dispatchEvent: vi.fn(),
    }));

    let computedPosition = "sticky";
    const originalGetComputedStyle = window.getComputedStyle;
    const styleSpy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element, pseudo) => {
        const style = originalGetComputedStyle(element, pseudo);
        if (element.hasAttribute("data-cookie-banner")) {
          return new Proxy(style, {
            get(target, prop) {
              if (prop === "position") return computedPosition;
              const value = Reflect.get(target, prop);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        }
        return style;
      });

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function mockGetBoundingClientRect(
        this: HTMLElement,
      ) {
        if (this.hasAttribute("data-cookie-banner")) {
          return {
            width: 480,
            height: 180,
            top: 0,
            right: 480,
            bottom: 180,
            left: 0,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          };
        }
        return {
          width: 0,
          height: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      });

    try {
      const { unmount } = render(
        <CookieBanner onAccept={vi.fn()} onReject={vi.fn()} onSave={vi.fn()} />,
      );
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("180px");

      computedPosition = "static";
      for (const listener of listeners) {
        listener();
      }
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("0px");

      computedPosition = "sticky";
      for (const listener of listeners) {
        listener();
      }
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("180px");

      unmount();
      expect(listeners.size).toBe(0);
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("0px");
    } finally {
      styleSpy.mockRestore();
      rectSpy.mockRestore();
    }
  });

  it("does not steal focus on first render, and reveals + focuses Customize on explicit reveal()", () => {
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;

    try {
      const handleRef = createRef<CookieBannerHandle>();
      const handlers = {
        onAccept: vi.fn(),
        onReject: vi.fn(),
        onSave: vi.fn(),
      };
      render(<CookieBanner ref={handleRef} {...handlers} />);
      const customize = screen.getByRole("button", {
        name: t("cookie.customize"),
      });

      // 首访不主动滚屏或抢焦。
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(customize).not.toHaveFocus();

      // 首次从页脚重开时滚入视窗并将焦点移至首个操作按钮。
      handleRef.current?.reveal();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
      });
      expect(customize).toHaveFocus();

      // 卡片已挂载时再次点击页脚重开，仍会重新显露并移焦。
      customize.blur();
      handleRef.current?.reveal();
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(customize).toHaveFocus();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("toggles data-cookie-banner-flow dynamically when remaining usable content height is insufficient and cleans up on unmount", () => {
    const header = document.createElement("header");
    document.body.prepend(header);

    const originalInnerHeight = window.innerHeight;
    let viewportHeight = 568;
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      get: () => viewportHeight,
    });

    const originalGetComputedStyle = window.getComputedStyle;
    const styleSpy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element, pseudo) => {
        const style = originalGetComputedStyle(element, pseudo);
        if (element === document.documentElement) {
          return new Proxy(style, {
            get(target, prop) {
              if (prop === "fontSize") return "24px";
              const value = Reflect.get(target, prop);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        }
        if (element.hasAttribute("data-cookie-banner")) {
          return new Proxy(style, {
            get(target, prop) {
              if (prop === "position") {
                return document.documentElement.hasAttribute(
                  "data-cookie-banner-flow",
                )
                  ? "static"
                  : "sticky";
              }
              const value = Reflect.get(target, prop);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        }
        return style;
      });

    const bannerHeight = 566;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function mockRect(this: HTMLElement) {
        const height =
          this === header
            ? 97
            : this.hasAttribute("data-cookie-banner")
              ? bannerHeight
              : 0;
        return {
          width: 320,
          height,
          top: 0,
          right: 320,
          bottom: height,
          left: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      });

    try {
      const { unmount } = render(
        <CookieBanner onAccept={vi.fn()} onReject={vi.fn()} onSave={vi.fn()} />,
      );

      // 97 + 566 > 568：高度溢出，自动切入文档流并清零粘性高度变量。
      expect(
        document.documentElement.hasAttribute("data-cookie-banner-flow"),
      ).toBe(true);
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("0px");

      // 刚好等于两块高度和（663px，剩余 0px）或仅留细缝（760px，剩余 97px < 24px * 12 = 288px）：
      // 均应保持普通文档流，不能把正文与询盘表单夹成细缝。
      for (const tightHeight of [663, 760]) {
        viewportHeight = tightHeight;
        fireEvent(window, new Event("resize"));
        expect(
          document.documentElement.hasAttribute("data-cookie-banner-flow"),
        ).toBe(true);
        expect(
          document.documentElement.style.getPropertyValue(
            "--cookie-banner-height",
          ),
        ).toBe("0px");
      }

      // 视口拉高至 960（剩余 297px >= 288px）后留出足够正文/焦点空间，自动恢复粘性布局与高度变量。
      viewportHeight = 960;
      fireEvent(window, new Event("resize"));
      expect(
        document.documentElement.hasAttribute("data-cookie-banner-flow"),
      ).toBe(false);
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("566px");

      // 再次缩回边界高度进入文档流，随后卸载卡片应清理状态标记。
      viewportHeight = 663;
      fireEvent(window, new Event("resize"));
      expect(
        document.documentElement.hasAttribute("data-cookie-banner-flow"),
      ).toBe(true);

      unmount();
      expect(
        document.documentElement.hasAttribute("data-cookie-banner-flow"),
      ).toBe(false);
      expect(
        document.documentElement.style.getPropertyValue(
          "--cookie-banner-height",
        ),
      ).toBe("0px");
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: originalInnerHeight,
      });
      styleSpy.mockRestore();
      rectSpy.mockRestore();
      header.remove();
    }
  });
});
