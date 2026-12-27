import { render } from "@testing-library/react";
import { Children, isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { LegalPageShell } from "@/components/content/legal-page-shell";
import { JsonLdGraphScript } from "@/components/seo/json-ld-script";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import type { HeadingItem } from "@/lib/content/legal-page";
import { parseStaticMarkdownBlocks } from "@/lib/content/static-markdown-blocks";

const { defaultLocale } = LOCALES_CONFIG;

vi.mock("@/config/single-site", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/single-site")>();
  return {
    ...actual,
    SINGLE_SITE_CONFIG: {
      ...actual.SINGLE_SITE_CONFIG,
      baseUrl: "https://www.example.com",
    },
  };
});

// 与具体业务文案无关的最小 Markdown 样本：同时包含多个二级标题（触发目录边栏）与宽表格。
const PRINT_CONTRACT_MARKDOWN = `
## Section Alpha

Reference paragraph for print layout verification.

| Col 1 | Col 2 | Col 3 | Col 4 | Col 5 |
| --- | --- | --- | --- | --- |
| Alpha-1 | Beta-2 | Gamma-3 | Delta-4 | Epsilon-5 |

## Section Beta

Second section paragraph to keep the table of contents populated.
`;

async function renderLegalShellWithTocAndTable() {
  const blocks = parseStaticMarkdownBlocks(PRINT_CONTRACT_MARKDOWN);
  const headings: HeadingItem[] = blocks
    .filter((block) => block.kind === "heading")
    .map((block) => ({
      level: block.level === "h2" ? (2 as const) : (3 as const),
      text: block.displayText,
      id: block.id,
    }));

  const shell = (await LegalPageShell({
    metadata: {
      title: "Print Contract Sample",
      slug: "print-contract-sample",
      publishedAt: "2026-01-01",
    },
    blocks,
    headings,
    locale: defaultLocale,
    pagePath: "/print-contract-sample",
  })) as ReactElement<{ children: ReactElement[] }>;

  const [jsonLd, body] = Children.toArray(shell.props.children).filter(
    isValidElement,
  ) as [ReactElement<Parameters<typeof JsonLdGraphScript>[0]>, ReactElement];
  expect(jsonLd.type).toBe(JsonLdGraphScript);

  return render(
    <>
      {await JsonLdGraphScript(jsonLd.props)}
      {body}
    </>,
  );
}

describe("LegalPageShell and renderStaticMarkdownBlocks print contract", () => {
  it("applies print:hidden to TOC aside, print:block to layout wrapper, and print:overflow-visible to scrollable tables", async () => {
    const { container } = await renderLegalShellWithTocAndTable();

    const tocAside = container.querySelector("aside");
    expect(tocAside).not.toBeNull();
    expect(tocAside).toHaveClass("print:hidden");
    expect(tocAside?.querySelectorAll("nav a")).toHaveLength(2);

    const layoutWrapper = tocAside?.parentElement ?? null;
    expect(layoutWrapper).not.toBeNull();
    expect(layoutWrapper).toHaveClass("print:block");

    const scrollableTable = container.querySelector<HTMLElement>(
      '[data-scrollable-table="true"]',
    );
    expect(scrollableTable).not.toBeNull();
    expect(scrollableTable).toHaveClass("overflow-x-auto");
    expect(scrollableTable).toHaveClass("print:overflow-visible");
    expect(scrollableTable?.querySelector("table")).not.toBeNull();

    const scrollFadeCue =
      scrollableTable?.parentElement?.querySelector<HTMLElement>(
        '[aria-hidden="true"]',
      ) ?? null;
    expect(scrollFadeCue).not.toBeNull();
    expect(scrollFadeCue).toHaveClass("print:hidden");
  });
});
