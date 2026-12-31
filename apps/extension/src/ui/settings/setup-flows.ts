import { resolveAsrSetupState } from "../../asr/asr-setup.js";
import { shouldAutoTranscribeOnVideoOpen } from "@biliscript/core/settings/validators";
import { isSiliconFlowXingChenBillingTarget } from "@biliscript/core/asr/siliconflow-billing-guard";
import { requestOptionalPermissionViaBackground } from "../../core/host-permissions.js";
import type { OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { getSettings } from "../../core/runtime.js";
import { state } from "@biliscript/reader/state/page-state";
import { requestSubtitleRefresh } from "../../reader/event-bus.js";
import { closeReaderSettingsMode, openReaderSettingsMode } from "../../reader/settings-mode.js";
import {
  consumeAsrSetupResumeToken,
  currentPageVideoKey,
  invalidateReaderSetupFlows,
  peekAsrSetupResumeToken,
  setAsrSetupResumeToken
} from "../../reader/setup-resume.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { activeById } from "@biliscript/reader/shared/active-host";
import { logWarn } from "@biliscript/core/shared/logging";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { whenReaderSettingsStylesReady } from "../../shared/style-injector.js";
import { kickSubtitleFetch } from "../../subtitle/kick-subtitle-fetch.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import type { ProviderSettingsHost } from "../provider-settings-host.js";
import { collectElements, setStatus, type SettingsElements } from "./elements.js";
import type { SettingsSubpageId } from "./navigation.js";

export interface AiSetupSession {
  onAfterSave(): void;
  onSessionEnd(): void;
}

export interface AiSetupTarget {
  providerId?: string;
  setupContextBanner?: string | null;
  focusField?: "apiKey" | "models";
}

export interface SetupFlowDeps {
  ensureRendered: () => Promise<void>;
  getHost: () => HTMLElement | null;
  getProviderHost: () => ProviderSettingsHost | null;
  openView: (view: SettingsSubpageId) => void;
}

async function loadProvidersByMessage(
  kind: "ai" | "asr",
  type: "ai-providers-list" | "asr-providers-list",
  providerHost?: ProviderSettingsHost | null
): Promise<ProviderRowItem[]> {
  if (providerHost) return providerHost.loadRows(kind);
  try {
    const resp = await sendRuntimeMessage({ type });
    if (!resp?.ok || !Array.isArray(resp.providers)) {
      logWarn(`[BILISCRIPT] load ${kind} providers returned invalid response`, resp);
      return [];
    }
    return resp.providers;
  } catch (error) {
    logWarn(`[BILISCRIPT] load ${kind} providers failed`, error);
    return [];
  }
}

export function loadAiProviders(providerHost?: ProviderSettingsHost | null): Promise<ProviderRowItem[]> {
  return loadProvidersByMessage("ai", "ai-providers-list", providerHost);
}

function loadAsrProviders(providerHost?: ProviderSettingsHost | null): Promise<ProviderRowItem[]> {
  return loadProvidersByMessage("asr", "asr-providers-list", providerHost);
}

async function resolveEditableAiProviderId(
  providerHost?: ProviderSettingsHost | null
): Promise<string> {
  try {
    const [providers, settings] = await Promise.all([loadAiProviders(providerHost), getSettings()]);
    const enabled = providers.filter(
      (item) => Boolean(item) && item.enabled !== false && String(item.id || "").trim() !== ""
    );
    const fallback = enabled[0];
    if (!fallback) {
      return "";
    }
    const preferredId = String(settings?.defaultModel || "").trim();
    const matched = preferredId ? enabled.find((item) => String(item.id) === preferredId) : null;
    return String((matched || fallback).id || "").trim();
  } catch (error) {
    logWarn("[BILISCRIPT] resolveEditableAiProviderId failed", error);
    return "";
  }
}

async function findMissingKeyAiProvider(
  preferredProviderId = "",
  providerHost?: ProviderSettingsHost | null
): Promise<ProviderRowItem | null> {
  const providers = await loadAiProviders(providerHost);
  const enabled = providers.filter(
    (p) => p && p.enabled !== false && String(p?.id || "").trim() !== ""
  );
  if (!enabled.length) {
    return null;
  }
  const exactId = String(preferredProviderId || "").trim();
  if (exactId) {
    const exact = enabled.find((p) => String(p.id) === exactId);
    return exact && exact.requiresKey !== false ? exact : null;
  }
  const settings = await getSettings();
  const preferredId = String(settings?.defaultModel || "").trim();
  const candidates = [
    ...(preferredId ? enabled.filter((p) => String(p.id) === preferredId) : []),
    ...enabled
  ];
  return candidates.find((p) => p.requiresKey !== false && !p.hasSavedKey) || null;
}

export function resumeAsrSubtitleFetchAfterSetup(): boolean {
  const token = consumeAsrSetupResumeToken();
  if (!token) {
    return false;
  }
  if (token.videoKey !== currentPageVideoKey()) {
    return false;
  }
  const refreshOptions = token.manualAsr ? { manualAsr: true } : undefined;
  void kickSubtitleFetch(() => requestSubtitleRefresh(refreshOptions), {
    skipIfInHandOrInFlight: true,
    awaitRefresh: false,
    onChainLoadFailed: (error) => logWarn("[BILISCRIPT] asr setup resume (summarize chain load) failed", { error }),
    onRefreshFailed: (error) => logWarn("[BILISCRIPT] asr setup resume refresh failed", { error })
  });
  return true;
}

async function continueAsrSetupAfterToggleEnabled(
  elements: SettingsElements,
  getProviderHost: () => ProviderSettingsHost | null
): Promise<void> {
  const token = peekAsrSetupResumeToken();
  if (!token) return;
  if (token.videoKey !== currentPageVideoKey()) {
    consumeAsrSetupResumeToken();
    closeReaderSettingsMode({ restoreFocus: true });
    return;
  }
  const providerHost = getProviderHost();
  const [settings, providers] = await Promise.all([getSettings(), loadAsrProviders(providerHost)]);
  const setupState = resolveAsrSetupState({
    asrAutoFallback: "always",
    activeAsrProviderId: settings.activeAsrProviderId,
    providers
  });
  if (!setupState.needsProviderSetup) {
    if (resumeAsrSubtitleFetchAfterSetup()) {
      closeReaderSettingsMode({ restoreFocus: true });
    }
    return;
  }
  setAsrSetupResumeToken({ videoKey: token.videoKey, kind: setupState.providerStatus });
  const isMissingKey = setupState.providerStatus === "missing-key";
  const targetId = isMissingKey ? setupState.targetProviderId : "";
  const banner = isMissingKey
    ? "请补充语音转写 API Key 后保存继续"
    : "保存可用语音转写平台后将自动返回继续";
  setStatus(
    elements,
    isMissingKey
      ? "已开启自动转写，请补充语音转写 API Key 后保存继续"
      : "已开启自动转写，请添加语音转写平台后保存继续"
  );
  await getProviderHost()?.openEditor({
    kind: "asr",
    providerId: targetId,
    setupSession: {
      onAfterSave: () => {
        resumeAsrSubtitleFetchAfterSetup();
        closeReaderSettingsMode({ restoreFocus: true });
      },
      onSessionEnd: () => invalidateReaderSetupFlows("asr")
    },
    setupContextBanner: banner,
    ...(isMissingKey ? { initialFocusField: "apiKey" as const } : {})
  });
}

async function openReaderAiSetup(
  errorClass: OverviewSetupErrorClass,
  session: AiSetupSession,
  target: AiSetupTarget = {},
  deps?: SetupFlowDeps
): Promise<void> {
  if (!deps) return;
  openReaderSettingsMode();
  await deps.ensureRendered();
  deps.openView("ai-providers");
  const host = deps.getHost() ?? activeById(ids.readingSettingsHost);
  const providerHost = deps.getProviderHost();
  const defaultBanner =
    errorClass === "missing-key"
      ? target.focusField === "models"
        ? "请至少添加一个可用模型后保存继续"
        : "请补充 API Key 后保存继续"
      : errorClass === "no-model"
        ? "请至少添加一个可用模型后保存继续"
        : "保存可用 AI 平台后将自动返回继续";
  const setupContextBanner =
    target.setupContextBanner !== undefined ? target.setupContextBanner : defaultBanner;
  const setupSession: AiSetupSession = {
    onAfterSave() {
      session.onAfterSave();
      closeReaderSettingsMode();
    },
    onSessionEnd: () => session.onSessionEnd()
  };

  if (errorClass === "missing-key") {
    const record = await findMissingKeyAiProvider(target.providerId, providerHost);
    if (!record) {
      session?.onSessionEnd?.();
      if (host) {
        setStatus(
          collectElements(host),
          "未找到需要补充 API Key 的启用 AI 平台，请检查平台启用状态或新增平台",
          true
        );
      }
      return;
    }
    await providerHost?.openEditor({
      kind: "ai",
      providerId: String(record.id || ""),
      setupSession,
      setupContextBanner,
      initialFocusField: target.focusField === "models" ? "models" : "apiKey"
    });
    return;
  }

  if (errorClass === "no-model") {
    const resolvedId = String(target.providerId || "").trim() || (await resolveEditableAiProviderId(providerHost));
    const providers = await loadAiProviders(providerHost);
    const record = resolvedId
      ? providers.find((p) => p && p.enabled !== false && String(p.id || "") === resolvedId) || null
      : null;
    if (!record) {
      session?.onSessionEnd?.();
      if (host) {
        setStatus(collectElements(host), "未找到可用的 AI 平台，请先添加并启用平台", true);
      }
      return;
    }
    await providerHost?.openEditor({
      kind: "ai",
      providerId: String(record.id || ""),
      setupSession,
      setupContextBanner,
      initialFocusField: "models"
    });
    return;
  }

  await providerHost?.openEditor({
    kind: "ai",
    providerId: "",
    setupSession,
    setupContextBanner
  });
}

async function openReaderAsrSetup(deps: SetupFlowDeps): Promise<void> {
  openReaderSettingsMode();
  await deps.ensureRendered();
  await whenReaderSettingsStylesReady();
  const host = deps.getHost() ?? activeById(ids.readingSettingsHost);
  if (!host) {
    return;
  }
  const providerHost = deps.getProviderHost();
  const elements = collectElements(host);
  const [settings, providers] = await Promise.all([getSettings(), loadAsrProviders(providerHost)]);
  const setupState = resolveAsrSetupState({
    asrAutoFallback: settings.asrAutoFallback,
    activeAsrProviderId: settings.activeAsrProviderId,
    providers
  });
  deps.openView("subtitle-recognition");
  const activeProvider =
    providers.find((provider) => String(provider?.id || "").trim() === setupState.targetProviderId) ?? null;
  if (!setupState.needsProviderSetup && isSiliconFlowXingChenBillingTarget(activeProvider)) {
    invalidateReaderSetupFlows("asr");
    setStatus(elements, "请切换或添加免费语音转写平台");
    elements.addAsrProviderBtn.focus();
    return;
  }
  const isProviderFailureReason =
    state.clip.noSubtitleReason === "asr-auth" || state.clip.noSubtitleReason === "no-asr-config";
  const editProviderDespiteAutoDisabled =
    setupState.kind === "disabled" && isProviderFailureReason && Boolean(setupState.targetProviderId);
  const effectiveKind = editProviderDespiteAutoDisabled ? "provider-config" : setupState.kind;
  const effectiveProviderId = editProviderDespiteAutoDisabled
    ? setupState.targetProviderId
    : setupState.providerId;
  const resumeManualAsr =
    !shouldAutoTranscribeOnVideoOpen(setupState.asrAutoFallback) && effectiveKind !== "disabled";
  setAsrSetupResumeToken({
    videoKey: currentPageVideoKey(),
    kind: effectiveKind,
    ...(resumeManualAsr ? { manualAsr: true } : {})
  });
  if (effectiveKind === "disabled") {
    setStatus(elements, "可在此调整「无字幕语音转写」策略（设为「全部自动」后打开无字幕视频将自动转写）");
    const focusTarget = elements.asrAutoFallback.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]'
    ) ?? elements.asrAutoFallback.parentElement?.querySelector<HTMLButtonElement>(
      ".custom-select-trigger"
    ) ?? elements.asrAutoFallback;
    focusTarget.focus();
    return;
  }
  const banner =
    effectiveKind === "no-provider"
      ? "保存可用语音转写平台后将自动返回继续"
      : effectiveKind === "missing-key"
        ? "请补充语音转写 API Key 后保存继续"
        : state.clip.noSubtitleReason === "asr-auth"
          ? "请检查或更换语音转写 API Key 后保存继续"
          : "确认语音转写平台配置后保存继续";
  const focusApiKey =
    effectiveKind === "missing-key" || state.clip.noSubtitleReason === "asr-auth";
  await providerHost?.openEditor({
    kind: "asr",
    providerId: effectiveProviderId,
    setupSession: {
      onAfterSave: () => {
        resumeAsrSubtitleFetchAfterSetup();
        closeReaderSettingsMode({ restoreFocus: true });
      },
      onSessionEnd: () => invalidateReaderSetupFlows("asr")
    },
    setupContextBanner: banner,
    ...(focusApiKey ? { initialFocusField: "apiKey" as const } : {})
  });
}

