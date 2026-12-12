import { describe, expect, it } from "vitest";
import {
  classifyBiliMediaUrlPriority,
  extractMediaHost,
  isBiliMcdnHost,
  isBiliP2pMediaHost,
  isBiliP2pMediaUrl,
  isBiliPcdnHost,
  prioritizeBiliMediaUrls,
  prioritizeDashAudioCandidateUrls
} from "@biliscript/core/bilibili/media-cdn";

describe("media-cdn: 节点识别与优先级分类", () => {
  it("准确识别 *.mcdn.bilivideo.cn、*.szbdyd.com 与 *.biliapi.net 为 P2P 节点", () => {
    expect(isBiliMcdnHost("xy112x34x56x78xy.mcdn.bilivideo.cn")).toBe(true);
    expect(isBiliMcdnHost("MCDN.BILIVIDEO.CN")).toBe(true);
    expect(isBiliMcdnHost("upos-sz-mirrorcos.bilivideo.com")).toBe(false);

    expect(isBiliPcdnHost("pcdn-node-1.szbdyd.com")).toBe(true);
    expect(isBiliPcdnHost("szbdyd.com")).toBe(true);
    expect(isBiliPcdnHost("pcdn.biliapi.net")).toBe(true);
    expect(isBiliPcdnHost("cn-sh-ct-01-02.bilivideo.com")).toBe(false);

    expect(isBiliP2pMediaHost("xy123.mcdn.bilivideo.cn")).toBe(true);
    expect(isBiliP2pMediaHost("node1.szbdyd.com")).toBe(true);
    expect(isBiliP2pMediaHost("upos-sz-mirrorali.bilivideo.com")).toBe(false);
    expect(isBiliP2pMediaHost("")).toBe(false);

    expect(isBiliP2pMediaUrl("https://xy123.mcdn.bilivideo.cn:4483/upgcxcode/a.m4s")).toBe(true);
    expect(isBiliP2pMediaUrl("https://edge1.szbdyd.com/upgcxcode/a.m4s")).toBe(true);
    expect(isBiliP2pMediaUrl("https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a.m4s")).toBe(false);
    expect(isBiliP2pMediaUrl("not-a-valid-url")).toBe(false);
  });

  it("extractMediaHost 归一化小写主机名并对非法 URL 返回空字符串", () => {
    expect(extractMediaHost("https://UPOS-SZ-MirrorCos.BiliVideo.com:443/path")).toBe(
      "upos-sz-mirrorcos.bilivideo.com"
    );
    expect(extractMediaHost("not a url")).toBe("");
  });

  it("classifyBiliMediaUrlPriority 严格维持 upos(0) < 普通 CDN(1) < 区域边缘(2) < 其他(3) < P2P(4) < 非法(5)", () => {
    expect(classifyBiliMediaUrlPriority("https://upos-sz-mirrorcos.bilivideo.com/a.m4s")).toBe(0);
    expect(classifyBiliMediaUrlPriority("https://upos-hz-mirrorakam.akamaized.net/a.m4s")).toBe(0);
    expect(classifyBiliMediaUrlPriority("https://mirror-custom.bilivideo.com/a.m4s")).toBe(1);
    expect(classifyBiliMediaUrlPriority("https://cn-sh-ct-01-02.bilivideo.com/a.m4s")).toBe(2);
    expect(classifyBiliMediaUrlPriority("https://cdn.example.org/a.m4s")).toBe(3);
    expect(classifyBiliMediaUrlPriority("https://xy112x34x56x78xy.mcdn.bilivideo.cn:4483/a.m4s")).toBe(4);
    expect(classifyBiliMediaUrlPriority("https://pcdn1.szbdyd.com/a.m4s")).toBe(4);
    expect(classifyBiliMediaUrlPriority("https://pcdn2.biliapi.net/a.m4s")).toBe(4);
    expect(classifyBiliMediaUrlPriority("invalid-url")).toBe(5);
  });
});

describe("media-cdn: prioritizeBiliMediaUrls 与 prioritizeDashAudioCandidateUrls", () => {
  const mcdnUrl = "https://xy112x34x56x78xy.mcdn.bilivideo.cn:4483/upgcxcode/audio.m4s";
  const szbdydUrl = "https://pcdn1.szbdyd.com/upgcxcode/audio.m4s";
  const regionalUrl = "https://cn-sh-ct-01-02.bilivideo.com/upgcxcode/audio.m4s";
  const uposCosUrl = "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/audio.m4s";
  const uposAliUrl = "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/audio.m4s";
  const normalCdnUrl = "https://xy-normal.bilivideo.com/upgcxcode/audio.m4s";

  it("降权 mcdn / szbdyd、保留 upos 首位与同级相对顺序并去重空值", () => {
    const result = prioritizeBiliMediaUrls([
      null,
      "   ",
      mcdnUrl,
      szbdydUrl,
      regionalUrl,
      uposCosUrl,
      ` ${uposCosUrl} `,
      normalCdnUrl,
      uposAliUrl,
      undefined
    ]);

    expect(result).toEqual([
      uposCosUrl,
      uposAliUrl,
      normalCdnUrl,
      regionalUrl,
      mcdnUrl,
      szbdydUrl
    ]);
  });

  it("excludeP2p=true 剔除 P2P 节点；全为 P2P 时按 fallbackToP2pIfEmpty 决定是否兜底", () => {
    expect(
      prioritizeBiliMediaUrls([mcdnUrl, szbdydUrl, uposCosUrl, regionalUrl], {
        excludeP2p: true
      })
    ).toEqual([uposCosUrl, regionalUrl]);

    expect(
      prioritizeBiliMediaUrls([mcdnUrl, szbdydUrl], {
        excludeP2p: true
      })
    ).toEqual([]);

    expect(
      prioritizeBiliMediaUrls([mcdnUrl, szbdydUrl], {
        excludeP2p: true,
        fallbackToP2pIfEmpty: true
      })
    ).toEqual([mcdnUrl, szbdydUrl]);
  });

  it("prioritizeDashAudioCandidateUrls 合并 baseUrl / backupUrl（含下划线字段），去重并把 upos 提到 P2P 之前", () => {
    expect(prioritizeDashAudioCandidateUrls(null)).toEqual([]);
    expect(prioritizeDashAudioCandidateUrls(undefined)).toEqual([]);

    const prioritized = prioritizeDashAudioCandidateUrls({
      baseUrl: mcdnUrl,
      base_url: szbdydUrl,
      backupUrl: [regionalUrl, uposCosUrl, mcdnUrl],
      backup_url: [uposAliUrl, normalCdnUrl, uposCosUrl]
    });

    expect(prioritized).toEqual([
      uposCosUrl,
      uposAliUrl,
      normalCdnUrl,
      regionalUrl,
      mcdnUrl,
      szbdydUrl
    ]);

    const excluded = prioritizeDashAudioCandidateUrls(
      {
        baseUrl: mcdnUrl,
        backupUrl: [szbdydUrl, uposAliUrl]
      },
      { excludeP2p: true }
    );
    expect(excluded).toEqual([uposAliUrl]);
  });
});
