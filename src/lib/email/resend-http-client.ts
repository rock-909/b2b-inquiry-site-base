import {
  classifyHttpFailureKind,
  isAbortOrTimeoutError,
  prepareOutboundBearerJsonRequest,
  type DeliveryFailureKind,
} from "@/lib/lead-pipeline/delivery-error";

export interface ResendEmailTag {
  name: string;
  value: string;
}

export interface ResendEmailPayload {
  from: string;
  to: string[];
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  tags: ResendEmailTag[];
}

interface ResendEmailSendError {
  message: string;
  kind?: Extract<
    DeliveryFailureKind,
    "http_4xx" | "provider_5xx" | "timeout" | "invalid_response" | "local_error"
  >;
  statusCode?: number;
}

export interface ResendEmailSendResult {
  data: { id: string } | null;
  error: ResendEmailSendError | null;
}

export interface ResendHttpEmailClientOptions {
  readonly timeoutMs?: number;
}

type JsonObject = Record<string, unknown>;

const RESEND_EMAILS_ENDPOINT = "https://api.resend.com/emails";
/** 导出是为了让客户端提交预算的测试能跟它对账，而不是手抄一个数。 */
export const DEFAULT_RESEND_TIMEOUT_MS = 5000;
const RESEND_TIMEOUT_ERROR_MESSAGE = "Resend API request timed out";

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getSuccessData(payload: unknown): { id: string } | null {
  if (!isJsonObject(payload) || typeof payload.id !== "string") return null;

  const id = payload.id.trim();
  return id.length > 0 ? { id } : null;
}

function cancelResponseBody(response: Response): void {
  if (!response.body) return;
  response.body.cancel().catch(() => undefined);
}

async function parseJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function buildResendRequest(
  apiKey: string,
  payload: ResendEmailPayload,
): ReturnType<typeof prepareOutboundBearerJsonRequest> | null {
  try {
    return prepareOutboundBearerJsonRequest({
      url: RESEND_EMAILS_ENDPOINT,
      apiKey,
      body: JSON.stringify({
        from: payload.from,
        to: payload.to,
        reply_to: payload.replyTo,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
        tags: payload.tags,
      }),
    });
  } catch {
    return null;
  }
}

export class ResendHttpEmailClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly options: ResendHttpEmailClientOptions;

  constructor(
    apiKey: string,
    fetchFn: typeof fetch = fetch,
    options: ResendHttpEmailClientOptions = {},
  ) {
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
    this.options = options;
  }

  async send(payload: ResendEmailPayload): Promise<ResendEmailSendResult> {
    const preparedRequest = buildResendRequest(this.apiKey, payload);
    if (!preparedRequest) {
      return {
        data: null,
        error: {
          message: "Resend request could not be constructed",
          kind: "local_error",
        },
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS,
    );

    let response: Response;
    try {
      response = await this.fetchFn(preparedRequest.url, {
        method: "POST",
        headers: preparedRequest.headers,
        body: preparedRequest.body,
        signal: controller.signal,
      });

      if (!response.ok) {
        cancelResponseBody(response);
        return {
          data: null,
          error: {
            message: `Resend API request failed with status ${response.status}`,
            kind: classifyHttpFailureKind(response.status),
            statusCode: response.status,
          },
        };
      }

      const responsePayload = await parseJsonResponse(response);
      const data = getSuccessData(responsePayload);
      if (!data) {
        return {
          data: null,
          error: {
            message: "Resend success response is missing a message id",
            kind: "invalid_response",
            statusCode: response.status,
          },
        };
      }

      return { data, error: null };
    } catch (error) {
      if (isAbortOrTimeoutError(error, controller.signal)) {
        return {
          data: null,
          error: {
            message: RESEND_TIMEOUT_ERROR_MESSAGE,
            kind: "timeout",
          },
        };
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
