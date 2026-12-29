import "server-only";

import { createAirtableLead } from "@/lib/airtable/service";
import {
  isChannelDeliveryError,
  isUncertainDeliveryFailureKind,
  type DeliveryFailureKind,
} from "@/lib/lead-pipeline/delivery-error";
import {
  INQUIRY_LEAD_TYPE,
  type InquiryLeadInput,
  type ValidatedInquiry,
} from "@/lib/lead-pipeline/lead-schema";
import { generateLeadReferenceId } from "@/lib/lead-pipeline/utils";
import { logger, sanitizeEmail } from "@/lib/logger";
import { sendInquiryEmail } from "@/lib/resend-core";

export type LeadResult =
  | {
      success: true;
      emailSent: boolean;
      recordCreated: boolean;
      referenceId: string;
    }
  | {
      success: false;
      emailSent: boolean;
      recordCreated: boolean;
      referenceId?: string | undefined;
      error: "PROCESSING_FAILED" | "DELIVERY_UNCERTAIN";
    };

type ChannelAttemptOutcome =
  | { readonly status: "accepted" }
  | { readonly status: "rejected" }
  | { readonly status: "uncertain" };

const LEAD_DELIVERY_POLICY = "email-primary-airtable-backup" as const;

function normalizeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function classifyChannelError(error: unknown): {
  readonly status: "rejected" | "uncertain";
  readonly failureKind: DeliveryFailureKind;
  readonly statusCode?: number | undefined;
} {
  // 只有通道显式抛出的结构化错误才能标记为不确定；未分类异常默认按本地失败处理。
  if (isChannelDeliveryError(error)) {
    return {
      status: isUncertainDeliveryFailureKind(error.failureKind)
        ? "uncertain"
        : "rejected",
      failureKind: error.failureKind,
      statusCode: error.statusCode,
    };
  }

  return {
    status: "rejected",
    failureKind: "local_error",
  };
}

function createFailureResult(
  referenceId: string,
  error: "PROCESSING_FAILED" | "DELIVERY_UNCERTAIN",
): LeadResult {
  return {
    success: false,
    emailSent: false,
    recordCreated: false,
    referenceId,
    error,
  };
}

async function sendOwnerEmail(
  lead: ValidatedInquiry,
): Promise<ChannelAttemptOutcome> {
  try {
    await sendInquiryEmail(lead);
    return { status: "accepted" };
  } catch (error) {
    const classified = classifyChannelError(error);
    logger.error("Owner inquiry email failed", {
      error: normalizeErrorMessage(error),
      failureKind: classified.failureKind,
      ...(classified.statusCode !== undefined && {
        statusCode: classified.statusCode,
      }),
      email: sanitizeEmail(lead.email),
      referenceId: lead.referenceId,
    });
    return { status: classified.status };
  }
}

async function createInquiryLeadRecord(
  lead: ValidatedInquiry,
): Promise<ChannelAttemptOutcome> {
  try {
    await createAirtableLead(lead);
    return { status: "accepted" };
  } catch (error) {
    const classified = classifyChannelError(error);
    logger.error("Inquiry Airtable backup failed", {
      error: normalizeErrorMessage(error),
      failureKind: classified.failureKind,
      ...(classified.statusCode !== undefined && {
        statusCode: classified.statusCode,
      }),
      email: sanitizeEmail(lead.email),
      leadDeliveryPolicy: LEAD_DELIVERY_POLICY,
      referenceId: lead.referenceId,
    });
    return { status: classified.status };
  }
}

export async function processValidatedInquiry(
  input: InquiryLeadInput,
): Promise<LeadResult> {
  // 两个投递通道各自捕获错误；其余意外错误由路由的 catch 统一返回 500。
  const referenceId = generateLeadReferenceId();

  logger.info("Processing lead", {
    type: INQUIRY_LEAD_TYPE,
    email: sanitizeEmail(input.email),
    leadDeliveryPolicy: LEAD_DELIVERY_POLICY,
    referenceId,
  });

  const lead: ValidatedInquiry = { ...input, referenceId };
  // 两个独立收件通道共享引用号，不让邮件故障阻塞备份写入。
  const [emailOutcome, airtableOutcome] = await Promise.all([
    sendOwnerEmail(lead),
    createInquiryLeadRecord(lead),
  ]);

  const emailSent = emailOutcome.status === "accepted";
  const recordCreated = airtableOutcome.status === "accepted";

  if (!emailSent && !recordCreated) {
    const hasUncertainChannel =
      emailOutcome.status === "uncertain" ||
      airtableOutcome.status === "uncertain";
    return createFailureResult(
      referenceId,
      hasUncertainChannel ? "DELIVERY_UNCERTAIN" : "PROCESSING_FAILED",
    );
  }

  return {
    success: true,
    emailSent,
    recordCreated,
    referenceId,
  };
}
