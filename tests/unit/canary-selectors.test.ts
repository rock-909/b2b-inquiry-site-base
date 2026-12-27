import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  it("reads submitLabel and successPrefix from the active LOCALES_CONFIG.defaultLocale", () => {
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

    expect(buildCanarySelectors()).toEqual({
      submitLabel: canonical.inquiry.form.submit,
      successPrefix: canonical.inquiry.form.success.slice(0, 40),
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

  it("reads repository es messages accurately when default locale is switched to es", () => {
    const esPath = join(process.cwd(), "messages/base/es/messages.json");
    const esMessages = JSON.parse(readFileSync(esPath, "utf8")) as {
      inquiry: { form: { submit: string; success: string } };
    };

    expect(buildCanarySelectors({ locale: "es" })).toEqual({
      submitLabel: esMessages.inquiry.form.submit,
      successPrefix: esMessages.inquiry.form.success.slice(0, 40),
    });
  });

  it("throws when the locale dictionary is missing or required form messages are absent", () => {
    const emptyBaseDir = createTempMessagesBaseDir({
      missingSubmit: {
        inquiry: { form: { submit: "   ", success: "Received" } },
      },
      missingSuccess: {
        inquiry: { form: { submit: "Send", success: "" } },
      },
    });

    expect(() =>
      buildCanarySelectors({
        locale: "invalid-locale",
        messagesBaseDir: emptyBaseDir,
      }),
    ).toThrow(/ENOENT/u);
    expect(() =>
      buildCanarySelectors({
        locale: "missingSubmit",
        messagesBaseDir: emptyBaseDir,
      }),
    ).toThrow(/message truth missing/u);
    expect(() =>
      buildCanarySelectors({
        locale: "missingSuccess",
        messagesBaseDir: emptyBaseDir,
      }),
    ).toThrow(/message truth missing/u);
    expect(() =>
      buildCanarySelectors({
        locale: "../en",
        messagesBaseDir: emptyBaseDir,
      }),
    ).toThrow(/invalid locale/u);
  });
});
