/**
 * 路由编排：字段转发、异常映射和蜜罐；真实投递容灾由 Node 集成证明。
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { API_ERROR_CODES } from "@/constants/api-error-codes";
import * as leadSchemaModule from "@/lib/lead-pipeline/lead-schema";
import { OTHER_LOCALE } from "@/test/two-locales";
import {
  createInquiryRequest,
  generalInquiryData,
  routeMocks,
  validInquiryData,
} from "./route-harness";
import { POST } from "../route";

// 非默认语言用固定双语 fixture，派生站去掉 es 时这里不用改。
vi.hoisted(() => vi.resetModules());
vi.mock("@/config/paths/locales-config", () => import("@/test/two-locales"));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  sanitizeIP: (ip: string | undefined | null) =>
    ip ? "[REDACTED_IP]" : "[NO_IP]",
  sanitizeEmail: (email: string | undefined | null) =>
    email ? "[REDACTED_EMAIL]" : "[NO_EMAIL]",
}));
vi.mock("@/lib/security/rate-limit-key-strategies", async () => {
  const { routeMocks } = await import("./route-harness");
  return { getIPKey: routeMocks.getIPKey };
});
vi.mock("@/lib/security/distributed-rate-limit", async () => {
  const { routeMocks } = await import("./route-harness");
  return { checkInquiryRateLimit: routeMocks.checkInquiryRateLimit };
});
vi.mock("@/lib/lead-pipeline/process-lead", async () => {
  const { routeMocks } = await import("./route-harness");
  return { processValidatedInquiry: routeMocks.processValidatedInquiry };
});
vi.mock("@/lib/security/turnstile", async () => {
  const { routeMocks } = await import("./route-harness");
  return { verifyTurnstileDetailed: routeMocks.verifyTurnstileDetailed };
});

describe("/api/inquiry delivery orchestration", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a success-shaped reference for a filled website honeypot", async () => {
    const request = createInquiryRequest(
      JSON.stringify({
        ...validInquiryData,
        website: "https://spam.example",
      }),
    );

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.data.referenceId).toMatch(/^INQ-/);
    expect(routeMocks.verifyTurnstileDetailed).not.toHaveBeenCalled();
    expect(routeMocks.processValidatedInquiry).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only website honeypot as empty", async () => {
    const request = createInquiryRequest(
      JSON.stringify({
        ...validInquiryData,
        website: "   ",
      }),
    );

    const response = await POST(request);

    // 浏览器自动填充或粘贴可能留下空白；只看 trim 后的值，真实买家不能被当成机器人。
    expect(response.status).toBe(200);
    expect(routeMocks.verifyTurnstileDetailed).toHaveBeenCalledTimes(1);
    expect(routeMocks.processValidatedInquiry).toHaveBeenCalledTimes(1);
  });

  it("should handle unexpected errors without leaking raw error details to logs", async () => {
    const { logger } = await import("@/lib/logger");
    vi.mocked(logger.error).mockClear();
    const syntheticMarker = ["SYNTHETIC", "ROUTE", "UNEXPECTED", "GUARD"].join(
      "_",
    );
    routeMocks.processValidatedInquiry.mockRejectedValueOnce(
      new Error(`Unexpected error ${syntheticMarker}`),
    );

    const request = createInquiryRequest(JSON.stringify(validInquiryData));

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.success).toBe(false);
    expect(data.errorCode).toBe(API_ERROR_CODES.INQUIRY_PROCESSING_ERROR);
    const serializedLogs = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(serializedLogs.includes(syntheticMarker)).toBe(false);
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when delivery outcome is uncertain", async () => {
    routeMocks.processValidatedInquiry.mockResolvedValueOnce({
      success: false,
      emailSent: false,
      recordCreated: false,
      referenceId: "INQ-uncertain-1",
      error: "DELIVERY_UNCERTAIN",
    });

    const request = createInquiryRequest(JSON.stringify(validInquiryData));

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(503);
    expect(data).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
  });

  it("returns 500 INQUIRY_PROCESSING_ERROR when both channels are provably rejected", async () => {
    routeMocks.processValidatedInquiry.mockResolvedValueOnce({
      success: false,
      emailSent: false,
      recordCreated: false,
      referenceId: "INQ-rejected-1",
      error: "PROCESSING_FAILED",
    });

    const request = createInquiryRequest(JSON.stringify(validInquiryData));

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
  });

  it("should not allow request body to override lead type", async () => {
    const request = createInquiryRequest(
      JSON.stringify({
        ...validInquiryData,
        type: "contact",
      }),
    );

    await POST(request);

    expect(routeMocks.processValidatedInquiry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "inquiry",
      }),
    );
  });

  // FPH-2607-009 的防复发守卫。买家填了、路由的白名单没同步、字段被静默丢掉，
  // 是这一轮整改要根除的失败模式。
  //
  // 守的范围就到 processValidatedInquiry 为止，不是端到端：浏览器发不发、
  // 邮件收不收、Airtable 收不收，各有各的字段清单，这两条断言都管不着。
  // 新增买家字段时那三处仍要单独补证明。
  //
  // 每个字段的合法样值写在这里，但**字段名不是手抄的**：下面第一条断言拿
  // schema 的 `.shape` 跟这张表对账。给 schema 加字段而不给样值，这条立刻红——
  // 手抄的清单不会报错，只会随时间悄悄变短，正是这个 bug 的成因。
  const SAMPLE_VALUE_PER_SCHEMA_FIELD: Record<string, unknown> = {
    type: "inquiry",
    fullName: "Full Coverage Buyer",
    email: "coverage@example.com",
    message: "Every declared field carries a value.",
    locale: OTHER_LOCALE,
    utmSource: "google",
    utmMedium: "cpc",
    utmCampaign: "sample-2026",
    utmTerm: "sample offering",
    utmContent: "hero-cta",
    landingPage: "/products",
    capturedAt: "2026-07-27T00:00:00.000Z",
    gclid: "Cj0KCQjw-sample_gclid",
    wbraid: "CjkKCQjw-sample_wbraid",
    gbraid: "0AAAAADd-sample_gbraid",
  };

  it("keeps a sample value for every field the schema declares", () => {
    expect([...Object.keys(SAMPLE_VALUE_PER_SCHEMA_FIELD)].sort()).toEqual(
      [...Object.keys(leadSchemaModule.inquiryLeadSchema.shape)].sort(),
    );
  });

  it("forwards every field the schema declares to the lead pipeline", async () => {
    const request = createInquiryRequest(
      JSON.stringify({
        turnstileToken: "valid-token",
        ...SAMPLE_VALUE_PER_SCHEMA_FIELD,
      }),
    );

    const response = await POST(request);

    expect(response.status).toBe(200);
    // 键和值都要原样转发：路由改回逐字段枚举而漏掉某个字段，或键还在、值却被
    // 清成 undefined（例如搜索词归因 utmTerm / utmContent 丢失），这里都会红。
    expect(routeMocks.processValidatedInquiry).toHaveBeenCalledWith(
      SAMPLE_VALUE_PER_SCHEMA_FIELD,
    );
  });

  it("normalizes a blank optional field instead of rejecting it", async () => {
    const request = createInquiryRequest(
      JSON.stringify({
        ...generalInquiryData,
        message: "",
      }),
    );

    const response = await POST(request);

    // 空串归一在 schema 里：浏览器把没填的字段发成 ""，那不是「填了一个非法值」。
    expect(response.status).toBe(200);
    const callArgs = vi.mocked(routeMocks.processValidatedInquiry).mock
      .calls[0]![0] as Record<string, unknown>;
    expect(callArgs.message).toBeUndefined();
  });
});
