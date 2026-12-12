// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SILICONFLOW_BILLING_CUTOFF_LABEL,
  SILICONFLOW_BILLING_CUTOFF_MS,
  SILICONFLOW_BILLING_PRICE_LABEL,
  SILICONFLOW_PAID_BADGE_LABEL
} from "../../apps/extension/src/asr/siliconflow-billing-guard.js";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID
} from "../../apps/extension/src/core/presets.js";
import { createAsrNotConfiguredError } from "../../apps/extension/src/core/asr-failure-notice.js";
import { clipState, state } from "../../apps/extension/src/core/state.js";
import { requestReaderManualAsr } from "../../apps/extension/src/reader/manual-asr-trigger.js";
import { ids } from "../../apps/extension/src/reader/state.js";
import { makeStaleRunError } from "../../apps/extension/src/shared/error-helpers.js";
import { publishSubtitleStatusPhase } from "../../apps/extension/src/shared/subtitle-status-bus.js";
import {
  READING_ASR_BILLING_WARNING_ID,
  projectSubtitleList,
  syncSiliconFlowPreBillingBanner
} from "../../apps/extension/src/reader/transcribe-banner.js";
import { dismissConfirmDialog } from "../../apps/extension/src/ui/confirm-dialog.js";
import { createProviderSettingsHost } from "../../apps/extension/src/ui/provider-settings-host.js";
import { buildSettingsHtml } from "../../apps/extension/src/ui/settings-panel-html.js";
import { SETTINGS_PANEL_DOM_IDS } from "../../apps/extension/src/ui/settings/dom-ids.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const PRE_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS - 60_000;
const POST_CUTOFF_MS = SILICONFLOW_BILLING_CUTOFF_MS + 60_000;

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

const BAILIAN_PROVIDER = {
  id: "asr_bailian",
  presetId: BAILIAN_ASR_PRESET_ID,
  name: "阿里云百炼",
  type: "dashscope-paraformer",
  baseUrl: BAILIAN_ASR_BASE_URL,
  model: "paraformer-v2",
  hasSavedKey: true
};

function makeRuntime(activeProvider: typeof SILICONFLOW_V32 | typeof SILICONFLOW_SENSEVOICE | typeof BAILIAN_PROVIDER) {
  return {
    providers: [activeProvider],
    activeId: activeProvider.id,
    activeProvider,
    asrLanguage: "auto",
    setupState: {
      kind: "provider-config" as const,
      providerId: activeProvider.id,
      asrAutoFallback: true,
      providerStatus: "provider-config" as const,
      targetProviderId: activeProvider.id,
      needsProviderSetup: false
    }
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetModuleState();
  publishSubtitleStatusPhase("idle");
  setLocationUrl(READER_MODE_URL);
  document.body.innerHTML = "";
  installChromeHost();
  mountReaderSkeleton(ids);
});

