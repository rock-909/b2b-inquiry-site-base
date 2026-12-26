import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import {
  getOptionalStaticPage,
  getStaticPage,
  type LocaleStaticPageRegistry,
} from "@/lib/content/static-pages";
import {
  getSourceMessages,
  loadCompleteMessages,
  type LocaleMessageRegistry,
} from "@/lib/i18n/load-messages";
import type { Page } from "@/types/content.types";

const SAMPLE_PAGE: Page = {
  slug: "contact",
  content: "Sample page content",
  metadata: {
    title: "Contact",
    slug: "contact",
    publishedAt: "2026-01-01",
  },
};

// 编译期契约：双语、单英语、单西班牙语均允许保留未启用语言资源而不触发 TS2353。
const bilingualMessageRegistry = {
  en: { home: { title: "Home" } },
  es: { home: { title: "Inicio" } },
} satisfies LocaleMessageRegistry<"en" | "es">;

const enOnlyMessageRegistry = {
  en: { home: { title: "Home" } },
  es: { home: { title: "Inicio" } },
} satisfies LocaleMessageRegistry<"en">;

const esOnlyMessageRegistry = {
  en: { home: { title: "Home" } },
  es: { home: { title: "Inicio" } },
} satisfies LocaleMessageRegistry<"es">;

const bilingualStaticPageRegistry = {
  en: { contact: SAMPLE_PAGE },
  es: { contact: SAMPLE_PAGE },
} satisfies LocaleStaticPageRegistry<"en" | "es">;

const enOnlyStaticPageRegistry = {
  en: { contact: SAMPLE_PAGE },
  es: { contact: SAMPLE_PAGE },
} satisfies LocaleStaticPageRegistry<"en">;

const esOnlyStaticPageRegistry = {
  en: { contact: SAMPLE_PAGE },
  es: { contact: SAMPLE_PAGE },
} satisfies LocaleStaticPageRegistry<"es">;

// 编译期负例：已启用但未在注册表登记的语言必须在类型检查阶段失败。
const missingActiveLocaleMessages = {
  en: { home: { title: "Home" } },
  es: { home: { title: "Inicio" } },
  // @ts-expect-error 未注册的已启用语言 fr 必须导致编译失败
} satisfies LocaleMessageRegistry<"en" | "fr">;

const missingOnlyActiveLocaleMessages = {
  en: { home: { title: "Home" } },
  es: { home: { title: "Inicio" } },
  // @ts-expect-error 未注册的单一已启用语言 fr 必须导致编译失败
} satisfies LocaleMessageRegistry<"fr">;

const missingActiveLocaleStaticPages = {
  en: { contact: SAMPLE_PAGE },
  es: { contact: SAMPLE_PAGE },
  // @ts-expect-error 未注册的已启用语言 fr 必须导致编译失败
} satisfies LocaleStaticPageRegistry<"en" | "fr">;

const missingOnlyActiveLocaleStaticPages = {
  en: { contact: SAMPLE_PAGE },
  es: { contact: SAMPLE_PAGE },
  // @ts-expect-error 未注册的单一已启用语言 fr 必须导致编译失败
} satisfies LocaleStaticPageRegistry<"fr">;

// 编译期负例：未启用语言条目仍受值类型约束，防止脏数据静默通过。
const invalidUnenabledMessageValue = {
  en: { home: { title: "Home" } },
  // @ts-expect-error 未启用语言的值仍必须满足 Messages 类型
  es: "invalid-messages-shape",
} satisfies LocaleMessageRegistry<"en">;

const invalidUnenabledStaticPageValue = {
  en: { contact: SAMPLE_PAGE },
  es: {
    // @ts-expect-error 未启用语言的页面条目仍必须满足 Page 类型
    contact: "invalid-page-shape",
  },
} satisfies LocaleStaticPageRegistry<"en">;

describe("explicit locale registries", () => {
  afterEach(() => {
    vi.doUnmock("@/config/paths/locales-config");
    vi.resetModules();
  });

  it("loads messages and static pages for every active configured locale", () => {
    // 消费编译期契约常量，避免未使用变量告警，同时确认其结构有效。
    expect(bilingualMessageRegistry.en).toBeDefined();
    expect(enOnlyMessageRegistry.en).toBeDefined();
    expect(esOnlyMessageRegistry.es).toBeDefined();
    expect(bilingualStaticPageRegistry.en.contact).toBe(SAMPLE_PAGE);
    expect(enOnlyStaticPageRegistry.en.contact).toBe(SAMPLE_PAGE);
    expect(esOnlyStaticPageRegistry.es.contact).toBe(SAMPLE_PAGE);
    expect(missingActiveLocaleMessages.en).toBeDefined();
    expect(missingOnlyActiveLocaleMessages.en).toBeDefined();
    expect(missingActiveLocaleStaticPages.en.contact).toBe(SAMPLE_PAGE);
    expect(missingOnlyActiveLocaleStaticPages.en.contact).toBe(SAMPLE_PAGE);
    expect(invalidUnenabledMessageValue.en).toBeDefined();
    expect(invalidUnenabledStaticPageValue.en.contact).toBe(SAMPLE_PAGE);

    for (const locale of LOCALES_CONFIG.locales) {
      expect(getSourceMessages(locale)).toEqual(loadCompleteMessages(locale));
      for (const slug of ["contact", "privacy", "terms"]) {
        const page = getStaticPage(slug, locale);
        expect(page.slug).toBe(slug);
        expect(getOptionalStaticPage(slug, locale)).toBe(page);
      }
    }
  });

  it("fails loudly at runtime when an active locale is not registered", async () => {
    // 使用不会与正常派生语言（如 fr/de）冲突的专用测试哨兵，避免合法派生站测试误红。
    const unregisteredLocaleSentinel = "__unregistered_test_locale__" as const;

    vi.resetModules();
    vi.doMock("@/config/paths/locales-config", () => ({
      LOCALES_CONFIG: Object.freeze({
        locales: Object.freeze([unregisteredLocaleSentinel] as const),
        defaultLocale: unregisteredLocaleSentinel,
        localePrefix: "as-needed" as const,
        displayNames: Object.freeze({
          [unregisteredLocaleSentinel]: "Unregistered Test Locale",
        }),
        timeZones: Object.freeze({
          [unregisteredLocaleSentinel]: "UTC",
        }),
      } as const),
      getLocaleTimeZone: () => "UTC",
    }));

    const { loadCompleteMessages: loadMockedCompleteMessages } =
      await import("@/lib/i18n/load-messages");
    const { resolveLocaleParam: resolveMockedLocaleParam } =
      await import("@/i18n/locale-utils");
    const {
      getOptionalStaticPage: getMockedOptionalStaticPage,
      getStaticPage: getMockedStaticPage,
    } = await import("@/lib/content/static-pages");

    const unregisteredLocale = resolveMockedLocaleParam({
      locale: unregisteredLocaleSentinel,
    });

    expect(() =>
      loadMockedCompleteMessages(unregisteredLocaleSentinel),
    ).toThrow(
      `Messages not registered for locale: ${unregisteredLocaleSentinel}`,
    );
    expect(() => getMockedStaticPage("contact", unregisteredLocale)).toThrow(
      "Content not found: contact",
    );
    expect(
      getMockedOptionalStaticPage("contact", unregisteredLocale),
    ).toBeUndefined();
  });
});
