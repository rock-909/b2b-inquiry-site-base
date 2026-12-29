import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inquiryLeadSchema } from "@/lib/lead-pipeline/lead-schema";
import type { sendInquiryEmail as SendInquiryEmail } from "../resend-core";

type SendInquiryEmailFn = typeof SendInquiryEmail;

const DEFAULT_SITE_CONTACT_EMAIL = "fallback@example.test";

const { mockRuntimeEnv, mockSingleSiteConfig } = vi.hoisted(() => ({
  mockRuntimeEnv: {
    RESEND_API_KEY: "test-resend-key",
    EMAIL_FROM: "test@example.com",
    INQUIRY_RECIPIENT_EMAIL: "reply@example.com",
    NODE_ENV: "test",
  } as Record<string, string | undefined>,
  // 使用受控的非空 .test 夹具隔离真实站点配置，避免模板留空时回退断言退化为同义反复。
  mockSingleSiteConfig: {
    contact: {
      email: "fallback@example.test",
    },
  },
}));

const mockResendSend = vi.fn();
const mockResendCtorCalls = vi.fn();

class ResendHttpEmailClientMock {
  public readonly send = mockResendSend;

  constructor(apiKey: string) {
    mockResendCtorCalls(apiKey);
  }
}

vi.mock("@/config/single-site", () => ({
  SINGLE_SITE_CONFIG: mockSingleSiteConfig,
}));

vi.mock("@/lib/email/resend-http-client", () => ({
  ResendHttpEmailClient: ResendHttpEmailClientMock,
}));

vi.mock("@/lib/env", () => {
  return {
    env: mockRuntimeEnv,
    runtimeEnv: mockRuntimeEnv,
    getRuntimeEnvString: (key: string) => {
      return mockRuntimeEnv[key] ?? "";
    },
    getRuntimeEnvBoolean: () => false,
    isRuntimeProduction: () => false,
  };
});

vi.mock("@/lib/logger", async () => {
  const mockLogger = await import("./mocks/logger");
  return mockLogger;
});

const validInquiryData = {
  referenceId: "INQ-abc123-deadbeef",
  ...inquiryLeadSchema.parse({
    type: "inquiry",
    fullName: "Jane Smith",
    email: "jane.smith@example.com",
    message: "Need bulk pricing",
  }),
};

const setupResendTest = async (
  envOverrides: Partial<Record<string, string | undefined>> = {},
  siteContactEmail = DEFAULT_SITE_CONTACT_EMAIL,
): Promise<SendInquiryEmailFn> => {
  mockResendSend.mockReset();
  mockResendCtorCalls.mockClear();
  // 每次初始化均重置夹具邮箱，确保空配置边界用例不会污染后续测试。
  mockSingleSiteConfig.contact.email = siteContactEmail;
  Object.assign(mockRuntimeEnv, {
    RESEND_API_KEY: "test-resend-key",
    EMAIL_FROM: "test@example.com",
    INQUIRY_RECIPIENT_EMAIL: "reply@example.com",
    NODE_ENV: "test",
  });
  Object.assign(mockRuntimeEnv, envOverrides);

  const { sendInquiryEmail } = await import("../resend-core");
  return sendInquiryEmail;
};

