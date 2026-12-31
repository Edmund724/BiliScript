import { buildSrt } from "@biliscript/core/subtitle/export";
import { compileSubtitleQuery } from "@biliscript/reader/views/subtitle-search";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { resetModuleState } from "../setup.js";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import { createAsrFallback } from "../../apps/extension/src/asr/fallback.js";
import type {
  AsrFallback,
  CreateAsrFallbackDeps,
  SubtitleItem
} from "../../apps/extension/src/asr/fallback.js";
import type { AsrAttemptOutcome } from "../../apps/extension/src/asr/protocol.js";
import {
  state,
  clipState,
  transitionReaderShell,
  triggerSubtitleSessionBoundary
} from "@biliscript/reader/state/page-state";
import { PlayurlRestrictedError } from "../../apps/extension/src/asr/audio-source.js";
import {
  getSubtitleCacheKey,
  loadSubtitleFromCache,
  persistAsrSubtitleToCache,
  saveSubtitleToCache
} from "../../apps/extension/src/subtitle/cache.js";
import { persistDirectAsrSubtitleToCache } from "../../apps/extension/src/subtitle/direct-subtitle-cache.js";
import {
  acceptSubtitle as realAcceptSubtitle,
  commitNoSubtitle as realCommitNoSubtitle,
  configureCommitUi
} from "../../apps/extension/src/subtitle/commit.js";
import { subscribeReaderPresenter } from "../../apps/extension/src/reader/event-bus.js";
import { BUILTIN_OFFLINE_ASR_MODEL_ID, BUILTIN_OFFLINE_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { getAsrFailureNotice } from "@biliscript/core/settings/asr-failure-notice";
import { registerDebugGate } from "@biliscript/core/shared/logging";

const BVID = "BV1test000000";
const CID = "101";
const VIDEO_DURATION = 300;
const RUN_ID = 1;

const PROVIDER = {
  id: "p1",
  type: "openai-transcriptions",
  name: "本地 Whisper",
  model: "whisper-large-v3",
  supportsTimestamps: true
};

const TRANSCRIBED_BODY = [
  { from: 0, to: 1.2, content: "你好" },
  { from: 1.5, to: 2.4, content: "世界" },
  { from: 3, to: 290, content: "收尾长句" }
];

function asrCacheKey({ providerId = "p1", model = "whisper-large-v3", lang = "auto" } = {}) {
  return getSubtitleCacheKey({
    bvid: BVID,
    cid: CID,
    identity: { kind: "asr", providerId, model, lang }
  });
}

type DepsFns = Required<Omit<CreateAsrFallbackDeps, "beginAsrRecovery">>;

type Deps = { [K in keyof DepsFns]: Mock<DepsFns[K]> };

function buildDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    getSettings: vi.fn<DepsFns["getSettings"]>(async () => state.settings),
    loadProviders: vi.fn<DepsFns["loadProviders"]>(async () => [PROVIDER]),
    setStatus: vi.fn<DepsFns["setStatus"]>(),
    acceptSubtitle: vi.fn<DepsFns["acceptSubtitle"]>(realAcceptSubtitle),
    commitNoSubtitle: vi.fn<DepsFns["commitNoSubtitle"]>(realCommitNoSubtitle),
    runAsrPipeline: vi.fn<DepsFns["runAsrPipeline"]>(async () => []),
    broadcastSubtitleStatus: vi.fn<DepsFns["broadcastSubtitleStatus"]>(),
    probeYoutubeAudioTrack: vi.fn<DepsFns["probeYoutubeAudioTrack"]>(async () => null),
    queryOfflineModelStatus: vi.fn<DepsFns["queryOfflineModelStatus"]>(async () => null),
    sleepFor: vi.fn<DepsFns["sleepFor"]>(async () => {}),
    now: vi.fn<DepsFns["now"]>(() => Date.now()),
    ...overrides
  };
}

let storageHost: ChromeHost;
let deps: Deps;
let fallback: AsrFallback;

beforeEach(() => {
  resetModuleState();
  storageHost = installChromeHost();

  configureCommitUi({
    setStatus: vi.fn()
  });

  clipState.setFetchRunId(RUN_ID);
  clipState.setBvid(BVID);
  clipState.setAid("");
  clipState.setCid(CID);
  clipState.setContentKind("ugc");
  clipState.setEpId("");
  clipState.setSeasonId("");
  clipState.setIsPreview(false);
  clipState.setVideoDuration(VIDEO_DURATION);
  clipState.setSubtitles([]);
  clipState.setSubtitleBody([]);
  clipState.setSubtitleFetchState("idle");
  state.settings = {
    ...state.settings,
    asrAutoFallback: "always",
    activeAsrProviderId: "p1",
    asrLanguage: "auto"
  };

  deps = buildDeps();
  fallback = createAsrFallback(deps);
});

function stubPendingPipeline() {
  const pending: Array<{
    resolve: (body: SubtitleItem[]) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  deps.runAsrPipeline.mockImplementation(() => {
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  });
  return pending;
}

describe("maybeRunAsrFallback skip 闸门", () => {
  it("策略为 on-demand 或 manual 时打开视频不自动触发（trigger=auto 返回 skip 并记录 asr-disabled）", async () => {
    state.settings.asrAutoFallback = "on-demand";
    const onDemandOpenResult = await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(onDemandOpenResult).toBe("skip");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus).not.toHaveBeenCalled();
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-disabled");

    clipState.setNoSubtitleReason(null);
    state.settings.asrAutoFallback = "manual";
    const manualOpenResult = await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(manualOpenResult).toBe("skip");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-disabled");
  });

  it("trigger=on-demand：on-demand 与 always 模式自动放行并透传 trigger=on-demand，manual 模式阻断返回 skip", async () => {
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    state.settings.asrAutoFallback = "manual";
    const manualBlocked = await fallback.maybeRunAsrFallback({ runId: RUN_ID, trigger: "on-demand" });
    expect(manualBlocked).toBe("skip");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-disabled");

    state.settings.asrAutoFallback = "on-demand";
    const onDemandDone = await fallback.maybeRunAsrFallback({ runId: RUN_ID, trigger: "on-demand" });
    expect(onDemandDone).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.runAsrPipeline).toHaveBeenLastCalledWith(expect.objectContaining({ trigger: "on-demand" }));
  });

  it("manual=true（配置回流继续手动转写）：即便策略为 manual 也绕过自动策略并按 trigger=manual 执行", async () => {
    state.settings.asrAutoFallback = "manual";
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID, manual: true });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.runAsrPipeline).toHaveBeenCalledWith(expect.objectContaining({ trigger: "manual" }));
  });

  it("无可用平台（loadProviders 为空）：返回 skip", async () => {
    state.settings.activeAsrProviderId = "";
    deps.loadProviders.mockResolvedValue([]);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("skip");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("no-asr-config");
  });

  it("列表非空但 activeAsrProviderId 为空或悬空：自动回退到列表首项并执行转写", async () => {
    state.settings.activeAsrProviderId = "ghost";
    deps.loadProviders.mockResolvedValue([{ id: "other", type: "openai-transcriptions", name: "其他", model: "m1" }]);
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
  });

  it("offscreen 配置级 asr-skip：静默返回 skip，补 asr-done 终态广播解除等待标志", async () => {
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("没有激活的语音识别平台"), { code: "asr-skip" })
    );

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("skip");
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
  });

  it("offscreen asr-skip 携带结构化 reason：随错误落 clipState.noSubtitleReason", async () => {
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("ASR 自动回退未开启"), { code: "asr-skip", reason: "asr-disabled" })
    );
    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("skip");
    expect(clipState.noSubtitleReason).toBe("asr-disabled");

    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("没有激活的语音识别平台"), { code: "asr-skip", reason: "no-asr-config" })
    );
    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("skip");
    expect(clipState.noSubtitleReason).toBe("no-asr-config");
  });

  it("offscreen asr-skip 无 reason（config 消息失败/超时）：原因归 null（未知）", async () => {
    clipState.setNoSubtitleReason("asr-disabled");
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("get-asr-runtime-config timeout"), { code: "asr-skip" })
    );

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("skip");

    expect(clipState.noSubtitleReason).toBe(null);
  });
});

