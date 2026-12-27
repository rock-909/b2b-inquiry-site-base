/**
 * 测试辅助用的最小 `jsdom` 模块声明（仓库已直接安装 `jsdom` 但未引入 `@types/jsdom`）。
 */
declare module "jsdom" {
  export interface JSDOMConstructorOptions {
    readonly url?: string;
  }

  export class JSDOM {
    constructor(html?: string, options?: JSDOMConstructorOptions);
    readonly window: Window & typeof globalThis;
  }
}
