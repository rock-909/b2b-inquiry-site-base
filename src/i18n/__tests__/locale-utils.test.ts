import { beforeEach, describe, expect, it, vi } from "vitest";
import { notFound } from "next/navigation";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { resolveLocaleParam } from "@/i18n/locale-utils";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

const unsupportedLocales = ["xx", "nope"].filter(
  (locale) => !(LOCALES_CONFIG.locales as readonly string[]).includes(locale),
);

describe("resolveLocaleParam", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the locale when the route param is a configured locale", () => {
    for (const locale of LOCALES_CONFIG.locales) {
      expect(resolveLocaleParam({ locale })).toBe(locale);
    }
  });

  it.each(unsupportedLocales)(
    "calls notFound for unsupported locale %s",
    (locale) => {
      expect(() => resolveLocaleParam({ locale })).toThrow("NEXT_NOT_FOUND");
      expect(notFound).toHaveBeenCalledTimes(1);
    },
  );
});
