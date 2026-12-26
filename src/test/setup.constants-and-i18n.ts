import React from "react";
import { vi } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHNAMES } from "@/config/paths/utils";
import type { Locale } from "@/types/content.types";

// Mock next-intl —— 翻译来自真实合成消息包，并由真实 createTranslator 严格模式驱动。
vi.mock("next-intl", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  const { createStrictTranslator, registerCreateTranslator } =
    await import("@/test/i18n-messages");
  // createTranslator 只读传入的消息，不依赖请求上下文，直接用真实实现。
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");
  registerCreateTranslator(createTranslator);

  return {
    createTranslator,
    useTranslations: vi.fn((namespace?: string) =>
      createStrictTranslator(
        createTranslator,
        LOCALES_CONFIG.defaultLocale,
        namespace,
      ),
    ),
    useLocale: vi.fn(() => LOCALES_CONFIG.defaultLocale),
    useMessages: vi.fn(() => ({})),
    useFormatter: vi.fn(() => ({
      dateTime: vi.fn(),
      number: vi.fn(),
      relativeTime: vi.fn(),
    })),
    NextIntlClientProvider: ({
      children,
    }: {
      children: React.ReactNode;
      locale?: string;
      messages?: Record<string, unknown>;
    }) => React.createElement(React.Fragment, null, children),
  };
});

// Mock next-intl/server —— 和上面的客户端 mock 同源，由真实 createTranslator 严格模式驱动。
vi.mock("next-intl/server", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  const { createStrictTranslator, registerCreateTranslator } =
    await import("@/test/i18n-messages");
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");
  registerCreateTranslator(createTranslator);

  return {
    // 生产签名是 getTranslations(namespace) 或 getTranslations({ locale, namespace })。
    // 显式传入 locale 时按该 locale 取词，和生产一致；没传 locale 才回落默认语言。
    getTranslations: vi.fn(
      (options?: string | { locale?: Locale; namespace?: string }) => {
        const namespace =
          typeof options === "string" ? options : options?.namespace;
        const locale =
          typeof options === "string" ? undefined : options?.locale;
        const resolvedLocale = locale ?? LOCALES_CONFIG.defaultLocale;

        return createStrictTranslator(
          createTranslator,
          resolvedLocale,
          namespace,
        );
      },
    ),
    getLocale: vi.fn(() => LOCALES_CONFIG.defaultLocale),
    getMessages: vi.fn(() => ({})),
    getFormatter: vi.fn(() => ({
      dateTime: vi.fn(),
      number: vi.fn(),
      relativeTime: vi.fn(),
    })),
    getRequestConfig: vi.fn(() => ({})),
  };
});

// Mock @/i18n/routing - 提供完整的路由Mock配置
vi.mock("@/i18n/routing", () => ({
  routing: {
    locales: LOCALES_CONFIG.locales,
    defaultLocale: LOCALES_CONFIG.defaultLocale,
    localePrefix: LOCALES_CONFIG.localePrefix,
    pathnames: PATHNAMES,
  },
  Link: ({ children, href, prefetch: _prefetch, ...props }: any) => {
    const resolvedHref =
      typeof href === "string"
        ? href
        : `${href.pathname}${
            href.query === undefined
              ? ""
              : `?${new URLSearchParams(href.query)}`
          }`;

    return React.createElement("a", { href: resolvedHref, ...props }, children);
  },
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  })),
  usePathname: vi.fn(() => "/"),
  redirect: vi.fn(),
  permanentRedirect: vi.fn(),
}));

// Mock next-themes
vi.mock("next-themes", () => ({
  useTheme: vi.fn(() => ({
    theme: "light",
    setTheme: vi.fn(),
    resolvedTheme: "light",
    themes: ["light", "dark", "system"],
    systemTheme: "light",
  })),
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}));
