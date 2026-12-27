import { describe, expect, it } from "vitest";
import {
  assertValidIconResponse,
  extractIconLinksFromHtml,
  resolveIconCheckTargets,
} from "../e2e/helpers/icon-contract";

const VALID_PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
// 最小可被 Chromium createImageBitmap 正常解码的 1x1 基线 JFIF JPEG（286 字节，SOI FF D8 FF E0 ... EOI FF D9）。
const VALID_JPEG_BYTES = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJYAsZ//2Q==",
  "base64",
);
const VALID_SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>',
  "utf8",
);
const VALID_SVG_WITH_PROLOG_BYTES = Buffer.from(
  '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- brand icon -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"/>',
  "utf8",
);

/** 构造最小合法 ICO 字节流（ICONDIR + 1 条 ICONDIRENTRY + 内嵌 PNG 载荷）。 */
function createValidIcoBytes(payload: Buffer = VALID_PNG_BYTES): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry.writeUInt8(16, 0); // width
  entry.writeUInt8(16, 1); // height
  entry.writeUInt8(0, 2); // color count
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(payload.length, 8); // bytes in res
  entry.writeUInt32LE(header.length + entry.length, 12); // image offset

  return Buffer.concat([header, entry, payload]);
}

const VALID_ICO_BYTES = createValidIcoBytes();