describe("maybeRunAsrFallback 成功与缓存", () => {
  it("新转写在逐词分句、缓存重读、搜索和导出中共用间距，保留原词和时间", async () => {
    const words = [
      { word: "第", start: 0, end: 0.3 },
      { word: "3", start: 0.3, end: 0.6 },
      { word: "章", start: 0.6, end: 1.2 }
    ];
    deps.runAsrPipeline.mockResolvedValue([
      { from: 0, to: 1.2, content: "第3章", words },
      { from: 3, to: 290, content: "看A S R的90%效果" }
    ]);
    await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    const cached = await loadSubtitleFromCache(asrCacheKey());
    expect(cached).toMatchObject([
      { from: 0, to: 1.2, content: "第 3 章", words },
      { from: 3, to: 290, content: "看 A S R 的 90% 效果" }
    ]);
    const first = state.clip.subtitleBody;
    expect(first[0]).toEqual({ from: 0, to: 1.2, content: "第 3 章" });
    expect(compileSubtitleQuery("3 章", "i").test(first[0].content)).toBe(true);
    expect(buildSrt(first)).toContain("00:00:00,000 --> 00:00:01,200\n第 3 章");
    await realAcceptSubtitle({
      body: cached!, selectedSubtitleId: "asr", selectedSubtitleUrl: "", selectedSubtitleLang: "语音转写"
    });
    expect(state.clip.subtitleBody).toEqual(first);
  });

  it("旧转写缓存沿用原文", async () => {
    await saveSubtitleToCache(asrCacheKey(), [{ from: 0, to: 290, content: "第3章" }]);
    await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(state.clip.subtitleBody[0].content).toBe("第3章");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
  });
  it("配置齐全：管线产出字幕 → 伪轨道 + ready + 写缓存 + 清理旧 ASR 变体 + asr-done 广播", async () => {
    const staleVariantKey = asrCacheKey({ providerId: "p1", model: "whisper-old" });
    await saveSubtitleToCache(staleVariantKey, [{ from: 0, to: 5, content: "旧变体" }]);
    clipState.setNoSubtitleReason("asr-empty");
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    const pipelineArgs = deps.runAsrPipeline.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(pipelineArgs).toEqual(
      expect.objectContaining({
        bvid: BVID,
        cid: CID
      })
    );
    expect(pipelineArgs.provider).toBeUndefined();
    expect(pipelineArgs.durationSec).toBeUndefined();
    expect(pipelineArgs.runId).toBeUndefined();
    expect(pipelineArgs.isStale).toBeUndefined();

    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual([
      { from: 0, to: 2.4, content: "你好世界" },
      { from: 3, to: 290, content: "收尾长句" }
    ]);
    expect(clipState.noSubtitleReason).toBe(null);
    expect(state.clip.subtitles[0]).toEqual({
      id: "asr",
      lan: "asr-zh",
      lanDoc: "语音转写",
      subtitleUrl: "",
      source: "asr",
      origin: "asr"
    });
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.selectedSubtitleLang).toBe("语音转写");

    expect(deps.acceptSubtitle).toHaveBeenCalledTimes(1);
    expect(deps.acceptSubtitle).toHaveBeenCalledWith({
      body: TRANSCRIBED_BODY,
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写"
    });

    const runningStatus = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(runningStatus.some((s) => s.includes("无字幕轨，正在使用语音转写生成字幕…"))).toBe(true);
    expect(runningStatus.some((s) => s.includes("本地 Whisper"))).toBe(false);

    const cacheKey = asrCacheKey();
    await expect(loadSubtitleFromCache(cacheKey)).resolves.toEqual(TRANSCRIBED_BODY);
    await expect(loadSubtitleFromCache(staleVariantKey)).resolves.toBeNull();

    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("语音识别完成，已生成 3 条字幕。"))).toBe(true);
  });

  it("语言档位 zh：来源串附「（中文）」，缓存键仍按 zh 档位", async () => {
    state.settings.asrLanguage = "zh";
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(state.clip.selectedSubtitleLang).toBe("语音转写（中文）");
    expect(state.clip.subtitles[0]).toEqual({
      id: "asr",
      lan: "asr-zh",
      lanDoc: "语音转写（中文）",
      subtitleUrl: "",
      source: "asr",
      origin: "asr"
    });
    await expect(loadSubtitleFromCache(asrCacheKey({ lang: "zh" }))).resolves.toEqual(TRANSCRIBED_BODY);
  });

  it("阅读视图打开时收尾通知 reader-bus：subtitle-ready（通知职责在字幕接受事务内）", async () => {
    const handler = vi.fn();
    const unsubscribe = subscribeReaderPresenter(handler);
    transitionReaderShell("open");
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(handler).toHaveBeenCalledWith({ kind: "subtitle-ready" });
    unsubscribe();
    transitionReaderShell("closed");
  });

  it("缓存命中（时长校验过）：不转写、不写缓存，直接 done 收尾", async () => {
    const cachedBody = [
      { from: 0, to: 1, content: "缓存句" },
      { from: 2, to: 290, content: "足够长的缓存字幕" }
    ];
    await storageHost.seedCacheEntry(asrCacheKey(), cachedBody);
    clipState.setNoSubtitleReason("asr-auth");
    clipState.setNoSubtitleDetail("（错误详情：HTTP 401）");

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus).not.toHaveBeenCalled();
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual(cachedBody);
    expect(clipState.noSubtitleReason).toBe(null);
    expect(clipState.noSubtitleDetail).toBe("");
    expect(state.clip.subtitles).toEqual([
      {
        id: "asr",
        lan: "asr-zh",
        lanDoc: "语音转写",
        subtitleUrl: "",
        source: "asr",
        origin: "asr"
      }
    ]);
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.selectedSubtitleLang).toBe("语音转写");
    expect(deps.acceptSubtitle).toHaveBeenCalledTimes(1);
    expect(deps.acceptSubtitle).toHaveBeenCalledWith({
      body: cachedBody,
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写"
    });
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("缓存命中"))).toBe(true);
  });

  it("缓存命中但时长校验不过：清缓存并重新转写生成", async () => {
    const cacheKey = asrCacheKey();
    await storageHost.seedCacheEntry(cacheKey, [{ from: 0, to: 10, content: "过短" }]);
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    await expect(loadSubtitleFromCache(cacheKey)).resolves.toEqual(TRANSCRIBED_BODY);
  });

  it("写缓存失败（LRU 淘汰后重试仍失败）：不阻断收尾", async () => {
    vi.mocked(globalThis.chrome.storage.local.set).mockRejectedValue(new Error("quota exceeded"));
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(state.clip.subtitleFetchState).toBe("ready");
  });
});

