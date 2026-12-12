import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAsrFallback } from "../../apps/extension/src/asr/fallback.js";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  SILICONFLOW_PAID_XINGCHEN_MODELS,
  getSiliconFlowBillingPhase,
  isSiliconFlowAsrProvider,
  isSiliconFlowXingChenBillingTarget,
  shouldBlockSiliconFlowAutoFallback,
  shouldRequireSiliconFlowManualConfirm,
  shouldShowSiliconFlowPreBillingNotice
} from "../../apps/extension/src/asr/siliconflow-billing-guard.js";
import {
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID
} from "../../apps/extension/src/core/presets.js";
import { createSaveSettingsHandler } from "../../apps/extension/src/core/save-settings-handler.js";
import { clipState, state } from "../../apps/extension/src/core/state.js";
import { configureCommitUi, commitNoSubtitle as realCommitNoSubtitle, acceptSubtitle as realAcceptSubtitle } from "../../apps/extension/src/subtitle/commit.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { resetModuleState } from "../setup.js";

const PRE_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS - 1_000;
const AT_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS;
const POST_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS + 60_000;

const SILICONFLOW_V32 = {
  id: "asr_sf_v32",
  presetId: SILICONFLOW_ASR_PRESET_ID,
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "XingChenAGI/XingChenASR-V3.2"
};

const SILICONFLOW_SENSEVOICE = {
  id: "asr_sf_sv",
  presetId: SILICONFLOW_ASR_PRESET_ID,
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "FunAudioLLM/SenseVoiceSmall"
};

const BAILIAN_PROVIDER = {
  id: "asr_bailian",
  presetId: BAILIAN_ASR_PRESET_ID,
  type: "dashscope-paraformer",
  baseUrl: BAILIAN_ASR_BASE_URL,
  model: "paraformer-v2"
};

function callSaveSettings(
  handler: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => void,
  message: unknown
): Promise<unknown> {
  return new Promise<unknown>((resolve) => {
    handler(message, {}, (response) => resolve(response));
  });
}

