import {
  normalizeMediaType,
  resolveSameOriginAssetUrl,
} from "./og-image-contract";

export type SupportedIconMediaType =
  "image/svg+xml" | "image/png" | "image/x-icon" | "image/vnd.microsoft.icon";

export interface DeclaredIconLink {
  readonly href: string | null;
  readonly type: string | null;
}

export interface IconCheckTarget {
  readonly url: string;
  readonly declaredType: string | null;
}

type IconMediaFamily = "svg" | "png" | "ico";

const PNG_SIGNATURE_LENGTH = 8;
const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";

const ICO_HEADER_SIZE = 6;
const ICO_DIR_ENTRY_SIZE = 16;
const ICO_TYPE_ICON = 1;
const ICO_ENTRY_SIZE_OFFSET = 8;
const ICO_ENTRY_DATA_OFFSET = 12;

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

const SUPPORTED_ICON_MEDIA_TYPES = new Set<SupportedIconMediaType>([
  "image/svg+xml",
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

function isSupportedIconMediaType(
  mediaType: string,
): mediaType is SupportedIconMediaType {
  return SUPPORTED_ICON_MEDIA_TYPES.has(mediaType as SupportedIconMediaType);
}

function getIconMediaFamily(
  mediaType: SupportedIconMediaType,
): IconMediaFamily {
  if (mediaType === "image/svg+xml") {
    return "svg";
  }
  if (mediaType === "image/png") {
    return "png";
  }
  return "ico";
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,
    (match, token: string) => {
      const lower = token.toLowerCase();
      if (lower.startsWith("#x")) {
        const codePoint = Number.parseInt(lower.slice(2), 16);
        return Number.isNaN(codePoint)
          ? match
          : String.fromCodePoint(codePoint);
      }
      if (lower.startsWith("#")) {
        const codePoint = Number.parseInt(lower.slice(1), 10);
        return Number.isNaN(codePoint)
          ? match
          : String.fromCodePoint(codePoint);
      }
      return HTML_NAMED_ENTITIES[lower] ?? match;
    },
  );
}

function stripDelimitedBlocks(
  source: string,
  openToken: string,
  closeToken: string,
): string {
  const lower = source.toLowerCase();
  let output = "";
  let cursor = 0;

  while (cursor < source.length) {
    const start = lower.indexOf(openToken, cursor);
    if (start === -1) {
      output += source.slice(cursor);
      break;
    }
    output += source.slice(cursor, start);
    const end = lower.indexOf(closeToken, start + openToken.length);
    if (end === -1) {
      break;
    }
    cursor = end + closeToken.length;
  }

  return output;
}

function extractHeadOrDocument(html: string): string {
  const lower = html.toLowerCase();
  const headStart = lower.indexOf("<head");
  if (headStart === -1) {
    return html;
  }

  const nextChar = lower[headStart + 5] ?? "";
  if (nextChar !== ">" && !/\s/u.test(nextChar)) {
    return html;
  }

  const openTagEnd = html.indexOf(">", headStart + 5);
  if (openTagEnd === -1) {
    return html;
  }

  const headClose = lower.indexOf("</head>", openTagEnd + 1);
  if (headClose === -1) {
    return html;
  }

  return html.slice(openTagEnd + 1, headClose);
}

function findTagCloseIndex(html: string, startIndex: number): number {
  let quote: '"' | "'" | null = null;

  for (let index = startIndex; index < html.length; index += 1) {
    const char = html[index];
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") {
      return index;
    }
  }

  return -1;
}