describe("maybeRunAsrFallback 空结果与失败", () => {
  async function transcribeWithOneGap() {
    const head = { index: 0, startSec: 0, durationSec: 60, result: { text: "前段字幕" } };
    const gap = { index: 1, startSec: 60, durationSec: 60 };
    deps.runAsrPipeline.mockImplementationOnce(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 2, failedChunks: 1, elapsedMs: 61000, failedKind: "asr-server",
        retry: { records: [head], chunks: [gap] }
      });
      return [{ from: 0, to: 60, content: head.result.text }];
    });
    await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(clipState.asrPartial?.failedChunks).toBe(1);
    const retryId = clipState.asrPartial!.retryId!;
    return { retryId, head, gap };
  }

  it("补片失败保留原稿和重试入口，补齐后完整落盘并拒绝重复请求", async () => {
    const { retryId, head, gap } = await transcribeWithOneGap();
    deps.runAsrPipeline.mockRejectedValueOnce(new Error("音频读取中断"));
    await expect(fallback.loadAsrTrack({ runId: RUN_ID, retryId })).rejects.toThrow("音频读取中断");
    expect(clipState.subtitleBody).toEqual([{ from: 0, to: 60, content: "前段字幕" }]);
    expect(clipState.asrPartial?.retryId).toBe(retryId);
    deps.runAsrPipeline.mockResolvedValueOnce(TRANSCRIBED_BODY);
    await expect(fallback.loadAsrTrack({ runId: RUN_ID, retryId })).resolves.toBe("done");
    expect(deps.runAsrPipeline.mock.calls[2][0].retry).toMatchObject({ records: [head], chunks: [gap] });
    expect(clipState.asrPartial).toBeNull();
    await expect(loadSubtitleFromCache(asrCacheKey())).resolves.toEqual(TRANSCRIBED_BODY);
    await expect(fallback.loadAsrTrack({ runId: RUN_ID, retryId })).rejects.toThrow("原转写任务已变更");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(3);
  });

  it("更换模型或切换视频后不按旧分片发送音频", async () => {
    const { retryId } = await transcribeWithOneGap();
    deps.loadProviders.mockResolvedValueOnce([{ ...PROVIDER, model: "another-model" }]);
    await expect(fallback.loadAsrTrack({ runId: RUN_ID, retryId })).rejects.toThrow("原转写任务已变更");
    await triggerSubtitleSessionBoundary("clip-switch");
    expect(clipState.asrPartial).toBeNull();
    await expect(fallback.loadAsrTrack({ runId: RUN_ID, retryId })).rejects.toThrow("原转写任务已变更");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
  });

  it("首片无人声、后续片失败时保留空稿的补片入口，不自动重跑成功片", async () => {
    const silent = { index: 0, startSec: 0, durationSec: 60, result: { text: "" } };
    const gap = { index: 1, startSec: 60, durationSec: 60 };
    deps.runAsrPipeline.mockImplementationOnce(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 2, failedChunks: 1, elapsedMs: 1000, failedKind: "asr-server",
        retry: { records: [silent], chunks: [gap] }
      });
      return [];
    });
    await fallback.loadAsrTrack({ runId: RUN_ID });
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(clipState.subtitleFetchState).toBe("empty");
    expect(clipState.asrPartial?.retryId).toBeTruthy();
    deps.runAsrPipeline.mockResolvedValueOnce(TRANSCRIBED_BODY);
    await fallback.loadAsrTrack({ runId: RUN_ID, retryId: clipState.asrPartial!.retryId! });
    expect(deps.runAsrPipeline.mock.calls[1][0].retry).toMatchObject({ records: [silent], chunks: [gap] });
    expect(clipState.subtitleFetchState).toBe("ready");
  });

  it("有字幕但后续分片失败时保留可读原稿，避免下次把残缺结果当成完整缓存", async () => {
    const partial = [{ from: 0, to: 110, content: "前段字幕" }];
    deps.runAsrPipeline.mockImplementationOnce(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({ totalChunks: 3, failedChunks: 2, elapsedMs: 61000, failedKind: "asr-server" });
      return partial;
    });

    await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(state.clip.subtitleBody).toEqual(partial);
    expect(await loadSubtitleFromCache(asrCacheKey())).toBeNull();
  });

  it("纯空结果（failedChunks=0，无人声）：原因 asr-empty、detail 清空、asr-done 广播，不写缓存", async () => {
    clipState.setNoSubtitleDetail("（错误详情：HTTP 401）");
    deps.runAsrPipeline.mockResolvedValue([]);

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(deps.broadcastSubtitleStatus).toHaveBeenCalledWith("asr-done");
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(storageHost.hasEntry(asrCacheKey())).toBe(false);
    expect(clipState.noSubtitleReason).toBe("asr-empty");
    expect(clipState.noSubtitleDetail).toBe("");
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("未识别到语音内容"))).toBe(false);
  });

  it("管线失败（带 kind）：按 kind 归类 reason、无字幕出口逆事务，文案由出口统一拼", async () => {
    clipState.setSelectedSubtitleId("asr");
    clipState.setSubtitleBody(TRANSCRIBED_BODY);
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("HTTP 401: {\"message\":\"Invalid token\"}"), { kind: "asr-auth" })
    );

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("error");
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("语音识别失败："))).toBe(false);
    expect(deps.broadcastSubtitleStatus).toHaveBeenCalledWith("asr-failed");
    expect(deps.commitNoSubtitle).toHaveBeenCalledTimes(1);
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "asr-auth" });
    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.subtitleBody).toEqual([]);
    expect(state.clip.selectedSubtitleId).toBe("");
    expect(clipState.noSubtitleReason).toBe("asr-auth");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("管线失败只带 kind（无 status/detail）：归类照旧，详情位空串", async () => {
    deps.runAsrPipeline.mockRejectedValue(Object.assign(new Error("boom"), { kind: "asr-media" }));

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("error");

    expect(clipState.noSubtitleReason).toBe("asr-media");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("管线失败未携带 kind：归 asr-unknown（不退回已删除的 asr-failed）", async () => {
    deps.runAsrPipeline.mockRejectedValue(new Error("音频解码失败"));

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("error");
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "asr-unknown" });
    expect(clipState.noSubtitleReason).toBe("asr-unknown");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("空串 failedKind 不当作类别读：归 asr-unknown 只因「没有失败信号」，状态码/报文不随之出现", async () => {
    const rawOutcome: unknown = {
      totalChunks: 3,
      failedChunks: 3,
      elapsedMs: 61000,
      failedKind: "",
      failedStatus: 401,
      failedDetail: "{\"message\":\"Invalid token\"}"
    };
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.(rawOutcome as AsrAttemptOutcome);
      return [];
    });

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("empty");

    expect(clipState.noSubtitleReason).toBe("asr-unknown");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("非空未知 failedKind 仍归 asr-unknown，但状态码照读（详情行出现）——空串用例的反面对照", async () => {
    const rawOutcome: unknown = {
      totalChunks: 3,
      failedChunks: 3,
      elapsedMs: 61000,
      failedKind: "asr-not-a-known-kind",
      failedStatus: 401,
      failedDetail: "{\"message\":\"Invalid token\"}"
    };
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.(rawOutcome as AsrAttemptOutcome);
      return [];
    });

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("empty");

    expect(clipState.noSubtitleReason).toBe("asr-unknown");
    expect(clipState.noSubtitleDetail).toContain("HTTP 401");
  });

  it("管线失败的可展示状态码非 401（kind 缺失但带 status）：reason 与详情都不猜状态码", async () => {
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("HTTP 500"), { status: 500, detail: "internal error" })
    );

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("error");

    expect(clipState.noSubtitleReason).toBe("asr-unknown");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("同一视频内的失败原因不清：第二次失败覆盖 reason/detail，不被 reset", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 3,
        failedChunks: 3,
        elapsedMs: 61000,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: "{\"message\":\"Invalid token\"}"
      });
      return [];
    });
    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).resolves.toBe("empty");
    expect(clipState.noSubtitleReason).toBe("asr-auth");
    expect(clipState.noSubtitleDetail).toContain("HTTP 401");

    clipState.setFetchRunId(2);
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("HTTP 429"), { kind: "asr-ratelimit" })
    );
    await expect(fallback.maybeRunAsrFallback({ runId: 2 })).resolves.toBe("error");

    expect(clipState.noSubtitleReason).toBe("asr-ratelimit");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("stale run（转写中切换视频）：任务不中止、缓存照落、asr-done 照发、UI 零写入", async () => {
    const pending = stubPendingPipeline();
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1));

    const statusCallsAtSwitch = deps.setStatus.mock.calls.length;
    const acceptCallsAtSwitch = deps.acceptSubtitle.mock.calls.length;

    clipState.setBvid("BV1other");
    clipState.setFetchRunId(2);
    pending[0].resolve(TRANSCRIBED_BODY);

    await expect(promise).resolves.toBe("done");

    await expect(loadSubtitleFromCache(asrCacheKey())).resolves.toEqual(TRANSCRIBED_BODY);
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    expect(deps.setStatus).toHaveBeenCalledTimes(statusCallsAtSwitch);
    expect(deps.acceptSubtitle).toHaveBeenCalledTimes(acceptCallsAtSwitch);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(state.clip.subtitleFetchState).toBe("idle");
  });

  it("stale run（切视频后空结果到站）：asr-done 照发、UI 零写入，调用方静默让位", async () => {
    const pending = stubPendingPipeline();
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1));

    const statusCallsAtSwitch = deps.setStatus.mock.calls.length;
    clipState.setBvid("BV1other");
    clipState.setFetchRunId(2);
    pending[0].resolve([]);

    await expect(promise).rejects.toMatchObject({ code: "STALE_RUN" });

    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    expect(deps.setStatus).toHaveBeenCalledTimes(statusCallsAtSwitch);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(storageHost.hasEntry(asrCacheKey())).toBe(false);
  });

  it("stale run（切视频后失败到站）：asr-failed 照发、UI 零写入", async () => {
    const pending = stubPendingPipeline();
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1));

    const statusCallsAtSwitch = deps.setStatus.mock.calls.length;
    clipState.setBvid("BV1other");
    clipState.setFetchRunId(2);
    pending[0].reject(new Error("音频解码失败"));

    await expect(promise).rejects.toMatchObject({ code: "STALE_RUN" });

    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-failed"
    ]);
    expect(deps.setStatus).toHaveBeenCalledTimes(statusCallsAtSwitch);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
  });

  it("stale 进度门控：转写中切视频，onProgress 不再触发 setStatus", async () => {
    let progress: ((message: string) => void) | undefined;
    let resolvePipeline: ((body: SubtitleItem[]) => void) | undefined;
    deps.runAsrPipeline.mockImplementation(
      ({ onProgress }) =>
        new Promise((resolve) => {
          progress = onProgress;
          resolvePipeline = resolve;
        })
    );
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(progress).toBeTruthy());

    progress!("语音识别中 1 片…");
    const callsAfterFresh = deps.setStatus.mock.calls.length;
    expect(String(deps.setStatus.mock.calls[callsAfterFresh - 1][0])).toContain("语音识别中 1 片…");

    clipState.setBvid("BV1other");
    clipState.setFetchRunId(2);
    progress!("语音识别中 2 片…");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.setStatus.mock.calls.length).toBe(callsAfterFresh);

    resolvePipeline!(TRANSCRIBED_BODY);
    await expect(promise).resolves.toBe("done");
    await expect(loadSubtitleFromCache(asrCacheKey())).resolves.toEqual(TRANSCRIBED_BODY);
  });

  it("非 stale 的 runId 过期（未发起转写前的守卫）：直接抛 STALE_RUN", async () => {
    await expect(fallback.maybeRunAsrFallback({ runId: 999 })).rejects.toMatchObject({
      code: "STALE_RUN"
    });
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus).not.toHaveBeenCalled();
  });
});

