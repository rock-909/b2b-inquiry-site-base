import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import {
  READY_PUBLIC_LAUNCH_FIXTURE,
  type PublicLaunchFixture,
} from "./production-config-fixtures";
import { validateProductionConfig } from "../../../scripts/quality/checks/production-config.js";

function createPublicLaunchInput(
  publicLaunch: PublicLaunchFixture,
  wranglerProductionVars: Record<string, string> = {},
) {
  const rootDir = mkdtempSync(
    path.join(os.tmpdir(), "b2b-inquiry-production-nav-"),
  );
  const baseUrl = "https://reference-site.com";
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入本测试刚创建的临时目录
  writeFileSync(
    path.join(rootDir, "wrangler.jsonc"),
    JSON.stringify({
      name: "reference-site",
      env: {
        preview: {},
        production: {
          vars: {
            NEXT_PUBLIC_SITE_URL: baseUrl,
            NEXT_PUBLIC_BASE_URL: baseUrl,
            TURNSTILE_ALLOWED_HOSTS: new URL(baseUrl).hostname,
            ...wranglerProductionVars,
          },
        },
      },
    }),
  );
  return { rootDir, publicLaunch };
}

describe("validate-production-config navigation and footer structure guard", () => {
  it("accepts non-empty navigation groups and footer columns in strict public launch mode", () => {
    const input = createPublicLaunchInput({
      ...READY_PUBLIC_LAUNCH_FIXTURE,
      SINGLE_SITE_NAVIGATION: [
        { key: "home", href: "/", messageKey: "home" },
        {
          key: "solutions",
          messageKey: "language",
          groups: [
            {
              key: "series-a",
              messageKey: "siteDescription",
              links: [{ key: "item-1", href: "/series-a", messageKey: "home" }],
            },
          ],
        },
      ],
      SINGLE_SITE_FOOTER_COLUMNS: [
        {
          key: "navigation",
          links: [
            {
              key: "home",
              href: "/",
              translationKey: "footer.sections.navigation.home",
            },
          ],
        },
        {
          key: "support",
          links: [
            {
              key: "privacy",
              href: "/privacy",
              translationKey: "footer.sections.support.privacy",
            },
          ],
        },
      ],
    });

    const result = validateProductionConfig(
      {
        APP_ENV: "preview",
        NODE_ENV: "production",
        PUBLIC_LAUNCH_STRICT: "true",
      },
      input,
    );

    expect(
      result.errors.filter(
        (message) =>
          message.includes("SINGLE_SITE_NAVIGATION") ||
          message.includes("SINGLE_SITE_FOOTER_COLUMNS"),
      ),
    ).toEqual([]);
  });

  it("warns in content check mode and errors in strict mode for empty navigation groups and footer columns", () => {
    const input = createPublicLaunchInput({
      ...READY_PUBLIC_LAUNCH_FIXTURE,
      SINGLE_SITE_NAVIGATION: [
        { key: "empty-menu", messageKey: "language", groups: [] },
        {
          key: "mixed-menu",
          messageKey: "language",
          groups: [
            { key: "empty-group", messageKey: "siteDescription", links: [] },
            {
              key: "valid-group",
              messageKey: "home",
              links: [{ key: "l1", href: "/valid", messageKey: "home" }],
            },
          ],
        },
      ],
      SINGLE_SITE_FOOTER_COLUMNS: [
        { key: "navigation", links: [] },
        { key: "support", links: [] },
      ],
    });

    const warnResult = validateProductionConfig(
      {
        APP_ENV: "preview",
        NODE_ENV: "production",
        VALIDATE_PUBLIC_LAUNCH_CONTENT: "true",
      },
      input,
    );
    expect(warnResult.errors).toEqual([]);
    expect(warnResult.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('SINGLE_SITE_NAVIGATION item "empty-menu"'),
        expect.stringContaining(
          'SINGLE_SITE_NAVIGATION item "mixed-menu" group "empty-group"',
        ),
        expect.stringContaining(
          'SINGLE_SITE_FOOTER_COLUMNS column "navigation"',
        ),
        expect.stringContaining('SINGLE_SITE_FOOTER_COLUMNS column "support"'),
      ]),
    );

    const strictResult = validateProductionConfig(
      {
        APP_ENV: "preview",
        NODE_ENV: "production",
        PUBLIC_LAUNCH_STRICT: "true",
      },
      input,
    );
    expect(strictResult.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('SINGLE_SITE_NAVIGATION item "empty-menu"'),
        expect.stringContaining(
          'SINGLE_SITE_NAVIGATION item "mixed-menu" group "empty-group"',
        ),
        expect.stringContaining(
          'SINGLE_SITE_FOOTER_COLUMNS column "navigation"',
        ),
        expect.stringContaining('SINGLE_SITE_FOOTER_COLUMNS column "support"'),
      ]),
    );
  });

  it("allows an empty support footer column when NEXT_PUBLIC_GA_MEASUREMENT_ID enables CookieSettingsButton", () => {
    const input = createPublicLaunchInput({
      ...READY_PUBLIC_LAUNCH_FIXTURE,
      SINGLE_SITE_FOOTER_COLUMNS: [
        {
          key: "navigation",
          links: [
            {
              key: "home",
              href: "/",
              translationKey: "footer.sections.navigation.home",
            },
          ],
        },
        { key: "support", links: [] },
      ],
    });

    const result = validateProductionConfig(
      {
        APP_ENV: "preview",
        NODE_ENV: "production",
        PUBLIC_LAUNCH_STRICT: "true",
        NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-TEST123456",
      },
      input,
    );

    expect(
      result.errors.filter((message) =>
        message.includes("SINGLE_SITE_FOOTER_COLUMNS"),
      ),
    ).toEqual([]);
  });
});