describe("SiliconFlow XingChenAGI 计费守卫纯函数", () => {
  it("准确以 2026-12-14 00:00:00 UTC+8 为分界划分两阶段", () => {
    expect(SILICONFLOW_BILLING_CUTOFF_MS).toBe(Date.UTC(2026, 11, 13, 16, 0, 0));
    expect(getSiliconFlowBillingPhase(PRE_CUTOFF_MS)).toBe("pre-billing");
    expect(getSiliconFlowBillingPhase(AT_CUTOFF_MS)).toBe("post-billing");
    expect(getSiliconFlowBillingPhase(POST_CUTOFF_MS)).toBe("post-billing");
  });

  it("命中预设或官方域名下的全部 4 个 XingChenAGI 模型（忽略首尾空格与大小写）", () => {
    expect(SILICONFLOW_PAID_XINGCHEN_MODELS).toEqual([
      "XingChenAGI/XingChenASR-V3.2",
      "XingChenAGI/XingChenGSR-V1.0",
      "XingChenAGI/XingChenASR-V3.2-Ultra",
      "XingChenAGI/XingChenASR-Diarize-V3.0"
    ]);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: SILICONFLOW_ASR_PRESET_ID, model: "  xingchenagi/xingchenasr-v3.2  " })).toBe(true);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: SILICONFLOW_ASR_PRESET_ID, model: "XingChenAGI/XingChenGSR-V1.0" })).toBe(true);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: "custom", baseUrl: "https://api.siliconflow.cn/v1", model: "XINGCHENAGI/XINGCHENASR-V3.2-ULTRA" })).toBe(true);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: "custom", baseUrl: "https://API.SILICONFLOW.CN/v1", model: "XingChenAGI/XingChenASR-Diarize-V3.0" })).toBe(true);
  });

  it("豁免 FunAudioLLM/SenseVoiceSmall 及其他非目标模型与非硅基流动平台", () => {
    expect(isSiliconFlowAsrProvider(SILICONFLOW_SENSEVOICE)).toBe(true);
    expect(isSiliconFlowXingChenBillingTarget(SILICONFLOW_SENSEVOICE)).toBe(false);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: SILICONFLOW_ASR_PRESET_ID, model: "TeleAI/TeleSpeechASR" })).toBe(false);
    expect(isSiliconFlowXingChenBillingTarget(BAILIAN_PROVIDER)).toBe(false);
    expect(isSiliconFlowXingChenBillingTarget({ presetId: "custom", baseUrl: "https://example.com/v1", model: "XingChenAGI/XingChenASR-V3.2" })).toBe(false);
  });

  it("12/14 前展示预警（尊重关闭持久化），且不阻断自动或手动转写", () => {
    expect(shouldShowSiliconFlowPreBillingNotice(SILICONFLOW_V32, { asrSiliconFlowPreBillingDismissed: false }, PRE_CUTOFF_MS)).toBe(true);
    expect(shouldShowSiliconFlowPreBillingNotice(SILICONFLOW_V32, { asrSiliconFlowPreBillingDismissed: true }, PRE_CUTOFF_MS)).toBe(false);
    expect(shouldShowSiliconFlowPreBillingNotice(SILICONFLOW_SENSEVOICE, { asrSiliconFlowPreBillingDismissed: false }, PRE_CUTOFF_MS)).toBe(false);
    expect(shouldBlockSiliconFlowAutoFallback(SILICONFLOW_V32, { asrSiliconFlowPaidConfirmed: false }, PRE_CUTOFF_MS)).toBe(false);
    expect(shouldRequireSiliconFlowManualConfirm(SILICONFLOW_V32, { asrSiliconFlowPaidConfirmed: false }, PRE_CUTOFF_MS)).toBe(false);
  });

  it("12/14 及之后忽略前期关闭标记，未确认时硬阻断自动回退且要求手动强确认", () => {
    const dismissedBeforeCutoff = {
      asrSiliconFlowPreBillingDismissed: true,
      asrSiliconFlowPaidConfirmed: false
    };
    expect(shouldShowSiliconFlowPreBillingNotice(SILICONFLOW_V32, dismissedBeforeCutoff, AT_CUTOFF_MS)).toBe(false);
    expect(shouldBlockSiliconFlowAutoFallback(SILICONFLOW_V32, dismissedBeforeCutoff, AT_CUTOFF_MS)).toBe(true);
    expect(shouldRequireSiliconFlowManualConfirm(SILICONFLOW_V32, dismissedBeforeCutoff, AT_CUTOFF_MS)).toBe(true);
    expect(shouldBlockSiliconFlowAutoFallback(SILICONFLOW_SENSEVOICE, dismissedBeforeCutoff, POST_CUTOFF_MS)).toBe(false);
    expect(shouldRequireSiliconFlowManualConfirm(SILICONFLOW_SENSEVOICE, dismissedBeforeCutoff, POST_CUTOFF_MS)).toBe(false);

    const confirmed = {
      asrSiliconFlowPreBillingDismissed: false,
      asrSiliconFlowPaidConfirmed: true
    };
    expect(shouldBlockSiliconFlowAutoFallback(SILICONFLOW_V32, confirmed, POST_CUTOFF_MS)).toBe(false);
    expect(shouldRequireSiliconFlowManualConfirm(SILICONFLOW_V32, confirmed, POST_CUTOFF_MS)).toBe(false);
  });
});

