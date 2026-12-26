import type { ReactNode } from "react";
import { Link } from "@/i18n/routing";
import { routing } from "@/i18n/routing-config";
import { createMarkdownLinkPattern } from "@/lib/content/inline-markdown-text";
import { resolvePublicStaticAssetHref } from "@/lib/navigation";

const BOLD_WRAPPER_LENGTH = 2;

// 末尾路径段带文件扩展名，例如 /downloads/catalog.pdf?v=2。
const PUBLIC_FILE_PATH = /^\/[^?#]*\.[a-z0-9]+(?:[?#]|$)/iu;

interface InlineMarkdownProps {
  readonly text: string;
}

type MarkdownLinkTarget =
  | { readonly kind: "anchor"; readonly href: string }
  | { readonly kind: "external"; readonly href: string }
  | { readonly kind: "localized"; readonly href: string }
  | { readonly kind: "raw-internal"; readonly href: string };

function extractNormalizedPathname(href: string): string {
  const queryOrHashIndex = href.search(/[?#]/u);
  const rawPathname =
    queryOrHashIndex === -1 ? href : href.slice(0, queryOrHashIndex);
  return rawPathname.replace(/\/+$/u, "") || "/";
}

function hasLocalePrefix(pathname: string): boolean {
  return routing.locales.some(
    (locale) => pathname === `/${locale}` || pathname.startsWith(`/${locale}/`),
  );
}

function isRegisteredInternalRoute(pathname: string): boolean {
  return Object.hasOwn(routing.pathnames, pathname);
}

function resolveMarkdownLinkTarget(href: string): MarkdownLinkTarget {
  if (href.startsWith("#")) {
    return { kind: "anchor", href };
  }

  if (!href.startsWith("/")) {
    return { kind: "external", href };
  }

  const normalizedPathname = extractNormalizedPathname(href);
  if (hasLocalePrefix(normalizedPathname)) {
    return { kind: "raw-internal", href };
  }

  // 先查仓库已注册路由，避免带点号的合法站内路由（如 /products/sample.v2）被误判为静态文件。
  if (isRegisteredInternalRoute(normalizedPathname)) {
    return { kind: "localized", href };
  }

  // 复用构建期 PUBLIC_ASSET_PATHS 清单识别真实 public/ 静态资源（含无扩展名文件），
  // 绕过 next-intl 语言前缀并输出规范化 manifest 路径（保留原 query 与 hash）。
  const staticAssetHref = resolvePublicStaticAssetHref(href);
  if (staticAssetHref !== null) {
    return { kind: "raw-internal", href: staticAssetHref };
  }

  if (PUBLIC_FILE_PATH.test(href)) {
    return { kind: "raw-internal", href };
  }

  return { kind: "localized", href };
}

function MarkdownLink({ href, label }: { href: string; label: string }) {
  const target = resolveMarkdownLinkTarget(href);

  if (target.kind === "localized") {
    return (
      <Link href={target.href} className="text-link" prefetch={false}>
        {label}
      </Link>
    );
  }

  // public/ 静态文件、已带语言前缀的路径与页内锚点不经 next-intl Link 重写；外链在新标签页打开。
  const isExternal = target.kind === "external";
  return (
    <a
      href={target.href}
      className="text-link"
      {...(isExternal && { target: "_blank", rel: "noopener noreferrer" })}
    >
      {label}
    </a>
  );
}

/** 渲染纯文本中的站内路径、页内锚点与 http(s) 链接。 */
function LinkifiedText({ text }: InlineMarkdownProps): ReactNode {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(createMarkdownLinkPattern())) {
    const [fullMatch, label = "", href = ""] = match;
    const { index } = match;

    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }

    nodes.push(<MarkdownLink key={`link-${index}`} href={href} label={label} />);

    lastIndex = index + fullMatch.length;
  }

  if (lastIndex === 0) {
    return text;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

/**
 * Bold splits first so `**[label](/path)**` nests cleanly; links are then
 * parsed inside each bold or plain segment.
 */
export function InlineMarkdown({ text }: InlineMarkdownProps): ReactNode {
  let cursor = 0;

  return text.split(/(\*\*[^*]+\*\*)/g).flatMap((part) => {
    const key = `${cursor}-${part}`;
    cursor += part.length;

    if (part.length === 0) {
      return [];
    }

    if (part.startsWith("**") && part.endsWith("**")) {
      const inner = part.slice(BOLD_WRAPPER_LENGTH, -BOLD_WRAPPER_LENGTH);
      return (
        <strong key={key} className="font-medium text-foreground">
          <LinkifiedText text={inner} />
        </strong>
      );
    }

    return <LinkifiedText key={key} text={part} />;
  });
}
