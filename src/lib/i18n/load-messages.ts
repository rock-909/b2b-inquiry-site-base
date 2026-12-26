/**
 * Translation Message Loader
 *
 * Runtime canonical source is the locale file under `messages/base/**`.
 */

import type { Locale } from "@/i18n/routing-config";
import { coerceLocale } from "@/i18n/locale-utils";
import enMessages from "@messages/base/en/messages.json";
import esMessages from "@messages/base/es/messages.json";

type Messages = Record<string, unknown>;

// 显式静态注册表允许保留未启用语言的原始消息，同时仍要求所有已启用 Locale 均有注册。
export type LocaleMessageRegistry<ActiveLocale extends string = Locale> =
  Record<ActiveLocale, Messages> & Record<string, Messages>;

const REGISTERED_MESSAGES = {
  en: enMessages,
  es: esMessages,
} satisfies LocaleMessageRegistry;

const SOURCE_MESSAGES: Record<Locale, Messages> = REGISTERED_MESSAGES;

export function getSourceMessages(locale: Locale): Messages {
  const resolvedLocale = coerceLocale(locale);
  if (!Object.hasOwn(SOURCE_MESSAGES, resolvedLocale)) {
    throw new Error(`Messages not registered for locale: ${resolvedLocale}`);
  }
  return SOURCE_MESSAGES[resolvedLocale];
}

// 消息文件原样使用：站点名等配置值由调用处直接读取 SINGLE_SITE_CONFIG，不在这里替换。
export function loadCompleteMessages(locale: string): Messages {
  return getSourceMessages(coerceLocale(locale));
}
