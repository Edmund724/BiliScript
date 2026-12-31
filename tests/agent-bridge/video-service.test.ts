import { describe, expect, it, vi } from "vitest";
import { PlayurlRestrictedError } from "../../apps/extension/src/asr/audio-source.js";
import { SILICONFLOW_BILLING_CUTOFF_MS } from "@biliscript/core/asr/siliconflow-billing-guard";
import { fetchBiliTargetMeta } from "@biliscript/core/bilibili/video-api";
import { createAgentBridgeVideoService, type AgentBridgeTranscribeOptions } from "../../apps/extension/src/agent-bridge/video-service.js";
import { invalidate } from "../../apps/extension/src/core/settings-snapshot.js";
import { getSubtitleCacheKey, loadSubtitleFromCache, saveSubtitleToCache } from "../../apps/extension/src/subtitle/cache.js";
import { loadDirectPreferredNativeSubtitle } from "../../apps/extension/src/subtitle/direct-subtitle-cache.js";
import { createAsrRecoveryStore } from "../../apps/extension/src/asr/recovery-store.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

const bvid = "BV1test000000";
const provider = {
  id: "asr-1",
  presetId: "custom",
  name: "ASR",
  type: "openai-transcriptions" as const,
  baseUrl: "https://asr.example.com",
  model: "whisper-1",
  supportsTimestamps: true,
  enabled: true
};

function metaPayload() {
  return {
    code: 0,
    data: {
      aid: 123,
      cid: 100,
      title: "桥接视频",
      desc: "简介",
      duration: 60,
      owner: { name: "作者" },
      pages: [
        { cid: 100, page: 1, part: "第一集", duration: 60 },
        { cid: 200, page: 2, part: "第二集", duration: 90 }
      ]
    }
  };
}

