import { expect, test } from "@playwright/test";
import { getHeaderMobileMenuButton } from "./helpers/navigation";

test("shows real pending feedback while a navigation response is delayed", async ({
  page,
}) => {
  let release: () => void = () => undefined;
  const responseGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.route("**/contact?**", async (route) => {
    await responseGate;
    await route.continue();
  });
  // 联系页只由头部 CTA 承担；CTA 与导航项共用同一个 pending 反馈。
  const contact = page
    .getByRole("banner")
    .getByRole("link", { name: "Start an inquiry", exact: true });
  try {
    await contact.click();
    await expect(contact.getByTestId("navigation-pending")).toBeVisible();
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByTestId("navigation-pending")).toHaveCount(0);
});

test("marks the current page in the desktop nav with aria-current", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(
    page.getByTestId("header-desktop-nav").locator('[aria-current="page"]'),
  ).toHaveText("Home");
});

test.describe("Preserved navigation state", () => {
  test.describe("mobile menu", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test.beforeEach(async ({ page }) => {
      await page.goto("/", { waitUntil: "networkidle" });
    });

    test("returns focus to the trigger after Escape", async ({ page }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", { name: /mobile navigation/i });
      await expect(dialog).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
    });

    test("traps focus and locks keyboard page scrolling while open", async ({
      page,
    }) => {
      await page.goto("/contact", { waitUntil: "networkidle" });
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", { name: /mobile navigation/i });
      await expect(dialog).toBeVisible();
      await expect
        .poll(() =>
          dialog.evaluate((element) =>
            element.contains(document.activeElement),
          ),
        )
        .toBe(true);

      for (let index = 0; index < 8; index += 1) {
        await page.keyboard.press("Tab");
        await expect
          .poll(() =>
            dialog.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          )
          .toBe(true);
      }

      await page.keyboard.press("PageDown");
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await page.keyboard.press("PageDown");
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
    });

    test("dismisses from the backdrop without moving the page", async ({
      page,
      hasTouch,
    }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", { name: /mobile navigation/i });
      await expect(dialog).toBeVisible();

      // 使用项目的真实输入能力，不给桌面 Firefox 强行开启触屏。
      if (hasTouch) await page.touchscreen.tap(20, 420);
      else await page.mouse.click(20, 420);
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });

    test("stays closed across route back and forward", async ({ page }) => {
      const trigger = getHeaderMobileMenuButton(page);
      await trigger.click();

      const dialog = page.getByRole("dialog", { name: /mobile navigation/i });
      await dialog
        .getByRole("link", { exact: true, name: "Start an inquiry" })
        .first()
        .click();
      await page.waitForURL(/\/contact$/, { waitUntil: "domcontentloaded" });
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/$/);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goForward({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/contact$/);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      // 抽屉打开时直接用浏览器历史离开，不经抽屉链接；回到原页面后必须仍关闭。
      await getHeaderMobileMenuButton(page).click();
      await expect(dialog).toBeVisible();

      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/$/);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      await page.goForward({ waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/contact$/);
      await expect(getHeaderMobileMenuButton(page)).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(dialog).not.toBeVisible();
    });
  });
});

