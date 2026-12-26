import { splitName } from "@/lib/lead-pipeline/utils";
import "server-only";

import type { CreatedAirtableRecord } from "@/lib/airtable/types";
import {
  ChannelDeliveryError,
  classifyHttpFailureKind,
  isAbortOrTimeoutError,
  prepareOutboundBearerJsonRequest,
  type DeliveryFailureKind,
} from "@/lib/lead-pipeline/delivery-error";
import type { ValidatedInquiry } from "@/lib/lead-pipeline/lead-schema";
import { sanitizeAirtableTextField } from "@/lib/airtable/service-internal/field-sanitization";
import { logger, sanitizeEmail } from "@/lib/logger";
import {
  ATTRIBUTION_FIELD_NAMES,
  type AttributionFieldName,
  type ClickIdFieldName,
  isClickIdField,
  type MarketingAttributionFields,
} from "@/lib/marketing/attribution-fields";

type AirtableFieldValue = string | number | boolean;
type AirtableFields = Record<string, AirtableFieldValue>;

const INQUIRY_SOURCE = "Website Inquiry" as const;

// 点击 ID（gclid、wbraid、gbraid）只进业主邮件：Airtable 表缺列会让整条记录写入失败，派生站的现有表没有这些列。
const AIRTABLE_ATTRIBUTION_FIELD_NAMES = {
  utmSource: "UTM Source",
  utmMedium: "UTM Medium",
  utmCampaign: "UTM Campaign",
  utmTerm: "UTM Term",
  utmContent: "UTM Content",
  landingPage: "Landing Page",
  capturedAt: "Captured At",
} satisfies Record<Exclude<AttributionFieldName, ClickIdFieldName>, string>;

function buildBaseFields(email: string, now: string): AirtableFields {
  return {
    Email: email,
    "Submitted At": now,
    Status: "New",
    Source: INQUIRY_SOURCE,
  };
}

function addInquiryFields(
  fields: AirtableFields,
  data: ValidatedInquiry,
): void {
  const { firstName, lastName } = splitName(data.fullName);
  fields["First Name"] = sanitizeAirtableTextField(firstName);
  fields["Last Name"] = sanitizeAirtableTextField(lastName);
  fields["Message"] = sanitizeAirtableTextField(
    data.message ? `Requirements: ${data.message}` : "General inquiry",
  );
  if (data.message) {
    fields["Requirements"] = sanitizeAirtableTextField(data.message);
  }
}

function addAttributionFields(
  fields: AirtableFields,
  data: MarketingAttributionFields,
): void {
  for (const fieldName of ATTRIBUTION_FIELD_NAMES) {
    if (isClickIdField(fieldName)) continue;
    const value = data[fieldName];
    if (value) {
      fields[AIRTABLE_ATTRIBUTION_FIELD_NAMES[fieldName]] =
        sanitizeAirtableTextField(value);
    }
  }
}

function buildLeadFields(data: ValidatedInquiry, now: string): AirtableFields {
  const fields = buildBaseFields(data.email, now);
  fields["Reference ID"] = data.referenceId;
  addInquiryFields(fields, data);
  addAttributionFields(fields, data);
  return fields;
}

interface AirtableLikeError {
  errorType: string;
  statusCode: number;
  airtableErrorType?: string;
}

// Airtable error types are upper-case enums such as UNKNOWN_FIELD_NAME; the
// message can echo submitted data, so only the enum is ever read from the body.
async function readAirtableErrorType(
  response: Response,
): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { type?: unknown } };
    const type = body.error?.type;
    return typeof type === "string" && /^[A-Z_]{1,64}$/.test(type)
      ? type
      : undefined;
  } catch {
    return undefined;
  }
}

function isAirtableLikeError(error: unknown): error is AirtableLikeError {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as Record<string, unknown>;
  return (
    typeof candidate.errorType === "string" &&
    typeof candidate.statusCode === "number"
  );
}

function buildCreateLeadRecordLogContext(
  error: unknown,
  classified: {
    readonly failureKind: DeliveryFailureKind;
    readonly statusCode?: number | undefined;
  },
): Record<string, string | number> {
  if (isAirtableLikeError(error)) {
    return {
      errorType: error.errorType,
      statusCode: error.statusCode,
      ...(error.airtableErrorType && {
        airtableErrorType: error.airtableErrorType,
      }),
    };
  }

  // 仅输出安全的结构化字段，禁止记录原始 error.message、请求头或响应体。
  return {
    failureKind: classified.failureKind,
    ...(classified.statusCode !== undefined && {
      statusCode: classified.statusCode,
    }),
    ...(error instanceof SyntaxError && {
      errorType: "INVALID_AIRTABLE_JSON_RESPONSE",
    }),
  };
}

