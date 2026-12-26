import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import {
  extractMessagePlaceholders,
  runTranslationCheck,
} from "../../../scripts/quality/checks/translations.js";

const SCRIPT = path.resolve("scripts/quality/checks/translations.js");
const tempDirs: string[] = [];

function createMessageFixture(localeMessages: Record<string, unknown>) {
  const root = mkdtempSync(path.join(tmpdir(), "translations-placeholders-"));
  tempDirs.push(root);

  for (const [locale, messages] of Object.entries(localeMessages)) {
    const dir = path.join(root, "messages", "base", locale);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录路径由 mkdtempSync 创建
    mkdirSync(dir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 测试临时目录路径由 mkdtempSync 创建
    writeFileSync(path.join(dir, "messages.json"), JSON.stringify(messages));
  }

  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("extractMessagePlaceholders", () => {
  it("提取基础插值变量、重复变量与富文本标签", () => {
    const simple = extractMessagePlaceholders("Languages: {language}");
    expect([...simple.variables]).toEqual(["language"]);
    expect([...simple.tags]).toEqual([]);

    const repeated = extractMessagePlaceholders("{name} -> {name} ({role})");
    expect([...repeated.variables].sort()).toEqual(["name", "role"]);

    const rich = extractMessagePlaceholders(
      "Agree to <privacy>Privacy</privacy> and <terms>Terms ({count})</terms>.",
    );
    expect([...rich.variables]).toEqual(["count"]);
    expect([...rich.tags].sort()).toEqual(["privacy", "terms"]);
  });

  it("忽略 ICU 转义花括号、普通尖括号并支持复数/选择/格式化占位符", () => {
    const escaped = extractMessagePlaceholders(
      "Literal '{notAPlaceholder}' and ''{real}'' with a < b",
    );
    expect([...escaped.variables]).toEqual(["real"]);
    expect([...escaped.tags]).toEqual([]);

    const icu = extractMessagePlaceholders(
      "{count, plural, =0 {None} one {# item for {owner}} other {# items for {owner}}} on {when, date, short} ({price, number, ::currency/USD})",
    );
    expect([...icu.variables].sort()).toEqual([
      "count",
      "owner",
      "price",
      "when",
    ]);

    const selected = extractMessagePlaceholders(
      "{gender, select, male {He uses <tool>{toolName}</tool>} other {They use <tool>{toolName}</tool>}}",
    );
    expect([...selected.variables].sort()).toEqual(["gender", "toolName"]);
    expect([...selected.tags]).toEqual(["tool"]);
  });

  it("对非法 ICU 语法抛出解析错误", () => {
    expect(() => extractMessagePlaceholders("Languages: {language")).toThrow();
    expect(() =>
      extractMessagePlaceholders("Agree to <privacy>Policy</terms>"),
    ).toThrow();
  });
});

describe("translations check cross-locale placeholders", () => {
  it("当非默认语言遗漏插值变量时 CLI 检查失败并指出键名与变量（复现 es accessibility.language 遗漏 {language}）", () => {
    const locales: readonly string[] = LOCALES_CONFIG.locales;
    const referenceLocale = locales[0] ?? "en";
    const targetLocale = locales[1];

    const localeMessages: Record<string, unknown> = {};
    for (const locale of locales) {
      localeMessages[locale] = {
        accessibility: {
          language:
            targetLocale !== undefined && locale === targetLocale
              ? "Idiomas"
              : "Languages: {language}",
        },
      };
    }

    const root = createMessageFixture(localeMessages);
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
    });

    if (locales.length < 2 || targetLocale === undefined) {
      expect(result.status).toBe(0);
      return;
    }

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${targetLocale} placeholders do not match ${referenceLocale}`,
    );
    expect(result.stderr).toContain(
      "- accessibility.language: missing variable {language}",
    );
  });

  it("检测重命名/多余插值变量以及缺失/多余富文本标签", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // 断言错误输出内容，避免测试日志噪声
    });
    vi.spyOn(console, "log").mockImplementation(() => {
      // 抑制正常输出日志
    });

    const root = createMessageFixture({
      en: {
        accessibility: { language: "Languages: {language}" },
        inquiry: {
          privacyNotice:
            "Agree to <privacy>Privacy</privacy> and <terms>Terms</terms>.",
        },
      },
      es: {
        accessibility: { language: "Idiomas: {lang}" },
        inquiry: {
          privacyNotice:
            "Aceptas <privacy>Privacidad</privacy> y <legal>Legal</legal>.",
        },
      },
    });

    const ok = runTranslationCheck({ locales: ["en", "es"], rootDir: root });
    const stderr = errorSpy.mock.calls.flat().join("\n");

    expect(ok).toBe(false);
    expect(stderr).toContain(
      "- accessibility.language: missing variable {language}",
    );
    expect(stderr).toContain("- accessibility.language: extra variable {lang}");
    expect(stderr).toContain("- inquiry.privacyNotice: missing tag <terms>");
    expect(stderr).toContain("- inquiry.privacyNotice: extra tag <legal>");
  });

  it("允许跨语言重排占位符、重复占位符、转义花括号及不同 CLDR 复数分支", () => {
    vi.spyOn(console, "log").mockImplementation(() => {
      // 抑制正常输出日志
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // 断言无错误输出
    });

    const root = createMessageFixture({
      en: {
        greeting: "Hello {first} {last}",
        repeated: "{brand} supports {brand}",
        escaped: "Use '{literal}' for {target}",
        items:
          "{count, plural, =0 {No items} one {# item in <link>{region}</link>} other {# items in <link>{region}</link>}}",
        privacy:
          "Read <privacy>Privacy</privacy> and <terms>Terms</terms> before continuing.",
      },
      es: {
        greeting: "Hola {last}, {first}",
        repeated: "{brand} ofrece soporte",
        escaped: "Usa '{otroLiteral}' para {target}",
        items:
          "{count, plural, one {# artículo en <link>{region}</link>} few {# artículos en <link>{region}</link>} many {# artículos en <link>{region}</link>} other {# artículos en <link>{region}</link>}}",
        privacy:
          "Lee <terms>Condiciones</terms> y <privacy>Privacidad</privacy>.",
      },
    });

    const ok = runTranslationCheck({ locales: ["en", "es"], rootDir: root });

    expect(ok).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("支持单语言模式且不误报，并拦截非法 ICU 语法", () => {
    vi.spyOn(console, "log").mockImplementation(() => {
      // 抑制正常输出日志
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // 断言错误输出内容
    });

    const validRoot = createMessageFixture({
      en: {
        accessibility: { language: "Languages: {language}" },
        items: "{count, plural, one {# item} other {# items}}",
      },
    });
    expect(runTranslationCheck({ locales: ["en"], rootDir: validRoot })).toBe(
      true,
    );
    expect(errorSpy).not.toHaveBeenCalled();

    const invalidRoot = createMessageFixture({
      en: {
        accessibility: { language: "Languages: {language" },
      },
    });
    expect(runTranslationCheck({ locales: ["en"], rootDir: invalidRoot })).toBe(
      false,
    );
    const stderr = errorSpy.mock.calls.flat().join("\n");
    expect(stderr).toContain(
      "invalid ICU message syntax in messages/base/en/messages.json",
    );
    expect(stderr).toContain("- accessibility.language:");
  });

  it("支持扩展多语言列表并检测第三语言的占位符缺失", () => {
    vi.spyOn(console, "log").mockImplementation(() => {
      // 抑制正常输出日志
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // 断言错误输出内容
    });

    const root = createMessageFixture({
      en: { accessibility: { language: "Languages: {language}" } },
      es: { accessibility: { language: "Idiomas: {language}" } },
      fr: { accessibility: { language: "Langues" } },
    });

    const ok = runTranslationCheck({
      locales: ["en", "es", "fr"],
      rootDir: root,
    });
    const stderr = errorSpy.mock.calls.flat().join("\n");

    expect(ok).toBe(false);
    expect(stderr).toContain("fr placeholders do not match en");
    expect(stderr).toContain(
      "- accessibility.language: missing variable {language}",
    );
  });
});
