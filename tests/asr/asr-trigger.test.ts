// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
  SILICONFLOW_MANUAL_CONFIRM_TITLE
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { SILICONFLOW_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { isAsrNotConfiguredError } from "@biliscript/core/settings/asr-failure-notice";
import type { AsrFallback } from "../../apps/extension/src/asr/fallback.js";
import type { SidePanelBridgeRuntime } from "../../apps/extension/src/shared/side-panel-runtime-hooks.js";
import type { SidePanelBridgeSubtitlesResult } from "../../apps/extension/src/shared/side-panel-protocol.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const POST_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS + 60_000;
const PRE_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS - 60_000;

const SILICONFLOW_V32 = {
  id: "asr_sf_v32",
  presetId: SILICONFLOW_ASR_PRESET_ID,
  name: "硅基流动",
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "XingChenAGI/XingChenASR-V3.2",
  hasSavedKey: true
};

const SILICONFLOW_SENSEVOICE = {
  id: "asr_sf_sv",
  presetId: SILICONFLOW_ASR_PRESET_ID,
  name: "硅基流动",
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "FunAudioLLM/SenseVoiceSmall",
  hasSavedKey: true
};

function createFakeSidePanelBridge(
  fetchSubtitles: SidePanelBridgeRuntime["fetchSubtitles"],
  cancelAsr: SidePanelBridgeRuntime["cancelAsr"] = async () => false
): SidePanelBridgeRuntime {
  return {
    tabId: 88,
    getVideoUrl: () => "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    getPlaybackState: () => ({
      currentTime: 0,
      duration: 120,
      paused: false,
      playbackRate: 1,
      loopRange: null
    }),
    subscribePlayback: () => () => {},
    sendPlayerCommand: async () => null,
    canAdvanceToNextVideo: async () => false,
    advanceToNextVideo: async () => ({ triggered: false, reason: "no-next-button" }),
    navigateVideoTab: async () => true,
    setAutoAsrSuppressed: async () => {},
    fetchSubtitles,
    cancelAsr,
    fetchComments: async () => null,
    syncPlayerSubtitles: async () => {},
    resolveAudioSource: async () => null,
    captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
    cancelScreenshot: async () => {},
    captureVideoFrames: async () => [],
    getLiveStatus: () => ({
      state: "idle",
      reconnecting: false,
      muted: false,
      outputMuted: false,
      textToolRecords: []
    }),
    subscribeLiveStatus: () => () => {},
    sendLiveAction: async () => null
  };
}

function makeBridgedSubtitlesResult(
  overrides: Partial<SidePanelBridgeSubtitlesResult> = {}
): SidePanelBridgeSubtitlesResult {
  const subtitleBody = overrides.subtitleBody ?? [];
  const subtitleFetchState = overrides.subtitleFetchState ?? (subtitleBody.length > 0 ? "ready" : "empty");
  return {
    context: {
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      site: "youtube",
      clipKey: "youtube|yt_dQw4w9WgXcQ|yt",
      title: "YouTube Test Video",
      duration: 120,
      bvid: "yt_dQw4w9WgXcQ",
      cid: "yt",
      youtubeVideoId: "dQw4w9WgXcQ",
      playback: {
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      },
      subtitleFetchState,
      subtitlesReady: subtitleBody.length > 0
    },
    subtitleFetchState,
    subtitles: [],
    selectedSubtitleId: subtitleBody.length > 0 ? "asr" : "",
    selectedSubtitleUrl: "",
    selectedSubtitleLang: subtitleBody.length > 0 ? "asr" : "",
    subtitleTrackIsManual: false,
    subtitleBody,
    rawSubtitleBody: subtitleBody,
    aiSubtitleBody: subtitleBody,
    secondarySubtitle: { id: "", url: "", body: [], state: "idle" },
    chapters: [],
    ...overrides
  };
}

function createFakeAsrFallback(overrides: Partial<AsrFallback> = {}): AsrFallback {
  return {
    maybeRunAsrFallback: vi.fn(async () => "skip" as const),
    loadAsrTrack: vi.fn(async () => "done" as const),
    awaitActiveAsrTranscribe: vi.fn(async () => {}),
    hasActiveAsrTranscribe: vi.fn(() => false),
    cancelActiveAsrTranscribe: vi.fn(() => false),
    ...overrides
  };
}

