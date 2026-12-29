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
