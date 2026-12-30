import { isHtmlElement } from "../shared/cross-doc.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { describeProviderFailure } from "./provider-feedback.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { validateStreamingUrl } from "@biliscript/core/asr/streaming";
import { normalizeAsrStreamingLanguage } from "@biliscript/core/settings/presets";
import { confirmDialog, dismissConfirmDialog, isConfirmDialogOpen } from "./confirm-dialog.js";
import type { PanelModalShell } from "./focus-scope.js";
import {
  cancelFormShake,
  shakeFormTarget,
  shakeFormTargets,
  upgradeFormErrorSlot,
  type FormErrorSlotController
} from "./form-error-feedback.js";
import { loadModelCatalog, loadedModelCatalog } from "./lazy-model-catalog.js";
import type { ModelPickerFetchResult } from "./model-picker.js";
import {
  applyModelRowTestErrorDom,
  applyModelRowTestLoadingDom,
  applyModelRowTestOkDom,
  isModelRowTestable,
  modelRowHtml,
  refreshModelCatalogMetaDom,
  resetAllModelRowResultDoms,
  resetModelRowResultDom,
  resolveRowModelId,
  syncModelRowTestButtonDom
} from "./provider-editor-model-rows.js";
import {
  KEY_RECONFIRM_MESSAGE,
  VALIDATION_FIELD_ORDER,
  applyFieldIssueDom,
  applyFieldProjection,
  focusEditorField,
  issueForEditorField,
  normalizeProtocolValue,
  presetBaseUrlForProtocol,
  presetProtocol,
  renderEditorFieldIssues,
  validateEditorFields,
  type EditorDraft,
  type EditorDraftView,
  type EditorFieldIssue,
  type EditorFieldKey,
  type LiveVoice,
  type ProjectionContext
} from "./provider-editor-projection.js";
import { PROVIDER_FAMILY_ROWS, type ProviderEditorKind } from "./provider-family.js";
import {
  packProviderCredentialDraft,
  type ProviderPermissionOriginTarget,
  resolveProviderPresetPolicy
} from "./provider-preset-policy.js";
import type { ProviderRowItem, ProviderRowPreset } from "./provider-row.js";

export type { EditorDraft, EditorDraftView, EditorFieldIssue, EditorFieldKey, ProviderEditorKind };

export type ProviderEditorSaveResult =
  | { ok: true }
  | { ok: false; error?: string; permissionDenied?: boolean };

export type ProviderEditorDeleteResult =
  | { ok: true }
  | { ok: false; error?: string };

export type ProviderEditorSave = (
  kind: ProviderEditorKind,
  upsert: ProviderRowItem
) => Promise<ProviderEditorSaveResult>;

export type ProviderEditorDelete = (
  kind: ProviderEditorKind,
  target: { id: string; baseUrl: string }
) => Promise<ProviderEditorDeleteResult>;

export interface LinkedCredentialActionContext {
  stashDraft(): ProviderEditorDraftStash | null;
  refreshLinkedCredential(status?: { message: string; isError?: boolean }): void;
}

export interface LinkedCredentialAction {
  statusText: string;
  actionLabel?: string;
  onAction?: (ctx: LinkedCredentialActionContext) => Promise<void> | void;
}

export interface ProviderEditorOpenOptions {
  services: ProviderEditorServices;
  kind: ProviderEditorKind;
  item?: ProviderRowItem | null;
  presetId?: string;
  presets: readonly ProviderRowPreset[];
  mountHost?: HTMLElement;
  onSave: ProviderEditorSave;
  onDelete?: ProviderEditorDelete;
  submitLabel?: string;
  firstSetup?: boolean;
  onAfterSave?: (() => void) | null;
  onSessionEnd?: (() => void) | null;
  cancelLabel?: string;
  initialDraft?: EditorDraft;
  baselineDraft?: EditorDraftView;
  linkedCredential?: LinkedCredentialAction | null;
  resolveLinkedCredential?: ((draft: EditorDraftView) => LinkedCredentialAction | null) | null;
  setupContextBanner?: string | null;
  initialStatus?: { message: string; isError?: boolean } | null;
  initialFocusField?: "apiKey" | "models";
}

export interface ProviderEditorDraftStash {
  editingId: string;
  draft: EditorDraft;
  baseline: EditorDraft;
}

export interface DraftChangeSyncOptions {
  project?: boolean;
  linkedCredential?: boolean;
  catalogMeta?: boolean;
  voices?: boolean;
  revalidate?: "all" | EditorFieldKey | null;
  clearStatusWhenIdle?: boolean;
  reconfirm?: boolean;
  resetModelTests?: boolean;
}

export interface KeyReconfirmState {
  changed: boolean;
  required: boolean;
  effectiveHasSavedKey: boolean;
  remoteProviderId: string;
}

type BusyActionKind = "save" | "delete" | "test";

export interface PlatformProbeIo {
  readonly fetchModels?: (params: {
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
    type?: string;
    presetId?: string;
  }) => Promise<ModelPickerFetchResult | null>;
  readonly probePlatform: (params: {
    mcpServerName?: string;
    mcpToolName?: string;
    id: string;
    presetId: string;
    name: string;
    type: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    requiresKey: boolean;
    streaming?: boolean;
    streamingUrl?: string;
    streamingModel?: string;
    streamingLanguage?: string;
    streamingProtocol?: string;
  }) => Promise<{ ok?: boolean; message?: string; error?: string }>;
  readonly formatFailure: (error?: string) => string;
}

interface EditorRequest {
  providerId: string;
  apiKey: string;
  baseUrl: string;
}

export interface ProviderEditorServices {
  listMcpSearchTools?: () => Promise<Array<{ serverName: string; toolName: string }>>;
  listMagpieMcpSources?: () => Promise<Array<{ name: string; baseUrl: string; hasKey: boolean }>>;
  readMagpieMcpKey?: (name: string, baseUrl: string) => Promise<string>;
  probes: Partial<Record<ProviderEditorKind, PlatformProbeIo>>;
  permissions?: {
    request: (urls: string[]) => Promise<{ ok: boolean; error?: string }>;
    resolve: (kind: ProviderEditorKind, target: ProviderPermissionOriginTarget) => string[];
  };
  invalidOrigin: (url: string) => string | null;
  testAiProviderConnection: (params: EditorRequest & { protocol: string; model: string; presetId: string }) => Promise<{ ok: boolean; error?: string }>;
  fetchProviderModels: (params: EditorRequest & { protocol: string; preset?: ProviderRowPreset }) => Promise<ModelPickerFetchResult>;
  listLiveVoices?: (params: EditorRequest) => Promise<{ ok: true; voices: LiveVoice[] } | { ok: false }>;
  onOfflineProbe?: (modelId: string) => void;
}

const BUSY_CONTROL_SELECTOR = [
  ".provider-editor-test",
  ".provider-editor-save",
  ".provider-editor-delete",
  ".provider-editor-linked-credential-btn",
  ".provider-editor-fetch",
  ".provider-editor-model-add",
  ".provider-editor-model-remove",
  ".provider-editor-model-test",
  ".ai-provider-model-toggle",
  ".custom-select-trigger",
  ".provider-editor-preset",
  ".provider-editor-bridge",
  ".provider-editor-protocol",
  ".provider-editor-name",
  ".provider-editor-baseurl",
  ".provider-editor-streaming-url",
  ".provider-editor-streaming-model",
  ".provider-editor-streaming-language",
  ".provider-editor-streaming-protocol",
  ".provider-editor-apikey",
  ".provider-editor-tencent-secret-id",
  ".provider-editor-tencent-secret-key",
  ".provider-editor-tencent-app-id",
  ".provider-editor-model",
  ".provider-editor-tencent-engine",
  ".provider-editor-model-id",
  ".provider-editor-voice",
  ".provider-editor-gemini-search"
].join(", ");