let coreState: typeof import("../../packages/reader/src/core/state.js");
let activeFallbackMod: typeof import("../../apps/extension/src/asr/active-fallback.js");
let asrTrigger: typeof import("../../apps/extension/src/asr/asr-trigger.js");
let sidePanelHooks: typeof import("../../apps/extension/src/shared/side-panel-runtime-hooks.js");
let subtitleLazy: typeof import("../../apps/extension/src/subtitle/lazy.js");

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(READER_MODE_URL);
  installChromeHost();

  [coreState, activeFallbackMod, asrTrigger, sidePanelHooks, subtitleLazy] = await Promise.all([
    import("../../packages/reader/src/core/state.js"),
    import("../../apps/extension/src/asr/active-fallback.js"),
    import("../../apps/extension/src/asr/asr-trigger.js"),
    import("../../apps/extension/src/shared/side-panel-runtime-hooks.js"),
    import("../../apps/extension/src/subtitle/lazy.js")
  ]);

  coreState.clipState.setSite("bilibili");
  coreState.clipState.setBvid("BV1trigger001");
  coreState.clipState.setCid("2001");
  coreState.clipState.setFetchRunId(4);
  coreState.clipState.setSubtitleFetchState("empty");
  coreState.clipState.setNoSubtitleReason("asr-disabled");
  coreState.clipState.setSubtitleBody([]);
  coreState.state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });
});

afterEach(() => {
  sidePanelHooks?.registerSidePanelBridgeRuntime(null);
  vi.restoreAllMocks();
});

describe("单源 SiliconFlow 手动计费确认（confirmSiliconFlowManualTranscribeIfNeeded）", () => {
  it("预解析 activeProvider + settings + allowHostPortal + 自定义 saveSettings：直接复用于播放器同传链路，不重复查运行时且透传 hostPortal", async () => {
    const readSettings = vi.fn(async () => ({ asrSiliconFlowPaidConfirmed: false }));
    const resolveRuntime = vi.fn();
    const confirm = vi.fn(async () => true);
    const saveSettings = vi.fn(async () => undefined);

    const outcome = await asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
      activeProvider: SILICONFLOW_V32,
      settings: { asrSiliconFlowPaidConfirmed: false },
      allowHostPortal: true,
      deps: {
        readSettings,
        resolveRuntime,
        confirm,
        saveSettings,
        now: () => POST_CUTOFF_MS
      }
    });

    expect(outcome).toBe("allowed");
    expect(readSettings).not.toHaveBeenCalled();
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledWith({
      title: SILICONFLOW_MANUAL_CONFIRM_TITLE,
      message: SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
      confirmText: "确认继续转写",
      cancelText: "取消",
      danger: true,
      allowHostPortal: true
    });
    expect(saveSettings).toHaveBeenCalledWith({ asrSiliconFlowPaidConfirmed: true });
    expect(coreState.state.settings.asrSiliconFlowPaidConfirmed).toBe(true);
  });

  it("弹窗期间或持久化期间会话失活返回 stale 且不写脏本地状态；持久化失败抛明确错误", async () => {
    let active = true;
    const saveSettings = vi.fn(async () => undefined);
    const staleAfterConfirm = await asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
      activeProvider: SILICONFLOW_V32,
      settings: { asrSiliconFlowPaidConfirmed: false },
      isStillActive: () => active,
      deps: {
        confirm: async () => {
          active = false;
          return true;
        },
        saveSettings,
        now: () => POST_CUTOFF_MS
      }
    });
    expect(staleAfterConfirm).toBe("stale");
    expect(saveSettings).not.toHaveBeenCalled();
    expect(coreState.state.settings.asrSiliconFlowPaidConfirmed).toBe(false);

    active = true;
    const staleAfterSave = await asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
      activeProvider: SILICONFLOW_V32,
      settings: { asrSiliconFlowPaidConfirmed: false },
      isStillActive: () => active,
      deps: {
        confirm: async () => true,
        saveSettings: async () => {
          active = false;
        },
        now: () => POST_CUTOFF_MS
      }
    });
    expect(staleAfterSave).toBe("stale");
    expect(coreState.state.settings.asrSiliconFlowPaidConfirmed).toBe(false);

    await expect(
      asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
        activeProvider: SILICONFLOW_V32,
        settings: { asrSiliconFlowPaidConfirmed: false },
        deps: {
          confirm: async () => true,
          saveSettings: async () => ({ ok: false, error: "storage denied" }),
          now: () => POST_CUTOFF_MS
        }
      })
    ).rejects.toThrow("storage denied");
    expect(coreState.state.settings.asrSiliconFlowPaidConfirmed).toBe(false);

    const exempt = await asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
      activeProvider: SILICONFLOW_SENSEVOICE,
      settings: { asrSiliconFlowPaidConfirmed: false },
      deps: {
        confirm: vi.fn(async () => false),
        now: () => POST_CUTOFF_MS
      }
    });
    expect(exempt).toBe("allowed");

    const preCutoff = await asrTrigger.confirmSiliconFlowManualTranscribeIfNeeded({
      activeProvider: SILICONFLOW_V32,
      settings: { asrSiliconFlowPaidConfirmed: false },
      deps: {
        confirm: vi.fn(async () => false),
        now: () => PRE_CUTOFF_MS
      }
    });
    expect(preCutoff).toBe("allowed");
  });
});

