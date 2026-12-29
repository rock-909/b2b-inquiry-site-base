import { beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

import { createLeadRecord } from "@/lib/airtable/service-internal/lead-records";
import {
  inquiryLeadSchema,
  type ValidatedInquiry,
} from "@/lib/lead-pipeline/lead-schema";
import { OTHER_LOCALE } from "@/test/two-locales";

// 非默认语言用固定双语 fixture，派生站去掉 es 时这里不用改。
vi.hoisted(() => vi.resetModules());
vi.mock("@/config/paths/locales-config", () => import("@/test/two-locales"));
vi.mock("@/lib/logger", async () => {
  const mockLogger = await import("@/lib/__tests__/mocks/logger");
  return mockLogger;
});

const validInquiryLeadData = {
  ...inquiryLeadSchema.parse({
    type: "inquiry",
    fullName: "John Doe",
    email: "john.doe@example.com",
    message: "Test message",
  }),
  referenceId: "INQ-abc123-deadbeef",
};

function mockAirtableResponse(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

function createParams(data: ValidatedInquiry = validInquiryLeadData) {
  return {
    apiKey: "test-api-key",
    baseId: "app/test base",
    tableName: "Lead Records",
    data,
    signal: AbortSignal.timeout(8000),
  };
}

describe("createLeadRecord", () => {
  it("does not log response text when success JSON is malformed", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("PRIVATE_BUYER_MESSAGE", { status: 200 }),
        ),
    );
    await expect(createLeadRecord(createParams())).rejects.toThrow(
      "Failed to create lead record",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "PRIVATE_BU",
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([undefined, null, "", "   "])(
    "rejects an Airtable response with invalid id %j",
    async (id) => {
      mockAirtableResponse({ records: [{ id }] });

      await expect(createLeadRecord(createParams())).rejects.toThrow(
        "Failed to create lead record",
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("posts the mapped inquiry to the Airtable records API", async () => {
    mockAirtableResponse({ records: [{ id: " rec-123 " }] });
    const data = {
      ...inquiryLeadSchema.parse({
        type: "inquiry",
        fullName: "Jane Buyer",
        email: "buyer@example.com",
        message: "Custom packaging",
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: '=IMPORTXML("https://example.test")',
        landingPage: "/en/contact",
        capturedAt: "2026-08-03T00:00:00.000Z",
        // 语言和点击 ID 只进邮件：派生站已建好的表没有这些列，写入会整条失败。
        locale: OTHER_LOCALE,
        gclid: "Cj0KCQjw",
        wbraid: "CjkKCQjw",
        gbraid: "0AAAAADd",
      }),
      referenceId: "INQ-test-123",
    };

    const params = createParams(data);
    await expect(createLeadRecord(params)).resolves.toEqual({ id: "rec-123" });

    const fetchMock = vi.mocked(fetch);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.airtable.com/v0/app%2Ftest%20base/Lead%20Records",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer test-api-key",
          "Content-Type": "application/json",
        },
        signal: params.signal,
      }),
    );
    const request = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(request?.body))).toEqual({
      records: [
        {
          fields: {
            Email: "buyer@example.com",
            "Submitted At": expect.any(String),
            Status: "New",
            Source: "Website Inquiry",
            "Reference ID": "INQ-test-123",
            "First Name": "Jane",
            "Last Name": "Buyer",
            Message: "Requirements: Custom packaging",
            Requirements: "Custom packaging",
            "UTM Source": "google",
            "UTM Medium": "cpc",
            "UTM Campaign": `'${data.utmCampaign}`,
            "Landing Page": "/en/contact",
            "Captured At": "2026-08-03T00:00:00.000Z",
          },
        },
      ],
    });
  });

  it.each(["=message", "@requirements"])(
    "neutralizes formula %s without changing ordinary Unicode",
    async (message) => {
      mockAirtableResponse({ records: [{ id: "rec-formula" }] });

      await createLeadRecord(
        createParams({
          ...validInquiryLeadData,
          ...inquiryLeadSchema.parse({
            type: "inquiry",
            fullName: "=Buyer García-López",
            email: "buyer@example.com",
            message,
          }),
        }),
      );

      const request = vi.mocked(fetch).mock.calls[0]?.[1];
      expect(JSON.parse(String(request?.body))).toEqual({
        records: [
          {
            fields: expect.objectContaining({
              "First Name": "'=Buyer",
              "Last Name": "García-López",
              Message: `Requirements: ${message}`,
              Requirements: `'${message}`,
            }),
          },
        ],
      });
    },
  );

  it.each(["=SUM(1)", "+SUM1", "-2+3", "@SUM(1)"])(
    "neutralizes formula prefix in the last name %j",
    async (lastName) => {
      mockAirtableResponse({ records: [{ id: "rec-last-name" }] });

      await createLeadRecord(
        createParams({ ...validInquiryLeadData, fullName: `John ${lastName}` }),
      );

      const request = vi.mocked(fetch).mock.calls[0]?.[1];
      expect(JSON.parse(String(request?.body))).toEqual({
        records: [
          { fields: expect.objectContaining({ "Last Name": `'${lastName}` }) },
        ],
      });
    },
  );

  it("keeps the Message fallback and omits Requirements without a buyer message", async () => {
    mockAirtableResponse({ records: [{ id: "rec-empty" }] });
    const { message: _omitted, ...data } = validInquiryLeadData;
    await createLeadRecord(createParams(data));
    const request = vi.mocked(fetch).mock.calls[0]?.[1];
    const fields = JSON.parse(String(request?.body)).records[0].fields;
    expect(fields.Message).toBe("General inquiry");
    expect(fields).not.toHaveProperty("Requirements");
  });

  it("logs only status metadata for non-success responses", async () => {
    mockAirtableResponse(
      { error: { type: "INVALID_VALUE_FOR_COLUMN", message: "secret body" } },
      422,
    );

    await expect(createLeadRecord(createParams())).rejects.toThrow(
      "Failed to create lead record",
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to create lead record",
      expect.objectContaining({
        errorType: "AIRTABLE_HTTP_ERROR",
        statusCode: 422,
      }),
    );

    const logContext = vi.mocked(logger.error).mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(logContext).not.toHaveProperty("message");
    expect(JSON.stringify(logContext)).not.toContain("john.doe@example.com");
    expect(JSON.stringify(logContext)).not.toContain("secret body");
  });

  it("logs the Airtable error type so a missing column is distinguishable", async () => {
    mockAirtableResponse(
      {
        error: {
          type: "UNKNOWN_FIELD_NAME",
          message: 'Unknown field name: "UTM Source"',
        },
      },
      422,
    );

    await expect(createLeadRecord(createParams())).rejects.toThrow(
      "Failed to create lead record",
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith("Failed to create lead record", {
      errorType: "AIRTABLE_HTTP_ERROR",
      statusCode: 422,
      airtableErrorType: "UNKNOWN_FIELD_NAME",
    });
  });

  it("does not log a non-enum Airtable error type", async () => {
    mockAirtableResponse(
      { error: { type: "buyer@example.com wrote this", message: "x" } },
      422,
    );

    await expect(createLeadRecord(createParams())).rejects.toThrow(
      "Failed to create lead record",
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith("Failed to create lead record", {
      errorType: "AIRTABLE_HTTP_ERROR",
      statusCode: 422,
    });
  });

  it("logs safe structured failure metadata without leaking raw Error messages", async () => {
    const syntheticMarker = [
      "SYNTHETIC",
      "AIRTABLE",
      "TRANSPORT",
      "GUARD",
    ].join("_");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValue(
          new Error(`Network timeout with ${syntheticMarker}`),
        ),
    );

    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "network_error",
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to create lead record",
      expect.objectContaining({
        failureKind: "network_error",
      }),
    );
    const serialized = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(serialized.includes(syntheticMarker)).toBe(false);
    expect(serialized.includes(validInquiryLeadData.email)).toBe(false);
  });

  it("logs safe structured failure metadata for unrecognized thrown values", async () => {
    const syntheticMarker = ["SYNTHETIC", "AIRTABLE", "RAW", "VALUE"].join("_");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(syntheticMarker));

    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "network_error",
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to create lead record",
      expect.objectContaining({
        failureKind: "network_error",
      }),
    );
    const serialized = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(serialized.includes(syntheticMarker)).toBe(false);
  });

  it.each([
    ["CRLF injection", "\r\nX-Injected: 1"],
    ["ASCII control char", "\u0001ctrl"],
    ["non-ByteString char", "\u2028unicode"],
  ])(
    "classifies invalid Airtable Authorization header (%s) as local_error with 0 fetch calls and zero log leakage",
    async (_label, badSuffix) => {
      const syntheticMarker = ["SYNTHETIC", "AIRTABLE", "HEADER", "GUARD"].join(
        "_",
      );
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        createLeadRecord({
          ...createParams(),
          apiKey: `${syntheticMarker}${badSuffix}`,
        }),
      ).rejects.toMatchObject({
        name: "ChannelDeliveryError",
        channel: "airtable",
        failureKind: "local_error",
      });

      expect(fetchMock).not.toHaveBeenCalled();
      const serialized = JSON.stringify([
        ...vi.mocked(logger.error).mock.calls,
        ...vi.mocked(logger.warn).mock.calls,
        ...vi.mocked(logger.info).mock.calls,
      ]);
      expect(serialized.includes(syntheticMarker)).toBe(false);
    },
  );

  it.each([
    ["numeric-key records object", { records: { "0": { id: "rec-fake-0" } } }],
    ["null body", null],
    ["top-level array body", [{ id: "rec-top-array" }]],
    ["null record element", { records: [null] }],
    ["blank record id", { records: [{ id: "   " }] }],
  ])(
    "rejects malformed 2xx Airtable shape (%s) as invalid_response",
    async (_label, malformedBody) => {
      mockAirtableResponse(malformedBody, 200);

      await expect(createLeadRecord(createParams())).rejects.toMatchObject({
        name: "ChannelDeliveryError",
        channel: "airtable",
        failureKind: "invalid_response",
        statusCode: 200,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("classifies 4xx, 5xx, timeout, network, and invalid 2xx responses structurally", async () => {
    mockAirtableResponse({ error: { type: "INVALID_REQUEST" } }, 422);
    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      name: "ChannelDeliveryError",
      channel: "airtable",
      failureKind: "http_4xx",
      statusCode: 422,
    });

    mockAirtableResponse({}, 503);
    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "provider_5xx",
      statusCode: 503,
    });

    mockAirtableResponse({ records: [{}] }, 200);
    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "invalid_response",
      statusCode: 200,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    await expect(createLeadRecord(createParams())).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "network_error",
    });

    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_input, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
        });
      }),
    );
    const pending = createLeadRecord({
      ...createParams(),
      signal: controller.signal,
    });
    controller.abort(new DOMException("Timed out", "TimeoutError"));
    await expect(pending).rejects.toMatchObject({
      channel: "airtable",
      failureKind: "timeout",
    });
  });
});