export function cloneDraft(draft: EditorDraftView): EditorDraft {
  return { ...draft, models: [...draft.models] };
}

export function draftsEqual(a: EditorDraftView, b: EditorDraftView): boolean {
  return (
    a.presetId === b.presetId &&
    a.mcpServerName === b.mcpServerName &&
    a.mcpToolName === b.mcpToolName &&
    a.magpieKeySource === b.magpieKeySource &&
    a.name === b.name &&
    a.baseUrl === b.baseUrl &&
    a.apiKey === b.apiKey &&
    String(a.secretId || "") === String(b.secretId || "") &&
    String(a.secretKey || "") === String(b.secretKey || "") &&
    String(a.appId || "") === String(b.appId || "") &&
    a.protocol === b.protocol &&
    a.model === b.model &&
    a.models.length === b.models.length &&
    a.models.every((model, index) => model === b.models[index]) &&
    Boolean(a.liveGeminiNativeSearch) === Boolean(b.liveGeminiNativeSearch) &&
    String(a.voiceId || "") === String(b.voiceId || "") &&
    String(a.streamingUrl || "") === String(b.streamingUrl || "") &&
    String(a.streamingModel || "") === String(b.streamingModel || "") &&
    String(a.streamingLanguage || "") === String(b.streamingLanguage || "") &&
    String(a.streamingProtocol || "") === String(b.streamingProtocol || "")
  );
}

export function normalizeDraftModels(models: readonly string[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const model of models) {
    const value = model.trim();
    if (value && !seen.has(value)) {
      seen.add(value);
      ids.push(value);
    }
  }
  return ids;
}

export function buildInitialDraft(options: ProviderEditorOpenOptions): EditorDraft {
  const item = options.item || null;
  const family = PROVIDER_FAMILY_ROWS[options.kind];
  const presetId = String(item?.presetId || options.presetId || family.editor.defaultPresetId(options.presets));
  const preset = family.resolvePreset(options.presets, presetId);
  const isAi = options.kind === "ai";
  const protocol = normalizeProtocolValue(item ? item.protocol : presetProtocol(preset));
  const presetName = preset?.name || "";
  const rawName = String(item?.name || "");
  const policy = resolveProviderPresetPolicy(options.kind, preset);
  const rawModel = isAi ? "" : String(item?.model ?? preset?.model ?? "");
  const streamingActive = policy.asrStreaming !== "none";
  const streamingProtocol = streamingActive
    ? policy.asrStreaming === "custom"
      ? item?.streamingProtocol === "pcm-json"
        ? "pcm-json"
        : "openai-realtime"
      : String(preset?.streamingProtocol || "")
    : "";
  return {
    presetId,
    ...(item?.mcpServerName && item.mcpToolName ? { mcpServerName: item.mcpServerName, mcpToolName: item.mcpToolName } : {}),
    name: isAi ? (rawName && rawName !== presetName ? rawName : "") : rawName || presetName,
    baseUrl: String(item?.baseUrl ?? (isAi ? presetBaseUrlForProtocol(preset, protocol) : preset?.baseUrl) ?? ""),
    apiKey: "",
    secretId: "",
    secretKey: "",
    appId: policy.credentialMode === "tencent-secret-pair" ? String(item?.tencentAppId || "").trim() : "",
    protocol: isAi ? protocol : "",
    models: isAi && Array.isArray(item?.models) ? item.models.map(String) : [],
    model: isAi ? "" : policy.normalizeModel(rawModel),
    liveGeminiNativeSearch: options.kind === "live" ? item?.liveGeminiNativeSearch === true : false,
    voiceId: options.kind === "live" ? String(item?.voiceId || "") : "",
    streamingUrl: streamingActive ? String(item?.streamingUrl ?? preset?.streamingUrl ?? "") : "",
    streamingModel: streamingActive ? String(item?.streamingModel ?? preset?.streamingModel ?? "") : "",
    streamingLanguage: streamingActive
      ? normalizeAsrStreamingLanguage(item?.streamingLanguage ?? preset?.streamingLanguage)
      : "",
    streamingProtocol
  };
}

export function linkedCredentialInnerHtml(linkedCredential: LinkedCredentialAction | null): string {
  if (!linkedCredential) return "";
  return `<span class="provider-editor-linked-credential-text">${escapeHtml(linkedCredential.statusText || "")}</span>${
    linkedCredential.actionLabel
      ? `\n          <button type="button" class="provider-editor-linked-credential-btn" data-provider-editor-action="linked-credential">${escapeHtml(linkedCredential.actionLabel)}</button>`
      : ""
  }`;
}

const FIELD_ERROR_META: Readonly<Record<EditorFieldKey, { errorId: string; selector: string }>> = {
  baseUrl: { errorId: "provider-editor-error-baseurl", selector: ".provider-editor-baseurl" },
  streamingUrl: {
    errorId: "provider-editor-error-streaming-url",
    selector: ".provider-editor-streaming-url"
  },
  apiKey: { errorId: "provider-editor-error-apikey", selector: ".provider-editor-apikey" },
  tencentSecretId: {
    errorId: "provider-editor-error-tencent-secret-id",
    selector: ".provider-editor-tencent-secret-id"
  },
  tencentSecretKey: {
    errorId: "provider-editor-error-tencent-secret-key",
    selector: ".provider-editor-tencent-secret-key"
  },
  streamingModel: {
    errorId: "provider-editor-error-streaming-model",
    selector: ".provider-editor-streaming-model"
  },
  model: { errorId: "provider-editor-error-model", selector: ".provider-editor-model" },
  models: { errorId: "provider-editor-error-models", selector: '[data-provider-editor-action="add-model"]' }
};

export class ProviderEditorSession {
  readonly kind: ProviderEditorKind;
  readonly presets: readonly ProviderRowPreset[];
  readonly setupContextBanner: string | null;
  readonly options: ProviderEditorOpenOptions;

  private readonly onSave: ProviderEditorSave;
  private readonly onDelete: ProviderEditorDelete | null;
  private readonly editingId: string;
  private readonly openBaseUrl: string;
  private readonly openStreamingUrl: string;
  private readonly openPresetId: string;
  private readonly hasSavedKey: boolean;
  private readonly firstSetup: boolean;
  private readonly onAfterSave: (() => void) | null;
  private readonly onSessionEnd: (() => void) | null;
  private readonly linkedCredential: LinkedCredentialAction | null;
  private readonly resolveLinkedCredential: ((draft: EditorDraftView) => LinkedCredentialAction | null) | null;
  private readonly baselineDraft: EditorDraft;
  private readonly draftState: EditorDraft;
  private readonly onDisposeSelf: () => void;
  private readonly cleanups: Array<() => void> = [];

  private shell: PanelModalShell | null = null;
  private closed = false;
  private activeAction: BusyActionKind | null = null;
  private confirmOpen = false;
  private linkedCredentialInFlight = false;
  private catalogErrorOwner: HTMLElement | null = null;
  private voices: LiveVoice[] = [];
  private voicesLoaded = false;
  private validationAttempted = false;
  private validationStatusActive = false;
  private reconfirmStatusActive = false;
  private readonly fieldErrorSlots = new Map<EditorFieldKey, FormErrorSlotController>();
  private statusSlot: FormErrorSlotController | null = null;
  private catalogErrorSlot: FormErrorSlotController | null = null;