afterEach(() => {
  publishSubtitleStatusPhase("idle");
  dismissConfirmDialog();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("阅读器手动转写编排（requestReaderManualAsr）", () => {
  it("12/14 后未确认点击取消：中止转写、零持久化且不调用 loadAsrSubtitle", async () => {
    const saveCalls: unknown[] = [];
    const loadAsrSubtitle = vi.fn(async () => {});
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((msg: unknown, cb?: (resp: unknown) => void) => {
      saveCalls.push(msg);
      cb?.({ ok: true });
      return undefined as never;
    });

    const pending = requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: false, asrSiliconFlowPreBillingDismissed: true }),
        resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
        now: () => POST_CUTOFF_MS,
        loadAsrSubtitle
      }
    });
    await flushMicrotasks();

    const messageEl = document.querySelector<HTMLElement>(".confirm-dialog-message");
    expect(messageEl?.textContent).toContain(SILICONFLOW_BILLING_CUTOFF_LABEL);
    expect(messageEl?.textContent).toContain(SILICONFLOW_BILLING_PRICE_LABEL);

    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")?.click();
    const outcome = await pending;

    expect(outcome).toBe("cancelled");
    expect(saveCalls).toHaveLength(0);
    expect(loadAsrSubtitle).not.toHaveBeenCalled();
    expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(false);
  });

  it("12/14 后未确认点击确认：持久化确认态并沿用触发前捕获的 runId 与 sourceLabel 启动转写", async () => {
    const saveCalls: unknown[] = [];
    const loadAsrSubtitle = vi.fn(async () => {});
    clipState.setFetchRunId(12);
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((msg: unknown, cb?: (resp: unknown) => void) => {
      saveCalls.push(msg);
      cb?.({ ok: true });
      return undefined as never;
    });

    const pending = requestReaderManualAsr({
      sourceLabel: "自配平台转写（中文）",
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: false }),
        resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
        now: () => POST_CUTOFF_MS,
        loadAsrSubtitle
      }
    });
    await flushMicrotasks();

    clipState.setFetchRunId(13);
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")?.click();
    const outcome = await pending;

    expect(outcome).toBe("started");
    expect(saveCalls).toEqual([
      { type: "save-settings", settings: { asrSiliconFlowPaidConfirmed: true } }
    ]);
    expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(true);
    expect(loadAsrSubtitle).toHaveBeenCalledTimes(1);
    expect(loadAsrSubtitle).toHaveBeenCalledWith({
      runId: 12,
      sourceLabel: "自配平台转写（中文）",
      allowTranscribe: true
    });
  });

  it("12/14 前或豁免模型 SenseVoiceSmall 不弹窗直接放行并启动转写", async () => {
    const confirmSpy = vi.fn(async () => false);
    const loadAsrSubtitle = vi.fn(async () => {});

    const preOutcome = await requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: false }),
        resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
        confirm: confirmSpy,
        now: () => PRE_CUTOFF_MS,
        loadAsrSubtitle
      }
    });
    const exemptOutcome = await requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: false }),
        resolveRuntime: async () => makeRuntime(SILICONFLOW_SENSEVOICE),
        confirm: confirmSpy,
        now: () => POST_CUTOFF_MS,
        loadAsrSubtitle
      }
    });

    expect(preOutcome).toBe("started");
    expect(exemptOutcome).toBe("started");
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(loadAsrSubtitle).toHaveBeenCalledTimes(2);
  });

  it("防重入与转写中守卫：在飞期间与 asr-transcribing 态均返回 blocked 且不重复启动", async () => {
    let releaseFirst!: () => void;
    const loadAsrSubtitle = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        })
    );

    const first = requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: true }),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle
      }
    });
    const secondOutcome = await requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: true }),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle
      }
    });

    expect(secondOutcome).toBe("blocked");
    await vi.waitFor(() => expect(loadAsrSubtitle).toHaveBeenCalledTimes(1));
    releaseFirst();
    await expect(first).resolves.toBe("started");

    clipState.setSubtitleBody([]);
    publishSubtitleStatusPhase("asr-transcribing");
    const whileTranscribing = await requestReaderManualAsr({
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: true }),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle
      }
    });

    expect(whileTranscribing).toBe("blocked");
    expect(loadAsrSubtitle).toHaveBeenCalledTimes(1);
  });

  it("stale 错误与会话失活静默取消；未配置路由引导；普通错误统一回调 onError", async () => {
    const onNotConfigured = vi.fn();
    const onError = vi.fn();

    let active = true;
    const staleBySession = await requestReaderManualAsr({
      isStillActive: () => active,
      onNotConfigured,
      onError,
      deps: {
        readSettings: async () => ({ asrSiliconFlowPaidConfirmed: false }),
        resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
        confirm: async () => {
          active = false;
          return true;
        },
        persistPaidConfirmed: async () => {},
        now: () => POST_CUTOFF_MS,
        loadAsrSubtitle: vi.fn(async () => {})
      }
    });
    expect(staleBySession).toBe("cancelled");

    const staleByError = await requestReaderManualAsr({
      onNotConfigured,
      onError,
      deps: {
        readSettings: async () => ({}),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle: async () => {
          throw makeStaleRunError();
        }
      }
    });
    expect(staleByError).toBe("cancelled");
    expect(onNotConfigured).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    const notConfigured = await requestReaderManualAsr({
      onNotConfigured,
      onError,
      deps: {
        readSettings: async () => ({}),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle: async () => {
          throw createAsrNotConfiguredError("未配置语音转写服务");
        }
      }
    });
    expect(notConfigured).toBe("needs-setup");
    expect(onNotConfigured).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    const failed = await requestReaderManualAsr({
      onNotConfigured,
      onError,
      deps: {
        readSettings: async () => ({}),
        resolveRuntime: async () => makeRuntime(BAILIAN_PROVIDER),
        loadAsrSubtitle: async () => {
          throw new Error("音频提取超时");
        }
      }
    });
    expect(failed).toBe("error");
    expect(onError).toHaveBeenCalledWith("音频提取超时", expect.any(Error));
  });
});