describe("自动回退硬阻断（createAsrFallback.maybeRunAsrFallback）", () => {
  beforeEach(() => {
    resetModuleState();
    installChromeHost();
    configureCommitUi({ setStatus: vi.fn() });
    clipState.setFetchRunId(1);
    clipState.setBvid("BV1guard00001");
    clipState.setCid("202");
    clipState.setVideoDuration(120);
    clipState.setSubtitles([]);
    clipState.setSubtitleBody([]);
    clipState.setSubtitleFetchState("idle");
  });

  it("12/14 后未确认（即使 12/14 前已关闭提醒）硬阻断自动转写且零网络调用", async () => {
    state.settings = {
      ...state.settings,
      asrAutoFallback: true,
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPreBillingDismissed: true,
      asrSiliconFlowPaidConfirmed: false
    };
    const runAsrPipeline = vi.fn(async () => [{ from: 0, to: 10, content: "不应执行" }]);
    const commitNoSubtitle = vi.fn(realCommitNoSubtitle);
    const fallback = createAsrFallback({
      getSettings: async () => state.settings,
      loadProviders: async () => [SILICONFLOW_V32],
      setStatus: vi.fn(),
      acceptSubtitle: vi.fn(realAcceptSubtitle),
      commitNoSubtitle,
      runAsrPipeline,
      broadcastSubtitleStatus: vi.fn(),
      now: () => POST_CUTOFF_MS
    });

    const outcome = await fallback.maybeRunAsrFallback({ runId: 1 });

    expect(outcome).toBe("skip");
    expect(runAsrPipeline).not.toHaveBeenCalled();
    expect(commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "asr-siliconflow-paid-blocked" });
    expect(clipState.noSubtitleReason).toBe("asr-siliconflow-paid-blocked");
  });

  it("12/14 前允许自动转写", async () => {
    state.settings = {
      ...state.settings,
      asrAutoFallback: true,
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPaidConfirmed: false
    };
    const runAsrPipeline = vi.fn(async () => [{ from: 0, to: 115, content: "12/14 前正常转写" }]);
    const fallback = createAsrFallback({
      getSettings: async () => state.settings,
      loadProviders: async () => [SILICONFLOW_V32],
      setStatus: vi.fn(),
      acceptSubtitle: vi.fn(realAcceptSubtitle),
      commitNoSubtitle: vi.fn(realCommitNoSubtitle),
      runAsrPipeline,
      broadcastSubtitleStatus: vi.fn(),
      now: () => PRE_CUTOFF_MS
    });

    const outcome = await fallback.maybeRunAsrFallback({ runId: 1 });

    expect(outcome).toBe("done");
    expect(runAsrPipeline).toHaveBeenCalledTimes(1);
  });

  it("12/14 后已确认或使用豁免模型 SenseVoiceSmall 时允许自动转写", async () => {
    state.settings = {
      ...state.settings,
      asrAutoFallback: true,
      activeAsrProviderId: SILICONFLOW_SENSEVOICE.id,
      asrSiliconFlowPaidConfirmed: false
    };
    const runSenseVoice = vi.fn(async () => [{ from: 0, to: 115, content: "SenseVoice 豁免" }]);
    const senseVoiceFallback = createAsrFallback({
      getSettings: async () => state.settings,
      loadProviders: async () => [SILICONFLOW_SENSEVOICE],
      setStatus: vi.fn(),
      acceptSubtitle: vi.fn(realAcceptSubtitle),
      commitNoSubtitle: vi.fn(realCommitNoSubtitle),
      runAsrPipeline: runSenseVoice,
      broadcastSubtitleStatus: vi.fn(),
      now: () => POST_CUTOFF_MS
    });

    expect(await senseVoiceFallback.maybeRunAsrFallback({ runId: 1 })).toBe("done");
    expect(runSenseVoice).toHaveBeenCalledTimes(1);

    state.settings = {
      ...state.settings,
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPaidConfirmed: true
    };
    const runConfirmed = vi.fn(async () => [{ from: 0, to: 115, content: "已确认付费" }]);
    const confirmedFallback = createAsrFallback({
      getSettings: async () => state.settings,
      loadProviders: async () => [SILICONFLOW_V32],
      setStatus: vi.fn(),
      acceptSubtitle: vi.fn(realAcceptSubtitle),
      commitNoSubtitle: vi.fn(realCommitNoSubtitle),
      runAsrPipeline: runConfirmed,
      broadcastSubtitleStatus: vi.fn(),
      now: () => POST_CUTOFF_MS
    });

    expect(await confirmedFallback.maybeRunAsrFallback({ runId: 1 })).toBe("done");
    expect(runConfirmed).toHaveBeenCalledTimes(1);
  });
});

describe("save-settings 切换激活 ASR 平台时重置确认状态", () => {
  it("从硅基流动切走及再切回时均写入 asrSiliconFlowPaidConfirmed: false", async () => {
    const saved: unknown[] = [];
    let currentActiveId = SILICONFLOW_V32.id;
    const handler = createSaveSettingsHandler({
      saveSettingsWithInvalidate: async (payload) => {
        saved.push(payload);
        if (payload && typeof payload === "object" && "activeAsrProviderId" in payload && typeof payload.activeAsrProviderId === "string") {
          currentActiveId = payload.activeAsrProviderId;
        }
      },
      getSettingsSnapshot: async () => ({
        webSearchEnabled: false,
        activeAsrProviderId: currentActiveId,
        asrSiliconFlowPaidConfirmed: true
      })
    });

    await callSaveSettings(handler, {
      type: "save-settings",
      settings: { activeAsrProviderId: BAILIAN_PROVIDER.id }
    });
    await callSaveSettings(handler, {
      type: "save-settings",
      settings: { activeAsrProviderId: SILICONFLOW_V32.id }
    });
    await callSaveSettings(handler, {
      type: "save-settings",
      settings: { activeAsrProviderId: SILICONFLOW_V32.id }
    });

    expect(saved).toEqual([
      { activeAsrProviderId: BAILIAN_PROVIDER.id, asrSiliconFlowPaidConfirmed: false },
      { activeAsrProviderId: SILICONFLOW_V32.id, asrSiliconFlowPaidConfirmed: false },
      { activeAsrProviderId: SILICONFLOW_V32.id }
    ]);
  });
});
