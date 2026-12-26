import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import type { Locale } from "@/types/content.types";
import {
  createInquiryFormCopy,
  type InquiryFormCopy,
} from "@/components/forms/inquiry-form-copy";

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
  const messages = getSourceMessages(locale);

  if (!isJsonObject(messages.inquiry)) {
    throw new Error(`Missing inquiry messages for locale: ${locale}`);
  }

  if (!isJsonObject(messages.inquiry.form)) {
    throw new Error(`Missing inquiry.form messages for locale: ${locale}`);
  }

  return messages.inquiry.form;
}

export function getInquiryFormMessage(
  keyPath: string,
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): string {
  return getNestedString(getInquiryFormMessages(locale), keyPath);
}

export function createTestInquiryFormCopy(options?: {
  locale?: Locale;
  rescueEmail?: string | undefined;
}): InquiryFormCopy {
  const locale = options?.locale ?? LOCALES_CONFIG.defaultLocale;
  const rescueEmail =
    options && "rescueEmail" in options
      ? options.rescueEmail
      : "sales@example.invalid";

  return createInquiryFormCopy(
    (key) => getInquiryFormMessage(key, locale),
    rescueEmail,
    getInquiryFormMessage("privacyNotice", locale),
  );
}
