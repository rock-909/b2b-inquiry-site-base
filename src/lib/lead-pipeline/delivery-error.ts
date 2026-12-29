/**
 * 询盘投递通道的结构化失败分类。
 *
 * 区分「可证明未受理」（未配置、HTTP 4xx、发出请求前的本地错误）与
 * 「投递结果不确定」（超时、网络中断、上游 5xx、2xx 响应缺少回执 ID），
 * 避免上游已受理但响应丢失时被误报成明确失败。
 */

import { HTTP_BAD_REQUEST, HTTP_INTERNAL_ERROR } from "@/constants";

type DeliveryChannel = "resend" | "airtable";

export type DeliveryFailureKind =
  | "unconfigured"
  | "http_4xx"
  | "provider_5xx"
  | "timeout"
  | "network_error"
  | "invalid_response"
  | "local_error";

type HttpFailureKind = "http_4xx" | "provider_5xx" | "invalid_response";

interface ChannelDeliveryErrorParams {
  readonly channel: DeliveryChannel;
  readonly failureKind: DeliveryFailureKind;
  readonly message: string;
  readonly statusCode?: number | undefined;
  readonly cause?: unknown;
}

export class ChannelDeliveryError extends Error {
  public readonly channel: DeliveryChannel;
  public readonly failureKind: DeliveryFailureKind;
  public readonly statusCode: number | undefined;

  constructor(params: ChannelDeliveryErrorParams) {
    super(
      params.message,
      params.cause !== undefined ? { cause: params.cause } : {},
    );
    this.name = "ChannelDeliveryError";
    this.channel = params.channel;
    this.failureKind = params.failureKind;
    this.statusCode = params.statusCode;
  }
}

export function isChannelDeliveryError(
  error: unknown,
): error is ChannelDeliveryError {
  return error instanceof ChannelDeliveryError;
}

export function isAbortOrTimeoutError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted) return true;
  if (error === null || typeof error !== "object") return false;

  const { name } = error as { name?: unknown };
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * 按 HTTP 状态码划分失败语义：
 * - 4xx：上游明确拒绝请求，未受理；
 * - 5xx：非幂等 POST 收到 500–599（含 502/503/504 网关异常或提交后失败），无法证明未受理；
 * - 其他非 2xx 状态（如未跟随的重定向）：按异常响应归为结果不确定。
 */
export function classifyHttpFailureKind(status: number): HttpFailureKind {
  if (status >= HTTP_BAD_REQUEST && status < HTTP_INTERNAL_ERROR) {
    return "http_4xx";
  }
  if (status >= HTTP_INTERNAL_ERROR) return "provider_5xx";
  return "invalid_response";
}

/**
 * 只有未配置、HTTP 4xx 与发出请求前的本地错误可证明未受理；
 * 超时、网络中断、上游 5xx 与缺少回执的 2xx 均可能已被上游受理。
 */
export function isUncertainDeliveryFailureKind(
  kind: DeliveryFailureKind,
): boolean {
  return (
    kind === "timeout" ||
    kind === "network_error" ||
    kind === "provider_5xx" ||
    kind === "invalid_response"
  );
}

// 显式拒绝 ASCII 控制字符（含 CR/LF/NUL/TAB/DEL），避免非法配置在 fetch 内部才失败。
// eslint-disable-next-line no-control-regex -- HTTP 请求头值不允许包含 ASCII 控制字符
const INVALID_HEADER_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * 在调用 fetch 之前先在本地校验 URL、Bearer JSON 请求头与请求体构造，
 * 确保非法配置（如控制字符或非 ByteString）归类为 local_error 且不触发出站请求。
 */
export function prepareOutboundBearerJsonRequest(params: {
  readonly url: string;
  readonly apiKey: string;
  readonly body: string;
}): {
  readonly url: string;
  readonly headers: {
    readonly Authorization: string;
    readonly "Content-Type": string;
  };
  readonly body: string;
} {
  if (INVALID_HEADER_CONTROL_CHAR_RE.test(params.apiKey)) {
    throw new TypeError("Invalid Authorization header value");
  }

  if (!URL.canParse(params.url)) {
    throw new TypeError("Invalid outbound request URL");
  }

  const normalizedUrl = new URL(params.url).toString();
  const headers = {
    Authorization: `Bearer ${params.apiKey}`,
    "Content-Type": "application/json",
  };

  // 用 Web 标准 Headers 与 Request 做本地构造校验（不发起任何网络请求）。
  const validatedHeaders = new Headers(headers);
  const validatedRequest = new Request(normalizedUrl, {
    method: "POST",
    headers: validatedHeaders,
    body: params.body,
  });

  return {
    url: validatedRequest.url,
    headers,
    body: params.body,
  };
}
