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
    let turnstileCalls = 0;
    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) {
        turnstileCalls += 1;
        return turnstileOkResponse();
      }
      if (url === RESEND_URL) {
        resendCalls += 1;
        return jsonResponse({ error: "down" }, 503);
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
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
    expect(turnstileCalls).toBe(1);
    expect(resendCalls).toBe(1);
    expect(airtableCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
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

  it("classifies pre-dispatch invalid RESEND_API_KEY as local_error (500 with Airtable 422), skips Resend fetch, reaches Airtable, and leaks zero markers", async () => {
    const resendMarker = ["SYNTHETIC", "INT", "RESEND", "HEADER"].join("_");
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", `${resendMarker}\r\nX-Bad: 1`);

    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        resendCalls += 1;
        return jsonResponse({ id: "should-not-run" });
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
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
    expect(resendCalls).toBe(0);
    expect(airtableCalls).toBe(1);
    expect(errors).toHaveBeenCalled();

    const captured = JSON.stringify([
      ...errors.mock.calls,
      ...warns.mock.calls,
      ...infos.mock.calls,
    ]);
    expect(captured.includes(resendMarker)).toBe(false);
    expect(captured.includes("buyer@example.com")).toBe(false);
  });

  it("classifies pre-dispatch invalid AIRTABLE_API_KEY as local_error (500 with Resend 422), skips Airtable fetch, reaches Resend, and leaks zero markers", async () => {
    const airtableMarker = ["SYNTHETIC", "INT", "AIRTABLE", "HEADER"].join("_");
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("AIRTABLE_API_KEY", `${airtableMarker}\u2028bad`);

    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        resendCalls += 1;
        return jsonResponse({ error: "invalid" }, 422);
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
        return jsonResponse({ records: [{ id: "should-not-run" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_PROCESSING_ERROR,
    });
    expect(resendCalls).toBe(1);
    expect(airtableCalls).toBe(0);
    expect(errors).toHaveBeenCalled();

    const captured = JSON.stringify([
      ...errors.mock.calls,
      ...warns.mock.calls,
      ...infos.mock.calls,
    ]);
    expect(captured.includes(airtableMarker)).toBe(false);
    expect(captured.includes("buyer@example.com")).toBe(false);
  });

  it("keeps the other channel active and returns 200 without partialSuccess when one channel fails pre-dispatch", async () => {
    const resendMarker = ["SYNTHETIC", "INT", "KEEPACTIVE", "GUARD"].join("_");
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
    );
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", `${resendMarker}\u0001ctrl`);

    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        resendCalls += 1;
        return jsonResponse({ id: "should-not-run" });
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
        return jsonResponse({ records: [{ id: "rec_active_backup" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { referenceId: expect.stringMatching(/^INQ-/) },
    });
    expect(body).not.toHaveProperty("partialSuccess");
    expect(resendCalls).toBe(0);
    expect(airtableCalls).toBe(1);

    const captured = JSON.stringify([
      ...errors.mock.calls,
      ...infos.mock.calls,
    ]);
    expect(captured.includes(resendMarker)).toBe(false);
  });

  it("keeps Resend active and returns 200 without partialSuccess when Airtable fails pre-dispatch", async () => {
    const airtableMarker = ["SYNTHETIC", "INT", "ATACTIVE", "GUARD"].join("_");
    const errors = captureExpectedConsoleErrors(
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("AIRTABLE_API_KEY", `${airtableMarker}\r\nX-Bad: 1`);

    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        resendCalls += 1;
        return jsonResponse({ id: "email_active_primary" });
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
        return jsonResponse({ records: [{ id: "should-not-run" }] });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { referenceId: expect.stringMatching(/^INQ-/) },
    });
    expect(body).not.toHaveProperty("partialSuccess");
    expect(resendCalls).toBe(1);
    expect(airtableCalls).toBe(0);

    const captured = JSON.stringify([
      ...errors.mock.calls,
      ...infos.mock.calls,
    ]);
    expect(captured.includes(airtableMarker)).toBe(false);
  });

  it("leaks zero markers on post-dispatch transport failures across both adapters and reaches both stubs", async () => {
    const resendMarker = ["SYNTHETIC", "POST", "RESEND", "ERR"].join("_");
    const airtableMarker = ["SYNTHETIC", "POST", "AIRTABLE", "ERR"].join("_");
    const errors = captureExpectedConsoleErrors(
      "Failed to send inquiry email",
      "Owner inquiry email failed",
      "Failed to create lead record",
      "Inquiry Airtable backup failed",
    );
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});

    let resendCalls = 0;
    let airtableCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === TURNSTILE_URL) return turnstileOkResponse();
      if (url === RESEND_URL) {
        resendCalls += 1;
        throw new TypeError(`socket reset ${resendMarker}`);
      }
      if (url === AIRTABLE_URL) {
        airtableCalls += 1;
        throw new TypeError(`socket reset ${airtableMarker}`);
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const response = await postCheckedInquiry();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
    });
    expect(resendCalls).toBe(1);
    expect(airtableCalls).toBe(1);
    expect(errors).toHaveBeenCalled();

    const captured = JSON.stringify([
      ...errors.mock.calls,
      ...warns.mock.calls,
      ...infos.mock.calls,
    ]);
    expect(captured.includes(resendMarker)).toBe(false);
    expect(captured.includes(airtableMarker)).toBe(false);
    expect(captured.includes("buyer@example.com")).toBe(false);
  });

  it.each([
    ["numeric-key records object", { records: { "0": { id: "rec_fake" } } }],
    ["null JSON body", null],
    ["blank record id", { records: [{ id: "   " }] }],
  ])(
    "returns 503 INQUIRY_DELIVERY_UNCERTAIN when Airtable returns malformed 200 shape (%s) and Resend rejects 422",
    async (_label, malformedAirtableBody) => {
      const errors = captureExpectedConsoleErrors(
        "Failed to send inquiry email",
        "Owner inquiry email failed",
        "Failed to create lead record",
        "Inquiry Airtable backup failed",
      );

      let resendCalls = 0;
      let airtableCalls = 0;
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === TURNSTILE_URL) return turnstileOkResponse();
        if (url === RESEND_URL) {
          resendCalls += 1;
          return jsonResponse({ error: "invalid" }, 422);
        }
        if (url === AIRTABLE_URL) {
          airtableCalls += 1;
          return jsonResponse(malformedAirtableBody, 200);
        }
        throw new Error(`Unexpected URL ${url}`);
      });

      const response = await postCheckedInquiry();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        success: false,
        errorCode: API_ERROR_CODES.INQUIRY_DELIVERY_UNCERTAIN,
      });
      expect(resendCalls).toBe(1);
      expect(airtableCalls).toBe(1);
      expect(errors).toHaveBeenCalled();
    },
  );
});