describe("视频页 12/14 前预警横幅与阻断空态", () => {
  it("阻断原因 asr-siliconflow-paid-blocked 渲染「切换免费平台」与「使用语音转写」入口", () => {
    clipState.setSite("bilibili");
    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);
    clipState.setNoSubtitleReason("asr-siliconflow-paid-blocked");

    projectSubtitleList();

    const listEl = document.getElementById(ids.readingSubtitleList)!;
    const setupBtn = listEl.querySelector<HTMLButtonElement>('[data-subtitle-action="asr-setup"]');
    const manualBtn = listEl.querySelector<HTMLButtonElement>('[data-subtitle-action="manual-asr"]');
    expect(listEl.textContent).toContain("按量计费");
    expect(setupBtn?.textContent).toBe("切换免费平台");
    expect(manualBtn?.textContent).toBe("使用语音转写");
  });

  it("12/14 前展示橙色预警横幅并支持切换平台与关闭持久化", async () => {
    const onSwitchFreePlatform = vi.fn();
    const onDismiss = vi.fn();

    const shown = await syncSiliconFlowPreBillingBanner({
      readSettings: async () => ({ asrSiliconFlowPreBillingDismissed: false }),
      resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
      now: () => PRE_CUTOFF_MS,
      onSwitchFreePlatform,
      onDismiss
    });

    const bannerEl = document.getElementById(READING_ASR_BILLING_WARNING_ID)!;
    expect(shown).toBe(true);
    expect(bannerEl.hidden).toBe(false);
    expect(bannerEl.textContent).toContain(SILICONFLOW_BILLING_CUTOFF_LABEL);
    expect(bannerEl.textContent).toContain(SILICONFLOW_BILLING_PRICE_LABEL);

    bannerEl.querySelector<HTMLButtonElement>('[data-billing-warning-action="switch-free"]')?.click();
    expect(onSwitchFreePlatform).toHaveBeenCalledTimes(1);

    bannerEl.querySelector<HTMLButtonElement>('[data-billing-warning-action="dismiss"]')?.click();
    expect(bannerEl.hidden).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("已关闭提醒、12/14 之后或豁免模型 SenseVoiceSmall 时隐藏视频页预警横幅", async () => {
    const dismissedShown = await syncSiliconFlowPreBillingBanner({
      readSettings: async () => ({ asrSiliconFlowPreBillingDismissed: true }),
      resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
      now: () => PRE_CUTOFF_MS
    });
    const postCutoffShown = await syncSiliconFlowPreBillingBanner({
      readSettings: async () => ({ asrSiliconFlowPreBillingDismissed: false }),
      resolveRuntime: async () => makeRuntime(SILICONFLOW_V32),
      now: () => POST_CUTOFF_MS
    });
    const exemptShown = await syncSiliconFlowPreBillingBanner({
      readSettings: async () => ({ asrSiliconFlowPreBillingDismissed: false }),
      resolveRuntime: async () => makeRuntime(SILICONFLOW_SENSEVOICE),
      now: () => PRE_CUTOFF_MS
    });

    expect(dismissedShown).toBe(false);
    expect(postCutoffShown).toBe(false);
    expect(exemptShown).toBe(false);
    expect(document.getElementById(READING_ASR_BILLING_WARNING_ID)?.hidden).toBe(true);
  });
});

describe("设置页顶部预警横幅、常驻按量计费徽章与切平台重置确认态", () => {
  function mountSettingsHost(): HTMLElement {
    const host = document.createElement("div");
    host.id = ids.readingSettingsHost;
    host.innerHTML = buildSettingsHtml();
    document.getElementById(ids.readingView)!.appendChild(host);
    return host;
  }

  it("硅基流动行常驻「按量计费」徽章，12/14 前展示顶部预警并支持关闭持久化，切走与切回均重置确认态", async () => {
    const savePayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((msg: unknown, cb?: (resp: unknown) => void) => {
      const record = msg as { type?: string; settings?: Record<string, unknown> };
      if (record.type === "ai-providers-list") {
        cb?.({ ok: true, providers: [] });
        return undefined as never;
      }
      if (record.type === "asr-providers-list") {
        cb?.({ ok: true, providers: [SILICONFLOW_V32, BAILIAN_PROVIDER] });
        return undefined as never;
      }
      if (record.type === "asr-presets-list") {
        cb?.({ ok: true, presets: ASR_PROVIDER_PRESETS });
        return undefined as never;
      }
      if (record.type === "save-settings") {
        if (record.settings) {
          savePayloads.push(record.settings);
        }
        cb?.({ ok: true });
        return undefined as never;
      }
      cb?.({ ok: true });
      return undefined as never;
    });

    const host = mountSettingsHost();
    const providerHost = createProviderSettingsHost({
      host,
      mountedFamilies: ["asr"],
      onStatus: vi.fn(),
      now: () => PRE_CUTOFF_MS
    });

    state.patchSettings({ asrSiliconFlowPaidConfirmed: true });
    await providerHost.load({
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPreBillingDismissed: false,
      asrSiliconFlowPaidConfirmed: true
    });

    const sfRow = host.querySelector<HTMLElement>(`.asr-provider-row[data-provider-id="${SILICONFLOW_V32.id}"]`)!;
    const bailianRow = host.querySelector<HTMLElement>(`.asr-provider-row[data-provider-id="${BAILIAN_PROVIDER.id}"]`)!;
    expect(sfRow.querySelector(".provider-row-badge")?.textContent).toBe(SILICONFLOW_PAID_BADGE_LABEL);
    expect(bailianRow.querySelector(".provider-row-badge")).toBeNull();

    const banner = host.querySelector<HTMLElement>(`#${SETTINGS_PANEL_DOM_IDS.asrBillingWarningBanner}`)!;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain(SILICONFLOW_BILLING_CUTOFF_LABEL);
    expect(banner.textContent).toContain(SILICONFLOW_BILLING_PRICE_LABEL);

    host.querySelector<HTMLButtonElement>(`#${SETTINGS_PANEL_DOM_IDS.asrBillingWarningDismissBtn}`)!.click();
    await flushMicrotasks();
    expect(banner.hidden).toBe(true);
    expect(savePayloads).toContainEqual({ asrSiliconFlowPreBillingDismissed: true });

    const bailianRadio = bailianRow.querySelector<HTMLInputElement>(".asr-provider-active-radio")!;
    bailianRadio.checked = true;
    bailianRadio.dispatchEvent(new Event("change", { bubbles: true }));
    await flushMicrotasks();

    expect(savePayloads).toContainEqual({
      activeAsrProviderId: BAILIAN_PROVIDER.id,
      asrSiliconFlowPaidConfirmed: false
    });
    expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(false);

    state.patchSettings({ asrSiliconFlowPaidConfirmed: true });
    const sfRadio = sfRow.querySelector<HTMLInputElement>(".asr-provider-active-radio")!;
    sfRadio.checked = true;
    sfRadio.dispatchEvent(new Event("change", { bubbles: true }));
    await flushMicrotasks();

    expect(savePayloads).toContainEqual({
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPaidConfirmed: false
    });
    expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(false);

    providerHost.dispose();
  });

  it("12/14 后设置页顶部预警横幅隐藏但硅基流动行仍常驻「按量计费」徽章", async () => {
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((msg: unknown, cb?: (resp: unknown) => void) => {
      const record = msg as { type?: string };
      if (record.type === "asr-providers-list") {
        cb?.({ ok: true, providers: [SILICONFLOW_V32] });
        return undefined as never;
      }
      if (record.type === "asr-presets-list") {
        cb?.({ ok: true, presets: ASR_PROVIDER_PRESETS });
        return undefined as never;
      }
      cb?.({ ok: true, providers: [] });
      return undefined as never;
    });

    const host = mountSettingsHost();
    const providerHost = createProviderSettingsHost({
      host,
      mountedFamilies: ["asr"],
      onStatus: vi.fn(),
      now: () => POST_CUTOFF_MS
    });

    await providerHost.load({
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPreBillingDismissed: false
    });

    const sfRow = host.querySelector<HTMLElement>(`.asr-provider-row[data-provider-id="${SILICONFLOW_V32.id}"]`)!;
    const banner = host.querySelector<HTMLElement>(`#${SETTINGS_PANEL_DOM_IDS.asrBillingWarningBanner}`)!;
    expect(sfRow.querySelector(".provider-row-badge")?.textContent).toBe(SILICONFLOW_PAID_BADGE_LABEL);
    expect(banner.hidden).toBe(true);

    providerHost.dispose();
  });
});
