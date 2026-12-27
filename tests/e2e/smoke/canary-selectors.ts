import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";

export interface CanarySelectors {
  submitLabel: string;
  successPrefix: string;
}

export interface BuildCanarySelectorsOptions {
  readonly locale?: string;
  readonly messagesBaseDir?: string;
}

const DEFAULT_MESSAGES_BASE_DIR = join(__dirname, "../../../messages/base");
const LOCALE_SEGMENT_PATTERN = /^[a-z0-9-]+$/iu;
const SUCCESS_PREFIX_LENGTH = 40;

interface CanaryMessageSubset {
  inquiry?: {
    form?: {
      submit?: unknown;
      success?: unknown;
    };
  };
}

/**
 * 按当前站点默认语种（或显式传入语种）动态读取表单按钮与成功提示文案，
 * 并通过与页面一致的 next-intl ICU 翻译还原展示文本后再截取前缀，
 * 避免派生站切换默认语种或使用 ICU 转义花括号后匹配失败。
 */
export function buildCanarySelectors(
  options: BuildCanarySelectorsOptions = {},
): CanarySelectors {
  const locale = options.locale ?? LOCALES_CONFIG.defaultLocale;
  if (!LOCALE_SEGMENT_PATTERN.test(locale)) {
    throw new Error(`canary selectors: invalid locale "${locale}"`);
  }

  const messagesBaseDir = options.messagesBaseDir ?? DEFAULT_MESSAGES_BASE_DIR;
  const messagesPath = join(messagesBaseDir, locale, "messages.json");
  const parsed = JSON.parse(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- locale 已按安全路径段正则校验，仅读取对应语种的本地 messages.json
    readFileSync(messagesPath, "utf8"),
  ) as CanaryMessageSubset;

  const rawSubmit = parsed.inquiry?.form?.submit;
  const rawSuccess = parsed.inquiry?.form?.success;
  if (typeof rawSubmit !== "string" || typeof rawSuccess !== "string") {
    throw new Error(
      `canary selectors: message truth missing for locale "${locale}"`,
    );
  }

  // 与页面一致经 next-intl 解析 ICU 转义字符，传入空对象确保非法语法或缺失变量立即报错。
  const translate = createTranslator({
    locale,
    messages: {
      inquiry: {
        form: {
          submit: rawSubmit,
          success: rawSuccess,
        },
      },
    },
    namespace: "inquiry.form",
    onError(error) {
      throw error;
    },
  });

  const submitLabel = translate("submit", {});
  const successText = translate("success", {});
  if (submitLabel.trim().length === 0 || successText.trim().length === 0) {
    throw new Error(
      `canary selectors: message truth missing for locale "${locale}"`,
    );
  }

  return {
    submitLabel,
    successPrefix: successText.slice(0, SUCCESS_PREFIX_LENGTH),
  };
}