function playerPayload(withTrack = true) {
  return {
    code: 0,
    data: {
      subtitle: {
        subtitles: withTrack
          ? [{ id_str: "track-1", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/subtitle.json" }]
          : []
      },
      view_points: [{ content: "章节", from: 0, to: 30 }]
    }
  };
}

function nativeTransport(bodyCalls: { count: number }) {
  return vi.fn(async (url: string) => {
    if (url.includes("x/web-interface/view")) return metaPayload();
    if (url.includes("x/player/wbi/v2")) return playerPayload();
    if (url.includes("i0.hdslb.com")) {
      bodyCalls.count += 1;
      return {
        body: [
          { from: 0, to: 5, content: "开头" },
          { from: 10, to: 15, content: "中段" },
          { from: 20, to: 25, content: "结尾" }
        ]
      };
    }
    throw new Error(`unexpected ${url}`);
  });
}

describe("Agent Bridge 视频服务", () => {
  it("直连字幕沿用上次选轨，强制刷新试看字幕不覆盖完整缓存", async () => {
    const body = [{ from: 0, to: 60, content: "完整字幕" }];
    const preview = [{ from: 0, to: 10, content: "试看字幕" }];
    const request = {
      bvid,
      cid: "301",
      videoDuration: 60,
      tracks: [
        { id: "zh", lan: "zh-CN", subtitleUrl: "https://i0.hdslb.com/zh.json" },
        { id: "en", lan: "en", subtitleUrl: "https://i0.hdslb.com/en.json" }
      ],
      preferred: { previousId: "en" },
      transport: vi.fn().mockResolvedValueOnce({ body }).mockResolvedValueOnce({ body: preview })
    };

    const first = await loadDirectPreferredNativeSubtitle(request);
    expect(first?.track.id).toBe("en");
    const refreshed = await loadDirectPreferredNativeSubtitle({ ...request, isPreview: true, forceRefresh: true });
    expect(refreshed?.body).toEqual(preview);
    expect((await loadDirectPreferredNativeSubtitle(request))?.body).toEqual(body);
    expect(request.transport).toHaveBeenCalledTimes(2);
  });

  it("直连字幕与视频时长不符时返回结构化原因", async () => {
    await expect(loadDirectPreferredNativeSubtitle({
      bvid,
      cid: "302",
      videoDuration: 60,
      tracks: [{ id: "zh", lan: "zh-CN", subtitleUrl: "https://i0.hdslb.com/zh.json" }],
      transport: async () => ({ body: [{ from: 0, to: 200, content: "错配字幕" }] })
    })).rejects.toMatchObject({
      code: "SUBTITLE_DURATION_MISMATCH",
      details: { reason: "too-long", videoDuration: 60, maxTo: 200 }
    });
  });

  it("返回分 P、章节与过滤后的原生字幕，并复用正文缓存", async () => {
    const bodyCalls = { count: 0 };
    const service = createAgentBridgeVideoService({ transport: nativeTransport(bodyCalls) });
    const query = { bvid, pageIndex: 2, from: 8, to: 18 };

    const first = await service.getSubtitles(query);
    expect(first.video).toMatchObject({ bvid, cid: "200", page: 2, pageCount: 2, duration: 90 });
    expect(first.pages).toHaveLength(2);
    expect(first.chapters).toEqual([{ title: "章节", from: 0, to: 30, source: "player-view-points" }]);
    expect(first.subtitle).toMatchObject({
      source: "player-wbi-v2",
      trackId: "track-1",
      language: "中文",
      items: [{ from: 10, to: 15, content: "中段" }]
    });

    await service.getSubtitles(query);
    expect(bodyCalls.count).toBe(1);
  });

  it("未登录 B 站且无字幕轨时优先提示登录 B 站，而非提示语音识别平台未配置", async () => {
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) =>
        url.includes("view")
          ? metaPayload()
          : {
              code: 0,
              data: {
                login_mid: 0,
                need_login_subtitle: false,
                subtitle: { subtitles: [] },
                view_points: []
              }
            }
      ),
      getAsrRuntime: async () => ({ enabled: true, provider: null, language: "auto" })
    });
    await expect(service.getSubtitles({ bvid })).rejects.toThrow("未登录 B 站");
  });

  it("未配置转写时读取缺失返回显式转写指引", async () => {
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => url.includes("view") ? metaPayload() : playerPayload(false)),
      getAsrRuntime: async () => ({ enabled: false, provider: null, language: "auto" })
    });
    await expect(service.getSubtitles({ bvid })).rejects.toMatchObject({
      error_code: "NO_SUBTITLE", retryable: false, repair_hint: expect.stringContaining("biliscript_transcribe")
    });
  });

  it("远程视频信息和整包读取共用路由已校验的元数据，保持分 P 一致", async () => {
    const transport = nativeTransport({ count: 0 });
    const remoteMeta = await fetchBiliTargetMeta(transport, { kind: "ugc", bvid });
    const service = createAgentBridgeVideoService({ transport });
    const query = { bvid, pageIndex: 2, remote: { allowPrivate: false, allowTranscribe: false }, remoteMeta };

    const info = await service.resolveVideoInfo(query);
    const bundle = await service.getVideoBundle(query);
    expect(info).toMatchObject({ bvid, cid: "200", page: 2 });
    expect(bundle.video).toEqual(info);
    expect(transport.mock.calls.filter(([url]) => url.includes("x/web-interface/view"))).toHaveLength(1);
  });

  it("本地查询忽略远程元数据", async () => {
    const transport = nativeTransport({ count: 0 });
    const meta = await fetchBiliTargetMeta(transport, { kind: "ugc", bvid });
    const service = createAgentBridgeVideoService({ transport });
    const query = { bvid, remoteMeta: { ...meta, title: "其他标题" } };
    await expect(service.resolveVideoInfo(query)).resolves.toMatchObject({ title: "桥接视频" });
  });

  describe("远程转写权限", () => {
    const remote = { allowTranscribe: false, allowPrivate: false };
    const cacheKey = getSubtitleCacheKey({
      bvid,
      cid: "100",
      identity: { kind: "asr", providerId: provider.id, model: provider.model, lang: "zh" }
    });

    function setup(enabled = true) {
      const transcribe = vi.fn(async () => [{ from: 0, to: 4, content: "新转写" }]);
      const service = createAgentBridgeVideoService({
        transport: async (url) => url.includes("view") ? metaPayload() : playerPayload(false),
        getAsrRuntime: async () => ({ enabled, provider, language: "zh" }),
        transcribe
      });
      return { service, transcribe };
    }

    it.each([
      { method: "getSubtitles", query: { bvid, remote } },
      { method: "getVideoBundle", query: { bvid, remote } },
      { method: "transcribeVideo", query: { bvid, remote, force: true } }
    ] as const)(
      "$method 无转写权限时不启动 ASR",
      async ({ method, query }) => {
        const { service, transcribe } = setup();
        await expect(service[method](query)).rejects.toMatchObject({
          error_code: "NO_SUBTITLE",
          retryable: false,
          reason: "remote-transcribe-disabled"
        });
        expect(transcribe).not.toHaveBeenCalled();
      }
    );

    it("无转写权限时可读取原生字幕", async () => {
      const service = createAgentBridgeVideoService({ transport: nativeTransport({ count: 0 }) });
      const result = await service.getSubtitles({ bvid, remote });
      expect(result.subtitle.source).toBe("player-wbi-v2");
    });

    it("无转写权限且自动转写关闭时可读取匹配的 ASR 缓存", async () => {
      const { service, transcribe } = setup(false);
      const items = [{ from: 0, to: 4, content: "已有转写" }];
      await saveSubtitleToCache(cacheKey, items);
      const result = await service.getVideoBundle({ bvid, remote });
      expect(result.subtitle).toMatchObject({ source: "asr", items });
      expect(transcribe).not.toHaveBeenCalled();
    });

    it("无转写权限时不清理或改写时长不匹配的 ASR 缓存", async () => {
      const { service, transcribe } = setup();
      const items = [{ from: 0, to: 200, content: "时长不符" }];
      await saveSubtitleToCache(cacheKey, items);
      await expect(service.getSubtitles({ bvid, remote })).rejects.toMatchObject({ error_code: "NO_SUBTITLE" });
      await expect(loadSubtitleFromCache(cacheKey)).resolves.toEqual(items);
      expect(transcribe).not.toHaveBeenCalled();
    });

    it.each([
      { method: "getSubtitles", query: { bvid } },
      { method: "getVideoBundle", query: { bvid } },
      { method: "getSubtitles", query: { bvid, remote: { ...remote, allowTranscribe: true } } },
      { method: "getVideoBundle", query: { bvid, remote: { ...remote, allowTranscribe: true } } }
    ] as const)("$method 即使有转写授权也只读已有字幕", async ({ method, query }) => {
      const { service, transcribe } = setup();
      await expect(service[method](query)).rejects.toMatchObject({
        error_code: "NO_SUBTITLE", retryable: false, repair_hint: expect.stringContaining("biliscript_transcribe")
      });
      expect(transcribe).not.toHaveBeenCalled();
    });
  });

  describe("桥接转写执行边界", () => {
    const first = { from: 0, to: 4, content: "第一段" };
    const second = { from: 30, to: 34, content: "第二段" };
    const allowed = { allowPrivate: false, allowTranscribe: true };
    const transport = async (url: string) => url.includes("view") ? metaPayload() : playerPayload(false);
    const runtime = { enabled: true, provider, language: "zh" };
    const getAsrRuntime = async () => runtime;

    it("异步转写合并进度订阅，中断后重提只取相同音频的已完成片段，落盘才清理", async () => {
      const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
      const recover = createAsrRecoveryStore(store, async () => {});
      const chunk = { index: 0, configHash: "a".repeat(64), chunkHash: "b".repeat(64) };
      const interrupted = vi.fn(async (_bvid: string, _cid: string, { recoveryId }: AgentBridgeTranscribeOptions) => {
        const id = String(recoveryId);
        await recover({ action: "lookup", id, ...chunk });
        await recover({ action: "save", id, ...chunk, result: { text: first.content } });
        throw new Error("第二片中断");
      });
      const deps = { transport, getAsrRuntime, recover };
      const start = createAgentBridgeVideoService({ ...deps, transcribe: interrupted });
      const request = { bvid, force: true, remote: allowed };
      await expect(start.transcribeVideo({ ...request, onProgress: vi.fn() })).rejects.toThrow("第二片中断");
      expect((await recover({ action: "list" })).tasks).toMatchObject([{ completedChunks: 1, busy: false }]);
      const resume = vi.fn(async (_bvid: string, _cid: string, { recoveryId }: AgentBridgeTranscribeOptions) => {
        const { result } = await recover({ action: "lookup", id: String(recoveryId), ...chunk });
        return [{ ...first, content: String(result?.text) }, second];
      });
      const left = vi.fn();
      const right = vi.fn();
      const service = createAgentBridgeVideoService({ ...deps, transcribe: resume });
      const [result] = await Promise.all([
        service.transcribeVideo({ ...request, onProgress: left }),
        service.transcribeVideo({ ...request, onProgress: right })
      ]);
      expect(result.subtitle.items).toEqual([first, second]);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(left.mock.calls).toEqual([[{ stage: "transcribing" }], [{ stage: "saving" }]]);
      expect(right.mock.calls).toEqual(left.mock.calls);
      expect((await recover({ action: "list" })).tasks).toEqual([]);
    });

    it("扩展重连后复用同一强制转写，各自按时间裁剪，完成后仍可主动重转", async () => {
      const transcribe = vi.fn(async () => [first, second]);
      const deps = { transport, getAsrRuntime, transcribe };
      const previous = createAgentBridgeVideoService(deps);
      const current = createAgentBridgeVideoService(deps);
      const [left, right] = await Promise.all([
        previous.transcribeVideo({ bvid, force: true, to: 10 }),
        current.transcribeVideo({ bvid, force: true, from: 25, remote: allowed })
      ]);
      expect(left.subtitle.items).toEqual([first]);
      expect(right.subtitle.items).toEqual([second]);
      expect(transcribe).toHaveBeenCalledTimes(1);
      await current.transcribeVideo({ bvid, force: true });
      expect(transcribe).toHaveBeenCalledTimes(2);
    });

    it("同一服务商 ID 切换端点后不能串用在途结果", async () => {
      const transcribe = vi.fn().mockResolvedValueOnce([first]).mockResolvedValueOnce([second]);
      const service = createAgentBridgeVideoService({
        transport,
        getAsrRuntime: vi.fn().mockResolvedValueOnce(runtime).mockResolvedValueOnce({
          ...runtime, provider: { ...provider, baseUrl: "https://second.example.org" }
        }),
        transcribe
      });
      const [left, right] = await Promise.all([
        service.transcribeVideo({ bvid, force: true }),
        service.transcribeVideo({ bvid, force: true })
      ]);
      expect(left.subtitle.items).toEqual([first]);
      expect(right.subtitle.items).toEqual([second]);
      expect(transcribe).toHaveBeenCalledTimes(2);
    });

    it("显式转写进行中读取不加入，第二个显式请求复用进度", async () => {
      let finish!: () => void;
      const release = new Promise<void>(resolve => { finish = resolve; });
      const transcribe = vi.fn(async () => {
        await release;
        return [first, second];
      });
      const runtimeRequest = vi.fn(getAsrRuntime);
      const deps = { transport, getAsrRuntime: runtimeRequest, transcribe };
      const previous = createAgentBridgeVideoService(deps);
      const current = createAgentBridgeVideoService(deps);
      const active = previous.transcribeVideo({ bvid, to: 10 });
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
      await expect(current.getSubtitles({ bvid, remote: { ...allowed, allowTranscribe: false } }))
        .rejects.toMatchObject({ reason: "remote-transcribe-disabled" });
      const forced = current.transcribeVideo({ bvid, force: true, remote: allowed, from: 25 });
      await vi.waitFor(() => expect(runtimeRequest).toHaveBeenCalledTimes(3));
      finish();
      await expect(active).resolves.toMatchObject({ subtitle: { items: [first] } });
      await expect(forced).resolves.toMatchObject({ subtitle: { items: [second] } });
      expect(transcribe).toHaveBeenCalledTimes(1);
    });

    it.each(["语音服务响应超时", "The message port closed before a response was received."])(
      "已提交后台转写但未拿到回执时禁止自动重试 %s", async message => {
        const transcribe = vi.fn().mockRejectedValue(new Error(message));
        const service = createAgentBridgeVideoService({ transport, getAsrRuntime, transcribe });
        await expect(service.transcribeVideo({ bvid, force: true })).rejects.toMatchObject({
          error_code: "EXECUTION_UNKNOWN", retryable: false
        });
        expect(transcribe).toHaveBeenCalledTimes(1);
      }
    );

    it("不同分 P 保持独立，失败任务释放后可手动重试", async () => {
      const transcribe = vi.fn().mockRejectedValueOnce(new Error("转写中断")).mockResolvedValueOnce([second]).mockResolvedValueOnce([first]);
      const service = createAgentBridgeVideoService({ transport, getAsrRuntime, transcribe });
      const [left, right] = await Promise.allSettled([
        service.transcribeVideo({ bvid, pageIndex: 1, force: true }),
        service.transcribeVideo({ bvid, pageIndex: 2, force: true })
      ]);
      expect(left).toMatchObject({ status: "rejected", reason: { message: expect.stringContaining("转写中断") } });
      expect(right).toMatchObject({ status: "fulfilled", value: { subtitle: { items: [second] } } });
      await expect(service.transcribeVideo({ bvid, force: true })).resolves.toMatchObject({ subtitle: { items: [first] } });
      expect(transcribe).toHaveBeenCalledTimes(3);
    });
  });

  it("无字幕时后台 ASR 写入同一缓存并合并并发请求", async () => {
    const transcribe = vi.fn(async () => [{ from: 0, to: 4, content: "转写结果" }]);
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => url.includes("view") ? metaPayload() : playerPayload(false)),
      getAsrRuntime: async () => ({ enabled: true, provider, language: "zh" }),
      transcribe
    });

    const [left, right] = await Promise.all([
      service.transcribeVideo({ bvid }),
      service.transcribeVideo({ bvid })
    ]);
    expect(left.subtitle).toMatchObject({ source: "asr", language: "语音转写（中文）" });
    expect(right.subtitle.items).toEqual([{ from: 0, to: 4, content: "转写结果" }]);
    await service.getSubtitles({ bvid });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("ASR 转写落盘后同步清理过期 ASR 变体与共享译文副轨缓存", async () => {
    const staleAsrKey = getSubtitleCacheKey({
      bvid,
      cid: "100",
      identity: { kind: "asr", providerId: "old-asr", model: "old-model", lang: "auto" }
    });
    const translatedEnKey = getSubtitleCacheKey({
      bvid,
      cid: "100",
      identity: { kind: "translated", targetLang: "en" }
    });
    await saveSubtitleToCache(staleAsrKey, [{ from: 0, to: 3, content: "旧转写" }]);
    await saveSubtitleToCache(translatedEnKey, [{ from: 0, to: 3, content: "old translation" }]);

    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => url.includes("view") ? metaPayload() : playerPayload(false)),
      getAsrRuntime: async () => ({ enabled: true, provider, language: "zh" }),
      transcribe: async () => [{ from: 0, to: 4, content: "新版转写结果" }]
    });

    const result = await service.transcribeVideo({ bvid });

    expect(result.subtitle.items).toEqual([{ from: 0, to: 4, content: "新版转写结果" }]);
    await expect(loadSubtitleFromCache(staleAsrKey)).resolves.toBeNull();
    await expect(loadSubtitleFromCache(translatedEnKey)).resolves.toBeNull();
  });

  it("comments 返回前 20 条热评", async () => {
    const replies = Array.from({ length: 22 }, (_, index) => ({
      rpid: index + 1,
      member: { uname: `用户${index + 1}` },
      like: 0,
      content: { message: `评论${index + 1}` }
    }));
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("view")) return metaPayload();
        if (url.includes("reply/main")) return { code: 0, data: { replies } };
        throw new Error(`unexpected ${url}`);
      })
    });
    const result = await service.getComments({ bvid });
    expect(result.comments).toHaveLength(20);
    expect(result.commentsStatus).toBe("present");
    expect(result.video).toMatchObject({ bvid, aid: "123" });
  });

  it("comments 区分 empty 与 fetch_failed 且置顶不占 20 条热评配额", async () => {
    const replies = Array.from({ length: 20 }, (_, index) => ({
      rpid: 1000 + index,
      member: { uname: `观众${index + 1}` },
      like: 20 - index,
      content: { message: `普通评论${index + 1}` }
    }));
    const pinnedService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("view")) return metaPayload();
        if (url.includes("reply/main")) {
          return {
            code: 0,
            data: {
              top: { upper: { rpid: 9999, member: { uname: "UP主" }, like: 5, content: { message: "置顶源码链接 https://example.com" } } },
              replies
            }
          };
        }
        if (url.includes("reply/reply")) return { code: 0, data: { replies: [] } };
        throw new Error(`unexpected ${url}`);
      })
    });
    const pinnedRes = await pinnedService.getComments({ bvid });
    expect(pinnedRes.commentsStatus).toBe("present");
    expect(pinnedRes.comments).toHaveLength(21);
    expect(pinnedRes.comments[0]).toMatchObject({ uname: "UP主", pinned: true, highSignal: true });
    expect(pinnedRes.provenance).toEqual({
      subtitleSource: "none",
      timestampsReliable: false,
      tagsStatus: "fetch_failed",
      commentsStatus: "present"
    });

    const emptyService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("view")) return metaPayload();
        if (url.includes("reply/main")) return { code: 0, data: { replies: [] } };
        throw new Error(`unexpected ${url}`);
      })
    });
    const emptyRes = await emptyService.getComments({ bvid });
    expect(emptyRes.comments).toEqual([]);
    expect(emptyRes.commentsStatus).toBe("empty");
    expect(emptyRes.commentsError).toBeUndefined();
    expect(emptyRes.provenance).toEqual({
      subtitleSource: "none",
      timestampsReliable: false,
      tagsStatus: "fetch_failed",
      commentsStatus: "empty"
    });

    const failedService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("view")) return metaPayload();
        if (url.includes("reply/main")) return { code: -352, message: "风控" };
        throw new Error(`unexpected ${url}`);
      })
    });
    const failedRes = await failedService.getComments({ bvid });
    expect(failedRes.comments).toEqual([]);
    expect(failedRes.commentsStatus).toBe("fetch_failed");
    expect(failedRes.commentsError).toContain("-352");
    expect(failedRes.provenance).toEqual({
      subtitleSource: "none",
      timestampsReliable: false,
      tagsStatus: "fetch_failed",
      commentsStatus: "fetch_failed"
    });
  });

  it("仅首屏按所选分 P 读取官方 AI 总结，保留原章节和最新评论", async () => {
    const meta = metaPayload();
    const conclusionRequests: URL[] = [];
    const nav = { data: { wbi_img: {
      img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
      sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
    } } };
    const responses = new Map<string, unknown>([
      ["/x/web-interface/view", { code: 0, data: { ...meta.data, owner: { ...meta.data.owner, mid: 88 } } }],
      ["/x/web-interface/nav", nav],
      ["/x/player/wbi/v2", playerPayload()],
      ["/bfs/subtitle.json", { body: [{ from: 10, to: 15, content: "第二集" }] }]
    ]);
    const service = createAgentBridgeVideoService({
      transport: async (input) => {
        const url = new URL(input);
        if (url.pathname === "/x/web-interface/view/conclusion/get") {
          conclusionRequests.push(url);
          return { code: 0, data: { model_result: {
            summary: "站点摘要", outline: [{ title: "用法", timestamp: 10 }]
          } } };
        }
        if (url.pathname === "/x/v2/reply/main" && url.searchParams.get("mode") === "2") {
          return { code: 0, data: { replies: [{ rpid: 9, ctime: 1700000000, content: { message: "教程失效" } }] } };
        }
        return responses.get(url.pathname) ?? { code: -352 };
      }
    });
    const first = await service.getVideoBundle({ bvid, pageIndex: 2 });
    const next = await service.getVideoBundle({ bvid, pageIndex: 2, from: 10 });
    expect(first.officialSummary).toMatchObject({
      summary: "站点摘要", chapters: [{ title: "用法", from: 10, to: 90 }]
    });
    expect(first.chapters).toMatchObject([{ title: "章节" }]);
    expect(first.comments).toMatchObject([{ source: "latest", message: "教程失效" }]);
    expect(next).not.toHaveProperty("officialSummary");
    expect(conclusionRequests).toHaveLength(1);
    expect(conclusionRequests[0]?.searchParams.get("cid")).toBe("200");
    expect(conclusionRequests[0]?.searchParams.get("up_mid")).toBe("88");
  });

  it("getVideoBundle 单趟合并拉取元信息、分P、章节、过滤后字幕与前 20 条热评（含高赞楼中楼）", async () => {
    let viewCalls = 0;
    const replies = Array.from({ length: 22 }, (_, index) => ({
      rpid: 100 + index,
      member: { uname: `用户${index + 1}` },
      like: 30 - index,
      content: { message: `热评${index + 1}` }
    }));
    const transport = vi.fn(async (url: string) => {
      if (url.includes("x/web-interface/view")) {
        viewCalls += 1;
        return metaPayload();
      }
      if (url.includes("x/tag/archive/tags")) {
        return {
          code: 0,
          data: [
            { tag_name: "  TypeScript " },
            { tag_name: "typescript" },
            { tag_name: "MCP" }
          ]
        };
      }
      if (url.includes("x/player/wbi/v2")) return playerPayload();
      if (url.includes("i0.hdslb.com")) {
        return {
          body: [
            { from: 0, to: 5, content: "开头" },
            { from: 10, to: 15, content: "中段" },
            { from: 25, to: 30, content: "结尾" }
          ]
        };
      }
      if (url.includes("x/v2/reply/main")) return { code: 0, data: { replies } };
      if (url.includes("x/v2/reply/reply")) {
        const root = new URL(url).searchParams.get("root");
        return { code: 0, data: { replies: [{ content: { message: `楼中楼-${root}` } }] } };
      }
      throw new Error(`unexpected ${url}`);
    });

    const service = createAgentBridgeVideoService({ transport });
    const result = await service.getVideoBundle({ bvid, pageIndex: 2, from: 8, to: 18 });

    expect(viewCalls).toBe(1);
    expect(result.video).toMatchObject({
      bvid,
      cid: "200",
      page: 2,
      pageCount: 2,
      duration: 90,
      tags: ["TypeScript", "MCP"],
      tagsStatus: "present"
    });
    expect(result.pages).toHaveLength(2);
    expect(result.chapters).toEqual([{ title: "章节", from: 0, to: 30, source: "player-view-points" }]);
    expect(result.subtitle).toMatchObject({
      source: "player-wbi-v2",
      trackId: "track-1",
      language: "中文",
      items: [{ from: 10, to: 15, content: "中段" }]
    });
    expect(result.comments).toHaveLength(20);
    expect(result.commentsStatus).toBe("present");
    expect(result.comments[0]).toMatchObject({
      uname: "用户1",
      message: "热评1",
      subMessages: ["楼中楼-100"]
    });
    expect(result.commentsError).toBeUndefined();
    expect(result.provenance).toEqual({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      tagsStatus: "present",
      commentsStatus: "present"
    });
  });

  it("getVideoBundle 复用标签页内容字幕，且热评失败时保留字幕并附带 commentsError", async () => {
    let viewCalls = 0;
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) {
          viewCalls += 1;
          return metaPayload();
        }
        if (url.includes("x/v2/reply/main")) return { code: -404, message: "评论区已关闭" };
        throw new Error(`unexpected ${url}`);
      })
    });

    const result = await service.getVideoBundle(
      { bvid, from: 10, to: 20 },
      async () => ({
        bvid,
        cid: "200",
        pageIndex: 2,
        chapters: [{ title: "页内章节", from: 0, to: 30, source: "bilibili" }],
        subtitle: {
          source: "bilibili",
          trackId: "tab-track",
          language: "中文",
          items: [
            { from: 2, to: 4, content: "跳过" },
            { from: 12, to: 16, content: "命中" }
          ]
        }
      })
    );

    expect(viewCalls).toBe(1);
    expect(result.video).toMatchObject({
      bvid,
      cid: "200",
      page: 2,
      tags: [],
      tagsStatus: "fetch_failed"
    });
    expect(result.chapters).toEqual([{ title: "页内章节", from: 0, to: 30, source: "bilibili" }]);
    expect(result.subtitle.items).toEqual([{ from: 12, to: 16, content: "命中" }]);
    expect(result.comments).toEqual([]);
    expect(result.commentsStatus).toBe("fetch_failed");
    expect(result.commentsError).toContain("-404");
    expect(result.provenance).toEqual({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      tagsStatus: "fetch_failed",
      commentsStatus: "fetch_failed"
    });
  });

  it("getSubtitles 精确输出 ai_subtitle 与 offscreen_asr 溯源，且 commentsStatus=disabled", async () => {
    const aiService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
        if (url.includes("x/player/wbi/v2")) {
          return {
            code: 0,
            data: {
              subtitle: {
                subtitles: [
                  {
                    id_str: "ai-track-1",
                    lan: "ai-zh",
                    lan_doc: "中文（自动生成）",
                    subtitle_url: "//i0.hdslb.com/ai.json"
                  }
                ]
              },
              view_points: []
            }
          };
        }
        if (url.includes("i0.hdslb.com/ai.json")) {
          return { body: [{ from: 1, to: 6, content: "AI 字幕" }] };
        }
        throw new Error(`unexpected ${url}`);
      })
    });
    const aiSub = await aiService.getSubtitles({ bvid });
    expect(aiSub.provenance).toEqual({
      subtitleSource: "ai_subtitle",
      timestampsReliable: true,
      tagsStatus: "empty",
      commentsStatus: "disabled"
    });

    const asrService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [{ tag_name: "ASR" }] };
        if (url.includes("x/player/wbi/v2")) {
          return { code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } };
        }
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: vi.fn(async () => ({
        enabled: true,
        provider: {
          id: "asr-1",
          presetId: "custom",
          type: "openai-transcriptions" as const,
          name: "ASR",
          baseUrl: "https://asr.example.com",
          apiKey: "k",
          model: "whisper",
          supportsTimestamps: true,
          enabled: true
        },
        language: "zh"
      })),
      transcribe: vi.fn(async () => [{ from: 0, to: 5, content: "离屏转写" }])
    });
    await asrService.transcribeVideo({ bvid });
    const asrSub = await asrService.getSubtitles({ bvid });
    expect(asrSub.provenance).toEqual({
      subtitleSource: "offscreen_asr",
      timestampsReliable: true,
      tagsStatus: "present",
      commentsStatus: "disabled"
    });

    const asrNoTsService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
        if (url.includes("x/player/wbi/v2")) {
          return { code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } };
        }
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: vi.fn(async () => ({
        enabled: true,
        provider: {
          id: "asr-2",
          presetId: "custom",
          type: "openai-transcriptions" as const,
          name: "ASR No TS",
          baseUrl: "https://asr.example.com",
          apiKey: "k",
          model: "plain-text-asr",
          supportsTimestamps: false,
          enabled: true
        },
        language: "zh"
      })),
      transcribe: vi.fn(async () => [{ from: 0, to: 5, content: "插值时间戳转写" }])
    });
    await asrNoTsService.transcribeVideo({ bvid });
    const asrNoTsSub = await asrNoTsService.getSubtitles({ bvid });
    expect(asrNoTsSub.provenance).toEqual({
      subtitleSource: "offscreen_asr",
      timestampsReliable: false,
      tagsStatus: "empty",
      commentsStatus: "disabled"
    });
  });

  it("transcribeVideo 绕过自动转写开关按需触发 manual ASR，且 force=true 跳过缓存重转写", async () => {
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce([{ from: 0, to: 5, content: "首次按需转写" }])
      .mockResolvedValueOnce([{ from: 0, to: 5, content: "强制重转写" }]);
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: vi.fn(async () => ({
        enabled: false,
        provider: {
          id: "asr-manual",
          presetId: "custom",
          type: "openai-transcriptions" as const,
          name: "ASR",
          baseUrl: "https://asr.example.com",
          apiKey: "k",
          model: "whisper",
          supportsTimestamps: true,
          enabled: true
        },
        language: "zh"
      })),
      transcribe
    });

    const first = await service.transcribeVideo({ bvid });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenLastCalledWith(
      bvid,
      "100",
      expect.objectContaining({
        trigger: "manual",
        realBvid: bvid,
        contentKind: "ugc",
        aid: "123",
        expectedDurationSec: 60
      })
    );
    expect(first.subtitle.items[0]?.content).toBe("首次按需转写");
    expect(first.provenance.subtitleSource).toBe("offscreen_asr");

    const cached = await service.transcribeVideo({ bvid });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(cached.subtitle.items[0]?.content).toBe("首次按需转写");

    const forced = await service.transcribeVideo({ bvid, force: true });
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(forced.subtitle.items[0]?.content).toBe("强制重转写");
  });

  it("getAsrDiagnostics 输出脱敏诊断状态，且缺 Key 时 transcribeVideo 提前给出明确配置指引", async () => {
    const missingKeyService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: vi.fn(async () => ({
        enabled: true,
        provider: {
          id: "sf",
          presetId: "siliconflow",
          type: "openai-transcriptions" as const,
          name: "硅基流动",
          baseUrl: "https://api.siliconflow.cn/v1/audio/transcriptions",
          apiKey: "",
          model: "XingChenAGI/XingChenASR-V3.2",
          supportsTimestamps: true,
          enabled: true
        },
        providerCount: 1,
        hasApiKey: false,
        hostPermissionGranted: true,
        language: "zh"
      })),
      transcribe: vi.fn()
    });

    const diag = await missingKeyService.getAsrDiagnostics();
    expect(diag).toMatchObject({
      configured: true,
      ready: false,
      autoFallback: true,
      providerCount: 1,
      providerName: "硅基流动",
      hasApiKey: false,
      hostPermissionGranted: true,
      issue: "missing-key"
    });
    expect(diag.hint).toContain("设置 → 语音识别");
    expect("apiKey" in diag).toBe(false);

    await expect(missingKeyService.transcribeVideo({ bvid })).rejects.toThrow("缺少 API Key");

    const noProviderService = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("x/web-interface/view")) return metaPayload();
        if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: vi.fn(async () => ({
        enabled: true,
        provider: null,
        providerCount: 0,
        hasApiKey: false,
        language: "zh"
      })),
      transcribe: vi.fn()
    });

    const noProviderDiag = await noProviderService.getAsrDiagnostics();
    expect(noProviderDiag.issue).toBe("no-provider");
    expect(noProviderDiag.hint).toContain("阿里云百炼");
    expect(noProviderDiag.hint).toContain("Groq");
    expect(noProviderDiag.hint).toContain("腾讯云");
    expect(noProviderDiag.hint).not.toContain("硅基流动");

    await expect(noProviderService.transcribeVideo({ bvid })).rejects.toThrow("阿里云百炼");
  });

  it("支持番剧、课堂、av 号与带单集参数的 medialist 无头拉取字幕、热评与规范化回显", async () => {
    const requestedUrls: string[] = [];
    const transport = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes("pgc/view/web/season")) {
        return {
          code: 0,
          result: {
            season_id: 9001,
            title: "星际动画",
            evaluate: "番剧简介",
            up_info: { uname: "官方番剧" },
            episodes: [
              {
                id: 5001,
                aid: 70001,
                bvid: "BV1pgc0000001",
                cid: 80001,
                title: "1",
                long_title: "启航",
                duration: 45000
              }
            ]
          }
        };
      }
      if (url.includes("pugv/view/web/season")) {
        return {
          code: 0,
          data: {
            season_id: 6001,
            title: "编译原理实战",
            subtitle: "课程简介",
            up_info: { uname: "讲师A" },
            user_status: { payed: 1 },
            episodes: [
              {
                id: 3001,
                aid: 90001,
                cid: 91001,
                title: "第1讲 词法分析",
                duration: 30,
                status: 1
              }
            ]
          }
        };
      }
      if (url.includes("x/web-interface/view?aid=170001")) {
        return {
          code: 0,
          data: {
            aid: 170001,
            bvid: "BV1av00000001",
            cid: 170100,
            title: "av 号视频",
            desc: "简介",
            duration: 30,
            owner: { name: "老UP" },
            pages: [{ cid: 170100, page: 1, part: "P1", duration: 30 }]
          }
        };
      }
      if (url.includes("x/tag/archive/tags")) {
        return { code: 0, data: [] };
      }
      if (url.includes("x/player/wbi/v2")) {
        return playerPayload(true);
      }
      if (url.includes("i0.hdslb.com")) {
        return { body: [{ from: 0, to: 28, content: "正片字幕" }] };
      }
      if (url.includes("x/v2/reply/main")) {
        return {
          code: 0,
          data: {
            replies: [
              { rpid: 1, member: { uname: "观众" }, like: 10, content: { message: "热评正文" } }
            ]
          }
        };
      }
      throw new Error(`unexpected ${url}`);
    });

    const service = createAgentBridgeVideoService({ transport });

    const bangumi = await service.getVideoBundle({ bvid: "bangumi:ep5001" });
    expect(bangumi.video).toMatchObject({
      bvid: "pgc~5001",
      aid: "70001",
      cid: "80001",
      contentKind: "bangumi",
      epId: "5001",
      seasonId: "9001",
      url: "https://www.bilibili.com/bangumi/play/ep5001"
    });
    expect(requestedUrls.some((u) => u.includes("x/player/wbi/v2") && u.includes("bvid=BV1pgc0000001") && !u.includes("pgc~"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("x/v2/reply/main?type=1&oid=70001"))).toBe(true);

    requestedUrls.length = 0;
    const cheese = await service.getVideoBundle({ bvid: "https://www.bilibili.com/cheese/play/ep3001" });
    expect(cheese.video).toMatchObject({
      bvid: "cheese~3001",
      aid: "90001",
      cid: "91001",
      contentKind: "cheese",
      epId: "3001",
      seasonId: "6001",
      url: "https://www.bilibili.com/cheese/play/ep3001"
    });
    expect(requestedUrls.some((u) => u.includes("x/player/wbi/v2") && !u.includes("bvid=") && u.includes("cid=91001"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("x/v2/reply/main?type=33&oid=3001"))).toBe(true);

    requestedUrls.length = 0;
    const avRes = await service.getSubtitles({ bvid: "av170001" });
    expect(avRes.video).toMatchObject({
      bvid: "BV1av00000001",
      aid: "170001",
      cid: "170100",
      url: "https://www.bilibili.com/video/BV1av00000001/"
    });

    const medialistRes = await service.getSubtitles({
      bvid: "https://www.bilibili.com/medialist/play/watchlater?oid=170001"
    });
    expect(medialistRes.video.bvid).toBe("BV1av00000001");
  });

  it("裸 ep/ss 与纯 medialist 入口立即报错且不发上游请求", async () => {
    const transport = vi.fn(async () => {
      throw new Error("should not call transport");
    });
    const service = createAgentBridgeVideoService({ transport });

    await expect(service.getSubtitles({ bvid: "ep12345" })).rejects.toThrow("bangumi:ep12345");
    await expect(service.getVideoBundle({ bvid: "ss9988" })).rejects.toThrow("cheese:ss9988");
    await expect(
      service.getSubtitles({ bvid: "https://www.bilibili.com/medialist/play/watchlater" })
    ).rejects.toThrow("collections");
    expect(transport).not.toHaveBeenCalled();
  });

  it("试看/会员/地区受限中止 ASR 转写且不写入字幕缓存槽", async () => {
    const restrictedCases = [
      {
        epId: "6101",
        cid: "81001",
        error: new PlayurlRestrictedError("preview-only", "仅试看"),
        expectedMsg: "仅可试看"
      },
      {
        epId: "6102",
        cid: "81002",
        error: Object.assign(new Error("vip"), { reason: "bili-vip-required" }),
        expectedMsg: "大会员或付费购买"
      },
      {
        epId: "6103",
        cid: "81003",
        error: Object.assign(new Error("region"), { reason: "bili-region-limited" }),
        expectedMsg: "版权地区限制"
      }
    ];

    for (const item of restrictedCases) {
      const storageBvid = `pgc~${item.epId}`;
      const transcribe = vi.fn(async () => {
        throw item.error;
      });
      const service = createAgentBridgeVideoService({
        transport: vi.fn(async (url: string) => {
          if (url.includes("pgc/view/web/season")) {
            return {
              code: 0,
              result: {
                season_id: 9100,
                title: "会员番剧",
                episodes: [
                  {
                    id: Number(item.epId),
                    aid: 71001,
                    bvid: "BV1vip0000001",
                    cid: Number(item.cid),
                    title: "1",
                    duration: 1500000,
                    is_preview: 1
                  }
                ]
              }
            };
          }
          if (url.includes("x/player/wbi/v2")) return playerPayload(false);
          throw new Error(`unexpected ${url}`);
        }),
        getAsrRuntime: async () => ({ enabled: true, provider, language: "zh" }),
        transcribe
      });

      await expect(service.transcribeVideo({ bvid: `bangumi:ep${item.epId}` })).rejects.toThrow(item.expectedMsg);
      expect(transcribe).toHaveBeenCalledWith(
        storageBvid,
        item.cid,
        expect.objectContaining({
          contentKind: "bangumi",
          epId: item.epId,
          isPreviewHint: true
        })
      );
      const cacheKey = getSubtitleCacheKey({
        bvid: storageBvid,
        cid: item.cid,
        identity: { kind: "asr", providerId: provider.id, model: provider.model, lang: "zh" }
      });
      await expect(loadSubtitleFromCache(cacheKey)).resolves.toBeNull();
    }
  });

  it("试看片段即使上游 ASR 返回字幕也不得写入 IDB 缓存槽（isPreview 守卫）", async () => {
    const storageBvid = "pgc~40999";
    const service = createAgentBridgeVideoService({
      transport: vi.fn(async (url: string) => {
        if (url.includes("pgc/view/web/season?ep_id=40999")) {
          return {
            code: 0,
            result: {
              season_id: 9099,
              title: "试看测试番",
              episodes: [
                {
                  id: 40999,
                  aid: 77999,
                  cid: 88999,
                  bvid: "BV1prev000999",
                  title: "1",
                  long_title: "第1话",
                  duration: 1440000,
                  is_preview: 1
                }
              ]
            }
          };
        }
        if (url.includes("x/player/wbi/v2")) return playerPayload(false);
        throw new Error(`unexpected ${url}`);
      }),
      getAsrRuntime: async () => ({ enabled: true, provider, language: "zh" }),
      transcribe: vi.fn(async () => [{ from: 0, to: 10, content: "仅试看前六分钟片段" }])
    });

    const result = await service.transcribeVideo({ bvid: "bangumi:ep40999" });
    expect(result.subtitle.items).toHaveLength(1);

    const cacheKey = getSubtitleCacheKey({
      bvid: storageBvid,
      cid: "88999",
      identity: { kind: "asr", providerId: provider.id, model: provider.model, lang: "zh" }
    });
    await expect(loadSubtitleFromCache(cacheKey)).resolves.toBeNull();
  });

  it("硅基流动 XingChenAGI 的按量计费确认仅在请求转写时校验", async () => {
    const sfProvider = {
      id: "asr-sf",
      presetId: "siliconflow",
      name: "SiliconFlow 硅基流动",
      type: "openai-transcriptions" as const,
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "XingChenAGI/XingChenASR-V3.2",
      supportsTimestamps: true,
      enabled: true
    };
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(SILICONFLOW_BILLING_CUTOFF_MS + 1000);
    try {
      const transcribeSpy = vi.fn(async () => [{ from: 0, to: 4, content: "转写文本" }]);
      const blockedService = createAgentBridgeVideoService({
        transport: vi.fn(async (url: string) => (url.includes("view") ? metaPayload() : playerPayload(false))),
        getAsrRuntime: async () => ({
          enabled: true,
          provider: sfProvider,
          hasApiKey: true,
          hostPermissionGranted: true,
          siliconFlowPaidConfirmed: false,
          language: "auto"
        }),
        transcribe: transcribeSpy
      });

      await expect(blockedService.transcribeVideo({ bvid })).rejects.toThrow(/按量计费.*阿里云百炼.*Groq.*腾讯云/);
      await expect(blockedService.getSubtitles({ bvid })).rejects.toMatchObject({ error_code: "NO_SUBTITLE" });
      expect(transcribeSpy).not.toHaveBeenCalled();

      const confirmedService = createAgentBridgeVideoService({
        transport: vi.fn(async (url: string) => (url.includes("view") ? metaPayload() : playerPayload(false))),
        getAsrRuntime: async () => ({
          enabled: true,
          provider: sfProvider,
          hasApiKey: true,
          hostPermissionGranted: true,
          siliconFlowPaidConfirmed: true,
          language: "auto"
        }),
        transcribe: transcribeSpy
      });
      const result = await confirmedService.transcribeVideo({ bvid, force: true });
      expect(result.subtitle.items).toHaveLength(1);
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("defaultAsrRuntime 对阿里云百炼预检全部所需域名（缺 OSS 权限即阻断，全部授权才放行）", async () => {
    const bailianProvider = {
      id: "asr-bailian",
      presetId: "bailian-paraformer",
      name: "阿里云百炼",
      type: "dashscope-paraformer" as const,
      baseUrl: "https://dashscope.aliyuncs.com/api/v1",
      model: "paraformer-v2",
      supportsTimestamps: true,
      enabled: true
    };
    const prevChrome = globalThis.chrome;
    const checkedOrigins: string[] = [];
    let ossGranted = false;
    const snapshotKeys = [
      "asrProviders",
      "asrProviderKeys",
      "activeAsrProviderId",
      "asrAutoFallback",
      "asrLanguage",
      "asrSiliconFlowPaidConfirmed"
    ];
    invalidate(snapshotKeys);
    vi.stubGlobal("chrome", {
      ...prevChrome,
      storage: {
        ...prevChrome?.storage,
        sync: {
          get: vi.fn(async () => ({
            asrProviders: [bailianProvider],
            activeAsrProviderId: "asr-bailian",
            asrAutoFallback: true,
            asrLanguage: "auto",
            asrSiliconFlowPaidConfirmed: false
          })),
          set: vi.fn(async () => {})
        },
        local: {
          get: vi.fn(async () => ({
            asrProviderKeys: { "asr-bailian": "sk-bailian" }
          })),
          set: vi.fn(async () => {})
        }
      },
      permissions: {
        contains: vi.fn(async ({ origins }: { origins?: string[] }) => {
          const origin = origins?.[0] || "";
          checkedOrigins.push(origin);
          if (origin.includes("oss-cn-beijing")) {
            return ossGranted;
          }
          return true;
        })
      }
    });
    try {
      const transcribeSpy = vi.fn(async () => [{ from: 0, to: 5, content: "百炼结果" }]);
      const service = createAgentBridgeVideoService({
        transport: vi.fn(async (url: string) => (url.includes("view") ? metaPayload() : playerPayload(false))),
        transcribe: transcribeSpy
      });

      await expect(service.transcribeVideo({ bvid, force: true })).rejects.toThrow(/尚未获得浏览器域名访问权限/);
      expect(transcribeSpy).not.toHaveBeenCalled();
      expect(checkedOrigins.some((o) => o.includes("oss-cn-beijing"))).toBe(true);

      ossGranted = true;
      const result = await service.transcribeVideo({ bvid, force: true });
      expect(result.subtitle.items).toHaveLength(1);
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
    } finally {
      invalidate(snapshotKeys);
      vi.stubGlobal("chrome", prevChrome);
    }
  });

  it("defaultAsrRuntime 对腾讯云按 AppID 决定是否预检极速版域名（无 AppID 不因缺极速版权限阻断）", async () => {
    const tencentProvider = {
      id: "asr-tencent",
      presetId: "tencent-asr",
      name: "腾讯云 ASR",
      type: "tencent-asr" as const,
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      supportsTimestamps: true,
      enabled: true
    };
    const prevChrome = globalThis.chrome;
    const checkedOrigins: string[] = [];
    let savedTencentKey = JSON.stringify({ secretId: "AKID_STD", secretKey: "SECRET_STD" });
    const snapshotKeys = [
      "asrProviders",
      "asrProviderKeys",
      "activeAsrProviderId",
      "asrAutoFallback",
      "asrLanguage",
      "asrSiliconFlowPaidConfirmed"
    ];
    invalidate(snapshotKeys);
    vi.stubGlobal("chrome", {
      ...prevChrome,
      storage: {
        ...prevChrome?.storage,
        sync: {
          get: vi.fn(async () => ({
            asrProviders: [tencentProvider],
            activeAsrProviderId: "asr-tencent",
            asrAutoFallback: true,
            asrLanguage: "auto",
            asrSiliconFlowPaidConfirmed: false
          })),
          set: vi.fn(async () => {})
        },
        local: {
          get: vi.fn(async () => ({
            asrProviderKeys: { "asr-tencent": savedTencentKey }
          })),
          set: vi.fn(async () => {})
        }
      },
      permissions: {
        contains: vi.fn(async ({ origins }: { origins?: string[] }) => {
          const origin = origins?.[0] || "";
          checkedOrigins.push(origin);
          if (origin.includes("asr.cloud.tencent.com")) {
            return false;
          }
          return true;
        })
      }
    });
    try {
      const transcribeSpy = vi.fn(async () => [{ from: 0, to: 5, content: "腾讯云结果" }]);
      const service = createAgentBridgeVideoService({
        transport: vi.fn(async (url: string) => (url.includes("view") ? metaPayload() : playerPayload(false))),
        transcribe: transcribeSpy
      });

      const okResult = await service.transcribeVideo({ bvid, force: true });
      expect(okResult.subtitle.items).toHaveLength(1);
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
      expect(checkedOrigins.some((o) => o.includes("asr.cloud.tencent.com"))).toBe(false);

      savedTencentKey = JSON.stringify({
        secretId: "AKID_FLASH",
        secretKey: "SECRET_FLASH",
        appId: "1250000099"
      });
      invalidate(snapshotKeys);
      await expect(service.transcribeVideo({ bvid, force: true })).rejects.toThrow(/尚未获得浏览器域名访问权限/);
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
      expect(checkedOrigins.some((o) => o.includes("asr.cloud.tencent.com"))).toBe(true);
    } finally {
      invalidate(snapshotKeys);
      vi.stubGlobal("chrome", prevChrome);
    }
  });

  it("元数据超时时尚未启动页内字幕读取或自动转写", async () => {
    const service = createAgentBridgeVideoService({
      transport: async () => { throw new Error("元数据超时"); }
    });
    const loadContent = vi.fn(async () => null);
    await expect(service.getVideoBundle({ bvid }, loadContent)).rejects.toThrow("元数据超时");
    expect(loadContent).not.toHaveBeenCalled();
  });
});
