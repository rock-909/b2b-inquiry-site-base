/**
 * 测试用翻译的唯一来源：生产运行时那份合成消息。
 *
 * 这里存在的理由是别处不许再手写一份。仓库里同时躺过两份手抄消息表——
 * `src/test/constants/mock-messages.ts`（172 个叶子键里 153 个真实消息包
 * 中根本不存在）和 `setup.constants-and-i18n.ts` 里的七条导航文案（其中
 * `navigation.services`、`navigation.contact` 同样不存在）。用它们写的断言
 * 证明的是虚构文案，改动真实文案不会让任何测试变红。
 */

import { createRequire } from "node:module";
import type { createTranslator as NextIntlCreateTranslator } from "next-intl";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import type { Locale } from "@/types/content.types";

export type CreateTranslatorFn = typeof NextIntlCreateTranslator;
export type TranslationValues = Record<string, string | number>;

const CREATE_TRANSLATOR_SYMBOL = Symbol.for(
  "b2b-inquiry-site-base.test.next-intl.createTranslator",
);

type GlobalWithCreateTranslator = typeof globalThis & {
  [CREATE_TRANSLATOR_SYMBOL]?: CreateTranslatorFn;
};

/**
 * 由测试 setup 通过 `vi.importActual("next-intl")` 注入真实的 `createTranslator`，
 * 避免在 `i18n-messages.ts` 顶层静态导入 `next-intl` 触发 Vitest 循环初始化错误，
 * 同时保证在 `vi.resetModules()` 或局部 `vi.mock("next-intl")` 后仍可获取真实实现。
 */
export function registerCreateTranslator(fn: CreateTranslatorFn): void {
  (globalThis as GlobalWithCreateTranslator)[CREATE_TRANSLATOR_SYMBOL] = fn;
}

export function getRegisteredCreateTranslator(): CreateTranslatorFn {
  const globalStore = globalThis as GlobalWithCreateTranslator;
  const registered = globalStore[CREATE_TRANSLATOR_SYMBOL];
  if (registered) {
    return registered;
  }
  const requireFromHere = createRequire(import.meta.url);
  const { createTranslator } = requireFromHere("next-intl") as {
    createTranslator: CreateTranslatorFn;
  };
  globalStore[CREATE_TRANSLATOR_SYMBOL] = createTranslator;
  return createTranslator;
}

function setNestedMessageValue(
  target: Record<string, unknown>,
  segments: readonly string[],
  value: string,
  flatKey: string,
): void {
  let cursor: Record<string, unknown> = target;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments.at(index)!;
    const next = Object.getOwnPropertyDescriptor(cursor, segment)?.value;
    if (typeof next !== "object" || next === null) {
      throw new Error(
        `createStrictTranslator: 无法写入覆写 key "${flatKey}"（路径 "${segment}" 不是对象）`,
      );
    }
    cursor = next as Record<string, unknown>;
  }
  const leaf = segments.at(-1)!;
  Object.defineProperty(cursor, leaf, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function applyFlatOverrides(
  source: Record<string, unknown>,
  overrides: Record<string, string>,
): Record<string, unknown> {
  const cloned = structuredClone(source);
  for (const [flatKey, value] of Object.entries(overrides)) {
    setNestedMessageValue(cloned, flatKey.split("."), value, flatKey);
  }
  return cloned;
}

/**
 * 使用真实 `next-intl` 的 `createTranslator` 构建严格翻译器：
 * - `onError` 直接抛错，缺键/错键（MISSING_MESSAGE）与缺参/错参（FORMATTING_ERROR）立即失败；
 * - 调用时始终传入 `values ?? {}`，避免 `next-intl` 在省略第 2 参数时静默返回未插值的 `{param}`；
 * - 完整保留 ICU 复数/选择语法、空字符串语义及 `t.rich` 支持。
 */
export function createStrictTranslator(
  createTranslator: CreateTranslatorFn,
  locale: Locale = LOCALES_CONFIG.defaultLocale,
  namespace?: string,
  overrides?: Record<string, string>,
) {
  const baseMessages = getSourceMessages(locale) as Record<string, unknown>;
  const messages =
    overrides && Object.keys(overrides).length > 0
      ? applyFlatOverrides(baseMessages, overrides)
      : baseMessages;
  const translator = createTranslator({
    locale,
    messages,
    ...(namespace ? { namespace } : {}),
    onError(error) {
      throw error;
    },
  } as Parameters<CreateTranslatorFn>[0]);

  const translate = (key: string, values?: TranslationValues): string =>
    (
      translator as unknown as (
        messageKey: string,
        messageValues?: TranslationValues,
      ) => string
    )(key, values ?? {});

  return Object.assign(translate, {
    rich: translator.rich.bind(translator),
  });
}

function flatten(
  source: Record<string, unknown>,
  prefix = "",
): Map<string, string> {
  const flattened = new Map<string, string>();

  for (const [key, value] of Object.entries(source)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;

    if (typeof value === "string") {
      flattened.set(fullKey, value);
    } else if (typeof value === "object" && value !== null) {
      for (const [nestedKey, nestedValue] of flatten(
        value as Record<string, unknown>,
        fullKey,
      )) {
        flattened.set(nestedKey, nestedValue);
      }
    }
  }

  return flattened;
}

/** 真实消息包合成后的全部叶子，扁平成点号 key。 */
export function getFlatMessages(
  locale: Locale = LOCALES_CONFIG.defaultLocale,
): Map<string, string> {
  return flatten(getSourceMessages(locale) as Record<string, unknown>);
}

/**
 * next-intl 的取值语义：key 存在就返回它的值，哪怕值是空字符串；用真假判断
 * 会把留空的社交链接翻成 key 名。key 不存在时真实 next-intl 报
 * MISSING_MESSAGE，这里直接抛错，免得断言 key 名的测试静默通过。
 * 传了 values 就替换简单的 `{name}` 占位符（不支持 ICU 复数/select）。
 */
export function lookupMessage(
  messages: Map<string, string>,
  key: string,
  values?: Record<string, string | number>,
): string {
  const message = messages.get(key);
  if (message === undefined) throw new Error(`MISSING_MESSAGE: ${key}`);
  if (!values) return message;

  return message.replace(/\{(\w+)\}/gu, (placeholder, name: string) =>
    name in values ? String(values[name]) : placeholder,
  );
}
