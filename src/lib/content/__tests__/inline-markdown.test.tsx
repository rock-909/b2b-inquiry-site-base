import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InlineMarkdown } from "@/lib/content/inline-markdown";

describe("InlineMarkdown", () => {
  it("renders plain text unchanged", () => {
    render(<p><InlineMarkdown text="Plain supplier copy." /></p>);
    expect(screen.getByText("Plain supplier copy.")).toBeInTheDocument();
  });

  it("renders bold segments", () => {
    render(<p><InlineMarkdown text="Keep **important details** visible." /></p>);
    expect(screen.getByText("important details")).toBeInTheDocument();
    expect(screen.getByText("important details").tagName).toBe("STRONG");
  });

  it("renders internal links as anchors", () => {
    render(
      <p>
        <InlineMarkdown text="See [how the business works](/about) for context." />
      </p>,
    );
    const link = screen.getByRole("link", { name: "how the business works" });
    expect(link).toHaveAttribute("href", "/about");
  });

  it("renders bold text around links in the same string", () => {
    render(
      <p>
        <InlineMarkdown text="**Full details** are in the [terms](/terms)." />
      </p>,
    );
    expect(screen.getByText("Full details").tagName).toBe("STRONG");
    expect(screen.getByRole("link", { name: "terms" })).toHaveAttribute(
      "href",
      "/terms",
    );
  });

  it("renders links nested inside bold segments", () => {
    render(
      <p>
        <InlineMarkdown text="**[Start your trade quote →](/contact)**" />
      </p>,
    );
    const link = screen.getByRole("link", {
      name: "Start your trade quote →",
    });
    expect(link).toHaveAttribute("href", "/contact");
    expect(link.closest("strong")).not.toBeNull();
    expect(screen.queryByText(/\*\*/)).not.toBeInTheDocument();
  });

  it("renders standard in-page anchor links natively without opening a new tab", () => {
    render(
      <p>
        <InlineMarkdown text="Jump to [常见问题](#page-faq), [heading](#shipping-lead-times), or **[中文标题](#中文标题)**." />
      </p>,
    );

    const faqLink = screen.getByRole("link", { name: "常见问题" });
    expect(faqLink).toHaveAttribute("href", "#page-faq");
    expect(faqLink).not.toHaveAttribute("target");
    expect(faqLink).not.toHaveAttribute("rel");

    const headingLink = screen.getByRole("link", { name: "heading" });
    expect(headingLink).toHaveAttribute("href", "#shipping-lead-times");
    expect(headingLink).not.toHaveAttribute("target");
    expect(headingLink).not.toHaveAttribute("rel");

    const boldAnchor = screen.getByRole("link", { name: "中文标题" });
    expect(boldAnchor).toHaveAttribute("href", "#中文标题");
    expect(boldAnchor.closest("strong")).not.toBeNull();
    expect(boldAnchor).not.toHaveAttribute("target");
    expect(boldAnchor).not.toHaveAttribute("rel");
  });

  it("leaves disallowed schemes, protocol-relative URLs, and invalid fragments as plain text", () => {
    render(
      <p>
        <InlineMarkdown text="[xss](javascript:alert(1)) [mail](mailto:sales@example.com) [data](data:text/html,hi) [proto](//evil.example/path) [empty](#) [bad](#foo:bar)" />
      </p>,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByText(/\[xss\]\(javascript:alert\(1\)\)/)).toBeInTheDocument();
    expect(screen.getByText(/\[proto\]\(\/\/evil\.example\/path\)/)).toBeInTheDocument();
    expect(screen.getByText(/\[empty\]\(#\)/)).toBeInTheDocument();
    expect(screen.getByText(/\[bad\]\(#foo:bar\)/)).toBeInTheDocument();
  });
});
