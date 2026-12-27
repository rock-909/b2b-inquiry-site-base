import { JSDOM } from "jsdom";
import {
  normalizeMediaType,
  resolveSameOriginAssetUrl,
} from "./og-image-contract";

export type SupportedIconMediaType =
  | "image/svg+xml"
  | "image/png"
  | "image/jpeg"
  | "image/x-icon"
  | "image/vnd.microsoft.icon";

export interface DeclaredIconLink {
  readonly href: string | null;
  readonly type: string | null;
}

export interface IconCheckTarget {
  readonly url: string;
  readonly declaredTypes: readonly SupportedIconMediaType[];
}

type IconMediaFamily = "svg" | "png" | "jpeg" | "ico";

const PNG_SIGNATURE_LENGTH = 8;
const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";
const JPEG_MIN_LENGTH = 6;
const JPEG_PREFIX_LENGTH = 3;
const JPEG_PREFIX_HEX = "ffd8ff";
const JPEG_EOI_LENGTH = 2;
const JPEG_EOI_HEX = "ffd9";
const JPEG_MARKER_PREFIX_BYTE = 0xff;

const ICO_HEADER_SIZE = 6;
const ICO_DIR_ENTRY_SIZE = 16;
const ICO_TYPE_ICON = 1;
const ICO_ENTRY_SIZE_OFFSET = 8;
const ICO_ENTRY_DATA_OFFSET = 12;