describe("resend - configuration", () => {
  let sendInquiryEmail: SendInquiryEmailFn;

  beforeEach(async () => {
    sendInquiryEmail = await setupResendTest();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("rejects without calling the provider when the API key is missing", async () => {
    sendInquiryEmail = await setupResendTest({ RESEND_API_KEY: undefined });

    await expect(sendInquiryEmail(validInquiryData)).rejects.toThrow(
      "Resend service is not configured",
    );
    expect(mockResendCtorCalls).not.toHaveBeenCalled();
    expect(mockResendSend).not.toHaveBeenCalled();
  });

  it("falls back to the site contact email when email env is absent", async () => {
    sendInquiryEmail = await setupResendTest({
      EMAIL_FROM: undefined,
      INQUIRY_RECIPIENT_EMAIL: undefined,
    });

    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    await sendInquiryEmail(validInquiryData);

    const payload = mockResendSend.mock.calls[0]?.[0];
    expect(payload).toEqual(
      expect.objectContaining({
        from: "fallback@example.test",
        to: ["fallback@example.test"],
      }),
    );
  });

  it("prefers explicit email env over the site contact email fallback", async () => {
    // 双侧环境变量均显式配置时，均优先于非空站点夹具。
    sendInquiryEmail = await setupResendTest({
      EMAIL_FROM: "sender@example.test",
      INQUIRY_RECIPIENT_EMAIL: "recipient@example.test",
    });
    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    await sendInquiryEmail(validInquiryData);
    expect(mockResendSend.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        from: "sender@example.test",
        to: ["recipient@example.test"],
      }),
    );

    // 仅配置发件人环境变量时，收件人回退到站点夹具。
    sendInquiryEmail = await setupResendTest({
      EMAIL_FROM: "sender-only@example.test",
      INQUIRY_RECIPIENT_EMAIL: undefined,
    });
    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    await sendInquiryEmail(validInquiryData);
    expect(mockResendSend.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        from: "sender-only@example.test",
        to: ["fallback@example.test"],
      }),
    );

    // 仅配置收件人环境变量时，发件人回退到站点夹具。
    sendInquiryEmail = await setupResendTest({
      EMAIL_FROM: undefined,
      INQUIRY_RECIPIENT_EMAIL: "recipient-only@example.test",
    });
    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    await sendInquiryEmail(validInquiryData);
    expect(mockResendSend.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        from: "fallback@example.test",
        to: ["recipient-only@example.test"],
      }),
    );
  });

  it("passes empty sender and recipient when site contact email and email env are both empty", async () => {
    sendInquiryEmail = await setupResendTest(
      {
        EMAIL_FROM: undefined,
        INQUIRY_RECIPIENT_EMAIL: undefined,
      },
      "",
    );

    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    await sendInquiryEmail(validInquiryData);

    const payload = mockResendSend.mock.calls[0]?.[0];
    expect(payload).toEqual(
      expect.objectContaining({
        from: "",
        to: [""],
      }),
    );
  });
});