describe("单源 ASR 触发双 adapter（YouTube 侧栏桥接与本地 AsrFallback）", () => {
  it("YouTube 侧栏桥接 loadAsrSubtitle：成功、离线模型待下载静默放行、鉴权失败透传详情、无人声报错", async () => {
    coreState.clipState.setSite("youtube");
    coreState.clipState.setBvid("yt_dQw4w9WgXcQ");
    coreState.clipState.setCid("yt");
    const fetchSubtitles = vi.fn<SidePanelBridgeRuntime["fetchSubtitles"]>();
    const unregister = sidePanelHooks.registerSidePanelBridgeRuntime(
      createFakeSidePanelBridge(fetchSubtitles)
    );

    try {
      fetchSubtitles.mockResolvedValueOnce(
        makeBridgedSubtitlesResult({
          subtitleBody: [{ from: 0, to: 4, content: "ok" }]
        })
      );
      await expect(asrTrigger.loadAsrSubtitle({ runId: 4, allowTranscribe: true })).resolves.toBeUndefined();
      expect(fetchSubtitles).toHaveBeenCalledWith({
        manualAsr: true,
        requestId: expect.any(String)
      });

      fetchSubtitles.mockResolvedValueOnce(
        makeBridgedSubtitlesResult({
          noSubtitleReason: "asr-offline-model-required"
        })
      );
      await expect(asrTrigger.loadAsrSubtitle({ runId: 4, allowTranscribe: true })).resolves.toBeUndefined();

      fetchSubtitles.mockResolvedValueOnce(
        makeBridgedSubtitlesResult({
          noSubtitleReason: "asr-auth",
          noSubtitleDetail: "（错误详情：HTTP 401）"
        })
      );
      await expect(asrTrigger.loadAsrSubtitle({ runId: 4, allowTranscribe: true })).rejects.toThrow("HTTP 401");

      fetchSubtitles.mockResolvedValueOnce(
        makeBridgedSubtitlesResult({
          noSubtitleReason: "asr-empty"
        })
      );
      await expect(asrTrigger.loadAsrSubtitle({ runId: 4, allowTranscribe: true })).rejects.toThrow(
        "语音转写未识别到有效字幕内容。"
      );
    } finally {
      unregister();
    }
  });

  it("ensureOnDemandAsrSubtitle 经 YouTube 侧栏桥接执行：策略仅判一次且不因外部 state 漂移重复拦截", async () => {
    coreState.clipState.setSite("youtube");
    coreState.clipState.setBvid("yt_dQw4w9WgXcQ");
    coreState.clipState.setCid("yt");
    coreState.state.patchSettings({ asrAutoFallback: "manual" });

    const fetchSubtitles = vi.fn<SidePanelBridgeRuntime["fetchSubtitles"]>(async () => {
      const body = [{ from: 0, to: 5, content: "YouTube 按需字幕" }];
      coreState.clipState.setSubtitleFetchState("ready");
      coreState.clipState.setNoSubtitleReason(null);
      coreState.clipState.setSubtitleBody(body);
      return makeBridgedSubtitlesResult({ subtitleBody: body });
    });
    const readSettings = vi.fn(async () => ({ asrAutoFallback: "on-demand" as const }));
    const unregister = sidePanelHooks.registerSidePanelBridgeRuntime(
      createFakeSidePanelBridge(fetchSubtitles)
    );

    try {
      const result = await asrTrigger.ensureOnDemandAsrSubtitle({
        runId: 4,
        deps: {
          readSettings,
          isTranscribing: () => false
        }
      });

      expect(result).toEqual({ ok: true, status: "transcribed" });
      expect(readSettings).toHaveBeenCalledTimes(1);
      expect(fetchSubtitles).toHaveBeenCalledTimes(1);
      expect(fetchSubtitles).toHaveBeenCalledWith({
        onDemandAsr: true,
        requestId: expect.any(String)
      });
    } finally {
      unregister();
    }
  });

  it("YouTube 侧栏桥接 runOnDemandAsr：本地 AbortSignal 中止时精确透传 requestId 取消远端，已完成或预中止不误发", async () => {
    coreState.clipState.setSite("youtube");
    coreState.clipState.setBvid("yt_dQw4w9WgXcQ");
    coreState.clipState.setCid("yt");
    coreState.state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });

    const fetchSubtitles = vi.fn<SidePanelBridgeRuntime["fetchSubtitles"]>();
    const cancelAsr = vi.fn<SidePanelBridgeRuntime["cancelAsr"]>(async () => true);
    const unregister = sidePanelHooks.registerSidePanelBridgeRuntime(
      createFakeSidePanelBridge(fetchSubtitles, cancelAsr)
    );

    try {
      const preAborted = new AbortController();
      preAborted.abort();
      expect(await asrTrigger.runOnDemandAsr({ runId: 4, signal: preAborted.signal })).toBe("skip");
      expect(fetchSubtitles).not.toHaveBeenCalled();
      expect(cancelAsr).not.toHaveBeenCalled();

      let capturedRequestId = "";
      fetchSubtitles.mockImplementationOnce((opts) => {
        capturedRequestId = String(opts?.requestId || "");
        return new Promise(() => {});
      });
      const inFlightAbort = new AbortController();
      const pending = asrTrigger.runOnDemandAsr({ runId: 4, signal: inFlightAbort.signal });
      await vi.waitFor(() => expect(capturedRequestId.length).toBeGreaterThan(0));
      inFlightAbort.abort();
      expect(await pending).toBe("skip");
      expect(cancelAsr).toHaveBeenCalledTimes(1);
      expect(cancelAsr).toHaveBeenCalledWith(capturedRequestId);

      cancelAsr.mockClear();
      fetchSubtitles.mockResolvedValueOnce(
        makeBridgedSubtitlesResult({
          subtitleBody: [{ from: 0, to: 3, content: "已完成字幕" }]
        })
      );
      const afterDoneAbort = new AbortController();
      expect(await asrTrigger.runOnDemandAsr({ runId: 4, signal: afterDoneAbort.signal })).toBe("done");
      afterDoneAbort.abort();
      expect(cancelAsr).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("本地 AsrFallback runOnDemandAsr：汇合在途转写，且在 empty / skip 原因变化时同步无字幕提交状态", async () => {
    const fakeFallback = createFakeAsrFallback({
      hasActiveAsrTranscribe: vi.fn(() => true),
      awaitActiveAsrTranscribe: vi.fn(async () => {
        coreState.clipState.setSubtitleBody([{ from: 0, to: 3, content: "汇合字幕" }]);
      })
    });
    vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(fakeFallback);

    expect(await asrTrigger.runOnDemandAsr({ runId: 4 })).toBe("done");
    expect(fakeFallback.awaitActiveAsrTranscribe).toHaveBeenCalledWith({
      runId: 4,
      bvid: "BV1trigger001",
      cid: "2001"
    });
    expect(fakeFallback.maybeRunAsrFallback).not.toHaveBeenCalled();

    coreState.clipState.setSubtitleBody([]);
    coreState.clipState.setNoSubtitleReason("asr-disabled");
    const emptyFallback = createFakeAsrFallback({
      maybeRunAsrFallback: vi.fn(async () => {
        coreState.clipState.setNoSubtitleReason("asr-empty");
        return "empty" as const;
      })
    });
    vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(emptyFallback);

    expect(await asrTrigger.runOnDemandAsr({ runId: 4 })).toBe("empty");
    expect(coreState.clipState.subtitleFetchState).toBe("empty");
    expect(coreState.clipState.noSubtitleReason).toBe("asr-empty");

    coreState.clipState.setNoSubtitleReason("asr-disabled");
    const skipChangedFallback = createFakeAsrFallback({
      maybeRunAsrFallback: vi.fn(async () => {
        coreState.clipState.setNoSubtitleReason("no-asr-config");
        return "skip" as const;
      })
    });
    vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(skipChangedFallback);

    expect(await asrTrigger.runOnDemandAsr({ runId: 4 })).toBe("skip");
    expect(coreState.clipState.noSubtitleReason).toBe("no-asr-config");
  });

  it("subtitle/lazy.ts 保持 SummarizeChain 导出签名并按需委托至 asr-trigger.ts", async () => {
    const fakeFallback = createFakeAsrFallback({
      loadAsrTrack: vi.fn(async () => "skip" as const),
      maybeRunAsrFallback: vi.fn(async () => "skip" as const)
    });
    vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(fakeFallback);

    const chain = await subtitleLazy.ensureSummarizeChain();
    await expect(chain.loadAsrSubtitle({ runId: 4, allowTranscribe: true })).rejects.toSatisfy(
      (error: unknown) => isAsrNotConfiguredError(error)
    );
    expect(fakeFallback.loadAsrTrack).toHaveBeenCalledTimes(1);

    expect(await chain.runOnDemandAsr?.({ runId: 4 })).toBe("skip");
    expect(fakeFallback.maybeRunAsrFallback).toHaveBeenCalledTimes(1);
  });
});
