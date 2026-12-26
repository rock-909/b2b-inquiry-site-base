import { describe, expect, it } from "vitest";
import { validateInquiryFormData } from "@/components/forms/inquiry-client-validation";
import {
  MAX_LEAD_EMAIL_LENGTH,
  MAX_LEAD_MESSAGE_LENGTH,
  MAX_LEAD_NAME_LENGTH,
} from "@/constants/validation-limits";
import {
  INQUIRY_LEAD_TYPE,
  inquiryLeadSchema,
} from "@/lib/lead-pipeline/lead-schema";

function buildFormData(fields: {
  fullName?: string;
  email?: string;
  message?: string;
}): FormData {
  const formData = new FormData();
  if (fields.fullName !== undefined) {
    formData.set("fullName", fields.fullName);
  }
  if (fields.email !== undefined) {
    formData.set("email", fields.email);
  }
  if (fields.message !== undefined) {
    formData.set("message", fields.message);
  }
  return formData;
}

describe("validateInquiryFormData", () => {
  it("accepts valid synthetic inquiries including optional blank message and allowed email characters", () => {
    const validCases = [
      { fullName: "Alex Rivera", email: "alex@example.com" },
      {
        fullName: "Alex Rivera",
        email: "alex+rfq@example.com",
        message: "   ",
      },
      {
        fullName: "María García",
        email: "buyer&team#1@xn--exmple-cua.com",
        message: "Line 1\nLine 2\nwidth < 900mm",
      },
      {
        fullName: "  Alex   Rivera  ",
        email: "  Alex.Rivera@Example.COM  ",
        message: "x".repeat(MAX_LEAD_MESSAGE_LENGTH),
      },
    ];

    for (const input of validCases) {
      expect(validateInquiryFormData(buildFormData(input))).toEqual([]);

      // 与服务端 Zod schema 对账，确保客户端放行的输入服务端同样接受。
      const parsed = inquiryLeadSchema.safeParse({
        type: INQUIRY_LEAD_TYPE,
        fullName: input.fullName.trim(),
        email: input.email.trim(),
        ...(input.message?.trim() ? { message: input.message.trim() } : {}),
      });
      expect(parsed.success).toBe(true);
    }
  });

  it("rejects empty and whitespace-only required fields", () => {
    expect(validateInquiryFormData(buildFormData({}))).toEqual([
      "errors.fullName.required",
      "errors.email.required",
    ]);

    expect(
      validateInquiryFormData(
        buildFormData({ fullName: "   \t\n ", email: "   " }),
      ),
    ).toEqual(["errors.fullName.required", "errors.email.required"]);

    // 仅含控制字符或方向伪装字符的姓名清理后为空，同样视为缺失。
    expect(
      validateInquiryFormData(
        buildFormData({ fullName: "\u202A\u202E", email: "alex@example.com" }),
      ),
    ).toEqual(["errors.fullName.required"]);
  });

  it.each([
    "not-an-email",
    "buyer@localhost",
    "=lead@example.com",
    "+lead@example.com",
    "-lead@example.com",
    "@lead@example.com",
    "buyer..name@example.com",
    ".buyer@example.com",
  ])("rejects invalid or formula-prefixed email: %s", (email) => {
    expect(
      validateInquiryFormData(
        buildFormData({ fullName: "Alex Rivera", email }),
      ),
    ).toEqual(["errors.email.invalid"]);

    // 与服务端 Zod schema 对账，确保服务端同样拒绝该邮箱。
    const parsed = inquiryLeadSchema.safeParse({
      type: INQUIRY_LEAD_TYPE,
      fullName: "Alex Rivera",
      email,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects values exceeding configured maximum lengths", () => {
    const overlongEmail = `${"a".repeat(MAX_LEAD_EMAIL_LENGTH - 11)}@example.com`;
    expect(overlongEmail.length).toBe(MAX_LEAD_EMAIL_LENGTH + 1);

    expect(
      validateInquiryFormData(
        buildFormData({
          fullName: "A".repeat(MAX_LEAD_NAME_LENGTH + 1),
          email: overlongEmail,
          message: "m".repeat(MAX_LEAD_MESSAGE_LENGTH + 1),
        }),
      ),
    ).toEqual([
      "errors.fullName.tooLong",
      "errors.email.tooLong",
      "errors.message.tooLong",
    ]);
  });
});