interface AirtableFailureContext {
  readonly signal: AbortSignal;
  readonly requestDispatched: boolean;
  readonly responseStatus: number | undefined;
}

function classifyAirtableError(
  error: unknown,
  context: AirtableFailureContext,
): {
  readonly failureKind: DeliveryFailureKind;
  readonly statusCode?: number | undefined;
} {
  if (!context.requestDispatched) {
    return { failureKind: "local_error" };
  }

  if (isAirtableLikeError(error)) {
    return {
      failureKind: classifyHttpFailureKind(error.statusCode),
      statusCode: error.statusCode,
    };
  }

  if (isAbortOrTimeoutError(error, context.signal)) {
    return { failureKind: "timeout" };
  }

  if (context.responseStatus !== undefined) {
    // 2xx 响应体解析失败（JSON 语法错误）或缺少记录 ID：上游已返回成功状态，但无法核验回执。
    if (error instanceof SyntaxError || error instanceof ChannelDeliveryError) {
      return {
        failureKind: "invalid_response",
        statusCode: context.responseStatus,
      };
    }

    return {
      failureKind: "network_error",
      statusCode: context.responseStatus,
    };
  }

  return { failureKind: "network_error" };
}

async function parseAirtableRecordId(response: Response): Promise<string> {
  if (!response.ok) {
    throw Object.assign(new Error("Airtable request failed"), {
      errorType: "AIRTABLE_HTTP_ERROR",
      statusCode: response.status,
      airtableErrorType: await readAirtableErrorType(response),
    });
  }

  const body: unknown = await response.json();
  // 严格校验 2xx 回执结构：顶层必须为非空对象，records 必须为数组，首条记录必须含非空字符串 id。
  const records =
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Array.isArray((body as { records?: unknown }).records)
      ? (body as { records: unknown[] }).records
      : null;
  const firstRecord = records?.[0];
  const rawId =
    firstRecord !== null &&
    typeof firstRecord === "object" &&
    !Array.isArray(firstRecord)
      ? (firstRecord as { id?: unknown }).id
      : undefined;
  const recordId = typeof rawId === "string" ? rawId.trim() : "";

  if (recordId.length === 0) {
    throw new ChannelDeliveryError({
      channel: "airtable",
      failureKind: "invalid_response",
      message: "Airtable success response is missing a record id",
      statusCode: response.status,
    });
  }

  return recordId;
}

export async function createLeadRecord(params: {
  apiKey: string;
  baseId: string;
  tableName: string;
  data: ValidatedInquiry;
  signal: AbortSignal;
}): Promise<CreatedAirtableRecord> {
  const { apiKey, baseId, tableName, data, signal } = params;
  let requestDispatched = false;
  let responseStatus: number | undefined;

  try {
    const fields = buildLeadFields(data, new Date().toISOString());
    const preparedRequest = prepareOutboundBearerJsonRequest({
      url: `https://api.airtable.com/v0/${encodeURIComponent(baseId)}/${encodeURIComponent(tableName)}`,
      apiKey,
      body: JSON.stringify({ records: [{ fields }] }),
    });

    requestDispatched = true;
    const response = await fetch(preparedRequest.url, {
      method: "POST",
      headers: preparedRequest.headers,
      body: preparedRequest.body,
      signal,
    });
    responseStatus = response.status;

    const recordId = await parseAirtableRecordId(response);

    logger.info("Lead record created successfully", {
      recordId,
      source: INQUIRY_SOURCE,
      email: sanitizeEmail(data.email),
      referenceId: data.referenceId,
    });

    return { id: recordId };
  } catch (error) {
    const classified = classifyAirtableError(error, {
      signal,
      requestDispatched,
      responseStatus,
    });
    logger.error(
      "Failed to create lead record",
      buildCreateLeadRecordLogContext(error, classified),
    );
    throw new ChannelDeliveryError({
      channel: "airtable",
      failureKind: classified.failureKind,
      message: "Failed to create lead record",
      statusCode: classified.statusCode,
      cause: error,
    });
  }
}
