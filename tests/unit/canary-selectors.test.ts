import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { buildCanarySelectors } from "../e2e/smoke/canary-selectors";

const tempDirs: string[] = [];

function createTempMessagesBaseDir(fixtures: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "canary-selectors-test-"));
  tempDirs.push(dir);
  for (const [locale, payload] of Object.entries(fixtures)) {
    const localeDir = join(dir, locale);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 仅在系统临时目录下创建隔离测试夹具
    mkdirSync(localeDir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 仅在系统临时目录下写入隔离测试夹具
    writeFileSync(
      join(localeDir, "messages.json"),
      JSON.stringify(payload),
      "utf8",
    );
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("buildCanarySelectors", () => {
  it("reads rendered submitLabel and successPrefix from the active LOCALES_CONFIG.defaultLocale", () => {
    const defaultLocale = LOCALES_CONFIG.defaultLocale;
    const canonicalPath = join(
      process.cwd(),
      "messages/base",
      defaultLocale,
      "messages.json",
    );
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 读取当前默认语种对应的真实词典以做独立对照
    const canonical = JSON.parse(readFileSync(canonicalPath, "utf8")) as {
      inquiry: { form: { submit: string; success: string } };
    };
    const expectedTranslate = createTranslator({
      locale: defaultLocale,
      messages: canonical,
      namespace: "inquiry.form",
      onError(error) {
        throw error;
      },
    });

    expect(buildCanarySelectors()).toEqual({
      submitLabel: expectedTranslate("submit", {}),
      successPrefix: expectedTranslate("success", {}).slice(0, 40),
    });
  });

  it("supports a non-en default locale even when en messages do not exist", () => {
    const successText =
      "Vielen Dank fuer Ihre Anfrage! Unser Team meldet sich innerhalb eines Werktags.";
    const messagesBaseDir = createTempMessagesBaseDir({
      de: {
        inquiry: {
          form: {
            submit: "Anfrage senden",
            success: successText,
          },
        },
      },
    });

    expect(buildCanarySelectors({ locale: "de", messagesBaseDir })).toEqual({
      submitLabel: "Anfrage senden",
      successPrefix: successText.slice(0, 40),
    });
  });

  it("reads an isolated es fixture without requiring repository messages/base/es/messages.json", () => {
    const esSuccess =
      "Gracias por su consulta. Nuestro equipo respondera en un dia habil.";
    const messagesBaseDir = createTempMessagesBaseDir({
      es: {
        inquiry: {
          form: {
            submit: "Enviar consulta",
            success: esSuccess,
          },
        },
      },
    });

    expect(buildCanarySelectors({ locale: "es", messagesBaseDir })).toEqual({
      submitLabel: "Enviar consulta",
      successPrefix: esSuccess.slice(0, 40),
    });
  });

  it("formats ICU escaped braces and slices successPrefix from rendered display text", () => {
    // 源串中的单引号转义符在前 40 字符内，用于证明先完成 ICU 翻译再截断 40 字符前缀。
    const messagesBaseDir = createTempMessagesBaseDir({
      "fr-CA": {
        inquiry: {
          form: {
            submit: "Envoyer '{RFQ}'",
            success:
              "Merci pour votre demande '{REF}' — nous repondrons sous un jour ouvrable.",
          },
        },
      },
    });

    expect(buildCanarySelectors({ locale: "fr-CA", messagesBaseDir })).toEqual({
      submitLabel: "Envoyer {RFQ}",
      successPrefix: "Merci pour votre demande {REF} — nous re",
    });
  });

  it("throws when the locale dictionary is missing, required form messages are absent, or ICU syntax is invalid", () => {
    const missingLocaleDir = createTempMessagesBaseDir({});
    const missingSubmitDir = createTempMessagesBaseDir({
      en: {
        inquiry: { form: { submit: "   ", success: "Received" } },
      },
    });
    const missingSuccessDir = createTempMessagesBaseDir({
      en: {
        inquiry: { form: { submit: "Send", success: "" } },
      },
    });
    const invalidIcuDir = createTempMessagesBaseDir({
      "fr-CA": {
        inquiry: { form: { submit: "Envoyer {RFQ", success: "Recu" } },
      },
    });
    const missingPlaceholderDir = createTempMessagesBaseDir({
      "fr-CA": {
        inquiry: { form: { submit: "Envoyer {RFQ}", success: "Recu" } },
      },
    });

    expect(() =>
      buildCanarySelectors({
        locale: "invalid-locale",
        messagesBaseDir: missingLocaleDir,
      }),
    ).toThrow(/ENOENT/u);
    expect(() =>
      buildCanarySelectors({
        locale: "en",
        messagesBaseDir: missingSubmitDir,
      }),
    ).toThrow(/message truth missing/u);
    expect(() =>
      buildCanarySelectors({
        locale: "en",
        messagesBaseDir: missingSuccessDir,
      }),
    ).toThrow(/message truth missing/u);
    expect(() =>
      buildCanarySelectors({
        locale: "fr-CA",
        messagesBaseDir: invalidIcuDir,
      }),
    ).toThrow(/INVALID_MESSAGE/u);
    expect(() =>
      buildCanarySelectors({
        locale: "fr-CA",
        messagesBaseDir: missingPlaceholderDir,
      }),
    ).toThrow(/FORMATTING_ERROR/u);
    expect(() =>
      buildCanarySelectors({
        locale: "../en",
        messagesBaseDir: missingLocaleDir,
      }),
    ).toThrow(/invalid locale/u);
  });
});