const SUPPORTED_ICON_MEDIA_TYPES = new Set<SupportedIconMediaType>([
  "image/svg+xml",
  "image/png",
  "image/jpeg",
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
  if (mediaType === "image/jpeg") {
    return "jpeg";
  }
  return "ico";
}

function normalizeDeclaredIconType(
  declaredType: string,
): SupportedIconMediaType {
  const normalizedDeclared = normalizeMediaType(declaredType);
  if (!isSupportedIconMediaType(normalizedDeclared)) {
    throw new Error(
      `Unsupported or malformed declared icon link[type] "${declaredType}" (normalized: "${normalizedDeclared}"). Expected image/svg+xml, image/png, image/jpeg, image/x-icon, or image/vnd.microsoft.icon.`,
    );
  }
  return normalizedDeclared;
}

/**
 * 使用惰性 `jsdom`（默认不执行脚本、不抓取任何外部子资源）解析真实 `document.head`
 * 下的 `<link rel~="icon">` 声明，自动忽略注释、`<script>`、`<style>`、`<body>`
 * 与 `<template>` 中的内容，并按标准 HTML 语义解码属性与查询串。
 */
export function extractIconLinksFromHtml(
  html: string,
  pageUrl = "http://localhost/",
): DeclaredIconLink[] {
  const dom = new JSDOM(html, { url: pageUrl });
  try {
    const declaredLinks: DeclaredIconLink[] = [];
    for (const link of dom.window.document.head.querySelectorAll("link")) {
      const relTokens = (link.getAttribute("rel") ?? "")
        .trim()
        .toLowerCase()
        .split(/\s+/u);
      if (relTokens.includes("icon")) {
        declaredLinks.push({
          href: link.getAttribute("href"),
          type: link.getAttribute("type"),
        });
      }
    }
    return declaredLinks;
  } finally {
    dom.window.close();
  }
}

function hasValidPngSignature(body: Buffer): boolean {
  return (
    body.length >= PNG_SIGNATURE_LENGTH &&
    body.subarray(0, PNG_SIGNATURE_LENGTH).toString("hex") === PNG_SIGNATURE_HEX
  );
}

/**
 * 校验 JPEG 文件头（SOI + 段标记前缀 `FF D8 FF`）、首个合法段标记（允许段标记前存在连续 `0xFF` 填充字节，
 * 且在末尾 2 字节 EOI 前存在非 `0x00` 标记字节）与文件尾（EOI `FF D9`），拒绝截断或非 JPEG 载荷。
 */
function hasValidJpegSignature(body: Buffer): boolean {
  if (
    body.length < JPEG_MIN_LENGTH ||
    body.subarray(0, JPEG_PREFIX_LENGTH).toString("hex") !== JPEG_PREFIX_HEX ||
    body.subarray(body.length - JPEG_EOI_LENGTH).toString("hex") !==
      JPEG_EOI_HEX
  ) {
    return false;
  }

  const eoiStart = body.length - JPEG_EOI_LENGTH;
  let markerTypeOffset = JPEG_PREFIX_LENGTH;
  while (
    markerTypeOffset < eoiStart &&
    body.readUInt8(markerTypeOffset) === JPEG_MARKER_PREFIX_BYTE
  ) {
    markerTypeOffset += 1;
  }

  return markerTypeOffset < eoiStart && body.readUInt8(markerTypeOffset) !== 0;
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
    case "image/jpeg":
      return hasValidJpegSignature(body);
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
  const normalizedDeclared = normalizeDeclaredIconType(declaredType);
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
 * 支持 SVG、PNG、JPEG 与 ICO；若 `<link>` 声明了一个或多个 `type` 属性，则逐一校验其为受支持类型
 * 且与实际响应 MIME 兼容（允许 ICO 的 `image/x-icon` 与 `image/vnd.microsoft.icon` 别名互认）。
 */
export function assertValidIconResponse(
  contentType: string | undefined,
  body: Buffer,
  declaredTypes?: string | readonly string[] | null,
): SupportedIconMediaType {
  const mediaType = normalizeMediaType(contentType);
  if (!isSupportedIconMediaType(mediaType)) {
    throw new Error(
      `Unsupported or malformed icon Content-Type "${contentType ?? ""}" (normalized: "${mediaType}"). Expected image/svg+xml, image/png, image/jpeg, image/x-icon, or image/vnd.microsoft.icon.`,
    );
  }

  if (!hasValidIconBytes(mediaType, body)) {
    throw new Error(
      `Icon body signature does not match Content-Type "${mediaType}" (received ${body.length} bytes).`,
    );
  }

  if (declaredTypes !== undefined && declaredTypes !== null) {
    const typesToCheck =
      typeof declaredTypes === "string" ? [declaredTypes] : declaredTypes;
    for (const declaredType of typesToCheck) {
      assertDeclaredTypeCompatible(declaredType, mediaType);
    }
  }

  return mediaType;
}

/**
 * 先独立校验每一条已声明的 `<link rel~="icon">`（非空 `href`、同源 HTTP(S) URL、
 * 显式声明 `type` 时禁止空值与不支持的 MIME），再按 URL 合并网络请求并保留该 URL 上
 * 所有已声明的 `type`，供抓取响应后逐一核对；仅当页面未声明任何图标链接时回退检查 `/favicon.ico`。
 */
export function resolveIconCheckTargets(
  declaredLinks: readonly DeclaredIconLink[],
  allowedOrigin: string,
): IconCheckTarget[] {
  if (declaredLinks.length === 0) {
    return [
      {
        url: resolveSameOriginAssetUrl("/favicon.ico", allowedOrigin),
        declaredTypes: [],
      },
    ];
  }

  const targetsByUrl = new Map<string, Set<SupportedIconMediaType>>();

  for (const { href, type } of declaredLinks) {
    if (href === null || href.trim().length === 0) {
      throw new Error("Declared icon <link> href must not be empty.");
    }
    const url = resolveSameOriginAssetUrl(href, allowedOrigin);
    const normalizedType =
      type === null ? null : normalizeDeclaredIconType(type);

    let declaredTypes = targetsByUrl.get(url);
    if (declaredTypes === undefined) {
      declaredTypes = new Set<SupportedIconMediaType>();
      targetsByUrl.set(url, declaredTypes);
    }
    if (normalizedType !== null) {
      declaredTypes.add(normalizedType);
    }
  }

  return Array.from(targetsByUrl, ([url, types]) => ({
    url,
    declaredTypes: [...types],
  }));
}
