import { describe, expect, it } from "vitest";
import {
  hashSourceHostTone,
  matchSourceSiteIcon,
  normalizeExternalSourceHost,
  renderSourceSiteIcon,
  resolveSourceSiteBadge,
  resolveSourceSiteMonogramLetter,
  SOURCE_SITE_ICON_PATHS,
  type SourceSiteIconId
} from "@biliscript/reader/ui/source-site-icons";

describe("纯本地来源站点图标与语义首字母圆标 (source-site-icons)", () => {
  it("内置 15-20 个高频站点单色矢量剪影，均以 currentColor 渲染且零外链资源", () => {
    const keys = Object.keys(SOURCE_SITE_ICON_PATHS);
    expect(keys.length).toBeGreaterThanOrEqual(15);
    expect(keys.length).toBeLessThanOrEqual(20);

    for (const key of keys) {
      const site = key as SourceSiteIconId;
      const svg = renderSourceSiteIcon(site);
      expect(svg).toMatch(/^<svg viewBox="0 0 24 24" fill="currentColor" focusable="false" aria-hidden="true">/);
      expect(svg).toMatch(/<\/svg>$/);
      expect(svg).not.toMatch(/https?:\/\//i);
      expect(svg).not.toMatch(/<img\b/i);
      expect(svg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    for (const site of ["bilibili", "openai", "anthropic"] as const) {
      expect(renderSourceSiteIcon(site)).toContain('fill-rule="evenodd"');
    }
    expect(renderSourceSiteIcon("github")).not.toContain("fill-rule=");
  });

  it("支持主域名、去 www. 与多级子域名匹配内置站点图标", () => {
    const cases: Array<[string, SourceSiteIconId]> = [
      ["https://github.com/vercel/next.js", "github"],
      ["https://docs.github.com/en/actions", "github"],
      ["https://en.wikipedia.org/wiki/Mixture_of_experts", "wikipedia"],
      ["https://developer.mozilla.org/en-US/docs/Web/CSS", "mdn"],
      ["https://stackoverflow.com/questions/123", "stackoverflow"],
      ["https://www.youtube.com/watch?v=abc", "youtube"],
      ["https://youtu.be/abc", "youtube"],
      ["https://www.bilibili.com/video/BV1xx", "bilibili"],
      ["https://zhuanlan.zhihu.com/p/123", "zhihu"],
      ["https://old.reddit.com/r/MachineLearning", "reddit"],
      ["https://x.com/openai", "x"],
      ["https://twitter.com/anthropicai", "x"],
      ["https://arxiv.org/abs/2401.12345", "arxiv"],
      ["https://huggingface.co/deepseek-ai", "huggingface"],
      ["https://platform.openai.com/docs", "openai"],
      ["https://docs.anthropic.com/en/docs", "anthropic"],
      ["https://scholar.google.com/scholar?q=moe", "google"],
      ["https://pypi.org/project/torch/", "python"],
      ["https://www.npmjs.com/package/vitest", "npm"],
      ["https://medium.com/@author/post", "medium"],
      ["https://newsletter.substack.com/p/issue", "substack"],
      ["https://juejin.cn/post/123", "juejin"],
      ["https://www.v2ex.com/t/123", "v2ex"]
    ];

    for (const [url, expectedSite] of cases) {
      const badge = resolveSourceSiteBadge(url);
      expect(badge).not.toBeNull();
      expect(badge?.kind).toBe("icon");
      if (badge?.kind === "icon") {
        expect(badge.site).toBe(expectedSite);
        expect(badge.svg).toBe(renderSourceSiteIcon(expectedSite));
      }
    }
  });

  it("未命中内置清单的域名按去 www. 规范主机名确定性哈希到 3 档语义明度与大写首字母", () => {
    const a = resolveSourceSiteBadge("https://www.example.com/article");
    const b = resolveSourceSiteBadge("https://example.com/other");
    expect(a).toEqual(b);
    expect(a?.kind).toBe("monogram");
    if (a?.kind === "monogram") {
      expect(a.host).toBe("example.com");
      expect(a.letter).toBe("E");
      expect(["0", "1", "2"]).toContain(a.tone);
    }

    const tones = new Set<string>();
    const sampleHosts = [
      "alpha.example.net",
      "beta.example.net",
      "gamma.example.net",
      "delta.example.net",
      "epsilon.example.net",
      "zeta.example.net",
      "eta.example.net",
      "theta.example.net",
      "iota.example.net"
    ];
    for (const host of sampleHosts) {
      const tone = hashSourceHostTone(host);
      expect(["0", "1", "2"]).toContain(tone);
      expect(hashSourceHostTone(`www.${host}`)).toBe(tone);
      tones.add(tone);
    }
    expect(tones.size).toBe(3);
    expect(resolveSourceSiteMonogramLetter("www.36kr.com")).toBe("3");
    expect(matchSourceSiteIcon("unknown-site.io")).toBeNull();
  });

  it("忽略非法 URL 与非 http/https 协议", () => {
    expect(normalizeExternalSourceHost("")).toBe("");
    expect(normalizeExternalSourceHost("not a url")).toBe("");
    expect(normalizeExternalSourceHost("javascript:alert(1)")).toBe("");
    expect(normalizeExternalSourceHost("data:text/plain,hello")).toBe("");
    expect(normalizeExternalSourceHost("file:///etc/hosts")).toBe("");
    expect(resolveSourceSiteBadge("chrome-extension://abc/page.html")).toBeNull();
    expect(resolveSourceSiteBadge("")).toBeNull();
  });
});