describe("resend - sendInquiryEmail", () => {
  let sendInquiryEmail: SendInquiryEmailFn;

  beforeEach(async () => {
    sendInquiryEmail = await setupResendTest();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("sends inquiry email successfully", async () => {
    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });

    const result = await sendInquiryEmail(validInquiryData);

    const payload = mockResendSend.mock.calls[0]?.[0];

    expect(result).toBe("product-inquiry-id");
    expect(payload).toEqual(
      expect.objectContaining({
        from: "test@example.com",
        to: ["reply@example.com"],
        replyTo: "jane.smith@example.com",
        tags: expect.arrayContaining([{ name: "type", value: "inquiry" }]),
      }),
    );
    expect(payload).not.toHaveProperty("react");

    // One reference the buyer can quote must reach subject, body, and provider metadata.
    expect(payload.subject).toContain("INQ-abc123-deadbeef");
    expect(payload.text).toContain("INQ-abc123-deadbeef");
    expect(payload.html).toContain("INQ-abc123-deadbeef");
    expect(payload.tags).toContainEqual({
      name: "reference-id",
      value: "INQ-abc123-deadbeef",
    });
  });

  it("handles API errors for inquiry", async () => {
    mockResendSend.mockResolvedValue({
      data: null,
      error: { message: "Product Inquiry API Error" },
    });

    await expect(sendInquiryEmail(validInquiryData)).rejects.toThrow(
      "Failed to send inquiry email",
    );
    expect(mockResendSend).toHaveBeenCalledTimes(1);
  });

  it("handles network errors for inquiry", async () => {
    mockResendSend.mockRejectedValue(new Error("Network error"));

    await expect(sendInquiryEmail(validInquiryData)).rejects.toThrow(
      "Failed to send inquiry email",
    );
    expect(mockResendSend).toHaveBeenCalledTimes(1);
  });

  it("logs the reference on both delivery outcomes so a quoted reference is traceable", async () => {
    const { logger } = await import("@/lib/logger");

    mockResendSend.mockResolvedValue({
      data: { id: "product-inquiry-id" },
      error: null,
    });
    await sendInquiryEmail(validInquiryData);

    expect(logger.info).toHaveBeenCalledWith(
      "Inquiry email sent successfully",
      expect.objectContaining({ referenceId: "INQ-abc123-deadbeef" }),
    );

    mockResendSend.mockRejectedValue(new Error("Network error"));
    await expect(sendInquiryEmail(validInquiryData)).rejects.toThrow(
      "Failed to send inquiry email",
    );

    expect(mockResendSend).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to send inquiry email",
      expect.objectContaining({ referenceId: "INQ-abc123-deadbeef" }),
    );
  });

  it("classifies unconfigured, 4xx, 5xx, timeout, and network failures structurally", async () => {
    const { ChannelDeliveryError } =
      await import("@/lib/lead-pipeline/delivery-error");

    const unconfiguredSend = await setupResendTest({
      RESEND_API_KEY: undefined,
    });
    await expect(unconfiguredSend(validInquiryData)).rejects.toMatchObject({
      name: "ChannelDeliveryError",
      channel: "resend",
      failureKind: "unconfigured",
    });

    const configuredSend = await setupResendTest();
    mockResendSend.mockResolvedValueOnce({
      data: null,
      error: {
        message: "Resend API request failed with status 422",
        kind: "http_4xx",
        statusCode: 422,
      },
    });
    await expect(configuredSend(validInquiryData)).rejects.toMatchObject({
      failureKind: "http_4xx",
      statusCode: 422,
    });

    mockResendSend.mockResolvedValueOnce({
      data: null,
      error: {
        message: "Resend API request failed with status 503",
        kind: "provider_5xx",
        statusCode: 503,
      },
    });
    await expect(configuredSend(validInquiryData)).rejects.toMatchObject({
      failureKind: "provider_5xx",
      statusCode: 503,
    });

    mockResendSend.mockResolvedValueOnce({
      data: null,
      error: { message: "Resend API request timed out", kind: "timeout" },
    });
    await expect(configuredSend(validInquiryData)).rejects.toMatchObject({
      failureKind: "timeout",
    });

    mockResendSend.mockRejectedValueOnce(new TypeError("fetch failed"));
    const caught = await configuredSend(validInquiryData).catch((e) => e);
    expect(caught).toBeInstanceOf(ChannelDeliveryError);
    expect(caught).toMatchObject({
      channel: "resend",
      failureKind: "network_error",
    });
  });

  it("classifies pre-dispatch local_error and never logs raw error messages or markers", async () => {
    const { logger } = await import("@/lib/logger");
    vi.mocked(logger.error).mockClear();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.info).mockClear();

    const syntheticMarker = ["SYNTHETIC", "RESEND", "LEAK", "MARKER"].join("_");
    const configuredSend = await setupResendTest();

    mockResendSend.mockResolvedValueOnce({
      data: null,
      error: {
        message: `Resend request could not be constructed: ${syntheticMarker}`,
        kind: "local_error",
      },
    });
    await expect(configuredSend(validInquiryData)).rejects.toMatchObject({
      channel: "resend",
      failureKind: "local_error",
    });

    mockResendSend.mockRejectedValueOnce(
      new TypeError(`transport exploded with ${syntheticMarker}`),
    );
    await expect(configuredSend(validInquiryData)).rejects.toMatchObject({
      channel: "resend",
      failureKind: "network_error",
    });

    const serializedLogs = JSON.stringify([
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.info).mock.calls,
    ]);
    expect(serializedLogs.includes(syntheticMarker)).toBe(false);
    expect(serializedLogs.includes(validInquiryData.email)).toBe(false);
  });
});
