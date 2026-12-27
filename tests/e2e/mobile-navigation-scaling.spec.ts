import { expect, test } from "@playwright/test";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  HAS_LANGUAGE_SWITCHER,
  assertLanguageSwitcherState,
  assertPanelContainment,
  dismissCookieBannerIfVisible,
  getInquiryCtaLink,
  measurePanelContainment,
  setRootFontSize,
  traverseDrawerFocusByTab,
  waitForPanelSettled,
} from "./helpers/mobile-navigation-scaling";
import { getHeaderMobileMenuButton } from "./helpers/navigation";
import { getLocaleMessages, localizePath } from "./site-page-cases";
import { collectBrowserErrors } from "./test-environment-setup";

const MOBILE_VIEWPORTS = [
  { name: "narrow-320x568", width: 320, height: 568 },
  { name: "mobile-390x844", width: 390, height: 844 },
] as const;

const ROOT_FONT_SIZES = ["16px", "32px"] as const;

const TARGET_ROUTES = [
  { name: "home", path: "/" },
  { name: "contact", path: PATHS_CONFIG.contact },
] as const;

test.describe("Mobile navigation 200% text scaling and long-label regression", () => {
  for (const locale of LOCALES_CONFIG.locales) {
    const messages = getLocaleMessages(locale);

    for (const route of TARGET_ROUTES) {
      const url = localizePath(locale, route.path);

      for (const viewport of MOBILE_VIEWPORTS) {
        test(`${locale} ${route.name} (${url}) at ${viewport.name} keeps JS mobile drawer contained across 16px and 32px`, async ({
          page,
        }) => {
          const pageErrors = collectBrowserErrors(page);
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(url, { waitUntil: "load" });
          await dismissCookieBannerIfVisible(page, locale);

          const menuButton = getHeaderMobileMenuButton(page);
          await menuButton.click();

          const drawer = page.getByTestId("mobile-menu-content");
          await expect(drawer).toBeVisible();
          await waitForPanelSettled(drawer);

          for (const fontSize of ROOT_FONT_SIZES) {
            await setRootFontSize(page, fontSize);
            const report = await measurePanelContainment(
              drawer,
              messages.navigation.contactSales,
            );
            assertPanelContainment(
              report,
              `JS drawer ${locale} ${route.name} ${viewport.name} ${fontSize}`,
            );
            const ctaLink = getInquiryCtaLink(drawer, locale);
            await expect(ctaLink).toBeVisible();
            await expect(ctaLink).toHaveText(messages.navigation.contactSales);
            await assertLanguageSwitcherState(
              drawer,
              locale,
              messages.navigation.language,
            );
          }

          expect(pageErrors).toStrictEqual([]);
        });
      }
    }
  }

  test("supports keyboard Enter, Tab, language expand when multi-locale, focus-visible outline containment, and Escape focus return at 320x568 (32px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const pageErrors = collectBrowserErrors(page);

    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "32px");

    const menuButton = getHeaderMobileMenuButton(page);
    await menuButton.focus();
    await page.keyboard.press("Enter");

    const drawer = page.getByTestId("mobile-menu-content");
    await expect(drawer).toBeVisible();
    await waitForPanelSettled(drawer);

    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
    const ctaLink = getInquiryCtaLink(drawer, locale);
    await expect(ctaLink).toBeVisible();
    await expect(ctaLink).toHaveText(messages.navigation.contactSales);
    await assertLanguageSwitcherState(
      drawer,
      locale,
      messages.navigation.language,
    );

    const { reachedCta, reachedLanguageTrigger } =
      await traverseDrawerFocusByTab(page, drawer, ctaLink, contactPath);

    expect(reachedCta, "Tab should reach inquiry CTA").toBe(true);

    if (HAS_LANGUAGE_SWITCHER) {
      expect(reachedLanguageTrigger, "Tab should reach language trigger").toBe(
        true,
      );

      // 通过键盘 Enter 展开语言面板，验证展开后选项仍完全收纳于抽屉内。
      await page.keyboard.press("Enter");
      await expect(
        drawer.getByTestId("mobile-language-switcher"),
      ).toHaveAttribute("open", "");
      await waitForPanelSettled(drawer);
      const expandedReport = await measurePanelContainment(
        drawer,
        messages.navigation.contactSales,
      );
      assertPanelContainment(
        expandedReport,
        "JS drawer keyboard expanded 32px",
      );
    } else {
      expect(
        reachedLanguageTrigger,
        "single-locale drawer should not expose language trigger",
      ).toBe(false);
    }

    // 按 Escape 关闭抽屉并将焦点返回至移动端菜单触发按钮。
    await page.keyboard.press("Escape");
    await expect(drawer).not.toBeVisible();
    await expect(menuButton).toBeFocused();
    if (HAS_LANGUAGE_SWITCHER) {
      await expect(
        drawer.getByTestId("mobile-language-trigger"),
      ).not.toBeVisible();
    }

    expect(pageErrors).toStrictEqual([]);
  });

  test("allows touch tap and vertical scroll access to drawer actions at 320x568 (32px)", async ({
    browser,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
    const context = await browser.newContext({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const pageErrors = collectBrowserErrors(page);

    try {
      await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
      await dismissCookieBannerIfVisible(page, locale);
      await setRootFontSize(page, "32px");

      const menuButton = getHeaderMobileMenuButton(page);
      await menuButton.tap();

      const drawer = page.getByTestId("mobile-menu-content");
      await expect(drawer).toBeVisible();
      await waitForPanelSettled(drawer);
      await assertLanguageSwitcherState(
        drawer,
        locale,
        messages.navigation.language,
      );

      if (HAS_LANGUAGE_SWITCHER) {
        const languageTrigger = drawer.getByTestId("mobile-language-trigger");
        await languageTrigger.scrollIntoViewIfNeeded();
        await languageTrigger.tap();
        await expect(
          drawer.getByTestId("mobile-language-switcher"),
        ).toHaveAttribute("open", "");

        const otherLocale = LOCALES_CONFIG.locales.find((l) => l !== locale);
        expect(
          otherLocale,
          "multi-locale config must include a secondary locale",
        ).toBeDefined();
        const option = drawer.getByTestId(
          `mobile-language-option-${otherLocale!}`,
        );
        await option.scrollIntoViewIfNeeded();
        await expect(option).toBeVisible();
      }

      const ctaLink = getInquiryCtaLink(drawer, locale);
      await ctaLink.scrollIntoViewIfNeeded();
      await expect(ctaLink).toBeVisible();
      await expect(ctaLink).toHaveText(messages.navigation.contactSales);

      await waitForPanelSettled(drawer);
      const report = await measurePanelContainment(
        drawer,
        messages.navigation.contactSales,
      );
      assertPanelContainment(report, "touch tap 320x568 32px");

      await ctaLink.tap();
      await expect.poll(() => new URL(page.url()).pathname).toBe(contactPath);

      expect(pageErrors).toStrictEqual([]);
    } finally {
      await context.close();
    }
  });

  test("wraps long multi-word and unbreakable owner labels without horizontal overflow at 320x568 (32px)", async ({
    page,
  }) => {
    const locale = LOCALES_CONFIG.defaultLocale;
    const messages = getLocaleMessages(locale);
    const pageErrors = collectBrowserErrors(page);

    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(localizePath(locale, "/"), { waitUntil: "load" });
    await dismissCookieBannerIfVisible(page, locale);
    await setRootFontSize(page, "32px");

    await getHeaderMobileMenuButton(page).click();
    const drawer = page.getByTestId("mobile-menu-content");
    await expect(drawer).toBeVisible();
    await waitForPanelSettled(drawer);
    await assertLanguageSwitcherState(
      drawer,
      locale,
      messages.navigation.language,
    );

    if (HAS_LANGUAGE_SWITCHER) {
      await drawer.getByTestId("mobile-language-trigger").click();
      await expect(
        drawer.getByTestId("mobile-language-switcher"),
      ).toHaveAttribute("open", "");
      await waitForPanelSettled(drawer);
    }

    const longUnbreakable =
      "IndustrialPrecisionManufacturingSolutionsCatalogSpecification";
    const longMultiWord =
      "International Enterprise Procurement & Custom Engineering Consultation";
    const longCtaLabel = `${longMultiWord} ${longUnbreakable}`;

    const contactPath = localizePath(locale, PATHS_CONFIG.contact);
    const mutationResult = await drawer.evaluate(
      (
        drawerEl,
        {
          unbreakable,
          multiWord,
          ctaText,
          expectLanguageSwitcher,
          expectedHref,
        },
      ) => {
        const navLinks = Array.from(drawerEl.querySelectorAll("nav ul a"));
        for (const [index, link] of navLinks.entries()) {
          link.textContent = index % 2 === 0 ? unbreakable : multiWord;
        }

        const ctaLink = drawerEl.querySelector(
          `nav > div > a[href="${expectedHref}"]`,
        );
        if (ctaLink) {
          ctaLink.textContent = ctaText;
        }

        let mutatedLanguageTrigger = false;
        let mutatedLanguageOptions = 0;
        if (expectLanguageSwitcher) {
          const triggerSpans = drawerEl.querySelectorAll(
            '[data-testid="mobile-language-trigger"] span > span',
          );
          if (triggerSpans[0]) {
            triggerSpans[0].textContent = multiWord;
            mutatedLanguageTrigger = true;
          }
          if (triggerSpans[1]) {
            triggerSpans[1].textContent = unbreakable;
            mutatedLanguageTrigger = true;
          }
          const options = drawerEl.querySelectorAll(
            '[data-testid="mobile-language-switcher"] [aria-current="true"], [data-testid^="mobile-language-option-"]',
          );
          for (const option of options) {
            const textNode = option.querySelector("span") ?? option;
            if (textNode === option && option.querySelector("svg")) {
              // 若为纯文本节点，仅替换文本并保留勾选图标。
              const firstChild = option.firstChild;
              if (firstChild) {
                firstChild.textContent = unbreakable;
              }
            } else {
              textNode.textContent = unbreakable;
            }
            mutatedLanguageOptions += 1;
          }
        }

        return {
          mutatedCta: Boolean(ctaLink),
          mutatedLanguageTrigger,
          mutatedLanguageOptions,
        };
      },
      {
        unbreakable: longUnbreakable,
        multiWord: longMultiWord,
        ctaText: longCtaLabel,
        expectLanguageSwitcher: HAS_LANGUAGE_SWITCHER,
        expectedHref: contactPath,
      },
    );

    expect(mutationResult.mutatedCta, "inquiry CTA should be present").toBe(
      true,
    );
    if (HAS_LANGUAGE_SWITCHER) {
      expect(
        mutationResult.mutatedLanguageTrigger,
        "language trigger spans should be present in multi-locale mode",
      ).toBe(true);
      expect(
        mutationResult.mutatedLanguageOptions,
        "language options should be present in multi-locale mode",
      ).toBeGreaterThanOrEqual(LOCALES_CONFIG.locales.length);
    }

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await waitForPanelSettled(drawer);

    const report = await measurePanelContainment(drawer, longCtaLabel);
    assertPanelContainment(report, "long owner labels 320x568 32px");

    expect(pageErrors).toStrictEqual([]);
  });
});

test.describe("Mobile navigation no-JS fallback 200% text scaling", () => {
  test.use({ javaScriptEnabled: false });

  for (const locale of LOCALES_CONFIG.locales) {
    const messages = getLocaleMessages(locale);

    for (const viewport of MOBILE_VIEWPORTS) {
      test(`${locale} home at ${viewport.name} keeps no-JS fallback panel contained across 16px and 32px`, async ({
        page,
      }) => {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.goto(localizePath(locale, "/"), {
          waitUntil: "domcontentloaded",
        });

        await getHeaderMobileMenuButton(page).click();
        const fallbackPanel = page.getByTestId(
          "header-mobile-navigation-fallback-panel",
        );
        await expect(fallbackPanel).toBeVisible();

        for (const fontSize of ROOT_FONT_SIZES) {
          await setRootFontSize(page, fontSize);
          const report = await measurePanelContainment(
            fallbackPanel,
            messages.navigation.contactSales,
          );
          assertPanelContainment(
            report,
            `No-JS fallback ${locale} ${viewport.name} ${fontSize}`,
          );
          const fallbackCtaLink = getInquiryCtaLink(fallbackPanel, locale);
          await expect(fallbackCtaLink).toBeVisible();
          await expect(fallbackCtaLink).toHaveText(
            messages.navigation.contactSales,
          );
          await assertLanguageSwitcherState(
            fallbackPanel,
            locale,
            messages.navigation.language,
          );
          if (HAS_LANGUAGE_SWITCHER) {
            const trigger = fallbackPanel.getByTestId(
              "mobile-language-trigger",
            );
            const switcher = fallbackPanel.getByTestId(
              "mobile-language-switcher",
            );
            await trigger.click();
            await expect(switcher).toHaveAttribute("open", "");
            const expandedReport = await measurePanelContainment(
              fallbackPanel,
              messages.navigation.contactSales,
            );
            assertPanelContainment(
              expandedReport,
              `No-JS fallback expanded ${locale} ${viewport.name} ${fontSize}`,
            );
            await trigger.click();
            await expect(switcher).not.toHaveAttribute("open", "");
          }
        }
      });
    }
  }
});