  constructor(
    options: ProviderEditorOpenOptions,
    onDisposeSelf: () => void
  ) {
    this.options = options;
    this.onDisposeSelf = onDisposeSelf;
    this.kind = options.kind;
    this.presets = options.presets;
    this.onSave = options.onSave;
    this.onDelete = options.onDelete || null;
    this.editingId = String(options.item?.id || "");
    this.openBaseUrl = String(options.item?.baseUrl || "");
    this.openStreamingUrl = String(options.item?.streamingUrl || "");
    this.draftState = options.initialDraft ? cloneDraft(options.initialDraft) : buildInitialDraft(options);
    this.openPresetId = String(options.item?.presetId || this.draftState.presetId || "");
    this.hasSavedKey = Boolean(options.item?.hasSavedKey);
    this.firstSetup = options.firstSetup === true;
    this.onAfterSave = options.onAfterSave ?? null;
    this.onSessionEnd = options.onSessionEnd ?? null;
    this.linkedCredential = options.linkedCredential ?? null;
    this.resolveLinkedCredential = options.resolveLinkedCredential ?? null;
    this.setupContextBanner = options.setupContextBanner?.trim() || null;
    this.baselineDraft = cloneDraft(options.baselineDraft ?? this.draftState);
  }

  get draft(): EditorDraftView {
    return this.draftState;
  }

  get canDelete(): boolean {
    return Boolean(this.editingId && this.onDelete);
  }

  isMounted(): boolean {
    return this.shell !== null;
  }

  get host(): HTMLElement {
    if (!this.shell) {
      throw new Error("ProviderEditorSession shell not attached");
    }
    return this.shell.host;
  }

  attachShell(shell: PanelModalShell): void {
    this.shell = shell;
  }

  mountErrorFeedback(): void {
    const dialog = this.getDialog();
    if (!dialog) return;
    this.disposeErrorFeedback();
    for (const field of VALIDATION_FIELD_ORDER) {
      const errorEl = dialog.querySelector<HTMLElement>(`#${this.fieldErrorId(field)}`);
      if (errorEl) {
        this.fieldErrorSlots.set(
          field,
          upgradeFormErrorSlot(errorEl, { role: "alert", ariaLive: "assertive" })
        );
      }
    }
    const catalogError = dialog.querySelector<HTMLElement>(".provider-editor-catalog-error");
    if (catalogError) {
      this.catalogErrorSlot = upgradeFormErrorSlot(catalogError, {
        role: "alert",
        ariaLive: "assertive"
      });
    }
    const statusNode = dialog.querySelector<HTMLElement>(".provider-editor-status");
    if (statusNode) {
      this.statusSlot = upgradeFormErrorSlot(statusNode, {
        role: "status",
        ariaLive: "polite",
        toneMode: "status"
      });
    }
  }

  registerCleanup(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }

  isOpen(): boolean {
    return !this.closed;
  }

  getDialog(): HTMLElement | null {
    return this.shell?.dialog ?? this.shell?.host.querySelector<HTMLElement>(".provider-editor-dialog") ?? null;
  }

  private isMutatingActionBusy(): boolean {
    return this.activeAction === "save" || this.activeAction === "delete";
  }

