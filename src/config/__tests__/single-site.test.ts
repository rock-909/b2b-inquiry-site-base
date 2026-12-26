import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertLogoFileExists,
  assertValidSiteConfig,
} from "@/config/site-config-schema";
import { SINGLE_SITE_CONFIG } from "@/config/single-site";

describe("single-site", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/env");
    vi.resetModules();
  });

  it("ignores the localhost dev default in production and falls back to a valid HTTPS origin", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
      env: {
        NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
        NEXT_PUBLIC_SITE_URL: undefined,
      },
      runtimeEnv: {
        NEXT_PUBLIC_BASE_URL: undefined,
        NEXT_PUBLIC_SITE_URL: undefined,
      },
      getRuntimeEnvString: () => undefined,
      isRuntimeProduction: () => true,
    }));

    const { SINGLE_SITE_CONFIG: prodConfig } =
      await import("@/config/single-site");

    expect(prodConfig.baseUrl).not.toBe("http://localhost:3000");
    expect(prodConfig.baseUrl).toMatch(/^https:\/\/[^/]+$/u);
    expect(new URL(prodConfig.baseUrl).hostname).not.toBe("localhost");
  });

  it("keeps localhost when not running in production", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
      env: {
        NEXT_PUBLIC_BASE_URL: "http://localhost:3000/",
        NEXT_PUBLIC_SITE_URL: undefined,
      },
      runtimeEnv: {
        NEXT_PUBLIC_BASE_URL: undefined,
        NEXT_PUBLIC_SITE_URL: undefined,
      },
      getRuntimeEnvString: () => undefined,
      isRuntimeProduction: () => false,
    }));

    const { SINGLE_SITE_CONFIG: devConfig } =
      await import("@/config/single-site");

    expect(devConfig.baseUrl).toBe("http://localhost:3000");
  });

  it("drops a trailing slash from the configured site URL", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
      env: { NEXT_PUBLIC_SITE_URL: "https://acme-example.com/" },
      runtimeEnv: { NEXT_PUBLIC_SITE_URL: "https://acme-example.com/" },
      getRuntimeEnvString: () => undefined,
      isRuntimeProduction: () => true,
    }));

    const { SINGLE_SITE_CONFIG } = await import("@/config/single-site");

    expect(SINGLE_SITE_CONFIG.baseUrl).toBe("https://acme-example.com");
  });

  // workerd 顶层加载模块时 Date 为 epoch 0；校验不能依赖加载时的当前年份。
  it("accepts a real founding year when the schema loads with the clock at epoch 0", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      vi.resetModules();
      const { assertValidSiteConfig: assertAtEpoch } =
        await import("@/config/site-config-schema");

      expect(() =>
        assertAtEpoch({
          ...SINGLE_SITE_CONFIG,
          company: { name: "Acme", established: 2004 },
        }),
      ).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts the template config and rejects malformed identity values", () => {
    expect(() => assertValidSiteConfig(SINGLE_SITE_CONFIG)).not.toThrow();
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        social: { twitter: "javascript:alert(1)" },
      }),
    ).toThrow(/twitter/u);
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        contact: { email: "sales@acme.com", phone: "call me" },
      }),
    ).toThrow(/phone/u);
    // wa.me 需要国家码：本地格式号码会生成打不通的链接。
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        contact: { email: "sales@acme.com", whatsapp: "600 123 456" },
      }),
    ).toThrow(/whatsapp/u);
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        contact: { email: "sales@acme.com", whatsapp: "+34 600 123 456" },
      }),
    ).not.toThrow();
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        company: { name: "Acme", established: 9999 },
      }),
    ).toThrow(/established/u);
    const logo = {
      status: "ready",
      horizontal: "/logo.svg",
      width: 240,
      height: 72,
    };
    const withLogo = (overrides: object) => ({
      ...SINGLE_SITE_CONFIG,
      brandAssets: {
        ...SINGLE_SITE_CONFIG.brandAssets,
        logo: { ...logo, ...overrides },
      },
    });
    expect(() => assertValidSiteConfig(withLogo({}))).not.toThrow();
    expect(() =>
      assertValidSiteConfig(withLogo({ invertInDark: false })),
    ).not.toThrow();
    expect(() =>
      assertValidSiteConfig(withLogo({ invertInDark: true })),
    ).not.toThrow();
    // 非布尔值配置必须被 schema 拒绝，避免拼写或类型错误静默失效。
    expect(() =>
      assertValidSiteConfig(withLogo({ invertInDark: "false" })),
    ).toThrow(/invertInDark/u);
    expect(() => assertValidSiteConfig(withLogo({ invertInDark: 0 }))).toThrow(
      /invertInDark/u,
    );
    expect(() =>
      assertValidSiteConfig(withLogo({ status: "pending" })),
    ).not.toThrow();
    expect(() =>
      assertValidSiteConfig(
        withLogo({ horizontal: "//evil.example/logo.svg" }),
      ),
    ).toThrow(/horizontal/u);
    expect(() => assertValidSiteConfig(withLogo({ width: 0 }))).toThrow(
      /width/u,
    );
  });

  it("rejects a ready logo whose file is missing from the built public assets", () => {
    const withLogo = {
      brandAssets: {
        logo: { status: "ready", horizontal: "/logo.svg" },
      },
    };
    expect(() => assertLogoFileExists(withLogo, ["/logo.svg"])).not.toThrow();
    expect(() =>
      assertLogoFileExists(withLogo, ["/opengraph-image.png"]),
    ).toThrow(/"\/logo\.svg" does not exist in public\//u);
    const withNonAsciiLogo = {
      brandAssets: {
        logo: { status: "ready", horizontal: "/品牌 logo.svg?v=2#mark" },
      },
    };
    expect(() =>
      assertLogoFileExists(withNonAsciiLogo, [
        "/%E5%93%81%E7%89%8C%20logo.svg",
      ]),
    ).not.toThrow();
    expect(() => assertLogoFileExists(withNonAsciiLogo, ["/logo.svg"])).toThrow(
      /does not exist in public\//u,
    );
    expect(() =>
      assertLogoFileExists(
        { brandAssets: { logo: { status: "pending" } } },
        [],
      ),
    ).not.toThrow();
  });

  it("rejects whitespace-only identity text and unsafe brand asset URLs", () => {
    expect(() =>
      assertValidSiteConfig({ ...SINGLE_SITE_CONFIG, name: "   " }),
    ).toThrow(/name/u);
    expect(() =>
      assertValidSiteConfig({
        ...SINGLE_SITE_CONFIG,
        seo: { ...SINGLE_SITE_CONFIG.seo, defaultDescription: " " },
      }),
    ).toThrow(/defaultDescription/u);
    const withAssets = (overrides: object) => ({
      ...SINGLE_SITE_CONFIG,
      brandAssets: { ...SINGLE_SITE_CONFIG.brandAssets, ...overrides },
    });
    expect(() =>
      assertValidSiteConfig(withAssets({ ogImage: "javascript:alert(1)" })),
    ).toThrow(/ogImage/u);
    expect(() =>
      assertValidSiteConfig(withAssets({ favicon: "//evil.example/icon.svg" })),
    ).toThrow(/favicon/u);
    expect(() =>
      assertValidSiteConfig(
        withAssets({ ogImage: "https://cdn.acme-industrial.com/og.png" }),
      ),
    ).not.toThrow();
  });
});
