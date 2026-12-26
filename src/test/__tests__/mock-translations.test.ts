import { describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import {
  createStrictTranslator,
  getFlatMessages,
  getRegisteredCreateTranslator,
  lookupMessage,
} from "@/test/i18n-messages";
import { createMockTranslations } from "@/test/utils";

/**
 * mock 翻译的契约：它必须和生产 next-intl 的取值语义一致，否则拿它写的断言
 * 证明的是测试环境独有的行为。上一版没有这份契约测试，于是"值是空字符串就
 * 回退成 key 名"这个 bug 一路活到审查才被发现。
 */

describe("createMockTranslations 的取值语义", () => {
  it("真实 key 返回真实文案", () => {
    const t = createMockTranslations();
    const actual = t("navigation.home");
    const createTranslator = getRegisteredCreateTranslator();
    const configuredHomeLabels = LOCALES_CONFIG.locales.map((locale) => {
      const real = getSourceMessages(locale) as {
        navigation: { home: string };
      };
      const localeT = createStrictTranslator(createTranslator, locale);
      expect(localeT("navigation.home")).toBe(real.navigation.home);
      return real.navigation.home;
    });

    expect(actual).toBe(getFlatMessages().get("navigation.home"));
    expect(configuredHomeLabels).toContain(actual);
    expect(actual.trim().length).toBeGreaterThan(0);
    expect(actual).not.toBe("navigation.home");
  });

  // 同一语义要经过 createMockTranslations 整条链路：把真实 key 覆写成空串，
  // 取值仍是空串，而不是回退成 key 名。
  it("真实 key 的空字符串经 createMockTranslations 取回仍是空字符串", () => {
    const t = createMockTranslations({ "navigation.home": "" });

    expect(t("navigation.home")).toBe("");
  });

  // 真实 next-intl 对缺失 key 报 MISSING_MESSAGE；回退成 key 名会让断言 key
  // 名的测试静默通过。
  it("不存在的 key 直接抛 MISSING_MESSAGE", () => {
    const t = createMockTranslations();

    expect(() => t("navigation.thisKeyDoesNotExist")).toThrow(
      /MISSING_MESSAGE/u,
    );
  });

  it("传了正确 values 时替换 {name} 占位符", () => {
    const t = createMockTranslations({
      "accessibility.language": "Languages: {language}",
    });

    expect(t("accessibility.language", { language: "English" })).toBe(
      "Languages: English",
    );
  });

  it("缺少占位符参数（含省略第 2 参数）直接抛 FORMATTING_ERROR", () => {
    const t = createMockTranslations({
      "accessibility.language": "Languages: {language}",
    });

    expect(() => t("accessibility.language")).toThrow(/FORMATTING_ERROR/u);
    expect(() => t("accessibility.language", {})).toThrow(/FORMATTING_ERROR/u);
  });

  it("传入错名占位符参数直接抛 FORMATTING_ERROR", () => {
    const t = createMockTranslations({
      "accessibility.language": "Languages: {language}",
    });

    expect(() => t("accessibility.language", { lang: "English" })).toThrow(
      /FORMATTING_ERROR/u,
    );
  });

  it("支持真实 ICU plural 复数语法（英语固定 locale 夹具与当前站点默认 locale）", () => {
    const createTranslator = getRegisteredCreateTranslator();
    const enMessages: Record<string, string> = {
      items: "{count, plural, =0 {No items} one {# item} other {# items}}",
    };
    const enTranslator = createTranslator({
      locale: "en",
      messages: enMessages,
      onError(error) {
        throw error;
      },
    });

    expect(enTranslator("items", { count: 0 })).toBe("No items");
    expect(enTranslator("items", { count: 1 })).toBe("1 item");
    expect(enTranslator("items", { count: 3 })).toBe("3 items");
    expect(() => enTranslator("items", {})).toThrow(/FORMATTING_ERROR/u);

    // createMockTranslations 绑定站点默认 locale；使用与 CLDR plural category 无关的
    // 精确匹配（=0/=1/other），并按默认 locale 格式化预期数字，确保日语（无 one 类别）
    // 及孟加拉语 bn（本地化数字 ৩）等默认语言站都能稳定通过。
    const t = createMockTranslations({
      "navigation.home":
        "{count, plural, =0 {No items} =1 {One item} other {# items}}",
    });
    const expectedThree = new Intl.NumberFormat(
      LOCALES_CONFIG.defaultLocale,
    ).format(3);

    expect(t("navigation.home", { count: 0 })).toBe("No items");
    expect(t("navigation.home", { count: 1 })).toBe("One item");
    expect(t("navigation.home", { count: 3 })).toBe(`${expectedThree} items`);
    expect(() => t("navigation.home")).toThrow(/FORMATTING_ERROR/u);
  });

  it("覆写真实 key 生效", () => {
    const t = createMockTranslations({ "navigation.home": "改过的" });

    expect(t("navigation.home")).toBe("改过的");
  });

  // 允许覆写不存在的 key，等于让测试自己发明文案——正是这个分支清掉的问题。
  it("覆写不存在的 key 直接报错", () => {
    expect(() =>
      createMockTranslations({ "navigation.notARealKey": "看着挺像" }),
    ).toThrow(/navigation.notARealKey/u);
  });
});

describe("lookupMessage 的取值语义", () => {
  const sampleMessages = new Map<string, string>([
    ["social.twitter", ""],
    ["accessibility.language", "Languages: {language} ({region})"],
  ]);

  it("key 存在且值为空字符串时原样返回空字符串", () => {
    expect(lookupMessage(sampleMessages, "social.twitter")).toBe("");
  });

  it("key 不存在时抛 MISSING_MESSAGE", () => {
    expect(() => lookupMessage(sampleMessages, "social.missing")).toThrow(
      /MISSING_MESSAGE/u,
    );
  });

  it("传入 values 时替换已知占位符并保留未知占位符", () => {
    expect(
      lookupMessage(sampleMessages, "accessibility.language", {
        language: "English",
      }),
    ).toBe("Languages: English ({region})");
  });
});
