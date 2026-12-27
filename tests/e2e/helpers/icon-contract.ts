import {
  normalizeMediaType,
  resolveSameOriginAssetUrl,
} from "./og-image-contract";

export type SupportedIconMediaType =
  "image/svg+xml" | "image/png" | "image/x-icon" | "image/vnd.microsoft.icon";

const PNG_SIGNATURE_LENGTH = 8;
const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";

const ICO_HEADER_SIZE = 6;
const ICO_DIR_ENTRY_SIZE = 16;
const ICO_TYPE_ICON = 1;
const ICO_ENTRY_SIZE_OFFSET = 8;
const ICO_ENTRY_DATA_OFFSET = 12;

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

/**
 * 按严格归一化后的 MIME 类型与对应的真实文件头签名校验站点图标，
 * 支持 SVG、PNG 与 ICO；MIME 与字节签名不匹配或格式不支持时抛出异常。
 */
export function assertValidIconResponse(
  contentType: string | undefined,
  body: Buffer,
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

  return mediaType;
}

/**
 * 解析页面实际声明的图标地址（若页面未声明 `<link rel~="icon">`，则回退检查 `/favicon.ico`），
 * 并在发起请求前强制限定为同源 HTTP(S) URL，确保零跨源请求。
 */
export function resolveIconCheckUrls(
  declaredHrefs: readonly (string | null)[],
  allowedOrigin: string,
): string[] {
  if (declaredHrefs.length === 0) {
    return [resolveSameOriginAssetUrl("/favicon.ico", allowedOrigin)];
  }

  const uniqueUrls = new Set<string>();
  for (const rawHref of declaredHrefs) {
    if (rawHref === null || rawHref.trim().length === 0) {
      throw new Error("Declared icon <link> href must not be empty.");
    }
    uniqueUrls.add(resolveSameOriginAssetUrl(rawHref, allowedOrigin));
  }

  return [...uniqueUrls];
}
