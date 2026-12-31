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

  it("站内域、搜索、官方 AI / ASR 预设与离线模型下载源均声明为常驻权限（本机与自定义域按需申请）", () => {
    expect(manifest.host_permissions).toEqual([
      "https://www.bilibili.com/*",
      "https://space.bilibili.com/*",
      "https://www.youtube.com/*",
      "https://api.bilibili.com/*",
      "https://index-translate.bilibili.com/*",
      "https://*.hdslb.com/*",
      "https://*.bilivideo.com/*",
      "https://*.bilivideo.cn/*",
      "https://*.akamaized.net/*",
      "https://api.tavily.com/*",
      "https://api.firecrawl.dev/*",
      "https://api.you.com/*",
      "https://api.context.dev/*",
      "https://api.keenable.ai/*",
      "https://api.exa.ai/*",
      "https://api.deepseek.com/*",
      "https://api-inference.modelscope.cn/*",
      "https://api.siliconflow.cn/*",
      "https://token.sensenova.cn/*",
      "https://developer.amd.com.cn/*",
      "https://opencode.ai/*",
      "https://api.openai.com/*",
      "https://generativelanguage.googleapis.com/*",
      "https://api.kimi.com/*",
      "https://open.bigmodel.cn/*",
      "https://coding.dashscope.aliyuncs.com/*",
      "https://dashscope.aliyuncs.com/*",
      "https://api.stepfun.com/*",
      "https://token-plan-cn.xiaomimimo.com/*",
      "https://api.xiaomimimo.com/*",
      "https://api.minimaxi.com/*",
      "https://openrouter.ai/*",
      "https://api.groq.com/*",
      "https://asr.tencentcloudapi.com/*",
      "https://asr.cloud.tencent.com/*",
      "https://*.oss-cn-beijing.aliyuncs.com/*",
      "https://*.oss-cn-wulanchabu.aliyuncs.com/*",
      "https://member.bilibili.com/*",
      "https://jssz-boss.biliapi.net/*",
      "https://www.modelscope.cn/*",
      "https://*.modelscope.cn/*",
      "https://hf-mirror.com/*",
      "https://huggingface.co/*",
      "https://*.hf.co/*",
      "https://*.huggingface.co/*"
    ]);
  });
});
