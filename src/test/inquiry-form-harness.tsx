import { render, within } from "@testing-library/react";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import type { Locale } from "@/i18n/routing-config";
import { InquiryForm } from "@/components/forms/inquiry-form";
import type { InquiryFormCopy } from "@/components/forms/inquiry-form-copy";
import { InquiryFormStaticFallback } from "@/components/forms/inquiry-form-static-fallback";
import { createTestInquiryFormCopy } from "@/test/inquiry-test-messages";

/**
 * 询盘表单的共用渲染装备。两个测试文件（表单契约、提交生命周期）共用同一套，
 * 别再复制一份取控件的正则——宽松的正则会同时命中多个控件。
 */

export function renderInquiryForm(
  locale: Locale = LOCALES_CONFIG.defaultLocale,
) {
  const copy = createTestInquiryFormCopy(locale);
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
    fullName: within(form).getByLabelText(copy.fullName, { exact: true }),
    email: within(form).getByLabelText(copy.email, { exact: true }),
    message: within(form).getByLabelText(`${copy.message} (${copy.optional})`, {
      exact: true,
    }),
  };
}
