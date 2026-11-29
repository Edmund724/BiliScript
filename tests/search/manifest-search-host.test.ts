import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));

describe("manifest：搜索平台按需可选权限", () => {
  it("host_permissions 不包含任何第三方搜索 API 域名", () => {
    const removedSearchOrigins = [
      "https://api.tavily.com/*",
      "https://api.exa.ai/*",
      "https://api.firecrawl.dev/*",
      "https://open.feedcoopapi.com/*",
      "https://api.anysearch.com/*",
      "https://search.parallel.ai/*",
      "https://api.deepseek.com/*",
      "https://api.search.brave.com/*"
    ];
    for (const origin of removedSearchOrigins) {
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
