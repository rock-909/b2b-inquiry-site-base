import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ERROR_CODES } from "@/constants/api-error-codes";
import { POST } from "@/app/api/inquiry/route";
import { DEFAULT_RESEND_TIMEOUT_MS } from "@/lib/email/resend-http-client";
import { resetRateLimitStore } from "@/lib/security/distributed-rate-limit";
import { captureExpectedConsoleErrors } from "@/test/console";
import { assertInquiryResponseContract } from "../../helpers/inquiry-contract";

/**
 * 询盘双通道投递结果不确定性的进程内集成验证。
 *
 * 全程运行真实 /api/inquiry 路由、Zod 校验、Turnstile、processValidatedInquiry、
 * ResendHttpEmailClient 与 Airtable lead-records，仅替换出站 fetch。
 */

const fetchMock = vi.fn<typeof fetch>();

const TURNSTILE_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const RESEND_URL = "https://api.resend.com/emails";
const AIRTABLE_URL = "https://api.airtable.com/v0/test-base-id/test-table";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeInquiryRequest(): NextRequest {
  return new NextRequest(
    new Request("http://localhost/api/inquiry", {
      method: "POST",
      body: JSON.stringify({
        turnstileToken: "valid-turnstile-token",
        fullName: "Jane Buyer",
        email: "buyer@example.com",
        message: "Need custom quote",
      }),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function hangUntilAbort(init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener(
      "abort",
      () =>
        reject(
          signal.reason ??
            new DOMException("The operation was aborted", "AbortError"),
        ),
      { once: true },
    );
  });
}

function createBrokenBodyResponse(status: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new TypeError("terminated"));
    },
  });
  return new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createAbortingBodyResponse(
  status: number,
  init?: RequestInit,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener(
        "abort",
        () => {
          controller.error(
            new DOMException("The operation was aborted", "AbortError"),
          );
        },
        { once: true },
      );
    },
  });
  return new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

function turnstileOkResponse(): Response {
  return jsonResponse({
    success: true,
    hostname: "localhost",
    action: "product_inquiry",
  });
}

async function postCheckedInquiry(): Promise<Response> {
  const response = await POST(makeInquiryRequest());
  await assertInquiryResponseContract(response);
  return response;
}

