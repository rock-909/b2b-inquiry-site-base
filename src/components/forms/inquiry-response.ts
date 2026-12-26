import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_ERROR,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNSUPPORTED_MEDIA_TYPE,
} from "@/constants";
import {
  API_ERROR_CODES,
  type ApiErrorCode,
} from "@/constants/api-error-codes";
import type { ApiErrorResponse } from "@/lib/api/api-response";
import { readLeadReferenceId } from "@/lib/forms/lead-response";

export type InquirySubmitState =
  | { readonly status: "idle" | "submitting" }
  | { readonly status: "success"; readonly referenceId: string }
  | {
      readonly status: "error";
      readonly errorKind: "field";
      readonly fieldDetails?: readonly string[];
    }
  | {
      readonly status: "error";
      readonly errorKind: "rateLimit";
      /** 已经过合法性校验与上限约束。 */
      readonly retryAfterSeconds: number;
    }
  | {
      readonly status: "error";
      readonly errorKind: "security" | "server" | "unknown";
    };

// TURNSTILE_UNAVAILABLE 是服务端配置或上游故障，买家重试无用，按 server 文案处理。
const SECURITY_ERROR_CODES = new Set<ApiErrorCode>([
  API_ERROR_CODES.TURNSTILE_REQUIRED,
  API_ERROR_CODES.TURNSTILE_REJECTED,
]);

// 与 /api/inquiry 路由协议一一对应的确认服务端拒绝错误码及状态码；
// 非协议状态码或未登记错误码不能确认未受理，必须落入 unknown。
const CONFIRMED_SERVER_ERROR_STATUS_BY_CODE = new Map<ApiErrorCode, number>([
  [API_ERROR_CODES.INVALID_JSON_BODY, HTTP_BAD_REQUEST],
  [API_ERROR_CODES.INVALID_REQUEST, HTTP_FORBIDDEN],
  [API_ERROR_CODES.PAYLOAD_TOO_LARGE, HTTP_PAYLOAD_TOO_LARGE],
  [API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, HTTP_UNSUPPORTED_MEDIA_TYPE],
  [API_ERROR_CODES.INQUIRY_PROCESSING_ERROR, HTTP_INTERNAL_ERROR],
  [API_ERROR_CODES.TURNSTILE_UNAVAILABLE, HTTP_SERVICE_UNAVAILABLE],
]);

const DEFAULT_RETRY_AFTER_SECONDS = 60;
const MAX_RETRY_AFTER_SECONDS = 120;

/**
 * 只认十进制整数的 delta-seconds。当前 API 恒发数字 header，不实现 HTTP-date
 * 解析；异常大值不 clamp 而是回退默认值——不让恶意或异常 header 决定新的
 * 业务等待时长。
 */
function readRetryAfterSeconds(response: Response): number {
  const raw = response.headers.get("Retry-After")?.trim() ?? "";

  if (!/^\d+$/u.test(raw)) {
    return DEFAULT_RETRY_AFTER_SECONDS;
  }

  const parsed = Number.parseInt(raw, 10);

  if (!Number.isSafeInteger(parsed) || parsed > MAX_RETRY_AFTER_SECONDS) {
    return DEFAULT_RETRY_AFTER_SECONDS;
  }

  return parsed;
}

function isApiErrorPayload(payload: unknown): payload is ApiErrorResponse {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "success" in payload &&
    payload.success === false &&
    typeof (payload as ApiErrorResponse).errorCode === "string"
  );
}

const HTTP_BAD_GATEWAY = 502;
const HTTP_GATEWAY_TIMEOUT = 504;

const UNCERTAIN_GATEWAY_STATUSES = new Set([
  HTTP_BAD_GATEWAY,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_GATEWAY_TIMEOUT,
]);

function isUncertainOutcomeStatus(response: Response): boolean {
  return response.ok || UNCERTAIN_GATEWAY_STATUSES.has(response.status);
}

function decodeApiErrorPayload(
  response: Response,
  payload: ApiErrorResponse,
): InquirySubmitState {
  if (
    response.status === HTTP_BAD_REQUEST &&
    payload.errorCode === API_ERROR_CODES.INQUIRY_VALIDATION_FAILED
  ) {
    if (
      payload.details !== undefined &&
      (!Array.isArray(payload.details) ||
        !payload.details.every((detail) => typeof detail === "string"))
    ) {
      return { status: "error", errorKind: "server" };
    }
    return {
      status: "error",
      errorKind: "field",
      ...(payload.details ? { fieldDetails: payload.details } : {}),
    };
  }

  if (
    response.status === HTTP_TOO_MANY_REQUESTS &&
    payload.errorCode === API_ERROR_CODES.RATE_LIMIT_EXCEEDED
  ) {
    return {
      status: "error",
      errorKind: "rateLimit",
      retryAfterSeconds: readRetryAfterSeconds(response),
    };
  }

  if (
    response.status === HTTP_BAD_REQUEST &&
    SECURITY_ERROR_CODES.has(payload.errorCode)
  ) {
    return { status: "error", errorKind: "security" };
  }

  if (
    CONFIRMED_SERVER_ERROR_STATUS_BY_CODE.get(payload.errorCode) ===
    response.status
  ) {
    return { status: "error", errorKind: "server" };
  }

  return { status: "error", errorKind: "unknown" };
}

export async function decodeInquirySubmitState(
  response: Response,
): Promise<InquirySubmitState> {
  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    return { status: "error", errorKind: "unknown" };
  }

  const referenceId = readLeadReferenceId(response.ok, payload);
  if (referenceId !== null) {
    return { status: "success", referenceId };
  }

  if (!isApiErrorPayload(payload)) {
    return {
      status: "error",
      errorKind: isUncertainOutcomeStatus(response) ? "unknown" : "server",
    };
  }

  return decodeApiErrorPayload(response, payload);
}
