import { render, within } from "@testing-library/react";
import { InquiryForm } from "@/components/forms/inquiry-form";
import type { InquiryFormCopy } from "@/components/forms/inquiry-form-copy";
import { InquiryFormStaticFallback } from "@/components/forms/inquiry-form-static-fallback";
import { createTestInquiryFormCopy } from "@/test/inquiry-test-messages";

/**
 * 询盘表单的共用渲染装备。两个测试文件（表单契约、提交生命周期）共用同一套，
 * 标签名统一从当前生效文案派生，避免写死英文正则导致非英语派生站失败。
 */

export function renderInquiryForm() {
  const copy = createTestInquiryFormCopy();
  const fallback = <InquiryFormStaticFallback copy={copy} />;
  const utils = render(<InquiryForm copy={copy} fallback={fallback} />);
  return { copy, ...utils };
}

export function getFormControls(
  container: HTMLElement,
  copy: InquiryFormCopy = createTestInquiryFormCopy(),
) {
  const form = within(container).getByTestId("inquiry-form");
  return {
    form,
    fullName: within(form).getByLabelText(copy.fullName),
    email: within(form).getByLabelText(copy.email),
    message: within(form).getByLabelText(`${copy.message} (${copy.optional})`),
  };
}
