import { describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "@/constants/api-error-codes";
import { decodeInquirySubmitState } from "@/components/forms/inquiry-response";
import { readLeadReferenceId } from "@/lib/forms/lead-response";

describe("readLeadReferenceId", () => {
  it("returns a trimmed non-empty reference id only when ok is true", () => {
    expect(
      readLeadReferenceId(true, {
        success: true,
        data: { referenceId: "inq-ref-100" },
      }),
    ).toBe("inq-ref-100");
    expect(
      readLeadReferenceId(false, {
        success: true,
        data: { referenceId: "inq-ref-100" },
      }),
    ).toBeNull();
  });

  it.each(["", " ", "   \t\n "])(
    "rejects empty or whitespace-only referenceId %j",
    (referenceId) => {
      expect(
        readLeadReferenceId(true, {
          success: true,
          data: { referenceId },
        }),
      ).toBeNull();
    },
  );
});

describe("decodeInquirySubmitState", () => {
  it.each([
    "errors.email.invalid",
    { length: 1 },
    [null],
    [{ toString: null }],
  ])("rejects malformed field details %j before rendering", async (details) => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.INQUIRY_VALIDATION_FAILED,
        details,
      }),
      { status: 400 },
    );
    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "server",
    });
  });

  it("returns success with the reference id for an ok success body", async () => {
    const response = new Response(
      JSON.stringify({
        success: true,
        data: { referenceId: "inq-ref-100" },
      }),
      { status: 200 },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "success",
      referenceId: "inq-ref-100",
    });
  });

  it("treats a non-ok 500 status with a success-shaped body as an unknown outcome, not success or confirmed failure", async () => {
    const response = new Response(
      '{"success":true,"data":{"referenceId":"ignored"}}',
      { status: 500 },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "unknown",
    });
  });

  it.each([
    [
      "a 200 success body without a reference id",
      200,
      '{"success":true,"data":{}}',
    ],
    [
      "a 200 empty reference id",
      200,
      '{"success":true,"data":{"referenceId":""}}',
    ],
    [
      "a 200 whitespace-only reference id",
      200,
      '{"success":true,"data":{"referenceId":"   \\t\\n "}}',
    ],
    [
      "a 200 non-string reference id",
      200,
      '{"success":true,"data":{"referenceId":42}}',
    ],
    [
      "a 202 accepted response carrying a success-shaped payload",
      202,
      '{"success":true,"data":{"referenceId":"inq-ref-202"}}',
    ],
    ["a 200 null body", 200, "null"],
    ["a 200 non-object body", 200, '"boom"'],
    [
      "a non-standard 500 JSON payload",
      500,
      '{"error":"Internal Server Error"}',
    ],
    ["a non-standard 502 JSON payload", 502, '{"error":"Bad Gateway"}'],
    ["a non-standard 503 JSON payload", 503, '{"error":"Service Unavailable"}'],
    ["a non-standard 504 JSON payload", 504, '{"error":"Gateway Timeout"}'],
    ["a non-standard 524 JSON payload", 524, '{"error":"A Timeout Occurred"}'],
  ])(
    "treats %s as an unknown outcome, not success or confirmed failure",
    async (_label, status, body) => {
      const response = new Response(body, { status });

      await expect(decodeInquirySubmitState(response)).resolves.toEqual({
        status: "error",
        errorKind: "unknown",
      });
    },
  );

  it("classifies validation failures as field errors with details", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.INQUIRY_VALIDATION_FAILED,
        details: ["errors.fullName.required"],
      }),
      { status: 400 },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "field",
      fieldDetails: ["errors.fullName.required"],
    });
  });

  // 服务端缺 token 时发 TURNSTILE_REQUIRED（route.ts），被拒时发 TURNSTILE_REJECTED；
  // 两者都必须显示"安全校验"文案，而不是通用服务端错误。
  it.each([
    API_ERROR_CODES.TURNSTILE_REQUIRED,
    API_ERROR_CODES.TURNSTILE_REJECTED,
  ])(
    "classifies Turnstile failure %s as a security error",
    async (errorCode) => {
      const response = new Response(
        JSON.stringify({
          success: false,
          errorCode,
        }),
        { status: 400 },
      );

      await expect(decodeInquirySubmitState(response)).resolves.toEqual({
        status: "error",
        errorKind: "security",
      });
    },
  );

  it("classifies an unavailable verification service as a server error", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.TURNSTILE_UNAVAILABLE,
      }),
      { status: 503 },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "server",
    });
  });

  it("classifies rate limit errors with a valid Retry-After header", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED,
      }),
      {
        status: 429,
        headers: { "Retry-After": "60" },
      },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "rateLimit",
      retryAfterSeconds: 60,
    });
  });

  it("accepts the legal upper bound of 120 seconds as-is", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED,
      }),
      {
        status: 429,
        headers: { "Retry-After": "120" },
      },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "rateLimit",
      retryAfterSeconds: 120,
    });
  });

  it("accepts a zero Retry-After as an immediate cooldown release", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED,
      }),
      {
        status: 429,
        headers: { "Retry-After": "0" },
      },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "rateLimit",
      retryAfterSeconds: 0,
    });
  });

  it.each([
    ["missing header", undefined],
    ["non-numeric header", "in a minute"],
    ["negative seconds", "-30"],
    ["absurdly large seconds", "86400"],
  ] as const)(
    "falls back to the default cooldown for %s",
    async (_label, retryAfter) => {
      const headers = new Headers();
      if (retryAfter !== undefined) {
        headers.set("Retry-After", retryAfter);
      }

      const response = new Response(
        JSON.stringify({
          success: false,
          errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED,
        }),
        { status: 429, headers },
      );

      await expect(decodeInquirySubmitState(response)).resolves.toEqual({
        status: "error",
        errorKind: "rateLimit",
        retryAfterSeconds: 60,
      });
    },
  );

  // 500 INQUIRY_PROCESSING_ERROR 可能发生在双路投递部分写入之后，不能按确已失败引导重复提交。
  it("classifies 500 INQUIRY_PROCESSING_ERROR as an unknown outcome", async () => {
    const response = new Response(
      JSON.stringify({
        success: false,
        errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
      }),
      { status: 500 },
    );

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "unknown",
    });
  });

  it.each([
    ["non-JSON 500 HTML", 500, "<html>500 Internal Server Error</html>"],
    ["non-JSON 502 HTML", 502, "<html>502 Bad Gateway</html>"],
    ["non-JSON 504 HTML", 504, "<html>504 Gateway Timeout</html>"],
    ["non-JSON 524 HTML", 524, "<html>524 A Timeout Occurred</html>"],
    ["empty 200 body", 200, ""],
    ["truncated JSON body", 200, '{"success":true,"data":'],
  ])("classifies %s as an unknown outcome", async (_label, status, body) => {
    const response = new Response(body, { status });

    await expect(decodeInquirySubmitState(response)).resolves.toEqual({
      status: "error",
      errorKind: "unknown",
    });
  });

  it.each([
    [
      "200 carrying a rate-limit error code",
      200,
      { success: false, errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED },
    ],
    [
      "200 carrying a validation error code",
      200,
      {
        success: false,
        errorCode: API_ERROR_CODES.INQUIRY_VALIDATION_FAILED,
        details: ["errors.email.invalid"],
      },
    ],
    [
      "200 carrying a processing error code",
      200,
      { success: false, errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR },
    ],
    [
      "502 carrying a fake processing error object",
      502,
      { success: false, errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR },
    ],
    [
      "502 carrying a fake Turnstile unavailable object without success flag",
      502,
      { errorCode: API_ERROR_CODES.TURNSTILE_UNAVAILABLE },
    ],
    [
      "504 carrying a fake processing error object",
      504,
      { success: false, errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR },
    ],
    [
      "504 carrying a fake Turnstile unavailable error object",
      504,
      { success: false, errorCode: API_ERROR_CODES.TURNSTILE_UNAVAILABLE },
    ],
    [
      "503 carrying an unregistered error code",
      503,
      { success: false, errorCode: "UPSTREAM_MAINTENANCE" },
    ],
    [
      "503 carrying a mismatched processing error code",
      503,
      { success: false, errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR },
    ],
    [
      "500 carrying a mismatched rate-limit error code",
      500,
      { success: false, errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED },
    ],
    [
      "400 carrying a mismatched rate-limit error code",
      400,
      { success: false, errorCode: API_ERROR_CODES.RATE_LIMIT_EXCEEDED },
    ],
    [
      "429 carrying a mismatched processing error code",
      429,
      { success: false, errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR },
    ],
    [
      "500 carrying a mismatched Turnstile rejected error code",
      500,
      { success: false, errorCode: API_ERROR_CODES.TURNSTILE_REJECTED },
    ],
  ])(
    "classifies %s as an unknown outcome when status and errorCode violate the /api/inquiry contract",
    async (_label, status, body) => {
      const response = new Response(JSON.stringify(body), { status });

      await expect(decodeInquirySubmitState(response)).resolves.toEqual({
        status: "error",
        errorKind: "unknown",
      });
    },
  );
});