function skipAsciiWhitespace(source: string, startIndex: number): number {
  let cursor = startIndex;
  while (cursor < source.length && /\s/u.test(source[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function readAttributeValue(
  source: string,
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } {
  const quote = source[startIndex];
  if (quote === '"' || quote === "'") {
    const closeIndex = source.indexOf(quote, startIndex + 1);
    if (closeIndex === -1) {
      return { value: source.slice(startIndex + 1), nextIndex: source.length };
    }
    return {
      value: source.slice(startIndex + 1, closeIndex),
      nextIndex: closeIndex + 1,
    };
  }

  let end = startIndex;
  while (end < source.length && !/[\s>]/u.test(source[end] ?? "")) {
    end += 1;
  }

  let rawValue = source.slice(startIndex, end);
  if (end === source.length && rawValue.endsWith("/")) {
    rawValue = rawValue.slice(0, -1);
  }
  return { value: rawValue, nextIndex: end };
}

function parseLinkAttributes(attributesSource: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let cursor = 0;

  while (cursor < attributesSource.length) {
    cursor = skipAsciiWhitespace(attributesSource, cursor);
    if (cursor >= attributesSource.length) {
      break;
    }
    if (attributesSource[cursor] === "/") {
      cursor += 1;
      continue;
    }

    const nameStart = cursor;
    while (
      cursor < attributesSource.length &&
      !/[\s=/>]/u.test(attributesSource[cursor] ?? "")
    ) {
      cursor += 1;
    }
    const name = attributesSource.slice(nameStart, cursor).toLowerCase();
    if (name.length === 0) {
      cursor += 1;
      continue;
    }

    cursor = skipAsciiWhitespace(attributesSource, cursor);
    let value = "";
    if (attributesSource[cursor] === "=") {
      cursor = skipAsciiWhitespace(attributesSource, cursor + 1);
      const parsed = readAttributeValue(attributesSource, cursor);
      value = decodeHtmlEntities(parsed.value);
      cursor = parsed.nextIndex;
    }

    if (!attributes.has(name)) {
      attributes.set(name, value);
    }
  }

  return attributes;
}

/**
 * 在不加载浏览器与任何子资源的前提下，从静态 HTML 文本解析 `<link rel~="icon">` 声明，
 * 忽略注释、`<script>` 与 `<style>` 中的非标签文本，并保留可选的 `type` 属性与查询串。
 */
export function extractIconLinksFromHtml(html: string): DeclaredIconLink[] {
  const headHtml = extractHeadOrDocument(html);
  const sanitized = stripDelimitedBlocks(
    stripDelimitedBlocks(
      stripDelimitedBlocks(headHtml, "<!--", "-->"),
      "<script",
      "</script>",
    ),
    "<style",
    "</style>",
  );

  const lower = sanitized.toLowerCase();
  const declaredLinks: DeclaredIconLink[] = [];
  let cursor = 0;

  while (cursor < sanitized.length) {
    const tagStart = lower.indexOf("<link", cursor);
    if (tagStart === -1) {
      break;
    }

    const afterTagName = sanitized[tagStart + 5] ?? "";
    if (
      afterTagName !== "" &&
      afterTagName !== ">" &&
      afterTagName !== "/" &&
      !/\s/u.test(afterTagName)
    ) {
      cursor = tagStart + 5;
      continue;
    }

    const tagClose = findTagCloseIndex(sanitized, tagStart + 5);
    if (tagClose === -1) {
      break;
    }

    const attributes = parseLinkAttributes(
      sanitized.slice(tagStart + 5, tagClose),
    );
    const relTokens = (attributes.get("rel") ?? "")
      .trim()
      .toLowerCase()
      .split(/\s+/u);

    if (relTokens.includes("icon")) {
      declaredLinks.push({
        href: attributes.has("href") ? (attributes.get("href") ?? "") : null,
        type: attributes.has("type") ? (attributes.get("type") ?? "") : null,
      });
    }

    cursor = tagClose + 1;
  }

  return declaredLinks;
}

function hasValidPngSignature(body: Buffer): boolean {
  return (
    body.length >= PNG_SIGNATURE_LENGTH &&
    body.subarray(0, PNG_SIGNATURE_LENGTH).toString("hex") === PNG_SIGNATURE_HEX
  );
}

/**
 * 校验真正的 ICO 文件头与目录表（ICONDIR + ICONDIRENTRY），
 * 拒绝 CUR 光标头、空目录或越界/截断的伪造载荷。
 */
function hasValidIcoSignature(body: Buffer): boolean {
  if (body.length < ICO_HEADER_SIZE + ICO_DIR_ENTRY_SIZE) {
    return false;
  }

  const reserved = body.readUInt16LE(0);
  const type = body.readUInt16LE(2);
  const count = body.readUInt16LE(4);
  const directoryEnd = ICO_HEADER_SIZE + count * ICO_DIR_ENTRY_SIZE;

  if (
    reserved !== 0 ||
    type !== ICO_TYPE_ICON ||
    count < 1 ||
    body.length < directoryEnd
  ) {
    return false;
  }

  for (let index = 0; index < count; index += 1) {
    const entryStart = ICO_HEADER_SIZE + index * ICO_DIR_ENTRY_SIZE;
    const bytesInRes = body.readUInt32LE(entryStart + ICO_ENTRY_SIZE_OFFSET);
    const imageOffset = body.readUInt32LE(entryStart + ICO_ENTRY_DATA_OFFSET);
    if (
      bytesInRes === 0 ||
      imageOffset < directoryEnd ||
      imageOffset + bytesInRes > body.length
    ) {
      return false;
    }
  }

  return true;
}

/**
 * 剥离合法的 XML 序言（BOM、XML 声明、注释与 `<!DOCTYPE svg ...>`），
 * 不放行 HTML 文档或把 `<svg` 夹在普通文本中的伪造响应。
 */
function stripSvgProlog(raw: string): string | null {
  let cursor = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;

  while (true) {
    cursor = cursor.trimStart();
    if (cursor.startsWith("<?")) {
      const end = cursor.indexOf("?>");
      if (end === -1) return null;
      cursor = cursor.slice(end + 2);
      continue;
    }
    if (cursor.startsWith("<!--")) {
      const end = cursor.indexOf("-->");
      if (end === -1) return null;
      cursor = cursor.slice(end + 3);
      continue;
    }
    if (cursor.toLowerCase().startsWith("<!doctype")) {
      if (!/^<!doctype\s+svg(?:\s|>)/iu.test(cursor)) {
        return null;
      }
      const end = cursor.indexOf(">");
      if (end === -1) return null;
      cursor = cursor.slice(end + 1);
      continue;
    }
    return cursor;
  }
}

function hasValidSvgSignature(body: Buffer): boolean {
  if (body.length === 0) {
    return false;
  }

  const trimmed = stripSvgProlog(body.toString("utf8"));
  if (trimmed === null || !/^<svg(?:\s|>|\/)/iu.test(trimmed)) {
    return false;
  }

  const openingTagEnd = trimmed.indexOf(">");
  if (openingTagEnd === -1) {
    return false;
  }

  const isSelfClosing = trimmed.slice(0, openingTagEnd).trimEnd().endsWith("/");
  return isSelfClosing || /<\/svg\s*>/iu.test(trimmed.slice(openingTagEnd + 1));
}

function hasValidIconBytes(
  mediaType: SupportedIconMediaType,
  body: Buffer,
): boolean {
  switch (mediaType) {
    case "image/png":
      return hasValidPngSignature(body);
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return hasValidIcoSignature(body);
    case "image/svg+xml":
      return hasValidSvgSignature(body);
    default:
      return false;
  }
}

function assertDeclaredTypeCompatible(
  declaredType: string,
  actualMediaType: SupportedIconMediaType,
): void {
  const normalizedDeclared = normalizeMediaType(declaredType);
  if (!isSupportedIconMediaType(normalizedDeclared)) {
    throw new Error(
      `Unsupported or malformed declared icon link[type] "${declaredType}" (normalized: "${normalizedDeclared}"). Expected image/svg+xml, image/png, image/x-icon, or image/vnd.microsoft.icon.`,
    );
  }

  if (
    getIconMediaFamily(normalizedDeclared) !==
    getIconMediaFamily(actualMediaType)
  ) {
    throw new Error(
      `Declared icon link[type] "${normalizedDeclared}" conflicts with served Content-Type "${actualMediaType}".`,
    );
  }
}

/**
 * 按严格归一化后的 MIME 类型与对应的真实文件头签名校验站点图标，
 * 支持 SVG、PNG 与 ICO；若 `<link>` 声明了可选的 `type` 属性，则同时校验其为受支持类型
 * 且与实际响应 MIME 兼容（允许 ICO 的 `image/x-icon` 与 `image/vnd.microsoft.icon` 别名互认）。
 */
export function assertValidIconResponse(
  contentType: string | undefined,
  body: Buffer,
  declaredType?: string | null,
): SupportedIconMediaType {
  const mediaType = normalizeMediaType(contentType);
  if (!isSupportedIconMediaType(mediaType)) {
    throw new Error(
      `Unsupported or malformed icon Content-Type "${contentType ?? ""}" (normalized: "${mediaType}"). Expected image/svg+xml, image/png, image/x-icon, or image/vnd.microsoft.icon.`,
    );
  }

  if (!hasValidIconBytes(mediaType, body)) {
    throw new Error(
      `Icon body signature does not match Content-Type "${mediaType}" (received ${body.length} bytes).`,
    );
  }

  if (declaredType !== undefined && declaredType !== null) {
    assertDeclaredTypeCompatible(declaredType, mediaType);
  }

  return mediaType;
}

/**
 * 解析页面实际声明的图标目标（若页面未声明 `<link rel~="icon">`，则回退检查 `/favicon.ico`），
 * 并在发起请求前强制限定为同源 HTTP(S) URL，保留可选的 `type` 声明且按 `(url, type)` 去重，
 * 确保同一 URL 上互相冲突的 `type` 声明不会被去重吞掉。
 */
export function resolveIconCheckTargets(
  declaredLinks: readonly DeclaredIconLink[],
  allowedOrigin: string,
): IconCheckTarget[] {
  if (declaredLinks.length === 0) {
    return [
      {
        url: resolveSameOriginAssetUrl("/favicon.ico", allowedOrigin),
        declaredType: null,
      },
    ];
  }

  const seen = new Set<string>();
  const targets: IconCheckTarget[] = [];

  for (const { href, type } of declaredLinks) {
    if (href === null || href.trim().length === 0) {
      throw new Error("Declared icon <link> href must not be empty.");
    }
    const url = resolveSameOriginAssetUrl(href, allowedOrigin);
    const dedupeKey = `${url}\0${type ?? ""}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    targets.push({ url, declaredType: type });
  }

  return targets;
}