describe("maybeRunAsrFallback 整轮自动重试", () => {
  it("空 + 存在片失败（failedChunks>0）：自动重试一次，重试成功收尾 done", async () => {
    let calls = 0;
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      calls += 1;
      if (calls === 1) {
        onAttemptOutcome?.({ totalChunks: 3, failedChunks: 3, elapsedMs: 1200 });
        return [];
      }
      onAttemptOutcome?.({ totalChunks: 3, failedChunks: 0, elapsedMs: 1800 });
      return TRANSCRIBED_BODY;
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(2);
    expect(deps.sleepFor).toHaveBeenCalledTimes(1);
    expect(deps.sleepFor).toHaveBeenCalledWith(2000);
    await expect(loadSubtitleFromCache(asrCacheKey())).resolves.toEqual(TRANSCRIBED_BODY);
    expect(state.clip.subtitleBody).toEqual([
      { from: 0, to: 2.4, content: "你好世界" },
      { from: 3, to: 290, content: "收尾长句" }
    ]);
    expect(clipState.noSubtitleReason).toBe(null);
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("正在自动重试"))).toBe(true);
    expect(statusCalls.some((s) => s.includes("语音识别完成，已生成 3 条字幕。"))).toBe(true);
  });

  it("自动重试后仍空（failedChunks>0，带可重试 kind）：终态 empty、按 kind 归类、asr-done 只广播一次", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 3,
        failedChunks: 3,
        elapsedMs: 1500,
        failedKind: "asr-server",
        failedStatus: 503,
        failedDetail: "service unavailable"
      });
      return [];
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(2);
    expect(clipState.noSubtitleReason).toBe("asr-server");
    expect(clipState.noSubtitleDetail).toBe("");
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("正在自动重试"))).toBe(true);
    expect(statusCalls.some((s) => s.includes("片转写未成功"))).toBe(false);
    expect(storageHost.hasEntry(asrCacheKey())).toBe(false);
  });

  it("确定性失败（asr-auth 密钥无效）：不触发整轮自动重试，直接归类 asr-auth 并保留 HTTP 401 详情", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 1,
        failedChunks: 1,
        elapsedMs: 400,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: '{"code":30014,"data":null,"message":"Token is invalid."}'
      });
      return [];
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.sleepFor).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-auth");
    expect(clipState.noSubtitleDetail).toBe(
      getAsrFailureNotice("asr-auth", {
        status: 401,
        detail: '{"code":30014,"data":null,"message":"Token is invalid."}'
      }).detail
    );
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("正在自动重试"))).toBe(false);
  });

  it("自动重试后仍空（failedChunks>0，无 kind）：归 asr-unknown、detail 清空", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      clipState.setNoSubtitleDetail("（错误详情：HTTP 999）");
      onAttemptOutcome?.({ totalChunks: 3, failedChunks: 3, elapsedMs: 1500 });
      return [];
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(clipState.noSubtitleReason).toBe("asr-unknown");
    expect(clipState.noSubtitleDetail).toBe("");
  });

  it("存在片失败但非快速失败（elapsed 超阈值）：不自动重试，按 kind 归类", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({ totalChunks: 5, failedChunks: 5, elapsedMs: 61000, failedKind: "asr-server" });
      return [];
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.sleepFor).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-server");
  });

  it("纯空结果（failedChunks=0，无人声）：不自动重试，原因 asr-empty（文案出口不在本路径）", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({ totalChunks: 3, failedChunks: 0, elapsedMs: 4000 });
      return [];
    });

    const result = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(result).toBe("empty");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.sleepFor).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("asr-empty");
    expect(clipState.noSubtitleDetail).toBe("");
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(statusCalls.some((s) => s.includes("未识别到语音内容"))).toBe(false);
  });

  it("重试窗口内切视频：重试照跑、终态静默让位（asr-done 广播 + 零 UI 写入）", async () => {
    const deferred: Array<(body: SubtitleItem[]) => void> = [];
    deps.runAsrPipeline.mockImplementation(({ onAttemptOutcome }) => {
      onAttemptOutcome?.({ totalChunks: 3, failedChunks: 3, elapsedMs: 1000 });
      return new Promise((resolve) => {
        deferred.push(resolve);
      });
    });
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1));

    deferred[0]([]);
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(2));
    expect(deps.sleepFor).toHaveBeenCalledTimes(1);

    const statusCallsAtSwitch = deps.setStatus.mock.calls.length;
    clipState.setBvid("BV1other");
    clipState.setFetchRunId(2);
    deferred[1]([]);

    await expect(promise).rejects.toMatchObject({ code: "STALE_RUN" });
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(2);
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
    expect(deps.setStatus).toHaveBeenCalledTimes(statusCallsAtSwitch);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
  });
});