  requestClose(force: boolean): void {
    if (this.closed) return;
    if (!force && this.isMutatingActionBusy()) return;
    if (!force && this.isDirty()) {
      void this.confirmDiscardChanges();
      return;
    }
    this.dispose();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.confirmOpen) {
      this.confirmOpen = false;
      dismissConfirmDialog();
    }
    this.onDisposeSelf();
    try {
      for (const cleanup of this.cleanups.splice(0).reverse()) {
        try {
          cleanup();
        } catch {}
      }
    } finally {
      this.activeAction = null;
      this.linkedCredentialInFlight = false;
      this.catalogErrorOwner = null;
      this.validationStatusActive = false;
      this.reconfirmStatusActive = false;
      this.resetValidation(true);
      this.disposeErrorFeedback();
      try {
        this.shell?.dispose(true);
      } catch {}
      this.shell = null;
      if (this.onSessionEnd) {
        try {
          this.onSessionEnd();
        } catch {}
      }
    }
  }

  runWithOriginPreflight<T>(
    urls: readonly string[],
    work: () => Promise<T> | T,
    branches: {
      ok: (value: T) => void;
      fail?: (error: unknown) => void;
      denied?: (error: string) => void;
      alive?: () => boolean;
      workAlive?: () => boolean;
    }
  ): Promise<void> {
    const permissionPromise = this.options.services.permissions?.request([...urls]);
    const isAlive = (): boolean => !this.closed && (branches.alive ? branches.alive() : true);
    const isWorkAlive = (): boolean => isAlive() && (branches.workAlive ? branches.workAlive() : true);
    return (async () => {
      let permission: { ok: boolean; error?: string };
      try {
        permission = permissionPromise ? await permissionPromise : { ok: true };
      } catch (error) {
        if (!isWorkAlive()) return;
        if (branches.fail) {
          branches.fail(error);
        } else {
          throw error;
        }
        return;
      }
      if (!isAlive()) return;
      if (!permission.ok) {
        if (!isWorkAlive()) return;
        if (branches.denied) {
          branches.denied(permission.error || "未取得该平台域名权限，无法继续");
        } else if (branches.fail) {
          branches.fail(new Error(permission.error || "未取得该平台域名权限，无法继续"));
        }
        return;
      }
      if (!isWorkAlive()) return;
      let value: T;
      try {
        value = await work();
      } catch (error) {
        if (!isWorkAlive()) return;
        if (!branches.fail) throw error;
        branches.fail(error);
        return;
      }
      if (!isWorkAlive()) return;
      branches.ok(value);
    })();
  }

  resolveKeyReconfirm(): KeyReconfirmState {
    const family = PROVIDER_FAMILY_ROWS[this.kind];
    const preset = family.resolvePreset(this.presets, this.draftState.presetId);
    const policy = resolveProviderPresetPolicy(this.kind, preset ?? { id: this.draftState.presetId });
    const keyRequired = family.editor.isKeyRequired(preset);
    const hasFreshCredential =
      policy.credentialMode === "tencent-secret-pair"
        ? Boolean(String(this.draftState.secretId || "").trim() && String(this.draftState.secretKey || "").trim())
        : Boolean(this.draftState.apiKey.trim());
    let changed = false;
    if (
      this.hasSavedKey &&
      this.editingId &&
      !hasFreshCredential &&
      policy.credentialMode !== "ai-reference"
    ) {
      const presetChanged = Boolean(this.openPresetId && this.draftState.presetId !== this.openPresetId);
      let openOrigin = "";
      let currentOrigin = "";
      try {
        const openUrl = this.openBaseUrl || this.openStreamingUrl;
        openOrigin = openUrl ? new URL(openUrl).origin : "";
      } catch {}
      try {
        const currentUrl = this.draftState.baseUrl.trim() || String(this.draftState.streamingUrl || "").trim();
        currentOrigin = currentUrl ? new URL(currentUrl).origin : "";
      } catch {}
      const originChanged = Boolean(openOrigin && currentOrigin && currentOrigin !== openOrigin);
      changed = presetChanged || originChanged;
    }
    return {
      changed,
      required: changed && keyRequired,
      effectiveHasSavedKey: this.hasSavedKey && !changed,
      remoteProviderId: changed ? "" : this.editingId
    };
  }

  projectionContext(): ProjectionContext {
    const reconfirm = this.resolveKeyReconfirm();
    return {
      kind: this.kind,
      presets: this.presets,
      hasSavedKey: reconfirm.effectiveHasSavedKey,
      reconfirmKey: reconfirm.changed,
      voices: this.voices
    };
  }

  renderProjection(): void {
    const dialog = this.getDialog();
    if (!dialog) return;
    applyFieldProjection(dialog, this.draftState, this.projectionContext());
    if (this.kind === "ai") {
      this.syncModelTestButtonsDisabled();
    }
    if (this.kind === "asr") {
      const preset = PROVIDER_FAMILY_ROWS.asr.resolvePreset(this.presets, this.draftState.presetId);
      const policy = resolveProviderPresetPolicy("asr", preset);
      const testButton = dialog.querySelector<HTMLElement>(".provider-editor-test");
      if (testButton) {
        testButton.textContent = policy.asrStreaming !== "none" ? "测试连接" : "测试";
      }
    }
  }

  applyDraft(mutate: (draft: EditorDraft) => void, sync?: DraftChangeSyncOptions): void {
    mutate(this.draftState);
    if (sync) {
      this.syncAfterDraftChange(sync);
    }
  }

  appendModels(values: readonly string[], options?: { clearCatalogError?: boolean }): void {
    if (options?.clearCatalogError) {
      this.showCatalogError("");
    }
    if (values.length === 0) {
      this.syncAfterDraftChange({ revalidate: "models" });
      return;
    }
    const list = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-model-list");
    if (!list) return;
    this.draftState.models.push(...values);
    list.insertAdjacentHTML("beforeend", values.map((value) => modelRowHtml(value)).join(""));
    this.syncAfterDraftChange({
      project: true,
      catalogMeta: true,
      revalidate: "models"
    });
  }

  removeModelRow(row: HTMLElement | null): void {
    if (row && this.kind === "ai") {
      this.clearOwnedCatalogError(row);
    }
    const list = row?.closest<HTMLElement>(".provider-editor-model-list");
    if (row && list) {
      const index = Array.from(list.children).indexOf(row);
      if (index >= 0) {
        this.draftState.models.splice(index, 1);
      }
    }
    row?.remove();
    this.syncAfterDraftChange({
      project: true,
      revalidate: "models"
    });
  }

  validateBeforeFetchModels(): boolean {
    this.validationAttempted = true;
    const issues = this.revalidateFields(["baseUrl", "apiKey"]);
    const firstIssue = issues[0];
    if (firstIssue) {
      const missingBoth =
        !this.draftState.baseUrl.trim() &&
        !this.draftState.apiKey.trim() &&
        issues.some((issue) => issue.field === "baseUrl") &&
        issues.some((issue) => issue.field === "apiKey");
      this.showCatalogError(missingBoth ? "请先填写 API 地址和 Key" : firstIssue.message);
      this.shakeIssueControls(issues);
      this.focusField(firstIssue.field);
      return false;
    }
    this.showCatalogError("");
    return true;
  }

  resetValidation(immediate = false): void {
    this.validationAttempted = false;
    this.renderFieldIssues([], undefined, immediate);
  }

  currentLinkedCredential(): LinkedCredentialAction | null {
    if (this.resolveLinkedCredential) {
      return this.resolveLinkedCredential(this.draftState);
    }
    return this.linkedCredential;
  }

  primeVoices(): void {
    const { listLiveVoices } = this.options.services;
    if (!listLiveVoices || this.kind !== "live" || this.voicesLoaded) return;
    const preset = PROVIDER_FAMILY_ROWS.live.resolvePreset(this.presets, this.draftState.presetId);
    if (resolveProviderPresetPolicy("live", preset).liveFeatures !== "moss-voice") return;
    const baseUrl = this.draftState.baseUrl.trim();
    const apiKey = this.draftState.apiKey.trim();
    const reconfirm = this.resolveKeyReconfirm();
    if (!baseUrl || (!apiKey && !reconfirm.effectiveHasSavedKey)) return;
    void this.runIfCurrent(
      () => listLiveVoices({ baseUrl, apiKey, providerId: reconfirm.remoteProviderId }),
      {
        ok: (result) => {
          this.voicesLoaded = true;
          if (!result.ok) return;
          this.voices = result.voices.map((voice) => ({ id: voice.id, name: voice.name || voice.id }));
          this.renderProjection();
        },
        fail: () => {
          this.voicesLoaded = true;
        }
      }
    );
  }

  showStatus(text: string, isError = false): void {
    this.validationStatusActive = false;
    this.reconfirmStatusActive = false;
    if (this.statusSlot) {
      this.statusSlot.show(text, { isError });
      return;
    }
    const statusNode = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-status");
    if (!statusNode) return;
    statusNode.hidden = false;
    statusNode.textContent = text;
    statusNode.dataset.error = isError ? "true" : "false";
  }

  clearStatus(immediate = false): void {
    this.validationStatusActive = false;
    this.reconfirmStatusActive = false;
    if (this.statusSlot) {
      this.statusSlot.clear({ immediate });
      return;
    }
    const statusNode = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-status");
    if (!statusNode) return;
    statusNode.hidden = true;
    statusNode.textContent = "";
    statusNode.dataset.error = "false";
  }

  showCatalogError(message: string): void {
    this.catalogErrorOwner = null;
    if (this.catalogErrorSlot) {
      if (message) {
        this.catalogErrorSlot.show(message, { isError: true });
      } else {
        this.catalogErrorSlot.clear();
      }
      return;
    }
    const error = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-catalog-error");
    if (!error) return;
    error.hidden = !message;
    error.textContent = message;
  }

  refreshModelCatalogMeta(): void {
    refreshModelCatalogMetaDom(this.host, this.getDialog(), {
      presetId: this.draftState.presetId,
      baseUrl: this.draftState.baseUrl,
      models: this.draftState.models
    });
  }

  primeModelCatalogMeta(): void {
    if (loadedModelCatalog()) {
      this.refreshModelCatalogMeta();
      return;
    }
    void this.runIfCurrent(
      () => loadModelCatalog(),
      {
        ok: () => {
          this.refreshModelCatalogMeta();
        },
        fail: () => {}
      }
    );
  }

  resetModelRowTestState(row: HTMLElement): void {
    if (this.kind !== "ai") return;
    resetModelRowResultDom(row);
    this.clearOwnedCatalogError(row);
    this.syncModelRowTestButtonDisabled(row);
  }

  hasInputModelFetcher(): boolean {
    return Boolean(this.options.services.probes[this.kind]?.fetchModels);
  }

  fetchInputModels(params: {
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
  }): Promise<ModelPickerFetchResult | null> {
    const fetchModels = this.options.services.probes[this.kind]?.fetchModels;
    if (!fetchModels) {
      return Promise.resolve(null);
    }
    const family = PROVIDER_FAMILY_ROWS[this.kind];
    const preset = family.resolvePreset(this.presets, this.draftState.presetId);
    const policy = resolveProviderPresetPolicy(this.kind, preset);
    if (policy.isBuiltinOffline) {
      return Promise.resolve({ ok: true, models: [policy.normalizeModel(preset?.model, { trim: true })] });
    }
    const reconfirm = this.resolveKeyReconfirm();
    return fetchModels({
      baseUrl: params.baseUrl,
      ...(params.apiKey !== undefined ? { apiKey: params.apiKey } : {}),
      providerId: reconfirm.changed ? "" : params.providerId || this.editingId,
      ...(preset?.type !== undefined ? { type: preset.type } : {}),
      ...(this.draftState.presetId ? { presetId: this.draftState.presetId } : {})
    });
  }

  async resolveAiKey(baseUrl: string): Promise<string> {
    const { magpieKeySource, apiKey, presetId } = this.draftState;
    const read = this.options.services.readMagpieMcpKey;
    if (this.kind === "ai" && presetId === "magpie" && magpieKeySource && read) {
      return read(magpieKeySource, baseUrl);
    }
    return apiKey.trim();
  }

  async save(): Promise<void> {
    if (this.isActionBusy() || isConfirmDialogOpen()) return;
    if (this.validateForSave().length > 0) return;
    const { upsert, validationError } = this.collectUpsert();
    if (validationError) {
      this.showStatus(validationError, true);
      this.shakeDialogButton(".provider-editor-save");
      return;
    }
    await this.runBusyAction(
      "save",
      "正在保存...",
      async () => {
        if (this.draftState.magpieKeySource) upsert.apiKey = await this.resolveAiKey(upsert.baseUrl || "");
        return this.onSave(this.kind, upsert);
      },
      {
        keepBusyOnOk: (result) => result.ok,
        ok: (result) => {
          if (result.ok) {
            if (this.onAfterSave) {
              try {
                this.onAfterSave();
              } catch {}
            }
            this.dispose();
            return;
          }
          this.showStatus(
            result.permissionDenied
              ? `未保存：${result.error || "未取得该平台域名权限，保存已中止"}。请重新授权后重试`
              : result.error || "保存失败",
            true
          );
          this.shakeDialogButton(".provider-editor-save");
        },
        fail: (error) => {
          this.showStatus(`保存失败：${readErrorMessage(error, "未知错误")}`, true);
          this.shakeDialogButton(".provider-editor-save");
        }
      }
    );
  }

  async deleteProvider(): Promise<void> {
    if (this.isActionBusy() || isConfirmDialogOpen()) return;
    const onDelete = this.onDelete;
    if (!this.editingId || !onDelete) return;
    this.confirmOpen = true;
    let confirmed = false;
    try {
      confirmed = await confirmDialog({
        title: "删除平台",
        message: "确定要删除这个平台吗？删除后需要重新配置。",
        confirmText: "删除",
        danger: true,
        ...(this.host.parentElement ? { mountHost: this.host.parentElement } : {})
      });
    } finally {
      this.confirmOpen = false;
    }
    if (!confirmed || !this.isOpen() || this.isActionBusy()) {
      return;
    }
    await this.runBusyAction(
      "delete",
      "正在删除...",
      () => onDelete(this.kind, { id: this.editingId, baseUrl: this.openBaseUrl }),
      {
        keepBusyOnOk: (result) => result.ok,
        ok: (result) => {
          if (result.ok) {
            this.dispose();
            return;
          }
          this.showStatus(result.error || "删除失败", true);
        },
        fail: (error) => {
          this.showStatus(`删除失败：${readErrorMessage(error, "未知错误")}`, true);
        }
      }
    );
  }

  async testPlatform(): Promise<void> {
    if (this.isActionBusy() || isConfirmDialogOpen()) return;
    const family = PROVIDER_FAMILY_ROWS[this.kind];
    const probeIo = this.options.services.probes[this.kind];
    if (!family.editor.supportsPlatformTest || !probeIo) return;
    const preset = family.resolvePreset(this.presets, this.draftState.presetId);
    const policy = resolveProviderPresetPolicy(this.kind, preset);
    if (policy.isBuiltinOffline) {
      const offlineModel = policy.normalizeModel(this.draftState.model, { trim: true });
      await this.runBusyAction(
        "test",
        "正在测试...",
        () =>
          probeIo.probePlatform({
            id: this.editingId,
            presetId: this.draftState.presetId,
            name: this.draftState.name.trim() || preset?.name || "浏览器内置离线",
            type: "builtin-offline",
            baseUrl: "",
            model: offlineModel,
            requiresKey: false
          }),
        {
          ok: (resp) => {
            this.options.services.onOfflineProbe?.(offlineModel);
            if (!resp?.ok) {
              this.showStatus(probeIo.formatFailure(resp?.error), true);
              this.shakeDialogButton(".provider-editor-test");
              return;
            }
            this.showStatus(resp.message || "连接成功");
          },
          fail: (error) => {
            const errMsg = readErrorMessage(error, "");
            this.showStatus(probeIo.formatFailure(errMsg || undefined), true);
            this.shakeDialogButton(".provider-editor-test");
          }
        }
      );
      return;
    }
    const streamingMode = policy.asrStreaming;
    const isStreamingTest = this.kind === "asr" && streamingMode !== "none";
    const baseUrl = policy.fixedBaseUrl ?? this.draftState.baseUrl.trim();
    const model = policy.normalizeModel(this.draftState.model, { trim: true });
    const isMcp = preset?.access === "mcp";
    if (isMcp && !(this.draftState.mcpServerName && this.draftState.mcpToolName)) {
      this.showStatus("请先选择 MCP 搜索工具", true);
      return;
    }
    if (!isMcp && streamingMode !== "custom" && !baseUrl) {
      this.showStatus("请填写 API 地址", true);
      shakeFormTarget(this.resolveFieldControl("baseUrl"));
      this.focusField("baseUrl");
      return;
    }
    if (family.editor.modelSource === "input" && policy.modelMode !== "hidden" && !model) {
      this.showStatus("请填写模型名", true);
      shakeFormTarget(this.resolveFieldControl("model"));
      this.focusField("model");
      return;
    }
    let streamingUrl = "";
    let streamingModel = "";
    let streamingLanguage = "";
    let streamingProtocol = "";
    if (isStreamingTest) {
      streamingUrl =
        streamingMode === "custom"
          ? String(this.draftState.streamingUrl || "").trim()
          : String(preset?.streamingUrl || this.draftState.streamingUrl || "").trim();
      streamingModel = String(this.draftState.streamingModel ?? "").trim();
      streamingLanguage = normalizeAsrStreamingLanguage(
        this.draftState.streamingLanguage ?? preset?.streamingLanguage
      );
      streamingProtocol =
        streamingMode === "custom"
          ? this.draftState.streamingProtocol === "pcm-json"
            ? "pcm-json"
            : "openai-realtime"
          : String(preset?.streamingProtocol || "");
      if (streamingMode === "custom") {
        const validation = validateStreamingUrl(streamingUrl);
        if (!validation.ok || !validation.url) {
          this.showStatus(validation.error || "WebSocket 地址无效", true);
          shakeFormTarget(this.resolveFieldControl("streamingUrl"));
          this.focusField("streamingUrl");
          return;
        }
        streamingUrl = validation.url;
        if (streamingProtocol === "openai-realtime" && !streamingModel) {
          this.showStatus("请填写流式模型名", true);
          shakeFormTarget(this.resolveFieldControl("streamingModel"));
          this.focusField("streamingModel");
          return;
        }
      }
    }
    const secretId = String(this.draftState.secretId || "").trim();
    const secretKey = String(this.draftState.secretKey || "").trim();
    const apiKey = packProviderCredentialDraft(policy, this.draftState, this.baselineDraft.appId);
    const reconfirm = this.resolveKeyReconfirm();
    const requiresKey = family.editor.isKeyRequired(preset);
    if (policy.credentialMode === "tencent-secret-pair") {
      if ((!secretId || !secretKey) && reconfirm.required) {
        this.showReconfirmStatus();
        const missingControls: Array<HTMLElement | null> = [];
        if (!secretId) missingControls.push(this.resolveFieldControl("tencentSecretId"));
        if (!secretKey) missingControls.push(this.resolveFieldControl("tencentSecretKey"));
        shakeFormTargets(missingControls);
        this.focusField(!secretId ? "tencentSecretId" : "tencentSecretKey");
        return;
      }
      if (requiresKey && !reconfirm.effectiveHasSavedKey && (!secretId || !secretKey)) {
        this.showStatus(
          !secretId && !secretKey
            ? "请填写腾讯云 SecretId 和 SecretKey"
            : !secretId
              ? "请填写腾讯云 SecretId"
              : "请填写腾讯云 SecretKey",
          true
        );
        const missingControls: Array<HTMLElement | null> = [];
        if (!secretId) missingControls.push(this.resolveFieldControl("tencentSecretId"));
        if (!secretKey) missingControls.push(this.resolveFieldControl("tencentSecretKey"));
        shakeFormTargets(missingControls);
        this.focusField(!secretId ? "tencentSecretId" : "tencentSecretKey");
        return;
      }
    } else if (!apiKey && reconfirm.required) {
      this.showReconfirmStatus();
      shakeFormTarget(this.resolveFieldControl("apiKey"));
      this.focusField("apiKey");
      return;
    }
    const probeParams = {
      id: reconfirm.remoteProviderId,
      ...(isMcp ? this.searchBinding() : {}),
      presetId: this.draftState.presetId,
      name: this.draftState.name.trim() || preset?.name || "自定义",
      type: preset?.type || "",
      baseUrl,
      model,
      ...(apiKey ? { apiKey } : {}),
      requiresKey,
      ...(isStreamingTest
        ? {
            streaming: true,
            streamingUrl,
            streamingModel,
            streamingLanguage,
            streamingProtocol
          }
        : {})
    };
    await this.runBusyAction(
      "test",
      "正在测试...",
      () => probeIo.probePlatform(probeParams),
      {
        ...(!isMcp && this.options.services.permissions
          ? {
              preflightOrigins: this.options.services.permissions.resolve(this.kind, {
                baseUrl,
                ...(streamingUrl ? { streamingUrl } : {}),
                model,
                ...(this.draftState.presetId ? { presetId: this.draftState.presetId } : {}),
                ...(preset?.type ? { type: preset.type } : {})
              }),
              denied: (error) => {
                this.showStatus(
                  `未测试：${error || "未取得该平台域名权限，无法测试连接"}。请重新授权后重试`,
                  true
                );
                this.shakeDialogButton(".provider-editor-test");
              }
            }
          : {}),
        ok: (resp) => {
          if (!resp?.ok) {
            this.showStatus(probeIo.formatFailure(resp?.error), true);
            this.shakeDialogButton(".provider-editor-test");
            return;
          }
          this.showStatus(resp.message || "连接成功");
        },
        fail: (error) => {
          const errMsg = readErrorMessage(error, "");
          this.showStatus(probeIo.formatFailure(errMsg || undefined), true);
          this.shakeDialogButton(".provider-editor-test");
        }
      }
    );
  }

  runLinkedCredentialAction(): void {
    if (!this.isOpen() || this.linkedCredentialInFlight || this.isActionBusy()) {
      return;
    }
    const onAction = this.currentLinkedCredential()?.onAction;
    if (!onAction) {
      return;
    }
    const dialog = this.getDialog();
    const capturedButtons = dialog
      ? Array.from(dialog.querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn"))
      : [];
    const syncActionButtons = (disabled: boolean, busy: boolean): void => {
      const buttons = new Set<HTMLButtonElement>(capturedButtons);
      this.getDialog()
        ?.querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn")
        .forEach((btn) => buttons.add(btn));
      for (const btn of buttons) {
        if (btn.isConnected) {
          btn.disabled = disabled;
          if (busy) {
            btn.setAttribute("aria-busy", "true");
          } else {
            btn.removeAttribute("aria-busy");
          }
        }
      }
    };
    const finish = (): void => {
      this.linkedCredentialInFlight = false;
      if (this.isOpen()) {
        syncActionButtons(this.isActionBusy(), false);
      }
    };
    const handleError = (error: unknown): void => {
      logWarn("[BILISCRIPT] linked credential action failed", error);
      if (this.isOpen()) {
        this.showStatus(readErrorMessage(error, "打开关联凭据设置失败"), true);
      }
    };
    const ctx: LinkedCredentialActionContext = {
      stashDraft: () => {
        if (!this.isOpen() || this.kind === "ai") return null;
        return this.stashDraft(this.kind);
      },
      refreshLinkedCredential: (status) => {
        if (!this.isOpen()) return;
        this.syncLinkedCredentialDom();
        if (status) {
          this.showStatus(status.message, status.isError === true);
        } else {
          this.clearStatus();
        }
      }
    };

    this.linkedCredentialInFlight = true;
    syncActionButtons(true, true);
    let result: Promise<void> | void;
    try {
      result = onAction(ctx);
    } catch (error) {
      handleError(error);
      finish();
      return;
    }
    if (
      result &&
      (typeof result === "object" || typeof result === "function") &&
      "then" in result &&
      typeof result.then === "function"
    ) {
      void Promise.resolve(result).then(
        () => {
          finish();
        },
        (error) => {
          handleError(error);
          finish();
        }
      );
      return;
    }
    finish();
  }

  runModelTest(row: HTMLElement | null): Promise<void> {
    if (!row || this.kind !== "ai" || this.isActionBusy()) return Promise.resolve();
    const dirtyDraft = this.isDirty();
    const list = row.closest<HTMLElement>(".provider-editor-model-list");
    const index = list ? Array.from(list.children).indexOf(row) : -1;
    const model = String(this.draftState.models[index] ?? "").trim();
    const baseUrl = this.draftState.baseUrl.trim();
    const fail = (titleText: string, catalogText = titleText): void => {
      applyModelRowTestErrorDom(row, titleText);
      this.showModelTestCatalogError(row, catalogText);
      shakeFormTarget(row.querySelector<HTMLButtonElement>(".provider-editor-model-test"));
    };
    if (!model) {
      fail("请先填写模型 ID");
      this.syncModelRowTestButtonDisabled(row, model);
      return Promise.resolve();
    }
    if (!baseUrl) {
      fail("请先填写 API 地址");
      this.syncModelRowTestButtonDisabled(row, model);
      return Promise.resolve();
    }
    const invalidOrigin = this.options.services.invalidOrigin(baseUrl);
    if (invalidOrigin) {
      fail(invalidOrigin, invalidOrigin);
      this.syncModelRowTestButtonDisabled(row, model);
      return Promise.resolve();
    }
    const protocol = this.draftState.protocol;
    const presetId = this.draftState.presetId;
    const apiKey = this.draftState.apiKey.trim();
    const family = PROVIDER_FAMILY_ROWS.ai;
    const preset = family.resolvePreset(this.presets, presetId);
    const keyRequired = family.editor.isKeyRequired(preset);
    const reconfirm = this.resolveKeyReconfirm();
    if (!apiKey && reconfirm.required) {
      fail(KEY_RECONFIRM_MESSAGE);
      this.syncModelRowTestButtonDisabled(row, model);
      return Promise.resolve();
    }
    if (keyRequired && !apiKey && !reconfirm.effectiveHasSavedKey) {
      fail("请先填写 API Key");
      this.syncModelRowTestButtonDisabled(row, model);
      return Promise.resolve();
    }
    this.clearOwnedCatalogError(row);
    const token = applyModelRowTestLoadingDom(row);
    let probeStartedAt = 0;
    return this.runWithOriginPreflight(
      [baseUrl],
      async () => {
        probeStartedAt = Date.now();
        return this.options.services.testAiProviderConnection({
          providerId: reconfirm.remoteProviderId,
          baseUrl,
          apiKey: await this.resolveAiKey(baseUrl),
          model,
          protocol,
          presetId
        });
      },
      {
        alive: () => row.isConnected,
        workAlive: () => Number(row.dataset.testToken) === token,
        denied: (error) => {
          const detail = error || "未取得该平台域名权限，无法测试连接";
          fail(detail, detail);
          this.syncModelRowTestButtonDisabled(row);
        },
        ok: (resp) => {
          const elapsedMs = Math.max(0, Math.round(Date.now() - probeStartedAt));
          if (resp?.ok) {
            applyModelRowTestOkDom(row, elapsedMs, dirtyDraft);
            this.clearOwnedCatalogError(row);
          } else {
            const detail = describeProviderFailure(resp?.error, "test");
            fail(`失败：${detail}`, `${model}：${detail}`);
          }
          this.syncModelRowTestButtonDisabled(row);
        },
        fail: (error) => {
          const detail = describeProviderFailure(error, "test");
          fail(`失败：${detail}`, `${model}：${detail}`);
          this.syncModelRowTestButtonDisabled(row);
        }
      }
    );
  }

  private isActionBusy(): boolean {
    return this.activeAction !== null;
  }

  private isDirty(): boolean {
    return !this.closed && !draftsEqual(this.draftState, this.baselineDraft);
  }

  private stashDraft(kind: "live" | "search" | "asr"): ProviderEditorDraftStash | null {
    if (this.closed || this.kind !== kind) return null;
    return {
      editingId: this.editingId,
      draft: cloneDraft(this.draftState),
      baseline: cloneDraft(this.baselineDraft)
    };
  }

  private async runIfCurrent<T>(
    work: () => Promise<T> | T,
    branches: { ok: (value: T) => void; fail?: (error: unknown) => void },
    alive?: () => boolean
  ): Promise<void> {
    const isAlive = (): boolean => !this.closed && (alive ? alive() : true);
    let value: T;
    try {
      value = await work();
    } catch (error) {
      if (!isAlive()) return;
      if (!branches.fail) throw error;
      branches.fail(error);
      return;
    }
    if (!isAlive()) return;
    branches.ok(value);
  }

  private runBusyAction<T>(
    action: BusyActionKind,
    statusText: string,
    work: () => Promise<T> | T,
    handlers: {
      preflightOrigins?: readonly string[];
      ok: (value: T) => void;
      fail: (error: unknown) => void;
      denied?: (error: string) => void;
      keepBusyOnOk?: (value: T) => boolean;
    }
  ): Promise<void> {
    this.activeAction = action;
    this.setBusy(true);
    this.showStatus(statusText);
    const release = (): void => {
      if (this.activeAction === action) {
        this.activeAction = null;
      }
      if (!this.closed) {
        this.setBusy(false);
      }
    };
    const onOk = (value: T): void => {
      if (!handlers.keepBusyOnOk?.(value)) {
        release();
      }
      handlers.ok(value);
    };
    const onFail = (error: unknown): void => {
      release();
      handlers.fail(error);
    };
    if (handlers.preflightOrigins) {
      return this.runWithOriginPreflight(handlers.preflightOrigins, work, {
        denied: (error) => {
          release();
          handlers.denied?.(error);
        },
        ok: onOk,
        fail: onFail
      });
    }
    return this.runIfCurrent(work, { ok: onOk, fail: onFail });
  }

  private showModelTestCatalogError(row: HTMLElement, message: string): void {
    this.showCatalogError(message);
    if (message) {
      this.catalogErrorOwner = row;
    }
  }

  private clearOwnedCatalogError(row: HTMLElement): void {
    if (this.catalogErrorOwner === row) {
      this.showCatalogError("");
    }
  }

  private syncModelRowTestButtonDisabled(row: HTMLElement, modelId?: string): void {
    if (this.kind !== "ai") return;
    const resolvedModelId = resolveRowModelId(this.draftState.models, row, modelId);
    const testable = isModelRowTestable({
      kind: this.kind,
      draft: this.draftState,
      presets: this.presets,
      effectiveHasSavedKey: this.resolveKeyReconfirm().effectiveHasSavedKey,
      modelId: resolvedModelId
    });
    syncModelRowTestButtonDom(row, {
      actionBusy: this.isActionBusy(),
      testable
    });
  }

  private syncModelTestButtonsDisabled(): void {
    if (this.kind !== "ai") return;
    const list = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-model-list");
    if (!list) return;
    Array.from(list.children).forEach((child, index) => {
      if (isHtmlElement(child) && child.classList.contains("provider-editor-model-row")) {
        this.syncModelRowTestButtonDisabled(child, String(this.draftState.models[index] ?? ""));
      }
    });
  }

  private resetAllModelRowTestStates(): void {
    if (this.kind !== "ai") return;
    resetAllModelRowResultDoms(this.getDialog());
    this.showCatalogError("");
    this.syncModelTestButtonsDisabled();
  }

  private validateForSave(): EditorFieldIssue[] {
    this.validationAttempted = true;
    const issues = this.validateFields();
    this.renderFieldIssues(issues);
    const firstIssue = issues[0];
    if (firstIssue) {
      this.showValidationStatus(firstIssue.message);
      this.shakeIssueControls(issues);
      this.focusField(firstIssue.field);
    }
    return issues;
  }

  private showReconfirmStatus(): void {
    this.showStatus(KEY_RECONFIRM_MESSAGE, true);
    this.reconfirmStatusActive = true;
  }

  private setBusy(isBusy: boolean): void {
    const dialog = this.getDialog();
    dialog
      ?.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(BUSY_CONTROL_SELECTOR)
      .forEach((control) => {
        if (!isBusy && this.linkedCredentialInFlight && control.matches(".provider-editor-linked-credential-btn")) {
          control.disabled = true;
          return;
        }
        control.disabled = isBusy;
      });
    const lockClose = isBusy && this.isMutatingActionBusy();
    dialog
      ?.querySelectorAll<HTMLButtonElement>(".provider-editor-close, .provider-editor-cancel")
      .forEach((control) => {
        control.disabled = lockClose;
      });
    const busyButtons: ReadonlyArray<readonly [BusyActionKind, string]> = [
      ["save", ".provider-editor-save"],
      ["delete", ".provider-editor-delete"],
      ["test", ".provider-editor-test"]
    ];
    for (const [kind, selector] of busyButtons) {
      const btn = dialog?.querySelector<HTMLButtonElement>(selector);
      if (!btn) continue;
      if (isBusy && this.activeAction === kind) {
        btn.setAttribute("aria-busy", "true");
      } else {
        btn.removeAttribute("aria-busy");
      }
    }
    if (!isBusy && !this.linkedCredentialInFlight) {
      dialog
        ?.querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn")
        .forEach((btn) => {
          btn.removeAttribute("aria-busy");
        });
    }
    if (!isBusy && this.kind === "ai") {
      this.syncModelTestButtonsDisabled();
    }
  }

  private searchBinding() {
    const { mcpServerName, mcpToolName } = this.draftState;
    return mcpServerName && mcpToolName ? { mcpServerName, mcpToolName } : {};
  }

  private collectUpsert(): { upsert: ProviderRowItem; validationError?: string } {
    const family = PROVIDER_FAMILY_ROWS[this.kind];
    const preset = family.resolvePreset(this.presets, this.draftState.presetId);
    const policy = resolveProviderPresetPolicy(this.kind, preset);
    const reconfirm = this.resolveKeyReconfirm();
    const apiKey = packProviderCredentialDraft(policy, this.draftState, this.baselineDraft.appId);
    const model = policy.normalizeModel(this.draftState.model, { trim: true });
    const streamingMode = policy.asrStreaming;
    const customStreamingUrl =
      streamingMode === "custom" ? validateStreamingUrl(this.draftState.streamingUrl ?? "").url ?? "" : "";
    const streamingUrl =
      streamingMode === "custom"
        ? customStreamingUrl
        : streamingMode === "preset"
          ? String(preset?.streamingUrl || "")
          : "";
    const streamingModel = String(this.draftState.streamingModel ?? "").trim();
    const streamingLanguage = normalizeAsrStreamingLanguage(
      this.draftState.streamingLanguage ?? preset?.streamingLanguage
    );
    const streamingProtocol =
      streamingMode === "custom"
        ? this.draftState.streamingProtocol === "pcm-json"
          ? "pcm-json"
          : "openai-realtime"
        : streamingMode === "preset"
          ? String(preset?.streamingProtocol || "")
          : "";
    return family.editor.serializeUpsert({
      ...this.searchBinding(),
      id: this.editingId,
      preset,
      name: this.draftState.name.trim() || preset?.name || "自定义",
      baseUrl: this.draftState.baseUrl.trim().replace(/\/+$/, ""),
      apiKey,
      hasSavedKey: reconfirm.effectiveHasSavedKey,
      models: normalizeDraftModels(this.draftState.models),
      model,
      liveGeminiNativeSearch: this.draftState.liveGeminiNativeSearch === true,
      voiceId: String(this.draftState.voiceId || "").trim(),
      protocol: normalizeProtocolValue(this.draftState.protocol),
      ...(streamingMode !== "none"
        ? {
            streamingUrl,
            streamingModel,
            streamingLanguage,
            streamingProtocol
          }
        : {})
    });
  }

  private async confirmDiscardChanges(): Promise<void> {
    this.confirmOpen = true;
    let ok = false;
    try {
      ok = await confirmDialog({
        title: "放弃更改",
        message: "未保存的更改将丢失，确定关闭？",
        confirmText: "放弃更改",
        danger: true,
        ...(this.host.parentElement ? { mountHost: this.host.parentElement } : {})
      });
    } finally {
      this.confirmOpen = false;
    }
    if (ok && !this.closed) {
      this.dispose();
    }
  }

  private syncAfterDraftChange(options: DraftChangeSyncOptions): void {
    if (options.project) this.renderProjection();
    if (options.linkedCredential) this.syncLinkedCredentialDom();
    if (options.catalogMeta) this.refreshModelCatalogMeta();
    if (options.resetModelTests && this.kind === "ai") {
      this.resetAllModelRowTestStates();
    } else if (this.kind === "ai" && !options.project) {
      this.syncModelTestButtonsDisabled();
    }
    if (options.revalidate === "all") {
      if (this.validationAttempted) {
        this.applyValidationState();
      } else if (options.clearStatusWhenIdle) {
        this.clearStatus();
      }
    } else if (options.revalidate) {
      this.revalidateField(options.revalidate);
    }
    if (options.reconfirm) {
      this.syncReconfirmFeedback();
    }
    if (options.revalidate !== "all") {
      this.syncValidationStatus();
    }
    if (options.voices) this.primeVoices();
  }

  private syncLinkedCredentialDom(): void {
    const container = this.getDialog()?.querySelector<HTMLElement>(".provider-editor-linked-credential");
    if (!container) return;
    const linked = this.currentLinkedCredential();
    if (!linked) {
      container.hidden = true;
      container.innerHTML = "";
      return;
    }
    container.hidden = false;
    container.innerHTML = linkedCredentialInnerHtml(linked);
    if (this.linkedCredentialInFlight || this.isActionBusy()) {
      container
        .querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn")
        .forEach((btn) => {
          btn.disabled = true;
          if (this.linkedCredentialInFlight) {
            btn.setAttribute("aria-busy", "true");
          } else {
            btn.removeAttribute("aria-busy");
          }
        });
    }
  }

  private showValidationStatus(text: string): void {
    this.showStatus(text, true);
    this.validationStatusActive = true;
  }

  private syncReconfirmFeedback(): void {
    if (this.validationAttempted) return;
    if (this.resolveKeyReconfirm().required) {
      this.showReconfirmStatus();
    } else if (this.reconfirmStatusActive) {
      this.clearStatus();
    }
  }

  private syncValidationStatus(): void {
    if (!this.validationStatusActive) return;
    const issues = this.validateFields();
    const firstIssue = issues[0];
    if (firstIssue) {
      this.showValidationStatus(firstIssue.message);
      return;
    }
    this.clearStatus();
  }

  private applyValidationState(): void {
    if (!this.validationAttempted) return;
    const issues = this.validateFields();
    this.renderFieldIssues(issues);
    const firstIssue = issues[0];
    if (firstIssue) {
      this.showValidationStatus(firstIssue.message);
      return;
    }
    this.clearStatus();
  }

  private validationOptions(): { firstSetup: boolean; reconfirmRequired: boolean } {
    return { firstSetup: this.firstSetup, reconfirmRequired: this.resolveKeyReconfirm().required };
  }

  private validateFields(fields?: readonly EditorFieldKey[]): EditorFieldIssue[] {
    return validateEditorFields({
      draft: this.draftState,
      ctx: this.projectionContext(),
      options: this.validationOptions(),
      ...(fields !== undefined ? { fields } : {})
    });
  }

  private renderFieldIssues(
    issues: readonly EditorFieldIssue[],
    fields?: readonly EditorFieldKey[],
    immediate = false
  ): void {
    const dialog = this.getDialog();
    if (!dialog) return;
    renderEditorFieldIssues(dialog, issues, fields);
    this.syncFieldErrorSlots(fields, immediate);
  }

  private revalidateField(field: EditorFieldKey): void {
    if (!this.validationAttempted) return;
    const dialog = this.getDialog();
    if (!dialog) return;
    applyFieldIssueDom(
      dialog,
      field,
      issueForEditorField({
        field,
        draft: this.draftState,
        ctx: this.projectionContext(),
        options: this.validationOptions()
      })
    );
    this.syncFieldErrorSlots([field]);
  }

  private revalidateFields(fields: readonly EditorFieldKey[]): EditorFieldIssue[] {
    const issues = this.validateFields(fields);
    this.renderFieldIssues(issues, fields);
    return issues;
  }

  private focusField(field: EditorFieldKey): void {
    const dialog = this.getDialog();
    if (dialog) focusEditorField(dialog, field);
  }

  private fieldErrorId(field: EditorFieldKey): string {
    return FIELD_ERROR_META[field].errorId;
  }

  private resolveFieldControl(field: EditorFieldKey): HTMLElement | null {
    const dialog = this.getDialog();
    if (!dialog) return null;
    if (field === "models") {
      const empty = Array.from(dialog.querySelectorAll<HTMLInputElement>(".provider-editor-model-id")).find(
        (input) => !input.value.trim()
      );
      if (empty) return empty;
    }
    return dialog.querySelector<HTMLElement>(FIELD_ERROR_META[field].selector);
  }

  private shakeIssueControls(issues: readonly EditorFieldIssue[]): void {
    shakeFormTargets(issues.map((issue) => this.resolveFieldControl(issue.field)));
  }

  private shakeDialogButton(selector: string): void {
    shakeFormTarget(this.getDialog()?.querySelector<HTMLElement>(selector));
  }

  private syncFieldErrorSlots(fields?: readonly EditorFieldKey[], immediate = false): void {
    const list = fields ?? VALIDATION_FIELD_ORDER;
    for (const field of list) {
      this.fieldErrorSlots.get(field)?.syncFromDom({ immediate, isError: true });
    }
  }

  private disposeErrorFeedback(): void {
    const dialog = this.getDialog();
    if (dialog) {
      dialog.querySelectorAll<HTMLElement>('[data-biliscript-form-shaking="1"]').forEach((el) => {
        cancelFormShake(el);
      });
    }
    this.statusSlot?.destroy();
    this.statusSlot = null;
    this.catalogErrorSlot?.destroy();
    this.catalogErrorSlot = null;
    for (const slot of this.fieldErrorSlots.values()) {
      slot.destroy();
    }
    this.fieldErrorSlots.clear();
  }
}
