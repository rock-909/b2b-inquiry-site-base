import { render, screen } from "@testing-library/react";
import { createTranslator, useTranslations } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { routing } from "@/i18n/routing";
import { getSourceMessages } from "@/lib/i18n/load-messages";
import { getFlatMessages, lookupMessage } from "@/test/i18n-messages";
import CatchAllNotFound, {
  generateMetadata,
  generateStaticParams,
} from "../page";

describe("CatchAllNotFound", () => {
  it("returns placeholder static params for every locale", () => {
    expect(generateStaticParams()).toEqual(
      routing.locales.map((locale) => ({
        locale,
        rest: ["__not-found-placeholder"],
      })),
    );
  });

  it("renders recovery content without throwing to a client boundary", async () => {
    const locale = routing.defaultLocale;
    const messages = getFlatMessages(locale);
    const originalUseTranslations = vi
      .mocked(useTranslations)
      .getMockImplementation();
    vi.mocked(useTranslations).mockImplementation(((namespace?: string) =>
      createTranslator({
        locale,
        messages: getSourceMessages(locale),
        ...(namespace ? { namespace } : {}),
      } as Parameters<
        typeof createTranslator
      >[0])) as unknown as typeof useTranslations);

    try {
      render(
        await CatchAllNotFound({
          params: Promise.resolve({
            locale,
            rest: ["__not-found-placeholder"],
          }),
        }),
      );

      expect(screen.getByText("404", { exact: true })).toBeVisible();
      expect(
        screen.getByRole("heading", {
          level: 1,
          name: lookupMessage(messages, "errors.notFound.title"),
        }),
      ).toBeVisible();
      expect(
        screen.getByRole("link", {
          name: lookupMessage(messages, "errors.notFound.goHome"),
        }),
      ).toHaveAttribute("href", "/");
    } finally {
      if (originalUseTranslations) {
        vi.mocked(useTranslations).mockImplementation(originalUseTranslations);
      }
    }
  });

  it("titles the 404 page as not found instead of inheriting the home title", async () => {
    // 有第二语言时用它，证明标题按请求语言取文案；否则退回默认语言。
    const locale =
      routing.locales.find((entry) => entry !== routing.defaultLocale) ??
      routing.defaultLocale;
    const metadata = await generateMetadata({
      params: Promise.resolve({ locale }),
    });

    expect(metadata.title).toBe(
      getFlatMessages(locale).get("errors.notFound.title"),
    );
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
