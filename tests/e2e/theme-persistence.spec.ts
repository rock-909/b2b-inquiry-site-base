import { expect, test } from "@playwright/test";
import { createTranslator, type Messages } from "next-intl";
import { DEFAULT_LOCALE, getLocaleMessages } from "./site-page-cases";
import { acceptCookieBannerIfVisible } from "./test-environment-setup";

const t = createTranslator({
  locale: DEFAULT_LOCALE,
  messages: getLocaleMessages(DEFAULT_LOCALE) as Messages,
  onError: (error) => {
    throw error;
  },
});
const themeSelectorLabel = t("accessibility.themeSelector");
const switchToLightLabel = t("theme.switchToLight");
const switchToDarkLabel = t("theme.switchToDark");

test("dark theme preference survives a page reload", async ({ page }) => {
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);

  const darkThemeButton = page
    .getByTestId("footer-theme-toggle")
    .getByRole("button", { name: switchToDarkLabel, exact: true });
  await expect(darkThemeButton).toBeEnabled();
  await darkThemeButton.click();
  await expect(page.locator("html")).toHaveClass(/dark/u);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveClass(/dark/u);
});

test("theme switcher changes the page theme via keyboard without losing focus", async ({
  page,
}) => {
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);
  await acceptCookieBannerIfVisible(page);

  const themeGroup = page.getByRole("group", {
    name: themeSelectorLabel,
    exact: true,
  });
  const lightButton = themeGroup.getByRole("button", {
    name: switchToLightLabel,
    exact: true,
  });
  const darkButton = themeGroup.getByRole("button", {
    name: switchToDarkLabel,
    exact: true,
  });

  await expect(darkButton).toBeEnabled();
  await expect(lightButton).toBeEnabled();
  await darkButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveClass(/dark/u);
  await expect(darkButton).toBeFocused();
  await expect(darkButton).toHaveAttribute("aria-pressed", "true");
  await expect(lightButton).toHaveAttribute("aria-pressed", "false");

  await lightButton.focus();
  await page.keyboard.press("Space");
  await expect(page.locator("html")).not.toHaveClass(/dark/u);
  await expect(lightButton).toBeFocused();
  await expect(lightButton).toHaveAttribute("aria-pressed", "true");
  await expect(darkButton).toHaveAttribute("aria-pressed", "false");
});
