import { describe, expect, it } from "vitest";
import { LOCALES_CONFIG } from "@/config/paths/locales-config";
import { loadClientMessages } from "@/lib/i18n/client-messages";

describe("client message scoping", () => {
  it("loads only site-wide client provider namespaces", async () => {
    for (const locale of LOCALES_CONFIG.locales) {
      const scoped = await loadClientMessages(locale);

      // 全站客户端小岛需要的命名空间。
      for (const namespace of [
        "accessibility",
        "cookie",
        "errors",
        "navigation",
        "theme",
      ]) {
        expect(scoped, `${locale}:${namespace}`).toHaveProperty(namespace);
      }
      // 真实存在但只在服务端或单页用到的命名空间不能进入全站客户端 payload。
      for (const namespace of [
        "inquiry",
        "contact",
        "home",
        "footer",
        "emailTemplates",
      ]) {
        expect(scoped, `${locale}:${namespace}`).not.toHaveProperty(namespace);
      }
    }
  });
});