describe("工厂单元导出", () => {
  it("hasActiveAsrTranscribe：无转写为 false，发起后为 true，完成清理后回到 false", async () => {
    expect(fallback.hasActiveAsrTranscribe({ bvid: BVID, cid: CID })).toBe(false);

    const pending = stubPendingPipeline();
    const promise = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() =>
      expect(fallback.hasActiveAsrTranscribe({ bvid: BVID, cid: CID })).toBe(true)
    );

    pending[0].resolve(TRANSCRIBED_BODY);
    await promise;
    expect(fallback.hasActiveAsrTranscribe({ bvid: BVID, cid: CID })).toBe(false);
  });

  it("awaitActiveAsrTranscribe：无进行中转写时静默返回，不触碰 UI", async () => {
    await expect(
      fallback.awaitActiveAsrTranscribe({ runId: RUN_ID, bvid: BVID, cid: CID })
    ).resolves.toBeUndefined();
    expect(deps.setStatus).not.toHaveBeenCalled();
    expect(deps.broadcastSubtitleStatus).not.toHaveBeenCalled();
  });

  it("awaitActiveAsrTranscribe 空结果（带 kind）：写原因与详情，并经状态栏出完整文案", async () => {
    const pending = stubPendingPipeline();
    const first = fallback.maybeRunAsrFallback({ runId: RUN_ID });
    await vi.waitFor(() => expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1));

    const waiter = fallback.awaitActiveAsrTranscribe({ runId: RUN_ID, bvid: BVID, cid: CID });
    pending[0].resolve([]);
    await expect(waiter).resolves.toBeUndefined();
    await first;

    expect(clipState.noSubtitleReason).toBe("asr-empty");
    expect(clipState.noSubtitleDetail).toBe("");
    const statusCalls = deps.setStatus.mock.calls.map((c) => String(c[0]));
    expect(
      statusCalls.some((s) => s.includes("当前视频无字幕。") && s.includes("未识别到语音内容"))
    ).toBe(true);
    expect(deps.broadcastSubtitleStatus).toHaveBeenCalledWith("asr-done");
  });
});

describe("PGC / PUGV 试看防污染与权限受限硬拦截", () => {
  it("遇 PlayurlRestrictedError（preview-only / vip / region）立即中止，不重试且缓存槽零写入", async () => {
    clipState.setBvid("pgc~30002");
    clipState.setCid("60002");
    clipState.setAid("50002");
    clipState.setContentKind("bangumi");
    clipState.setEpId("30002");
    clipState.setVideoDuration(1440);
    clipState.setIsPreview(true);

    deps.runAsrPipeline.mockRejectedValue(
      new PlayurlRestrictedError("preview-only", "当前剧集处于试看状态")
    );

    const outcome = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(outcome).toBe("error");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(deps.runAsrPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        bvid: "pgc~30002",
        cid: "60002",
        contentKind: "bangumi",
        aid: "50002",
        epId: "30002",
        expectedDurationSec: 1440,
        isPreviewHint: true
      })
    );
    expect(deps.sleepFor).not.toHaveBeenCalled();
    expect(clipState.noSubtitleReason).toBe("bili-preview-only");
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "bili-preview-only" });

    const pgcCacheKey = getSubtitleCacheKey({
      bvid: "pgc~30002",
      cid: "60002",
      identity: { kind: "asr", providerId: "p1", model: "whisper-large-v3", lang: "auto" }
    });
    expect(await loadSubtitleFromCache(pgcCacheKey)).toBeNull();
  });

  it("persistAsrSubtitleToCache 与 persistDirectAsrSubtitleToCache 在 isPreview=true 时拒绝落盘", async () => {
    const identity = { kind: "asr" as const, providerId: "p1", model: "whisper-large-v3", lang: "auto" };
    const cacheKey = getSubtitleCacheKey({ bvid: "cheese~88002", cid: "99002", identity });

    const saveRes = await persistAsrSubtitleToCache({
      bvid: "cheese~88002",
      cid: "99002",
      identity,
      body: TRANSCRIBED_BODY,
      isPreview: true
    });
    expect(saveRes.ok).toBe(false);
    expect(await loadSubtitleFromCache(cacheKey)).toBeNull();

    await persistDirectAsrSubtitleToCache({
      bvid: "cheese~88002",
      cid: "99002",
      identity,
      body: TRANSCRIBED_BODY,
      isPreview: true
    });
    expect(await loadSubtitleFromCache(cacheKey)).toBeNull();
  });
});

