/**
 * 每次调用返回新的全局正则，避免共享 lastIndex 在多次匹配间泄漏。
 * 仅允许站内路径（`/...`，排除协议相对 `//...`）、页内锚点（`#...`）和 http(s) 网址。
 */
export function createMarkdownLinkPattern(): RegExp {
  return /\[([^\]]+)\]\((\/(?!\/)[^\s)]*|#[\p{L}\p{M}\p{N}_-]+|https?:\/\/[^\s)]+)\)/gu;
}
