import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import { ChannelDeliveryError } from "../delivery-error";
import { INQUIRY_LEAD_TYPE, inquiryLeadSchema } from "../lead-schema";
import { processValidatedInquiry } from "../process-lead";

const { mockCreateLead, mockSendProductInquiryEmail } = vi.hoisted(() => ({
  mockCreateLead: vi.fn(),
  mockSendProductInquiryEmail: vi.fn(),
}));

vi.mock("@/lib/airtable/service", () => ({
  createAirtableLead: mockCreateLead,
}));
vi.mock("@/lib/resend-core", () => ({
  sendInquiryEmail: mockSendProductInquiryEmail,
}));
vi.mock("@/lib/logger", async () => import("@/lib/__tests__/mocks/logger"));

const VALID_LEAD = inquiryLeadSchema.parse({
  type: INQUIRY_LEAD_TYPE,
  fullName: "Jane Buyer",
  email: "jane@example.com",
  message: "Need custom height\nStainless finish",
});

describe("processValidatedInquiry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateLead.mockResolvedValue({ id: "rec-123" });
    mockSendProductInquiryEmail.mockResolvedValue("email-123");
  });

  it("delivers one validated inquiry to owner email and Airtable", async () => {
    const result = await processValidatedInquiry(VALID_LEAD);

    expect(result).toMatchObject({
      success: true,
      emailSent: true,
      recordCreated: true,
    });
    expect(result.referenceId).toMatch(/^INQ-/);
    expect(mockSendProductInquiryEmail).toHaveBeenCalledWith({
      referenceId: result.referenceId,
      type: INQUIRY_LEAD_TYPE,
      fullName: "Jane Buyer",
      email: "jane@example.com",
      message: "Need custom height\nStainless finish",
    });
    expect(mockCreateLead).toHaveBeenCalledWith(
      expect.objectContaining({
        type: INQUIRY_LEAD_TYPE,
        fullName: "Jane Buyer",
        email: "jane@example.com",
        message: "Need custom height\nStainless finish",
        referenceId: expect.stringMatching(/^INQ-/),
      }),
    );
  });

  it("passes the absent buyer message unchanged to both adapters", async () => {
    const { message: _omitted, ...leadWithoutMessage } = VALID_LEAD;

    await processValidatedInquiry(leadWithoutMessage);

    expect(mockSendProductInquiryEmail.mock.calls[0]?.[0]).not.toHaveProperty(
      "message",
    );
    const airtableLead = mockCreateLead.mock.calls[0]?.[0];
    expect(airtableLead).not.toHaveProperty("message");
    expect(airtableLead).not.toHaveProperty("requirements");
  });

  it("keeps that reference in both provider failure logs", async () => {
    mockSendProductInquiryEmail.mockRejectedValue(new Error("email down"));
    mockCreateLead.mockRejectedValue(new Error("airtable down"));

    const { referenceId } = await processValidatedInquiry(VALID_LEAD);

    expect(referenceId).toMatch(/^INQ-/);
    expect(logger.error).toHaveBeenCalledWith(
      "Owner inquiry email failed",
      expect.objectContaining({ referenceId }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "Inquiry Airtable backup failed",
      expect.objectContaining({ referenceId }),
    );
  });

  it("succeeds when either delivery channel succeeds", async () => {
    mockSendProductInquiryEmail.mockRejectedValueOnce(new Error("email down"));
    await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
      success: true,
      emailSent: false,
      recordCreated: true,
    });

    mockSendProductInquiryEmail.mockResolvedValueOnce("email-456");
    mockCreateLead.mockRejectedValueOnce(new Error("airtable down"));
    await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
      success: true,
      emailSent: true,
      recordCreated: false,
    });
  });

  it("fails only when both delivery channels fail", async () => {
    mockSendProductInquiryEmail.mockRejectedValue(new Error("email down"));
    mockCreateLead.mockRejectedValue(new Error("airtable down"));

    await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
      success: false,
      emailSent: false,
      recordCreated: false,
      referenceId: expect.stringMatching(/^INQ-/),
      error: "PROCESSING_FAILED",
    });
  });

  it("returns PROCESSING_FAILED only when both channels are provably rejected", async () => {
    mockSendProductInquiryEmail.mockRejectedValueOnce(
      new ChannelDeliveryError({
        channel: "resend",
        failureKind: "http_4xx",
        message: "rejected",
        statusCode: 422,
      }),
    );
    mockCreateLead.mockRejectedValueOnce(
      new ChannelDeliveryError({
        channel: "airtable",
        failureKind: "unconfigured",
        message: "not configured",
      }),
    );

    await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
      success: false,
      emailSent: false,
      recordCreated: false,
      error: "PROCESSING_FAILED",
    });
  });

  it.each([
    ["timeout", "unconfigured"],
    ["http_4xx", "network_error"],
    ["provider_5xx", "http_4xx"],
    ["invalid_response", "unconfigured"],
    ["timeout", "timeout"],
  ] as const)(
    "returns DELIVERY_UNCERTAIN when neither channel is accepted and failures are (%s, %s)",
    async (emailKind, airtableKind) => {
      mockSendProductInquiryEmail.mockRejectedValueOnce(
        new ChannelDeliveryError({
          channel: "resend",
          failureKind: emailKind,
          message: "resend failure",
        }),
      );
      mockCreateLead.mockRejectedValueOnce(
        new ChannelDeliveryError({
          channel: "airtable",
          failureKind: airtableKind,
          message: "airtable failure",
        }),
      );

      await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
        success: false,
        emailSent: false,
        recordCreated: false,
        referenceId: expect.stringMatching(/^INQ-/),
        error: "DELIVERY_UNCERTAIN",
      });
    },
  );

  it("still succeeds when one channel is accepted and the other times out", async () => {
    mockSendProductInquiryEmail.mockRejectedValueOnce(
      new ChannelDeliveryError({
        channel: "resend",
        failureKind: "timeout",
        message: "timed out",
      }),
    );
    mockCreateLead.mockResolvedValueOnce({ id: "rec-ok" });

    await expect(processValidatedInquiry(VALID_LEAD)).resolves.toMatchObject({
      success: true,
      emailSent: false,
      recordCreated: true,
    });
  });

  it("never leaks raw channel error messages into pipeline failure logs", async () => {
    const emailMarker = ["SYNTHETIC", "PIPELINE", "EMAIL", "GUARD"].join("_");
    const airtableMarker = ["SYNTHETIC", "PIPELINE", "AIRTABLE", "GUARD"].join(
      "_",
    );
    mockSendProductInquiryEmail.mockRejectedValueOnce(
      new Error(`raw resend error ${emailMarker}`),
    );
    mockCreateLead.mockRejectedValueOnce(
      new ChannelDeliveryError({
        channel: "airtable",
        failureKind: "network_error",
        message: `raw airtable error ${airtableMarker}`,
      }),
    );

    await processValidatedInquiry(VALID_LEAD);

    const serialized = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(serialized.includes(emailMarker)).toBe(false);
    expect(serialized.includes(airtableMarker)).toBe(false);
    expect(serialized.includes(VALID_LEAD.email)).toBe(false);
  });
});