describe("inquiry delivery uncertainty classification (in-process integration)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    resetRateLimitStore();
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("NEXT_PUBLIC_TEST_MODE", "false");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret-key");
    vi.stubEnv("TURNSTILE_ALLOWED_HOSTS", "localhost");
    vi.stubEnv("RESEND_API_KEY", "test-resend-key");
    vi.stubEnv("EMAIL_FROM", "test@example.com");
    vi.stubEnv("INQUIRY_RECIPIENT_EMAIL", "reply@example.com");
    vi.stubEnv("AIRTABLE_API_KEY", "test-airtable-key");
    vi.stubEnv("AIRTABLE_BASE_ID", "test-base-id");
    vi.stubEnv("AIRTABLE_TABLE_NAME", "test-table");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when both channels time out", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    vi.useFakeTimers();
    const airtableController = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(airtableController.signal);

    let markResendStarted!: () => void;
    let markAirtableStarted!: () => void;
    const resendStarted = new Promise<void>((resolve) => {
      markResendStarted = resolve;
    });
    const airtableStarted = new Promise<void>((resolve) => {
      markAirtableStarted = resolve;
    });

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        markResendStarted();
        return hangUntilAbort(init);
      }
      if (url === AIRTABLE_URL) {
        markAirtableStarted();
        return hangUntilAbort(init);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const pending = postCheckedInquiry();
    await Promise.all([resendStarted, airtableStarted]);
    await vi.advanceTimersByTimeAsync(DEFAULT_RESEND_TIMEOUT_MS);
    airtableController.abort(new DOMException("Timed out", "TimeoutError"));

    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when Airtable is unconfigured and Resend times out", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Inquiry Airtable backup failed",
    );
    vi.useFakeTimers();
    vi.stubEnv("AIRTABLE_API_KEY", "");
    vi.stubEnv("AIRTABLE_BASE_ID", "");

    let markResendStarted!: () => void;
    const resendStarted = new Promise<void>((resolve) => {
      markResendStarted = resolve;
    });

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        markResendStarted();
        return hangUntilAbort(init);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const pending = postCheckedInquiry();
    await resendStarted;
    await vi.advanceTimersByTimeAsync(DEFAULT_RESEND_TIMEOUT_MS);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 500 INQUIRY_PROCESSING_ERROR when both channels are unconfigured", async () => {
    const errors = captureExpectedConsoleErrors(
      "Owner inquiry email failed",
      "Inquiry Airtable backup failed",
    );
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("AIRTABLE_API_KEY", "");
    vi.stubEnv("AIRTABLE_BASE_ID", "");

    fetchMock.mockImplementation(async (input) => {
      if (String(input) === TURNSTILE_URL) return turnstileOkResponse();
      throw new Error(`Unexpected URL ${String(input)}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 500 INQUIRY_PROCESSING_ERROR when both channels explicitly reject with 4xx", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return jsonResponse({ error: "invalid" }, 422);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 200 with referenceId when one channel is accepted and the other times out", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
    );
    vi.useFakeTimers();

    let markResendStarted!: () => void;
    const resendStarted = new Promise<void>((resolve) => {
      markResendStarted = resolve;
    });

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        markResendStarted();
        return hangUntilAbort(init);
      }
      if (url === AIRTABLE_URL) {
        return jsonResponse({ records: [{ id: "rec_backup_001" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const pending = postCheckedInquiry();
    await resendStarted;
    await vi.advanceTimersByTimeAsync(DEFAULT_RESEND_TIMEOUT_MS);

    const response = await pending;
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { referenceId: expect.stringMatching(/^INQ-/) },
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN on network interruption paired with 4xx rejection", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return jsonResponse({ error: "invalid" }, 422);
      if (url === AIRTABLE_URL) throw new TypeError("fetch failed");
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN on upstream provider 5xx paired with 4xx rejection", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return jsonResponse({ error: "down" }, 503);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 500 INQUIRY_PROCESSING_ERROR when Resend returns 422 headers with interrupted error body and Airtable rejects", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createBrokenBodyResponse(422);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 500 INQUIRY_PROCESSING_ERROR when Resend returns 422 headers with stalled error body and Airtable rejects", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    vi.useFakeTimers();

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createAbortingBodyResponse(422, init);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when Resend returns 503 headers with interrupted body and Airtable rejects", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createBrokenBodyResponse(503);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when Resend returns 200 headers with interrupted body and Airtable rejects", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createBrokenBodyResponse(200);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 503 INQUIRY_DELIVERY_UNCERTAIN when Resend returns 200 headers with timed-out body and Airtable rejects", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    vi.useFakeTimers();

    let markResendStarted!: () => void;
    const resendStarted = new Promise<void>((resolve) => {
      markResendStarted = resolve;
    });

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        markResendStarted();
        return createAbortingBodyResponse(200, init);
      }
      if (url === AIRTABLE_URL) {
        return jsonResponse({ error: { type: "INVALID_REQUEST" } }, 422);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const pending = postCheckedInquiry();
    await resendStarted;
    await vi.advanceTimersByTimeAsync(DEFAULT_RESEND_TIMEOUT_MS);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 200 with referenceId when Resend returns 422 headers with interrupted body and Airtable accepts", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createBrokenBodyResponse(422);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ records: [{ id: "rec_backup_002" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { referenceId: expect.stringMatching(/^INQ-/) },
    });
    expect(errors).toHaveBeenCalled();
  });

  it("returns 200 with referenceId when Resend returns 200 headers with interrupted body and Airtable accepts", async () => {
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
    );
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) return createBrokenBodyResponse(200);
      if (url === AIRTABLE_URL) {
        return jsonResponse({ records: [{ id: "rec_backup_003" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { referenceId: expect.stringMatching(/^INQ-/) },
    });
    expect(errors).toHaveBeenCalled();
  });
});
