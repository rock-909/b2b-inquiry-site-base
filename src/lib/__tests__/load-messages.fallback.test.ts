import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths";
import { loadCompleteMessages } from "@/lib/i18n/load-messages";

function readCanonicalMessages(locale: string): Record<string, unknown> {
  return JSON.parse(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- locale 来自 LOCALES_CONFIG，路径限定在 messages/base 下
    readFileSync(
      join(process.cwd(), "messages/base", locale, "messages.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

describe("load-messages canonical runtime source", () => {
  it("sanitizes invalid locale to default locale when loading messages", () => {
    const { defaultLocale } = LOCALES_CONFIG;
    const expectedDefaultMessages = readCanonicalMessages(defaultLocale);
    const invalidLocaleMessages = loadCompleteMessages("invalid-locale");
    const defaultLocaleMessages = loadCompleteMessages(defaultLocale);

    expect(invalidLocaleMessages).toEqual(expectedDefaultMessages);
    expect(invalidLocaleMessages).toEqual(defaultLocaleMessages);
  });
});
