/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LanguageSuggestion,
  type LanguageSuggestionCopy,
} from "@/components/layout/language-suggestion";
import type { ConfiguredLocale } from "@/config/paths/locales-config";
import { MobileLanguageSwitcher } from "@/components/layout/mobile-language-switcher";
import { PREFERRED_LOCALE_STORAGE_KEY } from "@/lib/i18n/preferred-locale";
import { DEFAULT_LOCALE, OTHER_LOCALE } from "@/test/two-locales";

vi.hoisted(() => vi.resetModules());
vi.mock("@/config/paths/locales-config", () => import("@/test/two-locales"));

vi.mock("@/i18n/routing", () => ({
  // 测试里只记录点击，不让 jsdom 真的跳转。
  FinalUrlLink: ({
    onClick,
    prefetch: _prefetch,
    ...props
  }: ComponentProps<"a"> & { prefetch?: boolean | null }) => (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    />
  ),
  usePathname: () => "/contact",
}));

// fixture 的 locale 联合与真实配置不同，用 Object.fromEntries 避免单语言下计算键同名报错。
const COPY = Object.fromEntries<LanguageSuggestionCopy>([
  [
    DEFAULT_LOCALE,
    {
      label: "Language suggestion",
      message: "This page is available in English.",
      switchAction: "Switch to English",
      dismiss: "Close",
    },
  ],
  [
    OTHER_LOCALE,
    {
      label: "Sprachvorschlag",
      message: "Diese Seite gibt es auch auf Deutsch.",
      switchAction: "Zu Deutsch wechseln",
      dismiss: "Schließen",
    },
  ],
]) as Record<ConfiguredLocale, LanguageSuggestionCopy>;

function setBrowserLanguages(languages: string[]) {
  vi.spyOn(window.navigator, "languages", "get").mockReturnValue(languages);
}

function addAlternate(hreflang: string) {
  const link = document.createElement("link");
  link.rel = "alternate";
  link.hreflang = hreflang;
  link.href = `https://example.com/${hreflang}`;
  document.head.append(link);
}

// 横条的标记总在页面里（默认 hidden），“不显示”指没有可见的提示区域。
function visibleSuggestion() {
  return screen.queryByRole("region");
}

function renderSuggestion() {
  return render(<LanguageSuggestion locale={DEFAULT_LOCALE} copy={COPY} />);
}

