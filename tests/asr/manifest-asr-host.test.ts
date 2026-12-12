import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync("apps/extension/public/manifest.json", "utf8"));

describe("manifest：ASR 音频 CDN 的最窄 host 权限（工单 04）", () => {
  it("host_permissions 包含音频 CDN 域 https://*.bilivideo.com/*", () => {
    expect(manifest.host_permissions).toContain("https://*.bilivideo.com/*");
  });

  it("不以宽泛 <all_urls> 作为常驻 host 权限", () => {
    expect(manifest.host_permissions).not.toContain("<all_urls>");
  });

  it("DNR 会话规则所需权限 declarativeNetRequest 已声明", () => {
    expect(manifest.permissions).toContain("declarativeNetRequest");
  });

  it("站内域、内置免 Key 搜索域与默认推荐平台域保持既有最窄集合（直播间与本机 Agent 权限按需申请）", () => {
    expect(manifest.host_permissions).toEqual([
      "https://www.bilibili.com/*",
      "https://www.youtube.com/*",
      "https://api.bilibili.com/*",
      "https://index-translate.bilibili.com/*",
      "https://*.hdslb.com/*",
      "https://*.bilivideo.com/*",
      "https://*.bilivideo.cn/*",
      "https://*.akamaized.net/*",
      "https://api.tavily.com/*",
      "https://api.firecrawl.dev/*",
      "https://api.deepseek.com/*",
      "https://api-inference.modelscope.cn/*",
      "https://api.siliconflow.cn/*"
    ]);
  });
});