export const DOWNLOADS_PERMISSION_DENIED_STATUS =
  "未授予「下载管理」权限，导出时将回退至浏览器默认下载目录";

let downloadsPermissionRequestInFlight: Promise<void> | null = null;

export async function ensureDownloadsPermissionForNoteSettings(
  elements: SettingsElements,
  isStillMounted: () => boolean = () => true
): Promise<void> {
  if (downloadsPermissionRequestInFlight) {
    return downloadsPermissionRequestInFlight;
  }
  const run = (async () => {
    let granted = false;
    try {
      const result = await requestOptionalPermissionViaBackground("downloads");
      granted = Boolean(result?.ok);
    } catch {
      granted = false;
    }
    if (!granted && isStillMounted()) {
      setStatus(elements, DOWNLOADS_PERMISSION_DENIED_STATUS, true);
    }
  })().finally(() => {
    if (downloadsPermissionRequestInFlight === run) {
      downloadsPermissionRequestInFlight = null;
    }
  });
  downloadsPermissionRequestInFlight = run;
  return run;
}

export function createSetupFlows(deps: SetupFlowDeps) {
  return {
    openReaderAiSetup: (
      errorClass: OverviewSetupErrorClass,
      session: AiSetupSession,
      target: AiSetupTarget = {}
    ) => openReaderAiSetup(errorClass, session, target, deps),
    openReaderAsrSetup: () => openReaderAsrSetup(deps),
    continueAsrSetupAfterToggleEnabled: (elements: SettingsElements) =>
      continueAsrSetupAfterToggleEnabled(elements, deps.getProviderHost),
    resolveEditableAiProviderId: () => resolveEditableAiProviderId(deps.getProviderHost())
  };
}
