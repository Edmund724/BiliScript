import {
  AI_CREDENTIAL_REFERENCE_SPECS,
  annotateAiCredentialRows,
  queryAiCredentialKey,
  resolveAiCredentialReference,
  type AiCredentialMessageSender,
  type AiCredentialStatus
} from "@biliscript/core/settings/ai-credential-reference";
import type { Settings } from "@biliscript/core/settings/defaults";
import { resolveCreationDocument } from "@biliscript/reader/shared/cross-doc";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  DEEPSEEK_ASR_BASE_URL,
  type AiProviderPreset,
  type AsrProviderPreset
} from "@biliscript/core/settings/presets";
import { getSettings } from "../core/runtime.js";
import { EXTENSION_AI_PRESETS as PRESETS } from "../core/ai-presets.js";
import { EXTENSION_SEARCH_PROVIDER_PRESETS } from "../search/search-presets.js";
import { createAiFallbackSettings } from "./ai-fallback-settings.js";
import { watchProviderCooldowns } from "./provider-cooldowns.js";
import { SEARCH_HEALTH_KEY } from "../search/search-health.js";
import { searchHealthKey } from "@biliscript/core/search/search-chain-resolve";
import { isSmartSearchActive } from "@biliscript/core/settings/search-mode";
import { state } from "@biliscript/reader/state/page-state";
import { resolveActiveAsrProviderId, canUseProviderForLiveStreaming } from "@biliscript/core/asr/asr-provider-normalize";
import {
  resolveAsrCredentialTarget,
  resolveLinkedAsrCredential
} from "../asr/linked-credential.js";
import { normalizeLiveCaptionPlatformId } from "@biliscript/core/settings/validators";
import {
  SILICONFLOW_PRE_BILLING_NOTICE_TEXT,
  shouldShowSiliconFlowPreBillingNotice
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { persistSiliconFlowPreBillingDismissed } from "../reader/subtitle/siliconflow-billing-ui.js";
import type { LiveSettingsTarget } from "../live/fullscreen-live-overlay.js";
import { LIVE_PROVIDER_PRESETS, resolveActiveLiveProviderId } from "../live/live-provider-store.js";
import { normalizeSearchProviderOrder, providerOrderRank } from "@biliscript/core/search/search-order";
import { SEARCH_PROVIDER_ORDER_STORAGE } from "../search/search-provider-store.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  DEEPSEEK_ASR_ACTIVE_TEXT,
  DEEPSEEK_ASR_PAID_HINT,
  buildDeepSeekAsrQuickUpsert,
  credentialTargetsForConsumerKind,
  enterAiCredentialEditor,
  findDeepSeekAsrProvider,
  isDeepSeekAsrActive,
  isGeminiLivePreset,
  isOfficialDeepSeekAiDraft,
  linkedCredentialFor,
  linkedCredentialTargetForDraft,
  matchesAiCredentialTarget,
  resolveAiCredentialPlan,
  type AiCredentialLinkTarget
} from "./ai-credential-link.js";
import { closeConfirmDialog, confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import {
  initCustomSelect,
  rebuildCustomSelectOptions,
  setCustomSelectValue
} from "@biliscript/reader/ui/custom-select";
import {
  animateFlip,
  cancelFlipAnimations,
  cancelFlipExitGhosts
} from "@biliscript/reader/ui/flip-motion";
import type {
  EditorDraft,
  EditorDraftView,
  LinkedCredentialActionContext,
  ProviderEditorDelete,
  ProviderEditorDraftStash,
  ProviderEditorKind,
  ProviderEditorSave
} from "./provider-editor.js";
import { createProviderFamilyRows } from "./provider-family.js";
import type { ProviderRowItem, ProviderRowPreset } from "@biliscript/reader/ui/provider-row";
import { wireProviderRowDrag } from "@biliscript/reader/ui/provider-row-drag";
import {
  createProviderTransactions,
  type DeleteProviderResult,
  type ProviderFamilyTable
} from "./provider-transaction.js";
import { resolveProviderPermissionOrigins } from "./provider-preset-policy.js";
import { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId } from "./settings-panel-html.js";
import { queryElementByIdIn } from "./settings/elements.js";

function readResponseError(response: unknown, fallback: string): string {
  if (typeof response === "object" && response !== null && "error" in response && typeof response.error === "string" && response.error) {
    return response.error;
  }
  return fallback;
}

type EditorModule = typeof import("./provider-editor.js");
type ActiveRadioFamilyKind = "live" | "asr";
type MutationResult = Awaited<ReturnType<ReturnType<typeof createProviderTransactions>["upsertProvider"]>>;

function parseActiveLiveProviderSetting(raw: unknown): Partial<Settings> {
  if (
    typeof raw === "object" &&
    raw !== null &&
    "activeLiveProviderId" in raw &&
    typeof raw.activeLiveProviderId === "string"
  ) {
    return { activeLiveProviderId: raw.activeLiveProviderId.trim() };
  }
  return {};
}

export interface OpenProviderEditorSession {
  onAfterSave(): void;
  onSessionEnd(): void;
}

export interface OpenProviderEditorRequest {
  kind: ProviderEditorKind;
  providerId: string;
  presetId?: string;
  setupSession?: OpenProviderEditorSession;
  restore?: {
    initialDraft: EditorDraft;
    baselineDraft: EditorDraftView;
  };
  setupContextBanner?: string | null;
  initialStatus?: { message: string; isError?: boolean } | null;
  initialFocusField?: "apiKey" | "models";
  firstSetup?: boolean;
  submitLabel?: string;
}

export interface ProviderSummarySnapshot {
  aiProviders: readonly ProviderRowItem[];
  liveProviders: readonly ProviderRowItem[];
  activeLiveId: string;
  asrProviders: readonly ProviderRowItem[];
  activeAsrId: string;
  searchProviders: readonly ProviderRowItem[];
  activeSearchProviderId: string;
}

export interface ProviderSettingsHostOptions {
  host: HTMLElement;
  mountedFamilies: readonly ProviderEditorKind[];
  getEditorMountHost?: () => HTMLElement | null;
  onStatus: (message: string, isError?: boolean) => void;
  onGeminiCredentialStatus?: (status: AiCredentialStatus | null) => void;
  canRestoreConsumerEditor?: () => boolean;
  onAiChanged?: (providers: ProviderRowItem[], context: { settings?: Partial<Settings> }) => void;
  onSummaryChange?: (snapshot: ProviderSummarySnapshot) => void;
  onMutated?: (event: { kind: ProviderEditorKind; action: "save" | "delete"; providerId: string }) => void;
  reportMutationStatus?: boolean;
  now?: () => number;
}

export interface ProviderSettingsHost {
  load(knownSettings?: Partial<Settings>): Promise<void>;
  loadRows(kind: ProviderEditorKind): Promise<ProviderRowItem[]>;
  ensurePresetsLoaded(): Promise<void>;
  getAiPresets(): readonly AiProviderPreset[];
  openEditor(request: OpenProviderEditorRequest): Promise<void>;
  openLinkedCredentialEditor(target: AiCredentialLinkTarget): Promise<void>;
  openLiveTarget(target: LiveSettingsTarget): Promise<void>;
  upsertProvider(kind: ProviderEditorKind, upsert: ProviderRowItem): Promise<MutationResult>;
  deleteProvider(kind: ProviderEditorKind, target: { id: string; baseUrl: string }): Promise<DeleteProviderResult>;
  syncAsrBillingNotice(settings?: Partial<Settings>): void;
  syncLiveCaptionPlatform(settings?: Partial<Settings>): void;
  dispose(): void;
}

interface FamilyDomNodes {
  listNode: HTMLElement;
  emptyNode: HTMLElement;
  addButton: HTMLButtonElement;
}

interface SearchExtraDomNodes {
  danglingHint: HTMLElement | null;
  resetOrderBtn: HTMLButtonElement | null;
  modeNote: HTMLElement | null;
  footerBar: HTMLElement | null;
  allowPaidToggle: HTMLInputElement | null;
}

const SINGLE_MODE_NOTE = "已单选：仅用当前平台，失败不回退。";

interface CredentialStatusEntry {
  status: AiCredentialStatus | null;
  seq: number;
}

export function createProviderSettingsHost(options: ProviderSettingsHostOptions): ProviderSettingsHost {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const mountedSet = new Set<ProviderEditorKind>(options.mountedFamilies);
  const hasFamily = (kind: ProviderEditorKind): boolean => mountedSet.has(kind);
  const byId = <T extends HTMLElement>(id: SettingsPanelDomId): T | null =>
    queryElementByIdIn<T>(options.host, id);

  function resolveFamilyNodes(
    kind: ProviderEditorKind,
    listId: SettingsPanelDomId,
    emptyId: SettingsPanelDomId,
    addBtnId: SettingsPanelDomId
  ): FamilyDomNodes | null {
    if (!hasFamily(kind)) return null;
    const listNode = byId<HTMLElement>(listId);
    const emptyNode = byId<HTMLElement>(emptyId);
    const addButton = byId<HTMLButtonElement>(addBtnId);
    if (!listNode || !emptyNode || !addButton) {
      if (kind === "live") {
        throw new Error("伴看设置宿主缺少平台列表节点");
      }
      throw new Error(`设置宿主缺少 ${kind} 平台列表节点`);
    }
    return { listNode, emptyNode, addButton };
  }

  const aiNodes = resolveFamilyNodes("ai", ids.aiProvidersList, ids.aiProvidersEmpty, ids.addAiProviderBtn);
  const asrNodes = resolveFamilyNodes("asr", ids.asrProvidersList, ids.asrProvidersEmpty, ids.addAsrProviderBtn);
  const asrBillingWarningBanner = hasFamily("asr") ? byId<HTMLElement>(ids.asrBillingWarningBanner) : null;
  const asrBillingWarningText = hasFamily("asr") ? byId<HTMLElement>(ids.asrBillingWarningText) : null;
  const asrBillingWarningSwitchBtn = hasFamily("asr") ? byId<HTMLButtonElement>(ids.asrBillingWarningSwitchBtn) : null;
  const asrBillingWarningDismissBtn = hasFamily("asr") ? byId<HTMLButtonElement>(ids.asrBillingWarningDismissBtn) : null;
  const liveCaptionPlatformSelect = hasFamily("asr")
    ? byId<HTMLSelectElement>(ids.liveCaptionPlatform)
    : null;
  const liveCaptionPlatformHint = hasFamily("asr")
    ? byId<HTMLElement>(ids.liveCaptionPlatformHint)
    : null;
  const liveNodes = resolveFamilyNodes("live", ids.liveProvidersList, ids.liveProvidersEmpty, ids.addLiveProviderBtn);
  const searchNodes = resolveFamilyNodes(
    "search",
    ids.searchProvidersList,
    ids.searchProvidersEmpty,
    ids.addSearchProviderBtn
  );
  const searchCard = searchNodes?.listNode.closest(".biliscript-set-card") ?? null;
  const searchExtra: SearchExtraDomNodes | null = searchNodes
    ? {
        danglingHint: byId<HTMLElement>(ids.searchProvidersDanglingHint),
        resetOrderBtn: byId<HTMLButtonElement>(ids.resetSearchProviderOrderBtn),
        modeNote: searchCard?.querySelector<HTMLElement>(".search-chain-mode-note") ?? null,
        footerBar: searchCard?.querySelector<HTMLElement>(".search-chain-footer-bar") ?? null,
        allowPaidToggle: byId<HTMLInputElement>(ids.allowPaidSearchProviders)
      }
    : null;

  let disposed = false;
  let generation = 0;
  let aiPresets: AiProviderPreset[] = PRESETS.slice();
  let asrPresets: AsrProviderPreset[] = ASR_PROVIDER_PRESETS.slice();
  let presetsLoaded = false;

  let aiProviders: ProviderRowItem[] = [];
  let aiProvidersLoaded = false;
  let liveProviders: ProviderRowItem[] = [];
  let activeLiveId = "";
  let asrProviders: ProviderRowItem[] = [];
  let activeAsrId = "";
  let asrPreBillingDismissed = false;
  let liveCaptionPlatformId = "local-sensevoice";
  let liveCaptionCloudConfirmedProviderId = "";
  const now = options.now ?? Date.now;
  let searchProviders: ProviderRowItem[] = [];
  let activeSearchProviderId = "";
  let searchProviderOrder: string[] = [];

  const credentialStates = new Map<AiCredentialLinkTarget, CredentialStatusEntry>(
    (Object.keys(AI_CREDENTIAL_REFERENCE_SPECS) as AiCredentialLinkTarget[]).map((target) => [
      target,
      { status: null, seq: 0 }
    ])
  );
  let statusErrorMarked = false;
  let editorModule: EditorModule | null = null;
  let pendingAiConsumerSync: Promise<void> | null = null;
  let pendingActiveRadioPersist: Promise<void> | null = null;

  const reportStatus = (message: string, isError = false): void => {
    if (disposed) return;
    statusErrorMarked = isError;
    options.onStatus(message, isError);
  };

  const fallbackSettings = aiNodes ? createAiFallbackSettings({ root: options.host, reportStatus }) : null;
  const searchCooldowns = searchNodes ? watchProviderCooldowns(SEARCH_HEALTH_KEY) : null;

  const reportMutationText = (message: string): void => {
    if (options.reportMutationStatus !== false) {
      reportStatus(message);
    }
  };

  const emitSummarySnapshot = (): void => {
    if (disposed || !options.onSummaryChange) return;
    options.onSummaryChange({
      aiProviders,
      liveProviders,
      activeLiveId,
      asrProviders,
      activeAsrId,
      searchProviders,
      activeSearchProviderId
    });
  };

  async function loadRows(kind: ProviderEditorKind): Promise<ProviderRowItem[]> {
    try {
      const response =
        kind === "live"
          ? await sendRuntimeMessage({ type: "live-providers-list" })
          : kind === "ai"
            ? await sendRuntimeMessage({ type: "ai-providers-list" })
            : kind === "asr"
              ? await sendRuntimeMessage({ type: "asr-providers-list" })
              : await sendRuntimeMessage({ type: "search-providers-list" });
      return response?.ok && Array.isArray(response.providers) ? response.providers : [];
    } catch (error) {
      logWarn(`[BILISCRIPT] load ${kind} providers failed`, error);
      return [];
    }
  }

  async function ensurePresetsLoaded(): Promise<void> {
    if (presetsLoaded) return;
    if (!hasFamily("ai") && !hasFamily("asr")) {
      presetsLoaded = true;
      return;
    }
    await Promise.all([
      hasFamily("ai")
        ? sendRuntimeMessage({ type: "ai-presets-list" })
            .then((resp) => {
              if (resp?.ok && Array.isArray(resp.presets)) aiPresets = resp.presets;
            })
            .catch(() => {})
        : Promise.resolve(),
      hasFamily("asr")
        ? sendRuntimeMessage({ type: "asr-presets-list" })
            .then((resp) => {
              if (resp?.ok && Array.isArray(resp.presets)) {
                asrPresets = resp.presets;
              }
            })
            .catch(() => {})
        : Promise.resolve()
    ]);
    presetsLoaded = true;
  }

  const familyRows = createProviderFamilyRows({
    ...(options.getEditorMountHost !== undefined ? { getConfirmMountHost: options.getEditorMountHost } : {}),
    onRowEdit: (kind, providerId) => void openEditor({ kind, providerId }),
    onRowDelete: (kind, target) => deleteProviderWithStatus(kind, target)
  });

  const families: ProviderFamilyTable = {
    live: {
      list: () => sendRuntimeMessage({ type: "live-providers-list" }),
      loadProviders: () => loadRows("live"),
      save: (providers) => sendRuntimeMessage({ type: "live-providers-save", providers }),
      remove: (providerId) => sendRuntimeMessage({ type: "live-providers-delete", providerId }),
      generateId: () => familyRows.live.controller.generateId(),
      optionalHostPermission: true
    },
    ai: {
      list: () => sendRuntimeMessage({ type: "ai-providers-list" }),
      loadProviders: () => loadRows("ai"),
      save: (providers) => sendRuntimeMessage({ type: "ai-providers-save", providers }),
      remove: (providerId) => sendRuntimeMessage({ type: "ai-providers-delete", providerId }),
      generateId: () => familyRows.ai.controller.generateId(),
      optionalHostPermission: true
    },
    asr: {
      list: () => sendRuntimeMessage({ type: "asr-providers-list" }),
      loadProviders: () => loadRows("asr"),
      save: (providers) => sendRuntimeMessage({ type: "asr-providers-save", providers }),
      remove: (providerId) => sendRuntimeMessage({ type: "asr-providers-delete", providerId }),
      generateId: () => familyRows.asr.controller.generateId(),
      optionalHostPermission: true
    },
    search: {
      list: () => sendRuntimeMessage({ type: "search-providers-list" }),
      loadProviders: () => loadRows("search"),
      save: (providers) => sendRuntimeMessage({ type: "search-providers-save", providers }),
      remove: (providerId) => sendRuntimeMessage({ type: "search-providers-delete", providerId }),
      generateId: () => familyRows.search.controller.generateId(),
      optionalHostPermission: true
    }
  };

  function presetsForKind(kind: ProviderEditorKind): readonly ProviderRowPreset[] {
    if (kind === "live") return LIVE_PROVIDER_PRESETS;
    if (kind === "asr") return asrPresets;
    if (kind === "search") return EXTENSION_SEARCH_PROVIDER_PRESETS;
    return aiPresets.length ? aiPresets : PRESETS;
  }

  function setStoredActiveId(kind: ActiveRadioFamilyKind, nextId: string): boolean {
    const key = activeSettingsKey(kind);
    const prevId = kind === "live" ? activeLiveId : activeAsrId;
    const switchedFromExisting = Boolean(prevId) && prevId !== nextId;
    if (kind === "live") {
      activeLiveId = nextId;
    } else {
      activeAsrId = nextId;
    }
    state.patchSettings(
      kind === "asr" && switchedFromExisting
        ? { [key]: nextId, asrSiliconFlowPaidConfirmed: false }
        : { [key]: nextId }
    );
    return switchedFromExisting;
  }

  function activeSettingsKey(kind: ActiveRadioFamilyKind): "activeLiveProviderId" | "activeAsrProviderId" {
    return kind === "live" ? "activeLiveProviderId" : "activeAsrProviderId";
  }

  function persistActiveRadioId(
    kind: ActiveRadioFamilyKind,
    nextId: string,
    fallbackError: string
  ): Promise<void> {
    const changed = setStoredActiveId(kind, nextId);
    const settingsPayload =
      kind === "asr" && changed
        ? { [activeSettingsKey(kind)]: nextId, asrSiliconFlowPaidConfirmed: false }
        : { [activeSettingsKey(kind)]: nextId };
    const task = sendRuntimeMessage({
      type: "save-settings",
      settings: settingsPayload
    })
      .then((response) => {
        if (!disposed && !response?.ok) {
          reportStatus(readResponseError(response, fallbackError), true);
        }
      })
      .catch((error) => {
        reportStatus(readErrorMessage(error, fallbackError), true);
      })
      .finally(() => {
        if (pendingActiveRadioPersist === task) {
          pendingActiveRadioPersist = null;
        }
      });
    pendingActiveRadioPersist = task;
    return task;
  }

  function credentialStatusOverridesForKind(
    kind: "live" | "asr" | "search"
  ): Partial<Record<AiCredentialLinkTarget, AiCredentialStatus>> {
    const overrides: Partial<Record<AiCredentialLinkTarget, AiCredentialStatus>> = {};
    for (const target of credentialTargetsForConsumerKind(kind)) {
      const status = credentialStates.get(target)?.status ?? null;
      if (status) {
        overrides[target] = status;
      }
    }
    return overrides;
  }

  function renderLiveProviders(): void {
    if (disposed || !liveNodes) return;
    const nextActiveId = resolveActiveLiveProviderId(liveProviders, activeLiveId);
    const active = liveProviders.find((provider) => String(provider.id || "") === nextActiveId);
    const geminiActive = isGeminiLivePreset(active);
    familyRows.live.render(
      liveNodes.listNode,
      liveNodes.emptyNode,
      annotateAiCredentialRows("live", liveProviders, aiProviders, PRESETS, credentialStatusOverridesForKind("live")),
      { presets: LIVE_PROVIDER_PRESETS, activeId: nextActiveId }
    );
    options.onGeminiCredentialStatus?.(
      geminiActive ? (credentialStates.get("gemini-live")?.status ?? null) : null
    );
    if (nextActiveId !== activeLiveId) {
      void persistActiveRadioId("live", nextActiveId, "激活平台保存失败");
    }
    emitSummarySnapshot();
  }

  function syncAsrBillingNotice(settings?: Partial<Settings>): void {
    if (settings && typeof settings.asrSiliconFlowPreBillingDismissed === "boolean") {
      asrPreBillingDismissed = settings.asrSiliconFlowPreBillingDismissed;
    }
    if (disposed || !asrBillingWarningBanner) return;
    const activeProvider =
      asrProviders.find((provider) => String(provider?.id || "").trim() === activeAsrId) ?? null;
    const visible = shouldShowSiliconFlowPreBillingNotice(
      activeProvider,
      { asrSiliconFlowPreBillingDismissed: asrPreBillingDismissed },
      now()
    );
    if (asrBillingWarningText && visible) {
      asrBillingWarningText.textContent = SILICONFLOW_PRE_BILLING_NOTICE_TEXT;
    }
    asrBillingWarningBanner.hidden = !visible;
  }

  function isCloudLiveCaptionProvider(provider: ProviderRowItem | null | undefined): boolean {
    return provider?.type === "tencent-asr" || provider?.type === "dashscope-paraformer";
  }

  function liveCaptionHintText(providerId: string): string {
    if (providerId === "local-sensevoice") {
      return "本机离线识别，不上传音频；首次需下载模型。";
    }
    const provider = asrProviders.find((item) => String(item.id || "").trim() === providerId) ?? null;
    if (!provider || !canUseProviderForLiveStreaming(provider)) {
      return "原选平台不存在或不支持流式识别，请重新选择。";
    }
    if (provider.type === "tencent-asr") {
      return "音频将上传至腾讯云实时识别；每月 5h 免费，超出按量计费。";
    }
    if (provider.type === "dashscope-paraformer") {
      return "音频将上传至百炼实时识别；每月 10h 免费，超出按量计费。";
    }
    return "音频将上传至该自定义流式端点，费用由端点决定。";
  }

  function syncLiveCaptionPlatformSelector(): void {
    if (disposed || !liveCaptionPlatformSelect) return;
    const options: Array<{ value: string; label: string }> = [
      { value: "local-sensevoice", label: "本地 SenseVoice（本机离线）" }
    ];
    for (const provider of asrProviders) {
      const id = String(provider.id || "").trim();
      if (!id || !canUseProviderForLiveStreaming(provider)) continue;
      const name = String(provider.name || provider.presetId || id);
      const suffix = provider.type === "custom-streaming" ? "（自定义流式）" : "（云端流式）";
      options.push({ value: id, label: `${name}${suffix}` });
    }
    const current = liveCaptionPlatformId || "local-sensevoice";
    if (!options.some((option) => option.value === current)) {
      options.push({ value: current, label: "原选平台（当前不可用）" });
    }
    const doc = resolveCreationDocument(liveCaptionPlatformSelect);
    liveCaptionPlatformSelect.innerHTML = "";
    for (const option of options) {
      const node = doc.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      liveCaptionPlatformSelect.append(node);
    }
    rebuildCustomSelectOptions(liveCaptionPlatformSelect);
    setCustomSelectValue(liveCaptionPlatformSelect, current);
    if (liveCaptionPlatformHint) {
      liveCaptionPlatformHint.textContent = liveCaptionHintText(current);
    }
  }

  async function handleLiveCaptionPlatformChange(): Promise<void> {
    if (disposed || !liveCaptionPlatformSelect) return;
    const select = liveCaptionPlatformSelect;
    const nextId = normalizeLiveCaptionPlatformId(select.value);
    const prevId = liveCaptionPlatformId;
    const prevConfirmed = liveCaptionCloudConfirmedProviderId;
    if (nextId === prevId) {
      setCustomSelectValue(select, prevId);
      return;
    }
    const provider = asrProviders.find((item) => String(item.id || "").trim() === nextId) ?? null;
    let nextConfirmed = prevConfirmed;
    if (isCloudLiveCaptionProvider(provider) && prevConfirmed !== nextId) {
      const name = String(provider?.name || provider?.presetId || nextId);
      const confirmed = await confirmDialog({
        title: "确认使用云端直播字幕",
        message: `${liveCaptionHintText(nextId)} 确定将直播字幕识别切换为「${name}」吗？`,
        confirmText: "确认使用"
      });
      if (disposed) return;
      if (!confirmed) {
        setCustomSelectValue(select, prevId);
        return;
      }
      nextConfirmed = nextId;
    }
    if (provider) {
      const origins = resolveProviderPermissionOrigins("asr", {
        baseUrl: String(provider.baseUrl || ""),
        ...(provider.streamingUrl ? { streamingUrl: provider.streamingUrl } : {}),
        ...(provider.presetId ? { presetId: provider.presetId } : {}),
        ...(provider.type ? { type: provider.type } : {}),
        ...(provider.type === "tencent-asr"
          ? { includeTencentFlash: Boolean(provider.tencentAppId) }
          : {})
      });
      if (origins.length > 0) {
        const permission = await requestProviderOriginsViaBackground(origins);
        if (disposed) return;
        if (!permission.ok) {
          setCustomSelectValue(select, prevId);
          reportStatus(permission.error || "未获得流式识别服务访问权限", true);
          return;
        }
      }
    }
    liveCaptionPlatformId = nextId;
    liveCaptionCloudConfirmedProviderId = nextConfirmed;
    const payload: Partial<Settings> = {
      liveCaptionPlatformId: nextId,
      ...(nextConfirmed !== prevConfirmed
        ? { liveCaptionCloudConfirmedProviderId: nextConfirmed }
        : {})
    };
    state.patchSettings(payload);
    syncLiveCaptionPlatformSelector();
    try {
      const response = await sendRuntimeMessage({ type: "save-settings", settings: payload });
      if (disposed) return;
      if (!response?.ok) {
        throw new Error(readResponseError(response, "保存直播字幕平台失败"));
      }
    } catch (error) {
      if (disposed) return;
      liveCaptionPlatformId = prevId;
      liveCaptionCloudConfirmedProviderId = prevConfirmed;
      state.patchSettings({
        liveCaptionPlatformId: prevId,
        liveCaptionCloudConfirmedProviderId: prevConfirmed
      });
      syncLiveCaptionPlatformSelector();
      reportStatus(readErrorMessage(error, "保存直播字幕平台失败"), true);
    }
  }

  function syncLiveCaptionPlatform(settings?: Partial<Settings>): void {
    if (disposed) return;
    if (settings && settings.liveCaptionPlatformId !== undefined) {
      liveCaptionPlatformId = normalizeLiveCaptionPlatformId(settings.liveCaptionPlatformId);
    }
    if (settings && settings.liveCaptionCloudConfirmedProviderId !== undefined) {
      liveCaptionCloudConfirmedProviderId = String(settings.liveCaptionCloudConfirmedProviderId || "").trim();
    }
    syncLiveCaptionPlatformSelector();
  }

  function renderAsrProviders(providers: ProviderRowItem[], rawActiveId?: string): void {
    if (disposed || !asrNodes) return;
    asrProviders = providers;
    const prevActiveId =
      rawActiveId !== undefined
        ? String(rawActiveId || "").trim()
        : familyRows.asr.getActiveId?.(asrNodes.listNode) || activeAsrId;
    const nextActiveId = resolveActiveAsrProviderId(providers, prevActiveId);
    familyRows.asr.render(
      asrNodes.listNode,
      asrNodes.emptyNode,
      annotateAiCredentialRows("asr", providers, aiProviders, PRESETS, credentialStatusOverridesForKind("asr")),
      {
        presets: asrPresets,
        activeId: nextActiveId
      }
    );
    if (nextActiveId !== prevActiveId) {
      void persistActiveRadioId("asr", nextActiveId, "保存默认平台失败");
    } else {
      activeAsrId = nextActiveId;
    }
    syncAsrBillingNotice();
    syncLiveCaptionPlatformSelector();
    emitSummarySnapshot();
  }

  function consumerProvidersForKind(kind: "live" | "asr" | "search"): ProviderRowItem[] {
    if (kind === "live") return liveProviders;
    if (kind === "asr") return asrProviders;
    return searchProviders;
  }

  function hasConsumerNodes(kind: "live" | "asr" | "search"): boolean {
    if (kind === "live") return Boolean(liveNodes);
    if (kind === "asr") return Boolean(asrNodes);
    return Boolean(searchNodes);
  }

  function renderConsumerKind(kind: "live" | "asr" | "search"): void {
    if (kind === "live") {
      renderLiveProviders();
    } else if (kind === "asr") {
      renderAsrProviders(asrProviders);
    } else {
      renderSearchProvidersSync(searchProviders, aiProviders);
    }
  }

  async function refreshLinkedCredentialStatus(target: AiCredentialLinkTarget): Promise<void> {
    const kind = AI_CREDENTIAL_REFERENCE_SPECS[target].consumerKind;
    if (disposed || !hasConsumerNodes(kind)) return;
    const entry = credentialStates.get(target);
    if (!entry) return;
    const sessionGeneration = generation;
    const hasTargetProvider = consumerProvidersForKind(kind).some((provider) =>
      matchesAiCredentialTarget(target, provider)
    );
    if (!hasTargetProvider) {
      entry.seq += 1;
      entry.status = null;
      renderConsumerKind(kind);
      return;
    }
    const request = ++entry.seq;
    const sendCredentialMessage: AiCredentialMessageSender = (message) =>
      message.type === "ai-providers-list"
        ? sendRuntimeMessage(message)
        : sendRuntimeMessage(message);
    const { status } = await queryAiCredentialKey(target, sendCredentialMessage);
    if (disposed || sessionGeneration !== generation || request !== entry.seq) return;
    entry.status = status;
    renderConsumerKind(kind);
  }

  async function refreshConsumerCredentialForKind(kind: ProviderEditorKind): Promise<void> {
    for (const target of credentialTargetsForConsumerKind(kind)) {
      if (disposed) return;
      await refreshLinkedCredentialStatus(target);
    }
  }

  async function loadSearchProviderOrder(providers: ProviderRowItem[]): Promise<string[]> {
    try {
      const stored = await chrome.storage.sync.get([SEARCH_PROVIDER_ORDER_STORAGE]);
      return normalizeSearchProviderOrder(
        stored?.[SEARCH_PROVIDER_ORDER_STORAGE],
        providers.map((provider) => String(provider?.id || ""))
      );
    } catch {
      return [];
    }
  }

  function sortSearchProviders(providers: ProviderRowItem[]): ProviderRowItem[] {
    return providers
      .map((provider) => ({
        provider,
        rank: providerOrderRank(
          String(provider?.id || ""),
          String(provider?.presetId || ""),
          searchProviderOrder
        )
      }))
      .sort((left, right) =>
        left.rank[0] !== right.rank[0] ? left.rank[0] - right.rank[0] : left.rank[1] - right.rank[1]
      )
      .map((entry) => entry.provider);
  }

  function syncResetSearchOrderButton(): void {
    if (searchExtra?.resetOrderBtn) {
      searchExtra.resetOrderBtn.disabled = searchProviderOrder.length === 0;
    }
  }

  function restoreSearchRowDomOrder(order: string[]): void {
    const listNode = searchNodes?.listNode;
    if (!listNode) return;
    const smartRow = listNode.querySelector<HTMLElement>('.search-provider-row[data-provider-id="__smart__"]');
    const recordRows = Array.from(listNode.querySelectorAll<HTMLElement>(".search-provider-row")).filter(
      (row) => !smartRow || row !== smartRow
    );
    recordRows.sort((left, right) => {
      const rankA = providerOrderRank(
        left.dataset.providerId || "",
        left.dataset.currentPresetId || "",
        order
      );
      const rankB = providerOrderRank(
        right.dataset.providerId || "",
        right.dataset.currentPresetId || "",
        order
      );
      return rankA[0] !== rankB[0] ? rankA[0] - rankB[0] : rankA[1] - rankB[1];
    });
    animateFlip(
      recordRows,
      () => {
        for (const row of recordRows) {
          listNode.appendChild(row);
        }
      },
      { spring: "crisp", axis: "y" }
    );
  }

  function resolveSelectedSearchRow(): HTMLElement | null {
    const checked = searchNodes?.listNode.querySelector<HTMLInputElement>(
      ".search-provider-active-radio:checked"
    );
    const row = checked?.closest<HTMLElement>(".search-provider-row") ?? null;
    if (!row || isSmartSearchActive(row.dataset.providerId || "")) return null;
    return row;
  }

  function syncSearchModeControls(): void {
    const single = resolveSelectedSearchRow() !== null;
    const note = searchExtra?.modeNote;
    if (note) {
      note.hidden = !single;
      note.textContent = single ? SINGLE_MODE_NOTE : "";
    }
    if (searchExtra?.footerBar) {
      searchExtra.footerBar.hidden = single;
    }
    const paidRow = searchExtra?.allowPaidToggle?.closest<HTMLElement>(".biliscript-toggle-row");
    if (paidRow) paidRow.hidden = single;
    searchNodes?.listNode.classList.toggle("search-chain-single-mode", single);
    if (!searchNodes || !searchCooldowns) return;
    const keys = new Map<HTMLElement, string>();
    if (!single) {
      for (const row of searchNodes.listNode.querySelectorAll<HTMLElement>(".search-provider-row")) {
        const preset = EXTENSION_SEARCH_PROVIDER_PRESETS.find(item => item.id === row.dataset.currentPresetId);
        const id = row.dataset.providerId;
        if (id && preset) keys.set(row, searchHealthKey({ id, presetId: preset.id, type: preset.type }));
      }
    }
    searchCooldowns.render(keys);
  }

  function syncSearchDanglingHint(activeIdValue: string, providers: ProviderRowItem[]): void {
    const hint = searchExtra?.danglingHint;
    if (!hint) return;
    const activeIdTrimmed = activeIdValue.trim();
    hint.hidden =
      !activeIdTrimmed ||
      isSmartSearchActive(activeIdTrimmed) ||
      providers.some((provider) => String(provider?.id || "") === activeIdTrimmed);
  }

  function renderSearchProvidersSync(providers: ProviderRowItem[], knownAiProviders: readonly ProviderRowItem[]): void {
    if (disposed || !searchNodes) return;
    searchProviders = providers;
    familyRows.search.render(
      searchNodes.listNode,
      searchNodes.emptyNode,
      annotateAiCredentialRows("search", sortSearchProviders(providers), knownAiProviders),
      { presets: EXTENSION_SEARCH_PROVIDER_PRESETS, activeId: activeSearchProviderId }
    );
    syncResetSearchOrderButton();
    syncSearchDanglingHint(activeSearchProviderId, providers);
    syncSearchModeControls();
    emitSummarySnapshot();
  }

  function rerenderSearchProviders(providers: ProviderRowItem[], knownAiProviders?: readonly ProviderRowItem[]): void {
    searchProviders = providers;
    if (knownAiProviders) {
      renderSearchProvidersSync(providers, knownAiProviders);
      return;
    }
    const sessionGeneration = generation;
    void loadRows("ai").then((latestAi) => {
      if (disposed || sessionGeneration !== generation) return;
      aiProviders = latestAi;
      aiProvidersLoaded = true;
      renderSearchProvidersSync(providers, latestAi);
    });
  }

  async function clearDeletedActiveSearchProvider(): Promise<void> {
    activeSearchProviderId = "";
    state.patchSettings({ activeSearchProviderId: "" });
    syncSearchDanglingHint("", searchProviders);
    syncSearchModeControls();
    emitSummarySnapshot();
    try {
      const resp = await sendRuntimeMessage({
        type: "save-settings",
        settings: { activeSearchProviderId: "" }
      });
      if (!resp?.ok) {
        throw new Error(readResponseError(resp, "清除默认搜索平台失败"));
      }
    } catch (error) {
      reportStatus(readErrorMessage(error, "清除默认搜索平台失败"), true);
    }
  }

  function renderAiProviders(providers: ProviderRowItem[]): void {
    if (disposed || !aiNodes) return;
    fallbackSettings?.render(providers);
    aiProviders = providers;
    aiProvidersLoaded = true;
    familyRows.ai.render(aiNodes.listNode, aiNodes.emptyNode, providers, {
      presets: presetsForKind("ai")
    });
    emitSummarySnapshot();
  }

  async function syncConsumerFamiliesAfterAiChange(
    aiSnapshot: readonly ProviderRowItem[],
    optionsArg: { refreshSettingsForAi?: boolean } = {}
  ): Promise<void> {
    const sessionGeneration = generation;
    const [nextLive, nextAsr, nextSearch, settings] = await Promise.all([
      hasFamily("live") ? loadRows("live") : Promise.resolve<ProviderRowItem[] | null>(null),
      hasFamily("asr") ? loadRows("asr") : Promise.resolve<ProviderRowItem[] | null>(null),
      hasFamily("search") ? loadRows("search") : Promise.resolve<ProviderRowItem[] | null>(null),
      optionsArg.refreshSettingsForAi && hasFamily("ai") ? getSettings() : Promise.resolve<Partial<Settings> | null>(null)
    ]);
    if (disposed || sessionGeneration !== generation) return;
    if (settings && aiNodes) {
      options.onAiChanged?.(aiProviders, { settings });
    }
    if (nextLive !== null) {
      liveProviders = nextLive;
      await refreshConsumerCredentialForKind("live");
    }
    if (nextAsr !== null && !disposed && sessionGeneration === generation) {
      asrProviders = nextAsr;
      await refreshConsumerCredentialForKind("asr");
    }
    if (nextSearch !== null && !disposed && sessionGeneration === generation) {
      renderSearchProvidersSync(nextSearch, aiSnapshot);
    }
  }

  const transactions = createProviderTransactions({
    families,
    requestOrigins: requestProviderOriginsViaBackground,
    rerender: (kind, providers) => {
      if (disposed) return;
      if (kind === "ai") {
        renderAiProviders(providers);
        options.onAiChanged?.(providers, {});
        pendingAiConsumerSync = syncConsumerFamiliesAfterAiChange(providers, {
          refreshSettingsForAi: hasFamily("ai")
        }).finally(() => {
          pendingAiConsumerSync = null;
        });
        return;
      }
      if (kind === "live") {
        liveProviders = providers;
        renderLiveProviders();
        return;
      }
      if (kind === "asr") {
        renderAsrProviders(providers);
        return;
      }
      if (kind === "search") {
        rerenderSearchProviders(providers);
      }
    },
    reportOriginRevokeFailure: (message) => {
      reportStatus(message, true);
    }
  });

  async function upsertProvider(kind: ProviderEditorKind, upsert: ProviderRowItem): Promise<MutationResult> {
    const linkedTarget = kind === "asr" ? resolveAsrCredentialTarget(upsert) : null;
    const effectiveUpsert = linkedTarget
      ? {
          ...upsert,
          baseUrl: resolveLinkedAsrCredential(linkedTarget, aiProviders, {}).baseUrl
        }
      : upsert;
    const result = await transactions.upsertProvider(kind, effectiveUpsert);
    if (!disposed && result.ok) {
      if (pendingAiConsumerSync) {
        await pendingAiConsumerSync;
      } else {
        await refreshConsumerCredentialForKind(kind);
      }
      if (pendingActiveRadioPersist) {
        await pendingActiveRadioPersist;
      }
      if (!disposed) {
        options.onMutated?.({ kind, action: "save", providerId: String(upsert.id || "") });
      }
    }
    return result;
  }

  async function deleteProvider(
    kind: ProviderEditorKind,
    target: { id: string; baseUrl: string }
  ): Promise<Awaited<ReturnType<typeof transactions.deleteProvider>>> {
    statusErrorMarked = false;
    const result = await transactions.deleteProvider(kind, target);
    if (!disposed && result.ok) {
      if (!result.rerendered) {
        if (kind === "ai") {
          const latestAi = await loadRows("ai");
          if (disposed) return result;
          renderAiProviders(latestAi);
          options.onAiChanged?.(latestAi, {});
          await syncConsumerFamiliesAfterAiChange(latestAi, {
            refreshSettingsForAi: hasFamily("ai")
          });
        } else if (kind === "live") {
          liveProviders = liveProviders.filter((provider) => provider.id !== target.id);
          renderLiveProviders();
          await refreshConsumerCredentialForKind("live");
        } else if (kind === "asr") {
          renderAsrProviders(asrProviders.filter((provider) => provider.id !== target.id));
          await refreshConsumerCredentialForKind("asr");
        } else if (kind === "search") {
          searchProviders = searchProviders.filter((item) => String(item?.id || "") !== target.id);
          rerenderSearchProviders(searchProviders, aiProvidersLoaded ? aiProviders : undefined);
        }
      } else if (pendingAiConsumerSync) {
        await pendingAiConsumerSync;
      } else {
        await refreshConsumerCredentialForKind(kind);
      }
      if (pendingActiveRadioPersist) {
        await pendingActiveRadioPersist;
      }
      if (!disposed && kind === "search" && target.id && target.id === activeSearchProviderId) {
        await clearDeletedActiveSearchProvider();
      }
      if (!disposed) {
        options.onMutated?.({ kind, action: "delete", providerId: target.id });
      }
    }
    return result;
  }

  const modalOnSave: ProviderEditorSave = async (saveKind, upsert) => {
    const result = await upsertProvider(saveKind, upsert);
    if (!disposed && result.ok) {
      reportMutationText("平台已保存");
    }
    return result;
  };

  const deleteProviderWithStatus: ProviderEditorDelete = async (deleteKind, target) => {
    const result = await deleteProvider(deleteKind, target);
    if (!disposed && result.ok && !result.originRevokeFailed && !statusErrorMarked) {
      reportMutationText("平台已删除");
    }
    return result;
  };

  const modalOnDelete: ProviderEditorDelete = deleteProviderWithStatus;

  async function openEditor(request: OpenProviderEditorRequest): Promise<void> {
    if (disposed) return;
    const sessionGeneration = generation;
    await ensurePresetsLoaded();
    if (disposed || sessionGeneration !== generation) return;
    const providers = await loadRows(request.kind);
    if (disposed || sessionGeneration !== generation) return;
    const item = request.providerId
      ? providers.find((provider) => String(provider?.id || "") === request.providerId) || null
      : null;
    if (request.providerId && !item) {
      request.setupSession?.onSessionEnd?.();
      reportStatus("未找到要编辑的平台记录，可能已被删除", true);
      return;
    }
    if ((request.kind === "live" || request.kind === "search" || request.kind === "asr") && !aiProvidersLoaded) {
      aiProviders = await loadRows("ai");
      aiProvidersLoaded = true;
      if (disposed || sessionGeneration !== generation) return;
    }
    const linkedKind =
      request.kind === "live" || request.kind === "search" || request.kind === "asr" ? request.kind : null;
    const resolveLinkedCredential = linkedKind
      ? (draft: EditorDraftView) => {
          const target = linkedCredentialTargetForDraft(linkedKind, draft);
          if (!target) return null;
          return linkedCredentialFor(target, resolveAiCredentialPlan(target, aiProviders), (ctx) =>
            enterLinkedCredentialEditor(target, ctx)
          );
        }
        : request.kind === "ai"
          ? (draft: EditorDraftView) => {
              if (!isOfficialDeepSeekAiDraft(draft, presetsForKind("ai"))) return null;
              if (isDeepSeekAsrActive(asrProviders, activeAsrId)) {
                return { statusText: DEEPSEEK_ASR_ACTIVE_TEXT };
              }
              const existing = findDeepSeekAsrProvider(asrProviders);
              return {
                statusText: DEEPSEEK_ASR_PAID_HINT,
                actionLabel: existing ? "选用 DeepSeek 语音转写" : "一键配置并选用 DeepSeek 语音转写",
                onAction: (ctx: LinkedCredentialActionContext) => quickConfigureDeepSeekAsr(ctx)
              };
            }
          : null;
    const mountHost = options.getEditorMountHost?.() ?? undefined;
    try {
      const editor = editorModule || (await import("./provider-editor.js"));
      if (disposed || sessionGeneration !== generation) return;
      editorModule = editor;
      editor.openProviderEditor({
        kind: request.kind,
        item,
        ...(request.presetId !== undefined ? { presetId: request.presetId } : {}),
        presets: presetsForKind(request.kind),
        ...(mountHost ? { mountHost } : {}),
        onSave: modalOnSave,
        onDelete: modalOnDelete,
        ...(request.setupSession
          ? {
              submitLabel: request.submitLabel ?? "保存并继续",
              firstSetup: request.firstSetup ?? true,
              onAfterSave: request.setupSession.onAfterSave,
              onSessionEnd: request.setupSession.onSessionEnd
            }
          : {}),
        ...(resolveLinkedCredential ? { resolveLinkedCredential } : {}),
        ...(request.setupContextBanner ? { setupContextBanner: request.setupContextBanner } : {}),
        ...(request.initialStatus ? { initialStatus: request.initialStatus } : {}),
        ...(request.initialFocusField ? { initialFocusField: request.initialFocusField } : {}),
        ...(request.restore
          ? {
              initialDraft: request.restore.initialDraft,
              baselineDraft: request.restore.baselineDraft
            }
          : {})
      });
    } catch (error) {
      request.setupSession?.onSessionEnd?.();
      reportStatus(readErrorMessage(error, "编辑器加载失败"), true);
    }
  }

  async function quickConfigureDeepSeekAsr(ctx: LinkedCredentialActionContext): Promise<void> {
    if (disposed) return;
    const permissionPromise = requestProviderOriginsViaBackground([DEEPSEEK_ASR_BASE_URL]);
    try {
      const permission = await permissionPromise;
      if (disposed) return;
      if (!permission.ok) {
        ctx.refreshLinkedCredential({
          message: `未配置：${permission.error || "未取得 api.deepseek.com 域名权限"}`,
          isError: true
        });
        return;
      }
      const latestAsr = await loadRows("asr");
      if (disposed) return;
      asrProviders = latestAsr;
      let deepSeekAsr = findDeepSeekAsrProvider(latestAsr);
      if (!deepSeekAsr) {
        const result = await upsertProvider("asr", buildDeepSeekAsrQuickUpsert(null));
        if (disposed) return;
        if (!result.ok) {
          ctx.refreshLinkedCredential({
            message: result.permissionDenied
              ? `未配置：${result.error || "未取得 api.deepseek.com 域名权限"}`
              : result.error || "配置 DeepSeek 语音转写失败",
            isError: true
          });
          return;
        }
        deepSeekAsr = findDeepSeekAsrProvider(asrProviders);
        if (!deepSeekAsr) {
          asrProviders = await loadRows("asr");
          if (disposed) return;
          deepSeekAsr = findDeepSeekAsrProvider(asrProviders);
        }
      }
      const targetId = String(deepSeekAsr?.id || "").trim();
      if (!targetId) {
        ctx.refreshLinkedCredential({
          message: "配置 DeepSeek 语音转写失败",
          isError: true
        });
        return;
      }
      await persistActiveRadioId("asr", targetId, "保存默认平台失败");
      if (disposed) return;
      if (asrNodes) {
        renderAsrProviders(asrProviders, targetId);
        await refreshLinkedCredentialStatus("deepseek-asr");
        if (disposed) return;
      }
      const hasSavedAiKey = resolveAiCredentialReference("deepseek-asr", aiProviders).status === "ok";
      ctx.refreshLinkedCredential(
        hasSavedAiKey
          ? undefined
          : {
              message: "请点击「保存」使 DeepSeek API Key 生效",
              isError: false
            }
      );
    } catch (error) {
      if (!disposed) {
        ctx.refreshLinkedCredential({
          message: readErrorMessage(error, "配置 DeepSeek 语音转写失败"),
          isError: true
        });
      }
    }
  }

  async function enterLinkedCredentialEditor(
    target: AiCredentialLinkTarget,
    ctx: LinkedCredentialActionContext
  ): Promise<void> {
    if (disposed) return;
    const kind = AI_CREDENTIAL_REFERENCE_SPECS[target].consumerKind;
    const stash = ctx.stashDraft();
    if (!stash) return;
    const mountHost = options.getEditorMountHost?.() ?? null;
    await ensurePresetsLoaded();
    const latestAiProviders = await loadRows("ai");
    if (disposed) return;
    aiProviders = latestAiProviders;
    aiProvidersLoaded = true;
    editorModule = await enterAiCredentialEditor({
      target,
      plan: resolveAiCredentialPlan(target, latestAiProviders),
      mountHost,
      aiPresets: presetsForKind("ai"),
      onSave: modalOnSave,
      onDelete: modalOnDelete,
      stash,
      reopenConsumerEditor: (stashed, hint) => {
        void restoreConsumerEditor(kind, stashed, hint);
      }
    });
  }

  async function restoreConsumerEditor(
    kind: "live" | "search" | "asr",
    stash: ProviderEditorDraftStash,
    hint: string | null
  ): Promise<void> {
    if (disposed) return;
    const defaultCanRestore = Boolean((options.getEditorMountHost?.() ?? options.host)?.isConnected);
    const canRestore = options.canRestoreConsumerEditor ? options.canRestoreConsumerEditor() : defaultCanRestore;
    if (!canRestore) return;
    const sessionGeneration = generation;
    const [consumerProviders, latestAiProviders] = await Promise.all([loadRows(kind), loadRows("ai")]);
    if (disposed || sessionGeneration !== generation) return;
    aiProviders = latestAiProviders;
    aiProvidersLoaded = true;
    if (kind === "live") {
      liveProviders = consumerProviders;
    } else if (kind === "asr") {
      asrProviders = consumerProviders;
    } else {
      renderSearchProvidersSync(consumerProviders, latestAiProviders);
    }
    await refreshConsumerCredentialForKind(kind);
    if (disposed || sessionGeneration !== generation) return;
    await openEditor({
      kind,
      providerId: stash.editingId,
      restore: {
        initialDraft: stash.draft,
        baselineDraft: stash.baseline
      },
      ...(hint ? { initialStatus: { message: hint, isError: false } } : {})
    });
  }

  async function openLinkedCredentialEditor(target: AiCredentialLinkTarget): Promise<void> {
    if (disposed) return;
    await ensurePresetsLoaded();
    const providers = aiProvidersLoaded ? aiProviders : await loadRows("ai");
    if (disposed) return;
    aiProviders = providers;
    aiProvidersLoaded = true;
    editorModule = await enterAiCredentialEditor({
      target,
      plan: resolveAiCredentialPlan(target, providers),
      mountHost: options.getEditorMountHost?.() ?? null,
      aiPresets: presetsForKind("ai"),
      onSave: modalOnSave,
      onDelete: modalOnDelete
    });
  }

  async function openLiveTarget(target: LiveSettingsTarget): Promise<void> {
    if (target === "live") {
      options.host
        .querySelector<HTMLElement>(`#${ids.liveSettingsHeader}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    await openLinkedCredentialEditor("gemini-live");
  }

  function bindActiveRadioFamily(kind: ActiveRadioFamilyKind, nodes: FamilyDomNodes): void {
    familyRows[kind].controller.setErrorHandler((msg) => reportStatus(msg, true));
    familyRows[kind].setActiveChangeHandler?.((nextId, meta) => {
      if (disposed) return;
      setStoredActiveId(kind, nextId);
      if (kind === "live" && (!meta.pending || meta.rolledBack)) {
        void refreshConsumerCredentialForKind("live");
      }
      if (kind === "asr") {
        syncAsrBillingNotice();
      }
      emitSummarySnapshot();
    });
    nodes.addButton.addEventListener("click", () => void openEditor({ kind, providerId: "" }));
  }

  if (liveNodes) {
    bindActiveRadioFamily("live", liveNodes);
  }
  if (asrNodes) {
    bindActiveRadioFamily("asr", asrNodes);
    if (liveCaptionPlatformSelect) {
      initCustomSelect(liveCaptionPlatformSelect, "custom-select-wrapper");
      liveCaptionPlatformSelect.addEventListener("change", () => {
        void handleLiveCaptionPlatformChange();
      });
    }
    asrBillingWarningSwitchBtn?.addEventListener("click", () => {
      void openEditor({ kind: "asr", providerId: "", presetId: BAILIAN_ASR_PRESET_ID });
    });
    asrBillingWarningDismissBtn?.addEventListener("click", () => {
      asrPreBillingDismissed = true;
      syncAsrBillingNotice();
      void persistSiliconFlowPreBillingDismissed().catch((error) => {
        reportStatus(readErrorMessage(error, "保存提醒关闭状态失败"), true);
      });
    });
  }
  if (aiNodes) {
    familyRows.ai.controller.setErrorHandler((msg) => reportStatus(msg, true));
    aiNodes.addButton.addEventListener("click", () => void openEditor({ kind: "ai", providerId: "" }));
  }
  let releaseSearchDrag: (() => void) | undefined;
  if (searchNodes) {
    familyRows.search.controller.setErrorHandler((msg) => reportStatus(msg, true));
    familyRows.search.setActiveChangeHandler?.((providerId) => {
      if (disposed) return;
      activeSearchProviderId = providerId;
      state.patchSettings({ activeSearchProviderId: providerId });
      if (providerId && searchExtra?.danglingHint) {
        searchExtra.danglingHint.hidden = true;
      } else {
        syncSearchDanglingHint("", searchProviders);
      }
      syncSearchModeControls();
      emitSummarySnapshot();
    });
    releaseSearchDrag = wireProviderRowDrag(searchNodes.listNode, {
      onCommit: async (orderedIds) => {
        const prevOrder = [...searchProviderOrder];
        searchProviderOrder = orderedIds;
        syncResetSearchOrderButton();
        try {
          await chrome.storage.sync.set({ [SEARCH_PROVIDER_ORDER_STORAGE]: orderedIds });
        } catch (error) {
          searchProviderOrder = prevOrder;
          syncResetSearchOrderButton();
          restoreSearchRowDomOrder(prevOrder);
          reportStatus(readErrorMessage(error, "保存搜索顺序失败"), true);
        }
      }
    });
    searchExtra?.resetOrderBtn?.addEventListener("click", async () => {
      try {
        await chrome.storage.sync.remove(SEARCH_PROVIDER_ORDER_STORAGE);
        searchProviderOrder = [];
        rerenderSearchProviders(await loadRows("search"));
        reportStatus("已恢复默认搜索顺序");
      } catch (error) {
        reportStatus(readErrorMessage(error, "恢复默认搜索顺序失败"), true);
      }
    });
    searchNodes.addButton.addEventListener("click", () => void openEditor({ kind: "search", providerId: "" }));
  }

  async function load(knownSettings?: Partial<Settings>): Promise<void> {
    const sessionGeneration = generation;
    const onlyLive =
      hasFamily("live") && !hasFamily("ai") && !hasFamily("asr") && !hasFamily("search");
    try {
      const settingsPromise: Promise<Partial<Settings>> = knownSettings
        ? Promise.resolve(knownSettings)
        : onlyLive
          ? chrome.storage.sync.get(["activeLiveProviderId"]).then(parseActiveLiveProviderSetting)
          : getSettings();
      const [settings, nextAi, nextLive, nextAsr, nextSearch] = await Promise.all([
        settingsPromise,
        hasFamily("ai") || hasFamily("live") || hasFamily("asr") || hasFamily("search") ? loadRows("ai") : Promise.resolve<ProviderRowItem[]>([]),
        hasFamily("live") ? loadRows("live") : Promise.resolve<ProviderRowItem[]>([]),
        hasFamily("asr") ? loadRows("asr") : Promise.resolve<ProviderRowItem[]>([]),
        hasFamily("search") ? loadRows("search") : Promise.resolve<ProviderRowItem[]>([]),
        ensurePresetsLoaded()
      ]);
      if (disposed || sessionGeneration !== generation) return;

      if (hasFamily("ai") || hasFamily("live") || hasFamily("asr") || hasFamily("search")) {
        aiProviders = nextAi;
        aiProvidersLoaded = true;
      }
      if (hasFamily("ai")) {
        renderAiProviders(nextAi);
        options.onAiChanged?.(nextAi, { settings });
      }
      if (hasFamily("live")) {
        liveProviders = nextLive;
        activeLiveId = typeof settings.activeLiveProviderId === "string" ? settings.activeLiveProviderId.trim() : "";
        await refreshConsumerCredentialForKind("live");
        if (disposed || sessionGeneration !== generation) return;
      }
      if (hasFamily("asr")) {
        asrPreBillingDismissed = settings.asrSiliconFlowPreBillingDismissed === true;
        activeAsrId = typeof settings.activeAsrProviderId === "string" ? settings.activeAsrProviderId.trim() : "";
        liveCaptionPlatformId = normalizeLiveCaptionPlatformId(settings.liveCaptionPlatformId);
        liveCaptionCloudConfirmedProviderId =
          typeof settings.liveCaptionCloudConfirmedProviderId === "string"
            ? settings.liveCaptionCloudConfirmedProviderId.trim()
            : "";
        renderAsrProviders(nextAsr, activeAsrId);
        await refreshConsumerCredentialForKind("asr");
        if (disposed || sessionGeneration !== generation) return;
      }
      if (hasFamily("search")) {
        activeSearchProviderId =
          typeof settings.activeSearchProviderId === "string" ? settings.activeSearchProviderId.trim() : "";
        searchProviders = nextSearch;
        searchProviderOrder = await loadSearchProviderOrder(nextSearch);
        if (disposed || sessionGeneration !== generation) return;
        renderSearchProvidersSync(nextSearch, nextAi);
      }
      emitSummarySnapshot();
    } catch (error) {
      if (!disposed) {
        reportStatus(
          readErrorMessage(error, onlyLive ? "伴看平台加载失败" : "平台加载失败"),
          true
        );
      }
    }
  }

  function dispose(): void {
    if (disposed) return;
    fallbackSettings?.dispose();
    releaseSearchDrag?.();
    searchCooldowns?.dispose();
    disposed = true;
    generation += 1;
    for (const entry of credentialStates.values()) {
      entry.seq += 1;
    }
    for (const nodes of [aiNodes, asrNodes, liveNodes, searchNodes]) {
      if (!nodes) continue;
      cancelFlipAnimations(nodes.listNode.children);
      cancelFlipExitGhosts(nodes.listNode);
    }
    closeConfirmDialog();
    editorModule?.closeProviderEditor(true);
    editorModule = null;
  }

  return {
    load,
    loadRows,
    ensurePresetsLoaded,
    getAiPresets: () => (aiPresets.length ? aiPresets : PRESETS),
    openEditor,
    openLinkedCredentialEditor,
    openLiveTarget,
    upsertProvider,
    deleteProvider,
    syncAsrBillingNotice,
    syncLiveCaptionPlatform,
    dispose
  };
}
