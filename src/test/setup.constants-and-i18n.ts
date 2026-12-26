import React from "react";
import { vi } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHNAMES } from "@/config/paths/utils";
import type { Locale } from "@/types/content.types";

// Mock next-intl —— 翻译来自真实合成消息包，不是手写清单。这里曾经写死七条
// 导航文案，其中 navigation.services 和 navigation.contact 在三个真实消息包里
// 都不存在：任何断言它们的测试证明的是虚构文案。
vi.mock("next-intl", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  const { getFlatMessages, lookupMessage } =
    await import("@/test/i18n-messages");
  const messages = getFlatMessages();
  // createTranslator 只读传入的消息，不依赖请求上下文，直接用真实实现。
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");

  return {
    createTranslator,
    useTranslations: vi.fn(
      (namespace?: string) =>
        (key: string, values?: Record<string, string | number>) =>
          lookupMessage(
            messages,
            namespace ? `${namespace}.${key}` : key,
            values,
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

// Mock next-intl/server —— 和上面的客户端 mock 同源。服务端曾经返回 key 名，
// 于是 Server Component 的断言写的是 key 而不是文案：改真实文案不会变红。
vi.mock("next-intl/server", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  const { getFlatMessages, lookupMessage } =
    await import("@/test/i18n-messages");
  const defaultMessages = getFlatMessages();
  const { getSourceMessages } = await import("@/lib/i18n/load-messages");
  // t.rich 要真实解析标签，交给真实 createTranslator。
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");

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
        const messages = locale ? getFlatMessages(locale) : defaultMessages;

        const t = (key: string, values?: Record<string, string | number>) =>
          lookupMessage(
            messages,
            namespace ? `${namespace}.${key}` : key,
            values,
          );
        const rich = createTranslator({
          locale: resolvedLocale,
          messages: getSourceMessages(resolvedLocale),
          ...(namespace ? { namespace } : {}),
        } as Parameters<typeof createTranslator>[0]).rich;
        return Object.assign(t, { rich });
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
