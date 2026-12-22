import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync("apps/extension/public/manifest.json", "utf8"));

describe("manifest：搜索与官方预设常驻域名权限（其余按需申请）", () => {
  it("host_permissions 包含搜索域名（Tavily / Firecrawl / Exa）与全部官方预设及模型下载域名，不包含已下线域名", () => {
    const staticOrigins = [
      "https://api.tavily.com/*",
      "https://api.firecrawl.dev/*",
      "https://api.exa.ai/*",
      "https://api.deepseek.com/*",
      "https://api-inference.modelscope.cn/*",
      "https://api.siliconflow.cn/*",
      "https://api.openai.com/*",
      "https://member.bilibili.com/*",
      "https://jssz-boss.biliapi.net/*",
      "https://www.modelscope.cn/*",
      "https://*.modelscope.cn/*",
      "https://hf-mirror.com/*",
      "https://huggingface.co/*",
      "https://*.hf.co/*",
      "https://*.huggingface.co/*"
    ];
    for (const origin of staticOrigins) {
      expect(manifest.host_permissions).toContain(origin);
    }

    const removedSearchOrigins = [
      "https://open.feedcoopapi.com/*",
      "https://api.anysearch.com/*",
      "https://search.parallel.ai/*",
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