describe("icon-contract helper", () => {
  describe("assertValidIconResponse", () => {
    it("accepts valid SVG, PNG, JPEG, and ICO responses with exact normalized MIME types", () => {
      expect(assertValidIconResponse("image/svg+xml", VALID_SVG_BYTES)).toBe(
        "image/svg+xml",
      );
      expect(
        assertValidIconResponse(
          "IMAGE/SVG+XML; charset=utf-8",
          VALID_SVG_WITH_PROLOG_BYTES,
        ),
      ).toBe("image/svg+xml");
      expect(assertValidIconResponse("image/png", VALID_PNG_BYTES)).toBe(
        "image/png",
      );
      expect(
        assertValidIconResponse("Image/PNG; charset=binary", VALID_PNG_BYTES),
      ).toBe("image/png");
      expect(assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES)).toBe(
        "image/jpeg",
      );
      expect(
        assertValidIconResponse("IMAGE/JPEG; charset=binary", VALID_JPEG_BYTES),
      ).toBe("image/jpeg");
      expect(assertValidIconResponse("image/x-icon", VALID_ICO_BYTES)).toBe(
        "image/x-icon",
      );
      expect(
        assertValidIconResponse("image/vnd.microsoft.icon", VALID_ICO_BYTES),
      ).toBe("image/vnd.microsoft.icon");
    });

    it("rejects unsupported or malformed MIME types even when body bytes are valid", () => {
      expect(() =>
        assertValidIconResponse("image/svg+xml-extra", VALID_SVG_BYTES),
      ).toThrow(/Unsupported or malformed icon Content-Type/u);
      expect(() =>
        assertValidIconResponse("image/webp", VALID_PNG_BYTES),
      ).toThrow(/Unsupported or malformed icon Content-Type/u);
      expect(() =>
        assertValidIconResponse("text/html; charset=utf-8", VALID_SVG_BYTES),
      ).toThrow(/Unsupported or malformed icon Content-Type/u);
      expect(() => assertValidIconResponse(undefined, VALID_ICO_BYTES)).toThrow(
        /Unsupported or malformed icon Content-Type/u,
      );
    });

    it("rejects MIME-to-signature mismatches across SVG, PNG, JPEG, and ICO", () => {
      expect(() =>
        assertValidIconResponse("image/png", VALID_SVG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/svg+xml", VALID_PNG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", VALID_PNG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", VALID_SVG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse(
          "image/jpeg",
          Buffer.from("plain text", "utf8"),
        ),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", Buffer.from("ffd8", "hex")),
      ).toThrow(/signature does not match/u);
      // 仅含 FF D8 FF 或缺少 EOI（FF D9）的截断 JPEG 必须失败。
      expect(() =>
        assertValidIconResponse("image/jpeg", Buffer.from("ffd8ff", "hex")),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse(
          "image/jpeg",
          Buffer.from("ffd8ffe000104a464946", "hex"),
        ),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", Buffer.from("ffd8ffd9", "hex")),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_JPEG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/x-icon", VALID_PNG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_ICO_BYTES),
      ).toThrow(/signature does not match/u);
    });

    it("accepts valid 0xFF marker fill bytes before the first JPEG marker and rejects fill-only or 0x00 marker payloads", () => {
      // 在首个段标记类型（0xE0）前插入单个或多个合法 0xFF 填充字节（FF D8 FF FF E0 ... / FF D8 FF FF FF E0 ...）。
      const jpegWithSingleFillByte = Buffer.concat([
        VALID_JPEG_BYTES.subarray(0, 3),
        Buffer.from([0xff]),
        VALID_JPEG_BYTES.subarray(3),
      ]);
      const jpegWithMultipleFillBytes = Buffer.concat([
        VALID_JPEG_BYTES.subarray(0, 3),
        Buffer.from([0xff, 0xff]),
        VALID_JPEG_BYTES.subarray(3),
      ]);

      expect(
        assertValidIconResponse("image/jpeg", jpegWithSingleFillByte),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse(
          "image/jpeg",
          jpegWithSingleFillByte,
          "image/jpeg",
        ),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse("image/jpeg", jpegWithMultipleFillBytes),
      ).toBe("image/jpeg");

      // EOI 前仅剩 0xFF 填充字节、没有任何合法段标记字节时必须失败。
      expect(() =>
        assertValidIconResponse(
          "image/jpeg",
          Buffer.from("ffd8ffffffd9", "hex"),
        ),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", Buffer.from("ffd8ffffd9", "hex")),
      ).toThrow(/signature does not match/u);

      // 填充字节后紧跟非段标记字节 0x00（无论是否带额外填充）时必须失败。
      expect(() =>
        assertValidIconResponse(
          "image/jpeg",
          Buffer.from("ffd8ff000102ffd9", "hex"),
        ),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse(
          "image/jpeg",
          Buffer.from("ffd8ffff000102ffd9", "hex"),
        ),
      ).toThrow(/signature does not match/u);
    });

    it("rejects HTML documents or arbitrary text that merely embed <svg>", () => {
      const htmlWithInlineSvg = Buffer.from(
        "<!DOCTYPE html><html><body><svg></svg></body></html>",
        "utf8",
      );
      const plainTextWithSvg = Buffer.from("error: <svg></svg>", "utf8");
      const truncatedSvg = Buffer.from(
        "<svg xmlns='http://www.w3.org/2000/svg'",
        "utf8",
      );

      expect(() =>
        assertValidIconResponse("image/svg+xml", htmlWithInlineSvg),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/svg+xml", plainTextWithSvg),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/svg+xml", truncatedSvg),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/svg+xml", Buffer.alloc(0)),
      ).toThrow(/signature does not match/u);
    });

    it("rejects malformed, CUR-typed, or truncated ICO payloads", () => {
      // CUR 光标头（type=2）不应按 ICO 放行。
      const curBytes = Buffer.from(VALID_ICO_BYTES);
      curBytes.writeUInt16LE(2, 2);
      expect(() => assertValidIconResponse("image/x-icon", curBytes)).toThrow(
        /signature does not match/u,
      );

      // 目录项声明的字节长度超出实际响应体长度。
      const truncatedIco = VALID_ICO_BYTES.subarray(
        0,
        VALID_ICO_BYTES.length - 4,
      );
      expect(() =>
        assertValidIconResponse("image/vnd.microsoft.icon", truncatedIco),
      ).toThrow(/signature does not match/u);

      // 仅含 6 字节文件头、缺少目录表。
      expect(() =>
        assertValidIconResponse("image/x-icon", VALID_ICO_BYTES.subarray(0, 6)),
      ).toThrow(/signature does not match/u);
    });

    it("validates optional link[type] against supported icon MIME types and served Content-Type", () => {
      expect(
        assertValidIconResponse("image/png", VALID_PNG_BYTES, "image/png"),
      ).toBe("image/png");
      expect(
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, "image/jpeg"),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, "IMAGE/JPEG"),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, null),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, undefined),
      ).toBe("image/jpeg");
      expect(
        assertValidIconResponse(
          "image/svg+xml; charset=utf-8",
          VALID_SVG_BYTES,
          "IMAGE/SVG+XML",
        ),
      ).toBe("image/svg+xml");
      // ICO 的 image/x-icon 与 image/vnd.microsoft.icon 别名应互认。
      expect(
        assertValidIconResponse(
          "image/vnd.microsoft.icon",
          VALID_ICO_BYTES,
          "image/x-icon",
        ),
      ).toBe("image/vnd.microsoft.icon");
      expect(
        assertValidIconResponse(
          "image/x-icon",
          VALID_ICO_BYTES,
          "image/vnd.microsoft.icon",
        ),
      ).toBe("image/x-icon");

      // 即使响应头和字节都是合法 PNG，冲突的 link[type] 也必须失败。
      expect(() =>
        assertValidIconResponse("image/png", VALID_PNG_BYTES, "text/plain"),
      ).toThrow(/Unsupported or malformed declared icon link\[type\]/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_PNG_BYTES, ""),
      ).toThrow(/Unsupported or malformed declared icon link\[type\]/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_PNG_BYTES, "image/svg+xml"),
      ).toThrow(/conflicts with served Content-Type/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, "image/png"),
      ).toThrow(/conflicts with served Content-Type/u);
      expect(() =>
        assertValidIconResponse("image/jpeg", VALID_JPEG_BYTES, "text/plain"),
      ).toThrow(/Unsupported or malformed declared icon link\[type\]/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_PNG_BYTES, "image/jpeg"),
      ).toThrow(/conflicts with served Content-Type/u);
      expect(() =>
        assertValidIconResponse("image/x-icon", VALID_ICO_BYTES, "image/png"),
      ).toThrow(/conflicts with served Content-Type/u);
      // 同一 URL 上的多个声明 type 逐一核对：ICO 别名组合放行，冲突组合失败。
      expect(
        assertValidIconResponse("image/vnd.microsoft.icon", VALID_ICO_BYTES, [
          "image/x-icon",
          "image/vnd.microsoft.icon",
        ]),
      ).toBe("image/vnd.microsoft.icon");
      expect(() =>
        assertValidIconResponse("image/png", VALID_PNG_BYTES, [
          "image/png",
          "image/svg+xml",
        ]),
      ).toThrow(/conflicts with served Content-Type/u);
    });
  });

  describe("extractIconLinksFromHtml", () => {
    it("extracts icon and shortcut icon links with query strings, entity decoding, and case-insensitive attributes", () => {
      const html = `<!doctype html>
<html>
  <HEAD>
    <!-- <link rel="icon" href="/commented.png" type="image/png"> -->
    <script>const fake = '<link rel="icon" href="/from-script.png">';</script>
    <style>/* <link rel="icon" href="/from-style.png"> */</style>
    <template><link rel="icon" href="/from-template.png" type="image/png"></template>
    <link rel="stylesheet" href="/styles.css">
    <link rel="apple-touch-icon" href="/apple.png">
    <link rel="mask-icon" href="/mask.svg">
    <link rel="icon" href="/icon.svg?v=1&amp;rev=2" sizes="any" type="image/svg+xml"/>
    <link rel="icon" href="/icon.jpg?v=3&amp;rev=4" type="image/jpeg">
    <link rel="icon" href="/icon.jpeg?build=7">
    <link rel="icon" href="/icon.jpg">
    <LINK REL="SHORTCUT ICON" HREF='/favicon.ico?build=42' TYPE=image/x-icon title="a > b">
    <link rel="icon" type="image/png">
  </HEAD>
  <body>
    <link rel="icon" href="/body-ignored.png">
  </body>
</html>`;

      expect(extractIconLinksFromHtml(html, "http://localhost:3000/")).toEqual([
        { href: "/icon.svg?v=1&rev=2", type: "image/svg+xml" },
        { href: "/icon.jpg?v=3&rev=4", type: "image/jpeg" },
        { href: "/icon.jpeg?build=7", type: null },
        { href: "/icon.jpg", type: null },
        { href: "/favicon.ico?build=42", type: "image/x-icon" },
        { href: null, type: "image/png" },
      ]);
    });

    it("does not truncate <head> when a head comment contains a literal </head> sequence", () => {
      const html = `<!doctype html>
<html>
  <head>
    <!-- comment containing literal </head> before real icon -->
    <link rel="icon" href="/missing-icon.png">
  </head>
  <body>
    <link rel="icon" href="/body-only.png">
  </body>
</html>`;

      expect(extractIconLinksFromHtml(html, "http://localhost:3000/")).toEqual([
        { href: "/missing-icon.png", type: null },
      ]);
    });

    it("returns an empty list when no icon link is declared", () => {
      const html =
        '<!doctype html><html><head><link rel="canonical" href="/"></head><body></body></html>';
      expect(extractIconLinksFromHtml(html, "http://localhost:3000/")).toEqual(
        [],
      );
    });
  });

  describe("resolveIconCheckTargets", () => {
    it("deduplicates valid duplicate hrefs into one network target while preserving all declared types", () => {
      expect(
        resolveIconCheckTargets(
          [
            { href: "/icon.png?v=1", type: "image/png" },
            { href: "http://localhost:3000/icon.png?v=1", type: "IMAGE/PNG" },
            { href: "/icon.png?v=1", type: "image/svg+xml" },
            { href: "/icon.jpg?v=2&rev=1", type: "image/jpeg" },
            { href: "/icon.jpeg?build=7", type: null },
            { href: "/icon.jpg", type: null },
            { href: "/favicon.ico", type: "image/x-icon" },
            { href: "/favicon.ico", type: "image/vnd.microsoft.icon" },
            { href: "/plain.ico", type: null },
          ],
          "http://localhost:3000",
        ),
      ).toEqual([
        {
          url: "http://localhost:3000/icon.png?v=1",
          declaredTypes: ["image/png", "image/svg+xml"],
        },
        {
          url: "http://localhost:3000/icon.jpg?v=2&rev=1",
          declaredTypes: ["image/jpeg"],
        },
        {
          url: "http://localhost:3000/icon.jpeg?build=7",
          declaredTypes: [],
        },
        {
          url: "http://localhost:3000/icon.jpg",
          declaredTypes: [],
        },
        {
          url: "http://localhost:3000/favicon.ico",
          declaredTypes: ["image/x-icon", "image/vnd.microsoft.icon"],
        },
        { url: "http://localhost:3000/plain.ico", declaredTypes: [] },
      ]);
    });

    it("validates every declared link independently before URL deduplication (rejects duplicate href with missing type then empty type='')", () => {
      // 同一 href 先省略 type 再显式声明 type="" 时，不得被去重掩盖，必须失败。
      expect(() =>
        resolveIconCheckTargets(
          [
            { href: "/icon.png", type: null },
            { href: "/icon.png", type: "" },
          ],
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported or malformed declared icon link\[type\]/u);

      // 同一 href 先声明合法 type 再声明非法 type 时同样必须失败。
      expect(() =>
        resolveIconCheckTargets(
          [
            { href: "/icon.png?v=1", type: "image/png" },
            { href: "/icon.png?v=1", type: "text/plain" },
          ],
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported or malformed declared icon link\[type\]/u);
    });

    it("falls back to same-origin /favicon.ico when no icon link is declared", () => {
      expect(resolveIconCheckTargets([], "http://localhost:3000")).toEqual([
        { url: "http://localhost:3000/favicon.ico", declaredTypes: [] },
      ]);
    });

    it("rejects empty, cross-origin, protocol-relative, or non-HTTP(S) icon hrefs", () => {
      expect(() =>
        resolveIconCheckTargets(
          [{ href: "", type: null }],
          "http://localhost:3000",
        ),
      ).toThrow(/must not be empty/u);
      expect(() =>
        resolveIconCheckTargets(
          [{ href: null, type: "image/png" }],
          "http://localhost:3000",
        ),
      ).toThrow(/must not be empty/u);
      expect(() =>
        resolveIconCheckTargets(
          [{ href: "https://cdn.example.com/icon.png", type: "image/png" }],
          "http://localhost:3000",
        ),
      ).toThrow(/Cross-origin asset URL/u);
      expect(() =>
        resolveIconCheckTargets(
          [{ href: "//evil.example/icon.svg", type: null }],
          "http://localhost:3000",
        ),
      ).toThrow(/Protocol-relative/u);
      expect(() =>
        resolveIconCheckTargets(
          [{ href: "data:image/svg+xml,<svg/>", type: "image/svg+xml" }],
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported asset URL protocol/u);
    });
  });
});