describe("LanguageSuggestion", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.head.innerHTML = "";
    addAlternate("en");
    addAlternate("de");
    window.history.replaceState(
      {},
      "",
      "/contact?source=ad&tag=one&tag=two#inquiry",
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("suggests the first browser language the site has, in that language, keeping query and hash", async () => {
    setBrowserLanguages(["fr-FR", "de-AT", "en"]);
    renderSuggestion();

    const region = await screen.findByRole("region", {
      name: "Sprachvorschlag",
    });
    expect(region).toHaveAttribute("lang", "de");
    expect(region).toHaveTextContent("Diese Seite gibt es auch auf Deutsch.");
    expect(
      screen.getByRole("link", { name: "Zu Deutsch wechseln" }),
    ).toHaveAttribute("href", "/de/contact?source=ad&tag=one&tag=two#inquiry");
  });

  it("stays hidden when the browser language matches the page", async () => {
    setBrowserLanguages(["en-GB", "de"]);
    renderSuggestion();

    await Promise.resolve();
    expect(visibleSuggestion()).toBeNull();
  });

  it("stays hidden when the page has no version in the suggested language", async () => {
    document.head.innerHTML = "";
    setBrowserLanguages(["de"]);
    renderSuggestion();

    await Promise.resolve();
    expect(visibleSuggestion()).toBeNull();
  });

  it("closing remembers the current language so the prompt does not return", async () => {
    setBrowserLanguages(["de"]);
    const user = userEvent.setup();
    const { unmount } = renderSuggestion();

    await user.click(await screen.findByRole("button", { name: "Schließen" }));

    expect(visibleSuggestion()).toBeNull();
    expect(window.localStorage.getItem(PREFERRED_LOCALE_STORAGE_KEY)).toBe(
      "en",
    );

    unmount();
    renderSuggestion();
    await Promise.resolve();
    expect(visibleSuggestion()).toBeNull();
  });

  it("moves focus to the first visible header control when dismissed while focused inside the bar", async () => {
    setBrowserLanguages(["de"]);
    const header = document.createElement("header");
    const hiddenLink = document.createElement("a");
    hiddenLink.href = "/hidden";
    hiddenLink.style.display = "none";
    const visibleLink = document.createElement("a");
    visibleLink.href = "/";
    visibleLink.textContent = "Brand";
    header.append(hiddenLink, visibleLink);
    document.body.prepend(header);

    try {
      const user = userEvent.setup();
      renderSuggestion();
      const dismiss = await screen.findByRole("button", { name: "Schließen" });
      dismiss.focus();
      await user.keyboard("{Enter}");

      expect(visibleSuggestion()).toBeNull();
      expect(document.activeElement).toBe(visibleLink);
    } finally {
      header.remove();
    }
  });

  it("falls back to main#main-content when no visible header control exists on dismiss", async () => {
    setBrowserLanguages(["de"]);
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    document.body.append(main);

    try {
      const user = userEvent.setup();
      renderSuggestion();
      const dismiss = await screen.findByRole("button", { name: "Schließen" });
      dismiss.focus();
      await user.keyboard("{Enter}");

      expect(visibleSuggestion()).toBeNull();
      expect(document.activeElement).toBe(main);
    } finally {
      main.remove();
    }
  });

  it("does not steal focus when dismissed while focus is already outside the suggestion bar", async () => {
    setBrowserLanguages(["de"]);
    const outsideButton = document.createElement("button");
    outsideButton.type = "button";
    outsideButton.textContent = "Outside";
    document.body.append(outsideButton);

    try {
      renderSuggestion();
      const dismiss = await screen.findByRole("button", { name: "Schließen" });
      outsideButton.focus();
      fireEvent.click(dismiss);

      expect(visibleSuggestion()).toBeNull();
      expect(document.activeElement).toBe(outsideButton);
    } finally {
      outsideButton.remove();
    }
  });

  it("switching remembers the suggested language", async () => {
    setBrowserLanguages(["de"]);
    const user = userEvent.setup();
    renderSuggestion();

    await user.click(
      await screen.findByRole("link", { name: "Zu Deutsch wechseln" }),
    );

    expect(window.localStorage.getItem(PREFERRED_LOCALE_STORAGE_KEY)).toBe(
      "de",
    );
  });

  it("a remembered choice wins over the browser languages", async () => {
    window.localStorage.setItem(PREFERRED_LOCALE_STORAGE_KEY, "de");
    setBrowserLanguages(["en"]);
    renderSuggestion();

    expect(
      await screen.findByRole("region", { name: "Sprachvorschlag" }),
    ).toBeInTheDocument();
  });

  it("still works when browser storage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    setBrowserLanguages(["de"]);
    const user = userEvent.setup();
    renderSuggestion();

    await user.click(await screen.findByRole("button", { name: "Schließen" }));
    await waitFor(() => {
      expect(visibleSuggestion()).toBeNull();
    });
  });

  it("the language menu writes the same remembered choice", async () => {
    const user = userEvent.setup();
    render(<MobileLanguageSwitcher locale={DEFAULT_LOCALE} />);

    await user.click(screen.getByTestId("mobile-language-trigger"));
    await user.click(screen.getByRole("link", { name: "Deutsch" }));

    expect(window.localStorage.getItem(PREFERRED_LOCALE_STORAGE_KEY)).toBe(
      "de",
    );
  });

  it("publishes --language-suggestion-height while visible and clears it on dismiss", async () => {
    setBrowserLanguages(["de"]);
    const user = userEvent.setup();
    renderSuggestion();

    const region = await screen.findByRole("region", {
      name: "Sprachvorschlag",
    });
    vi.spyOn(region, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      right: 1100,
      bottom: 105.4,
      width: 1100,
      height: 105.4,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent(window, new Event("resize"));

    expect(
      document.documentElement.style.getPropertyValue(
        "--language-suggestion-height",
      ),
    ).toBe("106px");

    await user.click(screen.getByRole("button", { name: "Schließen" }));
    await waitFor(() => {
      expect(visibleSuggestion()).toBeNull();
      expect(
        document.documentElement.style.getPropertyValue(
          "--language-suggestion-height",
        ),
      ).toBe("");
    });
  });

  it("renders nothing when only one locale is configured", async () => {
    vi.resetModules();
    vi.doMock("@/config/paths/locales-config", () => ({
      LOCALES_CONFIG: {
        locales: ["en"] as const,
        defaultLocale: "en",
        localePrefix: "as-needed",
        displayNames: { en: "English" },
        timeZones: { en: "UTC" },
      },
    }));
    try {
      const { LanguageSuggestion: SingleLocaleSuggestion } =
        await import("@/components/layout/language-suggestion");
      setBrowserLanguages(["de"]);
      const { container } = render(
        <SingleLocaleSuggestion locale={DEFAULT_LOCALE} copy={COPY} />,
      );

      expect(container).toBeEmptyDOMElement();
    } finally {
      vi.doMock(
        "@/config/paths/locales-config",
        () => import("@/test/two-locales"),
      );
      vi.resetModules();
    }
  });
});