test.describe("Responsive header logo and wrapping button layout", () => {
  test("keeps a horizontal header logo proportional and unclipped across narrow, tablet, and desktop widths", async ({
    page,
  }) => {
    const viewports = [
      { width: 320, height: 568, expectsDesktop: false },
      { width: 375, height: 667, expectsDesktop: false },
      { width: 840, height: 768, expectsDesktop: false },
      { width: 1024, height: 768, expectsDesktop: true },
      { width: 1280, height: 800, expectsDesktop: true },
    ] as const;

    const syntheticLogoDataUri = `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="32" viewBox="0 0 140 32"><rect width="140" height="32" rx="4" fill="#111827"/></svg>',
    )}`;

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/es", { waitUntil: "networkidle" });

    // 仅在当前测试页注入合成横版标志、5 个导航项和较长按钮文案，不改动默认站点配置。
    await page.evaluate((logoSrc) => {
      const leftSlot = document.querySelector("header .header-nav-left");
      if (leftSlot && !leftSlot.querySelector("img")) {
        const link = document.createElement("a");
        link.href = "/es";
        link.className = "flex max-w-full min-w-0 items-center rounded-sm";
        const img = document.createElement("img");
        img.src = logoSrc;
        img.alt = "Synthetic Logo";
        img.width = 140;
        img.height = 32;
        img.className = "h-auto max-h-8 w-auto max-w-full object-contain";
        link.append(img);
        leftSlot.append(link);
      }

      const desktopList = document.querySelector(
        '[data-testid="header-desktop-nav"] ul',
      );
      const firstItem = desktopList?.querySelector("li");
      if (desktopList && firstItem) {
        for (const label of [
          "Productos",
          "Soluciones",
          "Recursos",
          "Nosotros",
        ]) {
          const item = firstItem.cloneNode(true) as HTMLLIElement;
          const span = item.querySelector("span");
          if (span) span.textContent = label;
          desktopList.append(item);
        }
      }

      for (const selector of [
        '[data-testid="header-contact-sales-label"]',
        '[data-testid="header-mobile-contact-label"]',
      ]) {
        const label = document.querySelector(selector);
        if (label) label.textContent = "Solicitar presupuesto";
      }
    }, syntheticLogoDataUri);

    for (const viewport of viewports) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });

      const metrics = await page.evaluate(() => {
        const logoImg = document.querySelector<HTMLImageElement>(
          "header .header-nav-left img",
        );
        const leftSlot = document.querySelector("header .header-nav-left");
        const desktopCta = document.querySelector<HTMLElement>(
          '[data-testid="header-cta"]',
        );
        const mobileCta = document.querySelector<HTMLElement>(
          '[data-testid="header-mobile-cta"]',
        );
        const desktopList = document.querySelector<HTMLElement>(
          '[data-testid="header-desktop-nav"] ul',
        );
        const mobileTrigger = document.querySelector<HTMLElement>(
          '[data-testid="header-mobile-menu-button"]',
        );

        const isVisibleRect = (el: HTMLElement | null) => {
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 ? rect : null;
        };

        const logoRect = isVisibleRect(logoImg);
        const leftRect = isVisibleRect(leftSlot as HTMLElement | null);
        const desktopCtaRect = isVisibleRect(desktopCta);
        const mobileCtaRect = isVisibleRect(mobileCta);
        const activeCta = desktopCtaRect
          ? desktopCta
          : mobileCtaRect
            ? mobileCta
            : null;
        const activeCtaRect = desktopCtaRect ?? mobileCtaRect;

        return {
          overflow:
            document.documentElement.scrollWidth > window.innerWidth + 1,
          logoWidth: logoRect?.width ?? 0,
          logoHeight: logoRect?.height ?? 0,
          logoLeft: logoRect?.left ?? 0,
          logoRight: logoRect?.right ?? 0,
          leftSlotLeft: leftRect?.left ?? 0,
          leftSlotRight: leftRect?.right ?? 0,
          activeCtaLeft: activeCtaRect?.left ?? 0,
          activeCtaVisible: Boolean(activeCtaRect),
          activeCtaComplete: activeCta
            ? activeCta.scrollWidth <= activeCta.clientWidth + 1
            : false,
          desktopNavVisible: Boolean(isVisibleRect(desktopList)),
          mobileMenuVisible: Boolean(isVisibleRect(mobileTrigger)),
        };
      });

      expect(metrics.overflow, `overflow at ${viewport.width}px`).toBe(false);
      expect(metrics.logoWidth).toBeGreaterThan(80);
      expect(metrics.logoHeight).toBeGreaterThan(0);

      const renderedRatio = metrics.logoWidth / metrics.logoHeight;
      const expectedRatio = 140 / 32;
      expect(
        Math.abs(renderedRatio - expectedRatio) / expectedRatio,
        `logo aspect ratio drift at ${viewport.width}px`,
      ).toBeLessThanOrEqual(0.02);

      expect(metrics.logoLeft).toBeGreaterThanOrEqual(
        metrics.leftSlotLeft - 0.5,
      );
      expect(metrics.logoRight).toBeLessThanOrEqual(
        metrics.leftSlotRight + 0.5,
      );
      expect(metrics.activeCtaVisible).toBe(true);
      expect(metrics.activeCtaComplete).toBe(true);
      expect(metrics.logoRight).toBeLessThanOrEqual(
        metrics.activeCtaLeft + 0.5,
      );

      expect(metrics.desktopNavVisible).toBe(viewport.expectsDesktop);
      expect(metrics.mobileMenuVisible).toBe(!viewport.expectsDesktop);

      if (!viewport.expectsDesktop) {
        const trigger = getHeaderMobileMenuButton(page);
        await trigger.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).not.toBeVisible();
      }
    }
  });

  test("wraps a long contact form submit label inside its form container without horizontal overflow", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 375, height: 667 },
    ] as const) {
      await page.setViewportSize(viewport);
      await page.goto("/es/contact", { waitUntil: "networkidle" });

      const metrics = await page.evaluate(() => {
        const submit = document.querySelector<HTMLButtonElement>(
          'main#main-content form button[type="submit"]',
        );
        const form = submit?.closest("form");
        if (!submit || !form) return null;

        submit.textContent =
          "Solicitar presupuesto personalizado y ficha técnica";

        const submitRect = submit.getBoundingClientRect();
        const formRect = form.getBoundingClientRect();

        return {
          overflow:
            document.documentElement.scrollWidth > window.innerWidth + 1,
          buttonWidth: submitRect.width,
          buttonHeight: submitRect.height,
          formWidth: formRect.width,
          textComplete: submit.scrollWidth <= submit.clientWidth + 1,
        };
      });

      expect(metrics).not.toBeNull();
      expect(metrics!.overflow, `overflow at ${viewport.width}px`).toBe(false);
      expect(metrics!.buttonWidth).toBeLessThanOrEqual(metrics!.formWidth + 1);
      expect(metrics!.buttonHeight).toBeGreaterThan(40);
      expect(metrics!.textComplete).toBe(true);
    }
  });
});
