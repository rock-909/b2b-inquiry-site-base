import { describe, expect, it } from "vitest";
import {
  assertValidIconResponse,
  resolveIconCheckUrls,
} from "../e2e/helpers/icon-contract";

const VALID_PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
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
    it("accepts valid SVG, PNG, and ICO responses with exact normalized MIME types", () => {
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
        assertValidIconResponse("image/jpeg", VALID_PNG_BYTES),
      ).toThrow(/Unsupported or malformed icon Content-Type/u);
      expect(() =>
        assertValidIconResponse("text/html; charset=utf-8", VALID_SVG_BYTES),
      ).toThrow(/Unsupported or malformed icon Content-Type/u);
      expect(() => assertValidIconResponse(undefined, VALID_ICO_BYTES)).toThrow(
        /Unsupported or malformed icon Content-Type/u,
      );
    });

    it("rejects MIME-to-signature mismatches across SVG, PNG, and ICO", () => {
      expect(() =>
        assertValidIconResponse("image/png", VALID_SVG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/svg+xml", VALID_PNG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/x-icon", VALID_PNG_BYTES),
      ).toThrow(/signature does not match/u);
      expect(() =>
        assertValidIconResponse("image/png", VALID_ICO_BYTES),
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
  });

  describe("resolveIconCheckUrls", () => {
    it("resolves and deduplicates declared same-origin icon hrefs", () => {
      expect(
        resolveIconCheckUrls(
          [
            "/icon.png?v=1",
            "http://localhost:3000/icon.png?v=1",
            "/favicon.ico",
          ],
          "http://localhost:3000",
        ),
      ).toEqual([
        "http://localhost:3000/icon.png?v=1",
        "http://localhost:3000/favicon.ico",
      ]);
    });

    it("falls back to same-origin /favicon.ico when no icon link is declared", () => {
      expect(resolveIconCheckUrls([], "http://localhost:3000")).toEqual([
        "http://localhost:3000/favicon.ico",
      ]);
    });

    it("rejects empty, cross-origin, protocol-relative, or non-HTTP(S) icon hrefs", () => {
      expect(() => resolveIconCheckUrls([""], "http://localhost:3000")).toThrow(
        /must not be empty/u,
      );
      expect(() =>
        resolveIconCheckUrls([null], "http://localhost:3000"),
      ).toThrow(/must not be empty/u);
      expect(() =>
        resolveIconCheckUrls(
          ["https://cdn.example.com/icon.png"],
          "http://localhost:3000",
        ),
      ).toThrow(/Cross-origin asset URL/u);
      expect(() =>
        resolveIconCheckUrls(
          ["//evil.example/icon.svg"],
          "http://localhost:3000",
        ),
      ).toThrow(/Protocol-relative/u);
      expect(() =>
        resolveIconCheckUrls(
          ["data:image/svg+xml,<svg/>"],
          "http://localhost:3000",
        ),
      ).toThrow(/Unsupported asset URL protocol/u);
    });
  });
});