describe("loadAsrTrack force: true 强制重新转写原子清空与终态回滚", () => {
  it("已有字幕时触发 force: true：在广播 asr-transcribing 前原子清空旧 subtitleBody，成功时通过 acceptSubtitle 提交", async () => {
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "旧原生字幕" }]);
    clipState.setSubtitleFetchState("ready");

    let bodyLengthAtTranscribing = -1;
    deps.broadcastSubtitleStatus.mockImplementation((phase: string) => {
      if (phase === "asr-transcribing") {
        bodyLengthAtTranscribing = state.clip.subtitleBody.length;
      }
    });
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const outcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      force: true
    });

    expect(outcome).toBe("done");
    expect(bodyLengthAtTranscribing).toBe(0);
    expect(state.clip.subtitleBody).toEqual([
      { from: 0, to: 2.4, content: "你好世界" },
      { from: 3, to: 290, content: "收尾长句" }
    ]);
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-done"
    ]);
  });

  it("force: true 返回空结果时记录 NoSubtitleReason 并调用 commitNoSubtitle 回滚终态", async () => {
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "旧历史转写" }]);
    clipState.setSubtitleFetchState("ready");
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({ totalChunks: 2, failedChunks: 0, elapsedMs: 1200 });
      return [];
    });

    const outcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      force: true
    });

    expect(outcome).toBe("empty");
    expect(state.clip.subtitleBody).toEqual([]);
    expect(clipState.noSubtitleReason).toBe("asr-empty");
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({
      noSubtitleReason: "asr-empty"
    });
  });

  it("force: true 发生转写异常时记录 NoSubtitleReason 并调用 commitNoSubtitle 回滚终态", async () => {
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "旧历史转写" }]);
    clipState.setSubtitleFetchState("ready");
    deps.runAsrPipeline.mockRejectedValue(
      Object.assign(new Error("network down"), { kind: "asr-network" })
    );

    const outcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      force: true
    });

    expect(outcome).toBe("error");
    expect(state.clip.subtitleBody).toEqual([]);
    expect(clipState.noSubtitleReason).toBe("asr-network");
    expect(deps.broadcastSubtitleStatus.mock.calls.map((c) => c[0])).toEqual([
      "asr-transcribing",
      "asr-failed"
    ]);
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({
      noSubtitleReason: "asr-network"
    });
  });

  it("无字幕状态手动触发（force: false）遇 HTTP 401 密钥无效：上抛 onFailure、写入 asr-auth 并刷新空态卡片", async () => {
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason("asr-disabled");
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 1,
        failedChunks: 1,
        elapsedMs: 350,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: '{"code":30014,"data":null,"message":"Token is invalid."}'
      });
      return [];
    });
    const onFailure = vi.fn();

    const outcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      onFailure
    });

    expect(outcome).toBe("empty");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(clipState.noSubtitleReason).toBe("asr-auth");
    expect(clipState.noSubtitleDetail).toContain("HTTP 401");
    expect(deps.commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "asr-auth" });
    expect(onFailure).toHaveBeenCalledWith({
      reason: "asr-auth",
      detail: clipState.noSubtitleDetail
    });
  });

  it("已有原生字幕时切换 ASR 轨（force: false）遇 HTTP 401：保留当前字幕不清空，仍通过 onFailure 上报鉴权失败", async () => {
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "原生字幕" }]);
    clipState.setSubtitleFetchState("ready");
    deps.runAsrPipeline.mockImplementation(async ({ onAttemptOutcome }) => {
      onAttemptOutcome?.({
        totalChunks: 1,
        failedChunks: 1,
        elapsedMs: 350,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: '{"code":30014,"data":null,"message":"Token is invalid."}'
      });
      return [];
    });
    const onFailure = vi.fn();

    const outcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      onFailure
    });

    expect(outcome).toBe("empty");
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual([{ from: 0, to: 4, content: "原生字幕" }]);
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith({
      reason: "asr-auth",
      detail: expect.stringContaining("HTTP 401")
    });
  });
});

