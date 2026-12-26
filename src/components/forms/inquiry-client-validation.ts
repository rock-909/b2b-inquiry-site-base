import type { InquiryFieldErrorDetail } from "@/constants/inquiry-field-error-protocol";
import {
  MAX_LEAD_EMAIL_LENGTH,
  MAX_LEAD_MESSAGE_LENGTH,
  MAX_LEAD_NAME_LENGTH,
} from "@/constants/validation-limits";
import { hasSpreadsheetFormulaPrefix } from "@/lib/security/spreadsheet-formula";
import {
  sanitizeMultilineText,
  sanitizePlainText,
} from "@/lib/security/validation";

/**
 * 与服务端 `src/lib/lead-pipeline/lead-schema.ts` 中的 `BUYER_EMAIL_PATTERN` 保持一致。
 * 本模块仅用于浏览器端提交前轻量校验，必须保持 client-safe：禁止导入 zod、
 * `@/lib/env`、logger、server-only 或 React，避免服务端依赖进入客户端包。
 */
const BUYER_EMAIL_PATTERN =
  // eslint-disable-next-line security/detect-unsafe-regex -- 与 src/lib/lead-pipeline/lead-schema.ts 的 BUYER_EMAIL_PATTERN 完全一致：每个域名标签以 . 结尾、无歧义回溯，且调用前已按 MAX_LEAD_EMAIL_LENGTH 截断检查。
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.&#]*)[A-Za-z0-9_+\-&#]@([A-Za-z0-9][A-Za-z0-9-]*\.)+([A-Za-z]{2,}|[xX][nN]--[A-Za-z0-9-]*[A-Za-z0-9])$/;

function readFormString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

/**
 * 同步校验询盘表单字段，按服务端 `inquiryLeadSchema` 一致规则返回协议内的
 * `InquiryFieldErrorDetail[]`。校验在提交入口触发，拦截明显缺失或非法输入，
 * 避免无意义的 `/api/inquiry` 400 请求和 Turnstile 令牌重置。
 */
export function validateInquiryFormData(
  formData: FormData,
): InquiryFieldErrorDetail[] {
  const details: InquiryFieldErrorDetail[] = [];

  const sanitizedName = sanitizePlainText(readFormString(formData, "fullName"));
  if (sanitizedName.length === 0) {
    details.push("errors.fullName.required");
  } else if (sanitizedName.length > MAX_LEAD_NAME_LENGTH) {
    details.push("errors.fullName.tooLong");
  }

  const trimmedEmail = readFormString(formData, "email").trim();
  if (trimmedEmail.length === 0) {
    details.push("errors.email.required");
  } else if (trimmedEmail.length > MAX_LEAD_EMAIL_LENGTH) {
    details.push("errors.email.tooLong");
  } else if (
    !BUYER_EMAIL_PATTERN.test(trimmedEmail) ||
    hasSpreadsheetFormulaPrefix(trimmedEmail)
  ) {
    details.push("errors.email.invalid");
  }

  const trimmedMessage = readFormString(formData, "message").trim();
  if (trimmedMessage.length > 0) {
    const sanitizedMessage = sanitizeMultilineText(trimmedMessage);
    if (sanitizedMessage.length > MAX_LEAD_MESSAGE_LENGTH) {
      details.push("errors.message.tooLong");
    }
  }

  return details;
}
