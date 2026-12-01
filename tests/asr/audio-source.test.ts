import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

let fetchMock: ReturnType<typeof vi.fn>;

async function loadModule() {
  return import("../../extension/asr/audio-source.js");
}

beforeEach(() => {
  vi.resetModules();
  resetModuleState();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  vi.stubGlobal("fetch", fetchMock);
});

function audioTrack(id: number, bandwidth: number, baseUrl: string, backupUrl: string[] = []) {
  const track: { id: number; bandwidth: number; baseUrl: string; backupUrl?: string[] } = { id, bandwidth, baseUrl };
  if (backupUrl.length > 0) {
    track.backupUrl = backupUrl;
  }
  return track;
}

function buildDashData(audio: ReturnType<typeof audioTrack>[] | null | undefined) {
  return audio === undefined ? {} : { audio };
}

describe("selectAudioTrack", () => {
  it("多条 audio 选 bandwidth 最小的一条", async () => {
    const { selectAudioTrack } = await loadModule();
    const result = selectAudioTrack(
      buildDashData([
        audioTrack(30232, 192000, "https://upx.bilivideo.com/audio-192.m4s"),
        audioTrack(30216, 64800, "https://upx.bilivideo.com/audio-64.m4s"),
        audioTrack(30280, 320000, "https://upx.bilivideo.com/audio-320.m4s")
      ])
    );
    expect(result.url).toBe("https://upx.bilivideo.com/audio-64.m4s");
    expect(result.backupUrls).toEqual([]);
  });

  it("bandwidth 相同时保持原顺序，取第一条", async () => {
    const { selectAudioTrack } = await loadModule();
    const result = selectAudioTrack(
      buildDashData([
        audioTrack(30216, 64800, "https://upx.bilivideo.com/a.m4s"),
        audioTrack(30216, 64800, "https://upx.bilivideo.com/b.m4s")
      ])
    );
    expect(result.url).toBe("https://upx.bilivideo.com/a.m4s");
  });

  it("backupUrl 列表原样透出", async () => {
    const { selectAudioTrack } = await loadModule();
    const backups = ["https://upx.bilivideo.com/bak-1.m4s", "https://upx.bilivideo.com/bak-2.m4s"];
    const result = selectAudioTrack(
      buildDashData([audioTrack(30216, 64800, "https://upx.bilivideo.com/a.m4s", backups)])
    );
    expect(result.backupUrls).toEqual(backups);
  });

  it("优先把 upos 稳定源排到地区边缘/PCDN 节点之前，并聚合其他音轨的新域名作为兜底", async () => {
    const { selectAudioTrack } = await loadModule();
    const result = selectAudioTrack({
      audio: [
        {
          bandwidth: 67220,
          baseUrl: "https://cn-sh-fx-01-03.bilivideo.com/a-30216.m4s",
          backupUrl: [
            "https://xy1x2.mcdn.bilivideo.cn/a-mcdn.m4s",
            "https://upos-sz-mirrorcos.bilivideo.com/a-cos.m4s"
          ]
        },
        {
          bandwidth: 132734,
          base_url: "https://cn-sh-fx-01-03.bilivideo.com/a-30232.m4s",
          backup_url: [
            "https://upos-sz-estgoss.bilivideo.com/a-oss.m4s",
            "https://upos-sz-mirrorcos.bilivideo.com/a-30232-cos.m4s"
          ]
        }
      ]
    });
    expect(result.url).toBe("https://upos-sz-mirrorcos.bilivideo.com/a-cos.m4s");
    expect(result.backupUrls).toEqual([
      "https://cn-sh-fx-01-03.bilivideo.com/a-30216.m4s",
      "https://xy1x2.mcdn.bilivideo.cn/a-mcdn.m4s",
      "https://upos-sz-estgoss.bilivideo.com/a-oss.m4s"
    ]);
  });

  it("dash 缺失（undefined）抛指定文案", async () => {
    const { selectAudioTrack } = await loadModule();
    expect(() => selectAudioTrack(undefined)).toThrow("该视频没有可用音轨，无法语音识别");
  });

  it("audio 为空数组抛指定文案", async () => {
    const { selectAudioTrack } = await loadModule();
    expect(() => selectAudioTrack(buildDashData([]))).toThrow(
      "该视频没有可用音轨，无法语音识别"
    );
  });

  it("audio 非数组（纯图文视频无音轨字段）抛指定文案", async () => {
    const { selectAudioTrack } = await loadModule();
    expect(() => selectAudioTrack(buildDashData(null))).toThrow(
      "该视频没有可用音轨，无法语音识别"
    );
  });
});

describe("buildPlayurlUrl", () => {
  it("按 bvid/cid 组装标准 DASH 参数 fnval=16（不附带 platform=html5）", async () => {
    const { buildPlayurlUrl } = await loadModule();
    const url = buildPlayurlUrl("BV1xx411c7mD", "12345");
    const parsed = new URL(url);
    expect(parsed.hostname).toBe("api.bilibili.com");
    expect(parsed.pathname).toBe("/x/player/playurl");
    expect(parsed.searchParams.get("bvid")).toBe("BV1xx411c7mD");
    expect(parsed.searchParams.get("cid")).toBe("12345");
    expect(parsed.searchParams.get("fnval")).toBe("16");
    expect(parsed.searchParams.has("platform")).toBe(false);
  });
});

describe("getSourceAudioUrl", () => {
  it("走注入 transport 请求 playurl 并选最小 bandwidth 音轨", async () => {
    const { getSourceAudioUrl } = await loadModule();
    const transport = vi.fn(async (_url: string) => ({
      code: 0,
      data: {
        dash: {
          audio: [
            audioTrack(30280, 320000, "https://upx.bilivideo.com/audio-320.m4s"),
            audioTrack(30216, 64800, "https://upx.bilivideo.com/audio-64.m4s")
          ]
        }
      }
    }));
    const result = await getSourceAudioUrl({ bvid: "BV1xx411c7mD", cid: "12345" }, transport);
    expect(transport).toHaveBeenCalledTimes(1);
    const url = new URL(transport.mock.calls[0][0]);
    expect(url.hostname).toBe("api.bilibili.com");
    expect(url.searchParams.get("bvid")).toBe("BV1xx411c7mD");
    expect(url.searchParams.get("cid")).toBe("12345");
    expect(result.url).toBe("https://upx.bilivideo.com/audio-64.m4s");
  });

  it("playurl 返回非 0 code 时抛接口错误", async () => {
    const { getSourceAudioUrl } = await loadModule();
    const transport = vi.fn(async () => ({ code: -404, message: "啥都木有" }));
    await expect(getSourceAudioUrl({ bvid: "b", cid: "c" }, transport)).rejects.toThrow("啥都木有");
  });

  it("接口成功但无音轨时抛指定文案", async () => {
    const { getSourceAudioUrl } = await loadModule();
    const transport = vi.fn(async () => ({ code: 0, data: { dash: { audio: [] } } }));
    await expect(getSourceAudioUrl({ bvid: "b", cid: "c" }, transport)).rejects.toThrow(
      "该视频没有可用音轨，无法语音识别"
    );
  });
});