describe("ASR 流式预览隔离、竞态守卫与零提前缓存写入 (#114)", () => {
  it("转写进行期间 onStreamEvent 仅更新隔离预览会话，保持 subtitleBody 为空且 IndexedDB 零提前写入", async () => {
    let previewLenDuringRun = 0;
    let formalBodyLenDuringRun = -1;
    let cachedDuringRun: unknown = "unset";

    deps.runAsrPipeline.mockImplementation(async ({ onStreamEvent }) => {
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 0,
          startSec: 0,
          durationSec: 15,
          result: { text: "流式首片预览。" }
        },
        items: [{ from: 0, to: 15, content: "流式首片预览。" }]
      });
      onStreamEvent?.({ type: "slicing-done", totalChunks: 2 });
      previewLenDuringRun = state.clip.asrPreviewSession?.segmentedPreviewItems.length ?? 0;
      formalBodyLenDuringRun = state.clip.subtitleBody.length;
      cachedDuringRun = await loadSubtitleFromCache(asrCacheKey());
      return TRANSCRIBED_BODY;
    });

    const outcome = await fallback.maybeRunAsrFallback({ runId: RUN_ID });

    expect(outcome).toBe("done");
    expect(previewLenDuringRun).toBe(1);
    expect(formalBodyLenDuringRun).toBe(0);
    expect(cachedDuringRun).toBeNull();
    const cachedAfter = await loadSubtitleFromCache(asrCacheKey());
    expect(Array.isArray(cachedAfter) && cachedAfter.length > 0).toBe(true);
  });

  it("中途切 P（cid 变化）后旧会话迟到分片被彻底丢弃，异常失败时原子清空预览会话", async () => {
    deps.runAsrPipeline.mockImplementation(async ({ onStreamEvent }) => {
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 0,
          startSec: 0,
          durationSec: 15,
          result: { text: "旧分 P 分片。" }
        },
        items: [{ from: 0, to: 15, content: "旧分 P 分片。" }]
      });
      clipState.setCid("999999");
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 1,
          startSec: 15,
          durationSec: 60,
          result: { text: "切 P 后迟到分片。" }
        },
        items: [{ from: 15, to: 75, content: "切 P 后迟到分片。" }]
      });
      return [];
    });

    await expect(fallback.maybeRunAsrFallback({ runId: RUN_ID })).rejects.toThrow();
    expect(state.clip.asrPreviewSession?.completedChunkIndices ?? []).not.toContain(1);

    clipState.setCid(CID);
    deps.runAsrPipeline.mockImplementation(async ({ onStreamEvent }) => {
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 0,
          startSec: 0,
          durationSec: 15,
          result: { text: "报错前到达的分片。" }
        },
        items: [{ from: 0, to: 15, content: "报错前到达的分片。" }]
      });
      throw Object.assign(new Error("asr boom"), { kind: "asr-server" });
    });

    const outcome = await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(outcome).toBe("error");
    expect(state.clip.asrPreviewSession).toBeNull();
  });

  it("触发 clip-switch 会话边界仅脱离预览 UI 而不中止在途 ASR 落盘，processing-switch 不误清预览", async () => {
    let receivedSignal: AbortSignal | null | undefined;
    let previewAfterProcessingSwitch = 0;
    let previewAfterClipSwitch: unknown = "unset";

    deps.runAsrPipeline.mockImplementation(async ({ onStreamEvent, signal }) => {
      receivedSignal = signal;
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 0,
          startSec: 0,
          durationSec: 15,
          result: { text: "片零在途文本。" }
        },
        items: [{ from: 0, to: 15, content: "片零在途文本。" }]
      });
      triggerSubtitleSessionBoundary("processing-switch");
      previewAfterProcessingSwitch = state.clip.asrPreviewSession?.segmentedPreviewItems.length ?? 0;

      triggerSubtitleSessionBoundary("clip-switch");
      clipState.setCid("888888");
      onStreamEvent?.({
        type: "chunk-result",
        record: {
          index: 1,
          startSec: 15,
          durationSec: 60,
          result: { text: "换片后迟到分片。" }
        },
        items: [{ from: 15, to: 75, content: "换片后迟到分片。" }]
      });
      previewAfterClipSwitch = state.clip.asrPreviewSession;
      return TRANSCRIBED_BODY;
    });

    const outcome = await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(outcome).toBe("done");
    expect(receivedSignal?.aborted).toBe(false);
    expect(previewAfterProcessingSwitch).toBe(1);
    expect(previewAfterClipSwitch).toBeNull();
    expect(state.clip.subtitleBody).toEqual([]);
    const cached = await loadSubtitleFromCache(asrCacheKey());
    expect(Array.isArray(cached) && cached.length > 0).toBe(true);
  });

  it("内置离线 ASR 模型状态查询出现 IPC 异常或返回 ok:false 时不误判为 asr-offline-model-required", async () => {
    const offlineProvider = {
      id: "asr-offline-1",
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      type: "builtin-offline",
      name: "浏览器内置离线",
      baseUrl: "",
      model: BUILTIN_OFFLINE_ASR_MODEL_ID,
      supportsTimestamps: true
    };
    state.settings = {
      ...state.settings,
      asrAutoFallback: "always",
      activeAsrProviderId: "asr-offline-1"
    };

    registerDebugGate(() => true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
        cb?.({ ok: false, error: "offscreen IPC failed" });
      });
      (chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = sendMessageMock;

      const { queryOfflineModelStatus: _omitQueryOfflineModelStatus, ...ipcFailDeps } = buildDeps({
        loadProviders: vi.fn<DepsFns["loadProviders"]>(async () => [offlineProvider])
      });
      const ipcFailFallback = createAsrFallback(ipcFailDeps);

      const autoOutcome = await ipcFailFallback.maybeRunAsrFallback({ runId: RUN_ID });
      expect(autoOutcome).toBe("error");
      expect(ipcFailDeps.runAsrPipeline).not.toHaveBeenCalled();
      expect(ipcFailDeps.commitNoSubtitle).not.toHaveBeenCalled();
      expect(clipState.noSubtitleReason).not.toBe("asr-offline-model-required");
      expect(warnSpy).toHaveBeenCalledWith(
        "[BILISCRIPT] offline ASR model status check failed",
        expect.objectContaining({ modelId: BUILTIN_OFFLINE_ASR_MODEL_ID })
      );

      const throwingDeps = buildDeps({
        loadProviders: vi.fn<DepsFns["loadProviders"]>(async () => [offlineProvider]),
        queryOfflineModelStatus: vi.fn<DepsFns["queryOfflineModelStatus"]>(async () => {
          throw new Error("port disconnected");
        })
      });
      const throwingFallback = createAsrFallback(throwingDeps);

      const manualOutcome = await throwingFallback.loadAsrTrack({
        runId: RUN_ID,
        allowTranscribe: true
      });
      expect(manualOutcome).toBe("error");
      expect(throwingDeps.runAsrPipeline).not.toHaveBeenCalled();
      expect(throwingDeps.commitNoSubtitle).not.toHaveBeenCalled();
      expect(clipState.noSubtitleReason).not.toBe("asr-offline-model-required");
    } finally {
      registerDebugGate(() => false);
    }
  });

  it("自动回退与手动重新转写均将当前视频标题与简介作为 videoMeta 透传给 runAsrPipeline", async () => {
    clipState.setTitle("【歌ってみた】夜に駆ける / YOASOBI");
    clipState.setDescription("公式動画の説明文です");
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const autoOutcome = await fallback.maybeRunAsrFallback({ runId: RUN_ID });
    expect(autoOutcome).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenLastCalledWith(
      expect.objectContaining({
        trigger: "auto",
        videoMeta: {
          title: "【歌ってみた】夜に駆ける / YOASOBI",
          description: "公式動画の説明文です"
        }
      })
    );

    clipState.setTitle("How to Build a Compiler in TypeScript");
    clipState.setDescription("Step by step tutorial");
    const manualOutcome = await fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      force: true
    });
    expect(manualOutcome).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenLastCalledWith(
      expect.objectContaining({
        trigger: "manual",
        videoMeta: {
          title: "How to Build a Compiler in TypeScript",
          description: "Step by step tutorial"
        }
      })
    );
  });

  it("已配云端 ASR 平台但缺 API Key：loadAsrTrack 与 maybeRunAsrFallback 直接返回 skip 不拉起转写；命中缓存或 local-whisper 仍正常放行", async () => {
    const missingKeyCloudProvider = {
      id: "p-groq-nokey",
      presetId: "groq",
      type: "openai-transcriptions",
      name: "Groq",
      model: "whisper-large-v3-turbo",
      hasSavedKey: false
    };
    deps.loadProviders.mockResolvedValue([missingKeyCloudProvider]);
    state.patchSettings({ asrAutoFallback: "manual", activeAsrProviderId: "p-groq-nokey" });

    const manualSkip = await fallback.loadAsrTrack({ runId: RUN_ID, allowTranscribe: true });
    expect(manualSkip).toBe("skip");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();

    const fallbackSkip = await fallback.maybeRunAsrFallback({ runId: RUN_ID, manual: true });
    expect(fallbackSkip).toBe("skip");
    expect(clipState.noSubtitleReason).toBe("no-asr-config");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();

    const localWhisperNoKey = {
      id: "p-local-whisper",
      presetId: "local-whisper",
      type: "openai-transcriptions",
      name: "本地 Whisper 服务",
      model: "whisper-large-v3",
      hasSavedKey: false
    };
    deps.loadProviders.mockResolvedValue([localWhisperNoKey]);
    state.patchSettings({ asrAutoFallback: "manual", activeAsrProviderId: "p-local-whisper" });
    deps.runAsrPipeline.mockResolvedValue(TRANSCRIBED_BODY);

    const localDone = await fallback.loadAsrTrack({ runId: RUN_ID, allowTranscribe: true });
    expect(localDone).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);

    deps.runAsrPipeline.mockClear();
    const magpieNoKey = {
      id: "p-magpie",
      presetId: "magpie",
      type: "openai-transcriptions",
      name: "Magpie（本机网关 · WorkBuddy 转写）",
      model: "workbuddy/workbuddy-transcribe",
      supportsTimestamps: false,
      hasSavedKey: false
    };
    deps.loadProviders.mockResolvedValue([magpieNoKey]);
    state.patchSettings({ asrAutoFallback: "manual", activeAsrProviderId: "p-magpie" });
    const magpieDone = await fallback.loadAsrTrack({ runId: RUN_ID, allowTranscribe: true, force: true });
    expect(magpieDone).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);

    deps.runAsrPipeline.mockClear();
    deps.loadProviders.mockResolvedValue([missingKeyCloudProvider]);
    state.patchSettings({ asrAutoFallback: "manual", activeAsrProviderId: "p-groq-nokey" });
    await saveSubtitleToCache(
      asrCacheKey({ providerId: "p-groq-nokey", model: "whisper-large-v3-turbo", lang: "auto" }),
      TRANSCRIBED_BODY
    );
    const cachedFallbackDone = await fallback.maybeRunAsrFallback({ runId: RUN_ID, manual: true });
    expect(cachedFallbackDone).toBe("done");
    const cachedTrackDone = await fallback.loadAsrTrack({ runId: RUN_ID, allowTranscribe: true });
    expect(cachedTrackDone).toBe("done");
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
  });

  it("asrLanguage=auto 产出英文/日文/中文正文（含预览转就绪与缓存命中）时将伪轨 lan 收敛为真实语种标签", async () => {
    state.patchSettings({ asrLanguage: "auto" });
    const englishBody = [
      { from: 0, to: 5, content: "Welcome back to the channel, today we build a compiler." },
      { from: 6, to: 290, content: "Thanks for watching until the end." }
    ];
    let detectedDuringPreview: string | undefined;
    deps.runAsrPipeline.mockImplementationOnce(async ({ onStreamEvent }) => {
      onStreamEvent?.({
        type: "chunk-result",
        record: { index: 0, startSec: 0, durationSec: 15, result: { text: englishBody[0]!.content } },
        items: [englishBody[0]!]
      });
      detectedDuringPreview = state.clip.asrPreviewSession?.detectedTrackLan;
      return englishBody;
    });

    expect(await fallback.maybeRunAsrFallback({ runId: RUN_ID })).toBe("done");
    expect(detectedDuringPreview).toBe("asr-en");
    expect(state.clip.subtitles[0]?.lan).toBe("asr-en");

    clipState.setSubtitles([]);
    clipState.setSubtitleBody([]);
    clipState.setSubtitleFetchState("idle");
    const japaneseBody = [
      { from: 0, to: 5, content: "こんにちは、本日の動画では最新技術を解説します。" },
      { from: 6, to: 290, content: "最後までご視聴ありがとうございました。" }
    ];
    await saveSubtitleToCache(asrCacheKey({ lang: "auto" }), japaneseBody);
    expect(await fallback.maybeRunAsrFallback({ runId: RUN_ID })).toBe("done");
    expect(deps.runAsrPipeline).toHaveBeenCalledTimes(1);
    expect(state.clip.subtitles[0]?.lan).toBe("asr-ja");
  });

  it("loadAsrTrack 与 ensureOfflineModelReadyOrSkip 在异步边界响应 signal 中止：不写离线缺模型原因、不清空现有字幕", async () => {
    const offlineProvider = {
      id: "p-offline",
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      type: "builtin-offline",
      name: "内置离线语音识别",
      model: BUILTIN_OFFLINE_ASR_MODEL_ID
    };
    state.patchSettings({
      asrAutoFallback: "on-demand",
      activeAsrProviderId: offlineProvider.id
    });
    deps.loadProviders.mockResolvedValue([offlineProvider]);

    let resolveStatus!: (
      value: {
        modelId: string;
        phase: "not-installed";
        sourceId: "modelscope";
        installedBytes: number;
        totalBytes: number;
        downloadedBytes: number;
        currentFile: string;
        progress: number;
        speedBytesPerSec: number;
      }
    ) => void;
    deps.queryOfflineModelStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        })
    );
    const ac1 = new AbortController();
    const pendingFallback = fallback.maybeRunAsrFallback({
      runId: RUN_ID,
      trigger: "on-demand",
      signal: ac1.signal
    });
    await vi.waitFor(() => expect(resolveStatus).toBeDefined());
    ac1.abort();
    resolveStatus({
      modelId: BUILTIN_OFFLINE_ASR_MODEL_ID,
      phase: "not-installed",
      sourceId: "modelscope",
      installedBytes: 0,
      totalBytes: 100,
      downloadedBytes: 0,
      currentFile: "",
      progress: 0,
      speedBytesPerSec: 0
    });
    await expect(pendingFallback).rejects.toMatchObject({ code: "STALE_RUN" });
    expect(clipState.noSubtitleReason).toBeNull();
    expect(deps.commitNoSubtitle).not.toHaveBeenCalled();

    const existingBody = [{ from: 0, to: 10, content: "原有字幕不可被已中止的 force 清除" }];
    clipState.setSubtitleBody(existingBody);
    clipState.setRawSubtitleBody(existingBody);
    clipState.setSubtitleFetchState("ready");

    let resolveLoadProviders!: (value: Array<typeof offlineProvider>) => void;
    deps.loadProviders.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoadProviders = resolve;
        })
    );
    const ac2 = new AbortController();
    const pendingTrack = fallback.loadAsrTrack({
      runId: RUN_ID,
      allowTranscribe: true,
      force: true,
      signal: ac2.signal
    });
    await vi.waitFor(() => expect(resolveLoadProviders).toBeDefined());
    ac2.abort();
    resolveLoadProviders([offlineProvider]);
    await expect(pendingTrack).rejects.toMatchObject({ code: "STALE_RUN" });
    expect(state.clip.subtitleBody).toEqual(existingBody);
    expect(deps.queryOfflineModelStatus).toHaveBeenCalledTimes(1);
    expect(deps.runAsrPipeline).not.toHaveBeenCalled();
  });
});
