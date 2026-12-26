import { render, within } from "@testing-library/react";
import { InquiryForm } from "@/components/forms/inquiry-form";
import { InquiryFormStaticFallback } from "@/components/forms/inquiry-form-static-fallback";
import type { InquiryFormCopy } from "@/components/forms/inquiry-form-copy";
import { createTestInquiryFormCopy } from "@/test/inquiry-test-messages";
import type { Locale } from "@/types/content.types";

/**
 * 询盘表单的共用渲染装备。两个测试文件（表单契约、提交生命周期）共用同一套，
 * 别再复制一份取控件的正则——宽松的正则会同时命中多个控件。
 */

export function renderInquiryForm(options?: {
  locale?: Locale;
  rescueEmail?: string | undefined;
}) {
  const copy = createTestInquiryFormCopy(options);
  const fallback = <InquiryFormStaticFallback copy={copy} />;
  const utils = render(<InquiryForm copy={copy} fallback={fallback} />);
  return { copy, ...utils };
}

function startsWithLabel(prefix: string) {
  const normalizedPrefix = prefix.toLowerCase();
  return (content: string) =>
    content.trim().toLowerCase().startsWith(normalizedPrefix);
}

export function getFormControls(
  container: HTMLElement,
  copy?: Pick<InquiryFormCopy, "fullName" | "email" | "message">,
) {
  const form = within(container).getByTestId("inquiry-form");
  return {
    form,
    fullName: within(form).getByLabelText(
      copy ? startsWithLabel(copy.fullName) : /^Full name/i,
    ),
    email: within(form).getByLabelText(
      copy ? startsWithLabel(copy.email) : /^Email address/i,
    ),
    message: within(form).getByLabelText(
      copy ? startsWithLabel(copy.message) : /^Message/i,
    ),
  };
}
