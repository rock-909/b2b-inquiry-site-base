import React from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineMarkdown } from "@/lib/content/inline-markdown";

// 独立且自洽的双语合成路由夹具（locales/pathnames/mock Link 保持一致，不依赖派生站实际语言配置），
// 确保单语派生站（如 en-only）下仍能完整验证语言前缀、注册 dotted 路由、静态文件与页内锚点分支。
vi.mock("@/i18n/routing", () => ({
  Link: ({
    href,
    children,
    prefetch: _prefetch,
    ...props
  }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a href={`/es${href}`} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/i18n/routing-config", () => ({
  routing: {
    locales: ["en", "es"] as const,
    defaultLocale: "en" as const,
    localePrefix: "as-needed" as const,
    pathnames: {
      "/": "/",
      "/about": "/about",
      "/contact": "/contact",
      "/products/sample.v2": "/products/sample.v2",
    },
  },
}));

describe("InlineMarkdown links on a Spanish page", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the locale prefix on page links", () => {
    render(<p><InlineMarkdown text="See [about us](/about)." /></p>);
    expect(screen.getByRole("link", { name: "about us" })).toHaveAttribute(
      "href",
      "/es/about",
    );
  });

  it("keeps the locale prefix on registered dotted internal routes", () => {
    render(
      <p>
        <InlineMarkdown text="Inspect [Sample v2](/products/sample.v2), [Sample v2 query](/products/sample.v2?foo=bar#baz), and [Sample v2 slash](/products/sample.v2/)." />
      </p>,
    );
    expect(screen.getByRole("link", { name: "Sample v2" })).toHaveAttribute(
      "href",
      "/es/products/sample.v2",
    );
    expect(
      screen.getByRole("link", { name: "Sample v2 query" }),
    ).toHaveAttribute("href", "/es/products/sample.v2?foo=bar#baz");
    expect(
      screen.getByRole("link", { name: "Sample v2 slash" }),
    ).toHaveAttribute("href", "/es/products/sample.v2/");
  });

  // public/ files are only served unprefixed; /es/catalog.pdf is a 404.
  it("links public files without the locale prefix", () => {
    render(
      <p>
        <InlineMarkdown text="Download the [catalog](/downloads/catalog.pdf), [specs](/specs.pdf?v=2#page=3), or [datasheet](/files/datasheet.v2.pdf)." />
      </p>,
    );
    const catalog = screen.getByRole("link", { name: "catalog" });
    expect(catalog).toHaveAttribute("href", "/downloads/catalog.pdf");
    expect(catalog).not.toHaveAttribute("target");

    const specs = screen.getByRole("link", { name: "specs" });
    expect(specs).toHaveAttribute("href", "/specs.pdf?v=2#page=3");
    expect(specs).not.toHaveAttribute("target");

    const datasheet = screen.getByRole("link", { name: "datasheet" });
    expect(datasheet).toHaveAttribute("href", "/files/datasheet.v2.pdf");
    expect(datasheet).not.toHaveAttribute("target");
  });

  it("preserves already-locale-prefixed paths without double-prefixing", () => {
    render(
      <p>
        <InlineMarkdown text="Visit [Spanish home](/es), [Spanish contact](/es/contact?foo=bar#baz), or [Spanish v2](/es/products/sample.v2?tab=1#specs)." />
      </p>,
    );
    const esHome = screen.getByRole("link", { name: "Spanish home" });
    expect(esHome).toHaveAttribute("href", "/es");
    expect(esHome).not.toHaveAttribute("target");

    const esContact = screen.getByRole("link", { name: "Spanish contact" });
    expect(esContact).toHaveAttribute("href", "/es/contact?foo=bar#baz");
    expect(esContact).not.toHaveAttribute("target");

    const esV2 = screen.getByRole("link", { name: "Spanish v2" });
    expect(esV2).toHaveAttribute("href", "/es/products/sample.v2?tab=1#specs");
    expect(esV2).not.toHaveAttribute("target");
  });

  it("keeps in-page anchors unprefixed and in the same tab", () => {
    render(
      <p>
        <InlineMarkdown text="See [FAQ](#page-faq) for details." />
      </p>,
    );
    const faq = screen.getByRole("link", { name: "FAQ" });
    expect(faq).toHaveAttribute("href", "#page-faq");
    expect(faq).not.toHaveAttribute("target");
    expect(faq).not.toHaveAttribute("rel");
  });

  it("links external urls in a new tab without leaking the opener", () => {
    render(
      <p>
        <InlineMarkdown text="Verified by the [certification body](https://example.com/cert)." />
      </p>,
    );
    const link = screen.getByRole("link", { name: "certification body" });
    expect(link).toHaveAttribute("href", "https://example.com/cert");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByText(/\]\(/)).not.toBeInTheDocument();
  });

  it("resolves extensionless and encoded public manifest assets without locale prefix while preserving query and hash", () => {
    vi.stubEnv(
      "PUBLIC_ASSET_PATHS",
      JSON.stringify([
        "/downloads/catalog",
        "/downloads/cat%C3%A1logo",
        "/products/sample.v2",
      ]),
    );

    render(
      <p>
        <InlineMarkdown text="Get [extensionless catalog](/downloads/catalog?dl=1#sec), [encoded catalog](/downloads/%63atalog?dl=2#top), [non-ascii catalog](/downloads/catálogo?lang=es#p1), [registered dotted route](/products/sample.v2?tab=1#specs), [missing extensionless](/downloads/not-a-file?dl=1#sec), and [regular about](/about?ref=md#intro)." />
      </p>,
    );

    const extensionless = screen.getByRole("link", {
      name: "extensionless catalog",
    });
    expect(extensionless).toHaveAttribute("href", "/downloads/catalog?dl=1#sec");
    expect(extensionless).not.toHaveAttribute("target");
    expect(extensionless).not.toHaveAttribute("rel");

    const encoded = screen.getByRole("link", { name: "encoded catalog" });
    expect(encoded).toHaveAttribute("href", "/downloads/catalog?dl=2#top");
    expect(encoded).not.toHaveAttribute("target");

    const nonAscii = screen.getByRole("link", { name: "non-ascii catalog" });
    expect(nonAscii).toHaveAttribute(
      "href",
      "/downloads/cat%C3%A1logo?lang=es#p1",
    );
    expect(nonAscii).not.toHaveAttribute("target");

    // 已注册站内路由（含带点号 slug）优先级高于公共静态资源清单。
    expect(
      screen.getByRole("link", { name: "registered dotted route" }),
    ).toHaveAttribute("href", "/es/products/sample.v2?tab=1#specs");

    // 未在清单中的无扩展名路径仍按本地化内部链接处理。
    expect(
      screen.getByRole("link", { name: "missing extensionless" }),
    ).toHaveAttribute("href", "/es/downloads/not-a-file?dl=1#sec");

    expect(
      screen.getByRole("link", { name: "regular about" }),
    ).toHaveAttribute("href", "/es/about?ref=md#intro");
  });

  it("does not treat path traversal or unsafe asset-like paths as verified static assets", () => {
    vi.stubEnv("PUBLIC_ASSET_PATHS", JSON.stringify(["/downloads/catalog"]));

    render(
      <p>
        <InlineMarkdown
          text={
            "Check [traversal](/downloads/../downloads/catalog) and [encoded traversal](/downloads/%2e%2e/downloads/catalog) and [backslash](/downloads\\catalog)."
          }
        />
      </p>,
    );

    expect(screen.getByRole("link", { name: "traversal" })).toHaveAttribute(
      "href",
      "/es/downloads/../downloads/catalog",
    );
    expect(
      screen.getByRole("link", { name: "encoded traversal" }),
    ).toHaveAttribute("href", "/es/downloads/%2e%2e/downloads/catalog");
    expect(screen.getByRole("link", { name: "backslash" })).toHaveAttribute(
      "href",
      "/es/downloads\\catalog",
    );
  });
});
