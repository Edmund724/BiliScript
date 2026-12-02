import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));

describe("manifest：搜索平台域名权限（免 Key 静态声明，其余按需申请）", () => {
  it("host_permissions 包含内置免 Key 搜索域名（Tavily / Firecrawl），不包含非免 Key 或已下线域名", () => {
    const keylessSearchOrigins = [
      "https://api.tavily.com/*",
      "https://api.firecrawl.dev/*"
    ];
    for (const origin of keylessSearchOrigins) {
      expect(manifest.host_permissions).toContain(origin);
    }

    const optionalOrRemovedSearchOrigins = [
      "https://api.exa.ai/*",
      "https://open.feedcoopapi.com/*",
      "https://api.anysearch.com/*",
      "https://search.parallel.ai/*",
      "https://api.deepseek.com/*",
      "https://api.search.brave.com/*"
    ];
    for (const origin of optionalOrRemovedSearchOrigins) {
      expect(manifest.host_permissions).not.toContain(origin);
    }
  });

  it("optional_host_permissions 覆盖按需申请的 HTTPS 域名且不引入常驻通配", () => {
    expect(manifest.optional_host_permissions).toContain("https://*/*");
    for (const origin of manifest.host_permissions) {
      expect(origin).not.toBe("<all_urls>");
      expect(origin).not.toBe("https://*/*");
      expect(origin).not.toBe("http://*/*");
    }
  });
});
