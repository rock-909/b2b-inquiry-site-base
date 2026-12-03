/**
 * Vitest Node 测试环境设置文件
 * 供纯 Node 单元测试（unit-node）使用，跳过 jsdom 与 React/DOM 浏览器桩，
 * 保留控制台门禁、基础 mock、环境变量隔离与惰性 Next/i18n mock。
 */

import { vi } from "vitest";
import type { Locale } from "@/types/content.types";

import "./setup.console";

import "./setup.base-mocks";
import "./setup.env";
import "./setup.hooks";

// Lazy mock: Next.js navigation (App Router) without window.open
vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  })),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  usePathname: vi.fn(() => "/"),
  useParams: vi.fn(() => ({})),
  redirect: vi.fn(),
  permanentRedirect: vi.fn(),
  notFound: vi.fn(),
}));

// Lazy mock: next-intl/server（仅在测试实际导入时触发）
vi.mock("next-intl/server", async () => {
  const { getFlatMessages, lookupMessage } =
    await import("@/test/i18n-messages");
  const enMessages = getFlatMessages();
  const { getSourceMessages } = await import("@/lib/i18n/load-messages");
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");

  return {
    getTranslations: vi.fn(
      (options?: string | { locale?: Locale; namespace?: string }) => {
        const namespace =
          typeof options === "string" ? options : options?.namespace;
        const locale =
          typeof options === "string" ? undefined : options?.locale;
        const messages = locale ? getFlatMessages(locale) : enMessages;

        const t = (key: string, values?: Record<string, string | number>) =>
          lookupMessage(
            messages,
            namespace ? `${namespace}.${key}` : key,
            values,
          );
        const rich = createTranslator({
          locale: locale ?? "en",
          messages: getSourceMessages(locale ?? "en"),
          ...(namespace ? { namespace } : {}),
        } as Parameters<typeof createTranslator>[0]).rich;
        return Object.assign(t, { rich });
      },
    ),
    getLocale: vi.fn(() => "en"),
    getMessages: vi.fn(() => ({})),
    getFormatter: vi.fn(() => ({
      dateTime: vi.fn(),
      number: vi.fn(),
      relativeTime: vi.fn(),
    })),
    getRequestConfig: vi.fn(() => ({})),
  };
});

// Lazy mock: @/i18n/routing（仅在测试实际导入时加载路径配置，避免无谓模块开销）
vi.mock("@/i18n/routing", async () => {
  const { LOCALES_CONFIG } = await import("@/config/paths/locales-config");
  const { PATHNAMES } = await import("@/config/paths/utils");

  return {
    routing: {
      locales: LOCALES_CONFIG.locales,
      defaultLocale: LOCALES_CONFIG.defaultLocale,
      localePrefix: LOCALES_CONFIG.localePrefix,
      pathnames: PATHNAMES,
    },
    Link: vi.fn(),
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
  };
});
