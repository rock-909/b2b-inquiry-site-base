import { readFileSync } from "node:fs";
import { join } from "node:path";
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
 * 避免派生站切换默认语种后继续依赖英文词典。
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

  const submitLabel = parsed.inquiry?.form?.submit;
  const successText = parsed.inquiry?.form?.success;
  if (
    typeof submitLabel !== "string" ||
    submitLabel.trim().length === 0 ||
    typeof successText !== "string" ||
    successText.trim().length === 0
  ) {
    throw new Error(
      `canary selectors: message truth missing for locale "${locale}"`,
    );
  }

  return {
    submitLabel,
    successPrefix: successText.slice(0, SUCCESS_PREFIX_LENGTH),
  };
}
