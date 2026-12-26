import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import {
  createInquiryFormCopy,
  type InquiryFormCopy,
} from "@/components/forms/inquiry-form-copy";
import type { Locale } from "@/types/content.types";

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getNestedString(messages: JsonObject, keyPath: string): string {
  const value = keyPath.split(".").reduce<unknown>((current, key) => {
    if (!isJsonObject(current)) return undefined;
    return current[key];
  }, messages);

  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing inquiry test message: ${keyPath}`);
  }

  return value;
}

function getInquiryFormMessages(
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): JsonObject {
  const sourceMessages = getSourceMessages(locale);
  if (!isJsonObject(sourceMessages.inquiry)) {
    throw new Error("Missing inquiry messages");
  }

  if (!isJsonObject(sourceMessages.inquiry.form)) {
    throw new Error("Missing inquiry.form messages");
  }

  return sourceMessages.inquiry.form;
}

export function getInquiryFormMessage(
  keyPath: string,
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): string {
  return getNestedString(getInquiryFormMessages(locale), keyPath);
}

export function createTestInquiryFormCopy(
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): InquiryFormCopy {
  const translate = (keyPath: string) => getInquiryFormMessage(keyPath, locale);
  return createInquiryFormCopy(
    translate,
    "sales@example.invalid",
    translate("privacyNotice"),
  );
}
