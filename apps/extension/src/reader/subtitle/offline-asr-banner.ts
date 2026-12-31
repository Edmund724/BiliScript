import { isBuiltinOfflineAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type ResolveActiveAsrRuntimeDeps
} from "../../asr/asr-setup.js";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOfflineAsrModelPortEvent,
  isOfflineModelStatusSnapshot,
  resolveOfflineModelId,
  type OfflineAsrModelMessage,
  type OfflineAsrModelResponse,
  type OfflineModelStatusSnapshot
} from "../../asr/offline-model-protocol.js";
import {
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC,
  getAlternateOfflineModelSource,
  getOfflineModelSource,
  getOfflineModelSourcePermissionOrigins,
  getOfflineModelSpec,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "../../asr/offline-model-registry.js";
import type { Settings } from "@biliscript/core/settings/defaults";
import { requestProviderOriginsViaBackground } from "../../core/host-permissions.js";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import { getSettings } from "../../core/runtime.js";
import { clipState, state, type NoSubtitleReason, type SubtitleFetchState } from "@biliscript/reader/state/page-state";
import { activeById } from "@biliscript/reader/shared/active-host";
import { contentEventBus } from "../../shared/content-event-bus.js";
import { isElementNode, resolveCreationDocument } from "@biliscript/reader/shared/cross-doc";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import {
  OffscreenPortAckError,
  OffscreenPortClientError,
  openOffscreenPort,
  waitForOffscreenPortAck,
  type OffscreenPortConnection
} from "../../core/offscreen-port-client.js";
import { isOffscreenPortAckFrame } from "../../core/offscreen-port-protocol.js";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { ensureOfflineAsrStyles } from "../../shared/style-injector.js";
import {
  animateBannerTextCrossFade,
  collapseBanner,
  expandBanner,
  isBannerVisuallyOpen
} from "@biliscript/reader/ui/banner-motion";
import { getReadingSubtitleItems } from "../../subtitle/core.js";
import { loadAsrSubtitle } from "../../asr/asr-trigger.js";
import { notifyReaderPresenter } from "../event-bus.js";
import { ids } from "@biliscript/reader/shared/dom-ids";

export const READING_OFFLINE_ASR_BANNER_ID = "biliscript-reading-offline-asr-banner";

export interface SyncOfflineAsrBannerDeps {
  resolveRuntime?: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  readSettings?: () => Promise<Partial<Settings>>;
  sendModelOp?: (
    message: OfflineAsrModelMessage
  ) => Promise<OfflineAsrModelResponse | null | undefined>;
  requestOrigins?: (origins: string[]) => Promise<{ ok: boolean; error?: string }>;
  connectProgressPort?: () => chrome.runtime.Port | null;
  startTranscribe?: (args: { runId: number }) => Promise<void> | void;
  getVideoKey?: () => string;
  getFetchRunId?: () => number;
  isTranscribing?: () => boolean;
  hasSubtitles?: () => boolean;
  getSubtitleFetchState?: () => SubtitleFetchState;
  getNoSubtitleReason?: () => NoSubtitleReason;
  clearOfflineModelRequiredReason?: () => void;
  notifyHostRefresh?: () => void;
  supportsAsr?: () => boolean;
}

interface ResolvedBannerDeps {
  resolveRuntime: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  readSettings: () => Promise<Partial<Settings>>;
  sendModelOp: (
    message: OfflineAsrModelMessage
  ) => Promise<OfflineAsrModelResponse | null | undefined>;
  requestOrigins: (origins: string[]) => Promise<{ ok: boolean; error?: string }>;
  connectProgressPort?: () => chrome.runtime.Port | null;
  startTranscribe: (args: { runId: number }) => Promise<void> | void;
  getVideoKey: () => string;
  getFetchRunId: () => number;
  isTranscribing: () => boolean;
  hasSubtitles: () => boolean;
  getSubtitleFetchState: () => SubtitleFetchState;
  getNoSubtitleReason: () => NoSubtitleReason;
  clearOfflineModelRequiredReason: () => void;
  notifyHostRefresh: () => void;
  supportsAsr: () => boolean;
}

type ProgressPortConnection = Pick<OffscreenPortConnection, "onMessage" | "onDisconnect" | "close">;

interface OfflineBannerControllerState {
  spec: OfflineModelSpec;
  snapshot: OfflineModelStatusSnapshot;
  selectedSource: OfflineModelSourceId;
  localError: string;
  busy: boolean;
  port: ProgressPortConnection | null;
  portAbort: AbortController | null;
  portOpening: boolean;
  autoStartOnReady: boolean;
  cancelledByUser: boolean;
  targetVideoKey: string;
  targetRunId: number;
  deps: ResolvedBannerDeps | null;
  syncSeq: number;
}

function wrapRawProgressPort(port: chrome.runtime.Port): ProgressPortConnection {
  const messageCleanups = new Set<() => void>();
  const disconnectCleanups = new Set<() => void>();
  let closed = false;
  return {
    onMessage(listener) {
      if (closed) return () => {};
      const wrapped = (raw: unknown) => {
        if (!isOffscreenPortAckFrame(raw)) listener(raw);
      };
      port.onMessage.addListener(wrapped);
      const off = () => {
        try {
          port.onMessage.removeListener(wrapped);
        } catch {
        }
      };
      messageCleanups.add(off);
      return () => {
        messageCleanups.delete(off);
        off();
      };
    },
    onDisconnect(listener) {
      if (closed) return () => {};
      const wrapped = () => listener("port-disconnect");
      port.onDisconnect.addListener(wrapped);
      const off = () => {
        try {
          port.onDisconnect.removeListener(wrapped);
        } catch {
        }
      };
      disconnectCleanups.add(off);
      return () => {
        disconnectCleanups.delete(off);
        off();
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const off of [...messageCleanups]) off();
      messageCleanups.clear();
      for (const off of [...disconnectCleanups]) off();
      disconnectCleanups.clear();
      try {
        port.disconnect();
      } catch {
      }
    }
  };
}

function makeProgressClientError(error: OffscreenPortAckError, attempt: number): OffscreenPortClientError {
  const reason = error.kind === "timeout" ? "ack-timeout" : "disconnected-before-ack";
  return new OffscreenPortClientError({
    message:
      reason === "ack-timeout"
        ? `离屏端口 ${OFFLINE_ASR_MODEL_PORT_NAME} 活性确认超时，已重试 1 次仍失败，请稍后重试`
        : `离屏端口 ${OFFLINE_ASR_MODEL_PORT_NAME} 在活性确认前断开，已重试 1 次仍失败，请稍后重试`,
    portName: OFFLINE_ASR_MODEL_PORT_NAME,
    policy: "idempotent",
    reason,
    attempts: attempt,
    retried: attempt > 1,
    cause: error
  });
}

async function openProgressConnection(
  connectProgressPort: (() => chrome.runtime.Port | null) | undefined,
  signal: AbortSignal
): Promise<ProgressPortConnection | null> {
  if (!connectProgressPort) {
    return openOffscreenPort({
      name: OFFLINE_ASR_MODEL_PORT_NAME,
      policy: "idempotent",
      signal
    });
  }
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (signal.aborted) {
      throw new DOMException("操作已中止", "AbortError");
    }
    const port = connectProgressPort();
    if (!port) return null;
    try {
      await waitForOffscreenPortAck(port, { signal });
      return wrapRawProgressPort(port);
    } catch (error) {
      try {
        port.disconnect();
      } catch {
      }
      if (signal.aborted) throw error;
      if (error instanceof OffscreenPortAckError) {
        lastError = makeProgressClientError(error, attempt);
        if (attempt < 2) continue;
        throw lastError;
      }
      throw error;
    }
  }
  throw lastError;
}

function defaultStartTranscribe({ runId }: { runId: number }): Promise<void> {
  return loadAsrSubtitle({
    runId,
    allowTranscribe: true
  });
}

function defaultVideoKey(): string {
  return `${state.clip.site}|${state.clip.bvid}|${state.clip.cid}`;
}

function defaultSnapshot(spec: OfflineModelSpec): OfflineModelStatusSnapshot {
  return {
    modelId: spec.id,
    phase: "not-installed",
    sourceId: spec.defaultSource,
    installedBytes: 0,
    totalBytes: spec.totalBytes,
    downloadedBytes: 0,
    currentFile: "",
    progress: 0,
    speedBytesPerSec: 0,
    activeBackend: null
  };
}

function createInitialState(): OfflineBannerControllerState {
  const spec = SENSEVOICE_SMALL_INT8_SPEC;
  return {
    spec,
    snapshot: defaultSnapshot(spec),
    selectedSource: spec.defaultSource,
    localError: "",
    busy: false,
    port: null,
    portAbort: null,
    portOpening: false,
    autoStartOnReady: false,
    cancelledByUser: false,
    targetVideoKey: "",
    targetRunId: 0,
    deps: null,
    syncSeq: 0
  };
}

let bannerState: OfflineBannerControllerState | null = null;
let boundBannerNodes: WeakSet<HTMLElement> | null = null;
let unsubscribeStatusChanged: (() => void) | null = null;

function getBannerState(): OfflineBannerControllerState {
  if (!bannerState) {
    bannerState = createInitialState();
  }
  return bannerState;
}

function getBoundBannerNodes(): WeakSet<HTMLElement> {
  if (!boundBannerNodes) {
    boundBannerNodes = new WeakSet<HTMLElement>();
  }
  return boundBannerNodes;
}

function resolveDeps(overrides: SyncOfflineAsrBannerDeps = {}): ResolvedBannerDeps {
  return {
    resolveRuntime: overrides.resolveRuntime ?? resolveActiveAsrRuntimeState,
    readSettings: overrides.readSettings ?? (() => getSettings().catch(() => state.settings)),
    sendModelOp: overrides.sendModelOp ?? ((message) => sendRuntimeMessage(message)),
    requestOrigins: overrides.requestOrigins ?? requestProviderOriginsViaBackground,
    ...(overrides.connectProgressPort !== undefined
      ? { connectProgressPort: overrides.connectProgressPort }
      : {}),
    startTranscribe: overrides.startTranscribe ?? defaultStartTranscribe,
    getVideoKey: overrides.getVideoKey ?? defaultVideoKey,
    getFetchRunId: overrides.getFetchRunId ?? (() => state.clip.fetchRunId),
    isTranscribing: overrides.isTranscribing ?? isReaderTranscribing,
    hasSubtitles: overrides.hasSubtitles ?? (() => getReadingSubtitleItems().length > 0),
    getSubtitleFetchState: overrides.getSubtitleFetchState ?? (() => state.clip.subtitleFetchState),
    getNoSubtitleReason: overrides.getNoSubtitleReason ?? (() => state.clip.noSubtitleReason),
    clearOfflineModelRequiredReason:
      overrides.clearOfflineModelRequiredReason ??
      (() => {
        if (clipState.noSubtitleReason === "asr-offline-model-required") {
          clipState.setNoSubtitleReason(null);
          clipState.setNoSubtitleDetail("");
        }
      }),
    notifyHostRefresh:
      overrides.notifyHostRefresh ??
      (() => {
        notifyReaderPresenter({ kind: "rerender" });
      }),
    supportsAsr: overrides.supportsAsr ?? (() => getSiteCapabilities(state.clip.site).supportsAsr)
  };
}

function formatMb(bytes: number): string {
  return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  return bps >= 1024 * 1024 ? `${(bps / (1024 * 1024)).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
}

function emitBannerStatusChanged(modelId: string): void {
  contentEventBus.emit("offline-asr:status-changed", {
    modelId,
    source: "banner"
  });
}

function clearStaleOfflineModelRequiredReason(deps: ResolvedBannerDeps): void {
  if (deps.getNoSubtitleReason() !== "asr-offline-model-required") {
    return;
  }
  deps.clearOfflineModelRequiredReason();
  deps.notifyHostRefresh();
}

export function bindOfflineAsrBannerBus(): void {
  if (unsubscribeStatusChanged) {
    return;
  }
  unsubscribeStatusChanged = contentEventBus.on("offline-asr:status-changed", (event) => {
    if (event?.source === "banner" || (event?.modelId && event.modelId !== SENSEVOICE_SMALL_INT8_MODEL_ID)) {
      return;
    }
    const deps = bannerState?.deps;
    if (deps) {
      if (
        deps.supportsAsr() &&
        !deps.isTranscribing() &&
        !deps.hasSubtitles() &&
        deps.getSubtitleFetchState() === "empty"
      ) {
        void syncOfflineAsrBanner(deps);
      }
      return;
    }
    if (
      state.reader.readingViewOpen &&
      state.clip.subtitleFetchState === "empty" &&
      getReadingSubtitleItems().length === 0 &&
      !isReaderTranscribing()
    ) {
      void syncOfflineAsrBanner();
    }
  });
}

function ensureReadingOfflineAsrBanner(): HTMLElement | null {
  const existing = activeById(READING_OFFLINE_ASR_BANNER_ID);
  if (existing) {
    ensureOfflineAsrStyles();
    bindBannerEvents(existing);
    return existing;
  }
  const tabBody = activeById(ids.readingTabBodySubtitle);
  if (!tabBody) {
    return null;
  }
  const doc = resolveCreationDocument(tabBody);
  ensureOfflineAsrStyles();
  const aside = doc.createElement("aside");
  aside.id = READING_OFFLINE_ASR_BANNER_ID;
  aside.className = "biliscript-reading-asr-banner biliscript-reading-offline-asr-banner";
  aside.setAttribute("role", "status");
  aside.setAttribute("aria-live", "polite");
  aside.hidden = true;
  const transcribeBanner = activeById(ids.readingTranscribeBanner);
  if (transcribeBanner && transcribeBanner.parentNode === tabBody) {
    tabBody.insertBefore(aside, transcribeBanner);
  } else {
    tabBody.prepend(aside);
  }
  bindBannerEvents(aside);
  return aside;
}

function disconnectProgressPort(): void {
  if (!bannerState) return;
  const abort = bannerState.portAbort;
  bannerState.portAbort = null;
  bannerState.portOpening = false;
  abort?.abort();
  const port = bannerState.port;
  bannerState.port = null;
  port?.close();
}

export function isOfflineAsrBannerVisible(): boolean {
  const banner = activeById(READING_OFFLINE_ASR_BANNER_ID);
  return Boolean(banner && !banner.hidden);
}

function syncSuppressedManualAsrAction(suppress: boolean): void {
  const listEl = activeById(ids.readingSubtitleList);
  if (!listEl) {
    return;
  }
  const btn = listEl.querySelector<HTMLButtonElement>('[data-subtitle-action="manual-asr"]');
  if (!btn) {
    return;
  }
  if (suppress) {
    btn.hidden = true;
    btn.dataset.offlineAsrSuppressed = "1";
  } else if (btn.dataset.offlineAsrSuppressed === "1") {
    btn.hidden = false;
    delete btn.dataset.offlineAsrSuppressed;
  }
}

function hideBanner(banner: HTMLElement | null, immediate = false): void {
  if (banner) {
    collapseBanner(banner, { immediate });
  }
  syncSuppressedManualAsrAction(false);
}

function handleDownloadReady(): void {
  const stateRef = getBannerState();
  disconnectProgressPort();
  hideBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
  emitBannerStatusChanged(stateRef.spec.id);
  const deps = stateRef.deps;
  const shouldStart =
    stateRef.autoStartOnReady &&
    !stateRef.cancelledByUser &&
    deps !== null &&
    deps.getVideoKey() === stateRef.targetVideoKey &&
    deps.getFetchRunId() === stateRef.targetRunId &&
    !deps.hasSubtitles() &&
    !deps.isTranscribing();
  stateRef.autoStartOnReady = false;
  stateRef.busy = false;
  if (shouldStart && deps !== null) {
    void Promise.resolve(deps.startTranscribe({ runId: stateRef.targetRunId })).catch(() => {});
    return;
  }
  if (deps !== null) {
    clearStaleOfflineModelRequiredReason(deps);
  }
}

async function recoverBannerAfterPortDisconnect(
  stateRef: OfflineBannerControllerState
): Promise<void> {
  const deps = stateRef.deps;
  const seq = ++stateRef.syncSeq;
  if (deps) {
    try {
      const res = await deps.sendModelOp({
        type: "offline-asr-model",
        op: "status",
        modelId: stateRef.spec.id
      });
      if (bannerState !== stateRef || seq !== stateRef.syncSeq) {
        return;
      }
      if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
        stateRef.snapshot = res.status;
        if (res.status.phase !== "not-installed") {
          stateRef.selectedSource = res.status.sourceId;
        }
        if (res.status.phase === "ready") {
          handleDownloadReady();
          return;
        }
        if (res.status.phase === "downloading" || res.status.phase === "verifying") {
          stateRef.busy = false;
          ensureProgressPort();
          renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
          return;
        }
        stateRef.busy = false;
        stateRef.autoStartOnReady = false;
        stateRef.localError =
          res.status.phase === "error"
            ? res.status.error || "下载连接已中断，请重试"
            : "下载连接已中断，请重试";
        renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
        return;
      }
    } catch {
      if (bannerState !== stateRef || seq !== stateRef.syncSeq) {
        return;
      }
    }
  }
  stateRef.busy = false;
  stateRef.autoStartOnReady = false;
  stateRef.snapshot = {
    ...defaultSnapshot(stateRef.spec),
    sourceId: stateRef.selectedSource,
    phase: "error",
    error: "下载连接已中断，请重试"
  };
  stateRef.localError = "下载连接已中断，请重试";
  renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
}

function showBannerProgressError(stateRef: OfflineBannerControllerState): void {
  stateRef.busy = false;
  stateRef.autoStartOnReady = false;
  stateRef.snapshot = {
    ...defaultSnapshot(stateRef.spec),
    sourceId: stateRef.selectedSource,
    phase: "error",
    error: "下载连接已中断，请重试"
  };
  stateRef.localError = "下载连接已中断，请重试";
  renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
}

function ensureProgressPort(): void {
  const stateRef = getBannerState();
  if (stateRef.port || stateRef.portOpening) return;
  const deps = stateRef.deps;
  if (!deps) return;
  stateRef.portOpening = true;
  const abort = new AbortController();
  stateRef.portAbort = abort;
  void openProgressConnection(deps.connectProgressPort, abort.signal).then(
    (connection) => {
      if (stateRef.portAbort !== abort) {
        connection?.close();
        return;
      }
      stateRef.portAbort = null;
      stateRef.portOpening = false;
      if (!connection) return;
      if (bannerState !== stateRef) {
        connection.close();
        return;
      }
      stateRef.port = connection;
      const isCurrent = (): boolean => bannerState === stateRef && stateRef.port === connection;
      connection.onMessage((rawMessage: unknown) => {
        if (!isCurrent() || !isOfflineAsrModelPortEvent(rawMessage)) return;
        if (rawMessage.status.modelId !== stateRef.spec.id) return;
        stateRef.localError = "";
        stateRef.snapshot = rawMessage.status;
        stateRef.selectedSource = rawMessage.status.sourceId;
        if (rawMessage.status.phase === "ready") {
          handleDownloadReady();
          return;
        }
        if (rawMessage.status.phase === "error" || rawMessage.status.phase === "not-installed") {
          stateRef.autoStartOnReady = false;
          stateRef.busy = false;
          disconnectProgressPort();
        }
        renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
      });
      connection.onDisconnect(() => {
        if (!isCurrent()) return;
        stateRef.port = null;
        if (stateRef.snapshot.phase !== "downloading" && stateRef.snapshot.phase !== "verifying") {
          return;
        }
        void recoverBannerAfterPortDisconnect(stateRef);
      });
    },
    () => {
      if (stateRef.portAbort !== abort) return;
      stateRef.portAbort = null;
      stateRef.portOpening = false;
      if (bannerState !== stateRef || abort.signal.aborted) return;
      showBannerProgressError(stateRef);
    }
  );
}

function renderBanner(banner: HTMLElement | null): void {
  if (!banner) return;
  const { spec, snapshot, selectedSource, localError, busy } = getBannerState();
  const phase = snapshot.phase;
  const effectiveError = localError || (phase === "error" ? snapshot.error || "下载失败，请稍后重试" : "");
  const percent = Math.round(Math.max(0, Math.min(1, snapshot.progress)) * 100);
  const approxMb = Math.round(spec.totalBytes / (1024 * 1024));
  const wasOpen = isBannerVisuallyOpen(banner);
  const prevTitle = banner.querySelector<HTMLElement>(".biliscript-reading-asr-title")?.textContent ?? "";
  const prevError = banner.querySelector<HTMLElement>(".biliscript-reading-offline-asr-error")?.textContent ?? "";
  banner.dataset.phase = phase;

  if (phase === "downloading") {
    const speedText = formatSpeed(snapshot.speedBytesPerSec);
    const bytesText = `${formatMb(snapshot.downloadedBytes)} / ${formatMb(snapshot.totalBytes)}`;
    const leftText = speedText ? `${bytesText} · ${speedText}` : bytesText;
    banner.innerHTML = `<div class="biliscript-reading-asr-banner-inner biliscript-reading-offline-asr-inner">
      <div class="biliscript-reading-asr-title">正在下载离线语音模型…</div>
      <div class="biliscript-reading-asr-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><div class="biliscript-reading-asr-fill is-determinate" data-determinate="true" style="width:${percent}%"></div></div>
      <div class="biliscript-reading-asr-foot"><span>${escapeHtml(leftText)}</span><span>${percent}%</span></div>
      <div class="biliscript-reading-offline-asr-actions">
        <button type="button" class="biliscript-reading-mini-btn" data-offline-asr-action="cancel"${busy ? ' disabled aria-busy="true"' : ""}>${busy ? "取消中…" : "取消"}</button>
      </div>
    </div>`;
  } else if (phase === "verifying") {
    banner.innerHTML = `<div class="biliscript-reading-asr-banner-inner biliscript-reading-offline-asr-inner">
      <div class="biliscript-reading-asr-title">正在校验离线语音模型…</div>
      <div class="biliscript-reading-asr-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100"><div class="biliscript-reading-asr-fill is-determinate" data-determinate="true" style="width:100%"></div></div>
      <div class="biliscript-reading-asr-foot"><span>校验文件完整性…</span><span>100%</span></div>
      <div class="biliscript-reading-offline-asr-actions">
        <button type="button" class="biliscript-reading-mini-btn" disabled aria-busy="true">校验中…</button>
      </div>
    </div>`;
  } else if (phase === "error") {
    const alt = getAlternateOfflineModelSource(spec, selectedSource);
    const altBtn = alt
      ? `<button type="button" class="biliscript-reading-mini-btn" data-offline-asr-action="switch-source"${busy ? ' disabled aria-busy="true"' : ""}>切换 ${escapeHtml(getOfflineModelSource(spec, alt).label)} 重试</button>`
      : "";
    banner.innerHTML = `<div class="biliscript-reading-asr-banner-inner biliscript-reading-offline-asr-inner">
      <div class="biliscript-reading-asr-title">离线语音模型下载失败</div>
      <div class="biliscript-reading-offline-asr-error" role="alert">${escapeHtml(effectiveError)}</div>
      <div class="biliscript-reading-offline-asr-actions">
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-offline-asr-action="retry"${busy ? ' disabled aria-busy="true"' : ""}>${busy ? "重试中…" : "重试下载并转写"}</button>
        ${altBtn}
      </div>
    </div>`;
  } else {
    const errorHtml = effectiveError
      ? `<div class="biliscript-reading-offline-asr-error" role="alert">${escapeHtml(effectiveError)}</div>`
      : "";
    banner.innerHTML = `<div class="biliscript-reading-asr-banner-inner biliscript-reading-offline-asr-inner">
      <div class="biliscript-reading-asr-title">需先下载离线语音模型（约 ${approxMb} MB）</div>
      ${errorHtml}
      <div class="biliscript-reading-offline-asr-actions">
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-offline-asr-action="download"${busy ? ' disabled aria-busy="true"' : ""}>${busy ? "请求权限…" : "立即下载并转写"}</button>
      </div>
    </div>`;
  }

  if (wasOpen) {
    const nextTitleEl = banner.querySelector<HTMLElement>(".biliscript-reading-asr-title");
    if (nextTitleEl && nextTitleEl.textContent !== prevTitle) {
      animateBannerTextCrossFade(nextTitleEl);
    }
    const nextErrorEl = banner.querySelector<HTMLElement>(".biliscript-reading-offline-asr-error");
    if (nextErrorEl && nextErrorEl.textContent !== prevError) {
      animateBannerTextCrossFade(nextErrorEl);
    }
  }
}

function startDownloadFromSource(sourceId: OfflineModelSourceId): void {
  const stateRef = getBannerState();
  const deps = stateRef.deps;
  if (!deps || stateRef.busy) return;
  const spec = stateRef.spec;
  const permissionPromise = deps.requestOrigins([
    ...getOfflineModelSourcePermissionOrigins(spec, sourceId)
  ]);

  stateRef.selectedSource = sourceId;
  stateRef.targetVideoKey = deps.getVideoKey();
  stateRef.targetRunId = deps.getFetchRunId();
  stateRef.autoStartOnReady = true;
  stateRef.cancelledByUser = false;
  stateRef.localError = "";
  stateRef.busy = true;
  renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));

  void (async () => {
    try {
      const perm = await permissionPromise;
      if (!perm.ok) {
        stateRef.autoStartOnReady = false;
        stateRef.localError = perm.error || "未授予模型下载域名权限，已中止下载";
        return;
      }
      const res = await deps.sendModelOp({
        type: "offline-asr-model",
        op: "download",
        modelId: spec.id,
        sourceId,
        allowFallback: true
      });
      if (!res?.ok || !isOfflineModelStatusSnapshot(res.status)) {
        stateRef.autoStartOnReady = false;
        stateRef.localError = (!res?.ok ? res?.error : undefined) || "启动离线模型下载失败";
        return;
      }
      stateRef.snapshot = res.status;
      stateRef.selectedSource = res.status.sourceId;
      if (res.status.phase === "ready") {
        handleDownloadReady();
        return;
      }
      if (res.status.phase === "downloading" || res.status.phase === "verifying") {
        ensureProgressPort();
        emitBannerStatusChanged(spec.id);
        return;
      }
      if (res.status.phase === "error") {
        stateRef.autoStartOnReady = false;
      }
      emitBannerStatusChanged(spec.id);
    } catch (error) {
      stateRef.autoStartOnReady = false;
      stateRef.localError = readErrorMessage(error, "启动离线模型下载失败");
    } finally {
      stateRef.busy = false;
      if (stateRef.snapshot.phase !== "ready") {
        renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
      }
    }
  })();
}

function cancelDownload(): void {
  const stateRef = getBannerState();
  const deps = stateRef.deps;
  if (!deps || stateRef.busy) return;
  stateRef.autoStartOnReady = false;
  stateRef.cancelledByUser = true;
  stateRef.localError = "";
  stateRef.busy = true;
  renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));

  void (async () => {
    try {
      const res = await deps.sendModelOp({
        type: "offline-asr-model",
        op: "cancel",
        modelId: stateRef.spec.id
      });
      disconnectProgressPort();
      if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
        stateRef.snapshot = res.status;
        emitBannerStatusChanged(stateRef.spec.id);
      } else {
        stateRef.snapshot = defaultSnapshot(stateRef.spec);
        stateRef.localError = (!res?.ok ? res?.error : undefined) || "取消下载失败";
      }
    } catch (error) {
      disconnectProgressPort();
      stateRef.snapshot = defaultSnapshot(stateRef.spec);
      stateRef.localError = readErrorMessage(error, "取消下载失败");
    } finally {
      stateRef.busy = false;
      renderBanner(activeById(READING_OFFLINE_ASR_BANNER_ID));
    }
  })();
}

function bindBannerEvents(banner: HTMLElement): void {
  const bound = getBoundBannerNodes();
  if (bound.has(banner)) return;
  bound.add(banner);
  banner.addEventListener("click", (event) => {
    const actionNode = isElementNode(event.target)
      ? event.target.closest<HTMLElement>("[data-offline-asr-action]")
      : null;
    if (!actionNode) return;
    const action = actionNode.dataset.offlineAsrAction;
    if (action === "download" || action === "retry") {
      event.preventDefault();
      event.stopPropagation();
      startDownloadFromSource(getBannerState().selectedSource);
      return;
    }
    if (action === "switch-source") {
      event.preventDefault();
      event.stopPropagation();
      const current = getBannerState();
      const alt = getAlternateOfflineModelSource(current.spec, current.selectedSource);
      if (alt) {
        startDownloadFromSource(alt);
      }
      return;
    }
    if (action === "cancel") {
      event.preventDefault();
      event.stopPropagation();
      cancelDownload();
    }
  });
}

export async function syncOfflineAsrBanner(
  depsInput: SyncOfflineAsrBannerDeps = {}
): Promise<boolean> {
  bindOfflineAsrBannerBus();
  const stateRef = getBannerState();
  const deps = resolveDeps(depsInput);
  stateRef.deps = deps;
  const banner = ensureReadingOfflineAsrBanner();
  if (!banner) {
    return false;
  }
  if (!deps.supportsAsr() || deps.isTranscribing() || deps.hasSubtitles()) {
    hideBanner(banner);
    if (stateRef.snapshot.phase !== "downloading" && stateRef.snapshot.phase !== "verifying") {
      disconnectProgressPort();
    }
    return false;
  }
  if (deps.getSubtitleFetchState() !== "empty") {
    hideBanner(banner);
    return false;
  }

  const seq = ++stateRef.syncSeq;
  let runtime: ActiveAsrRuntimeState;
  try {
    const settings = await deps.readSettings();
    runtime = await deps.resolveRuntime({ getSettings: async () => settings });
  } catch {
    if (seq === stateRef.syncSeq) {
      hideBanner(banner);
    }
    return false;
  }
  if (seq !== stateRef.syncSeq) {
    return false;
  }
  if (!isBuiltinOfflineAsrProvider(runtime.activeProvider)) {
    hideBanner(banner);
    disconnectProgressPort();
    clearStaleOfflineModelRequiredReason(deps);
    return false;
  }

  const modelId = resolveOfflineModelId(runtime.activeProvider?.model);
  const spec = getOfflineModelSpec(modelId) ?? SENSEVOICE_SMALL_INT8_SPEC;
  stateRef.spec = spec;

  const reason = deps.getNoSubtitleReason();
  try {
    const res = await deps.sendModelOp({
      type: "offline-asr-model",
      op: "status",
      modelId: spec.id
    });
    if (seq !== stateRef.syncSeq) {
      return false;
    }
    if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
      stateRef.snapshot = res.status;
      if (res.status.phase !== "not-installed") {
        stateRef.selectedSource = res.status.sourceId;
      }
      if (res.status.phase === "ready") {
        hideBanner(banner);
        disconnectProgressPort();
        clearStaleOfflineModelRequiredReason(deps);
        return false;
      }
    } else if (reason === "asr-offline-model-required") {
      stateRef.snapshot = defaultSnapshot(spec);
    } else {
      hideBanner(banner);
      return false;
    }
  } catch {
    if (seq !== stateRef.syncSeq) {
      return false;
    }
    if (reason === "asr-offline-model-required") {
      stateRef.snapshot = defaultSnapshot(spec);
    } else {
      hideBanner(banner);
      return false;
    }
  }

  const shouldDisplay =
    reason === "asr-offline-model-required" ||
    stateRef.snapshot.phase === "downloading" ||
    stateRef.snapshot.phase === "verifying" ||
    stateRef.snapshot.phase === "error" ||
    reason === "asr-disabled" ||
    reason === "youtube-no-subtitles" ||
    reason === "youtube-captions-unavailable" ||
    reason === null;
  if (!shouldDisplay) {
    hideBanner(banner);
    return false;
  }

  if (stateRef.snapshot.phase === "downloading" || stateRef.snapshot.phase === "verifying") {
    ensureProgressPort();
  } else {
    disconnectProgressPort();
  }
  renderBanner(banner);
  if (!isBannerVisuallyOpen(banner)) {
    expandBanner(banner);
  }
  syncSuppressedManualAsrAction(true);
  return true;
}

export function resetOfflineAsrBannerState(): void {
  unsubscribeStatusChanged?.();
  unsubscribeStatusChanged = null;
  disconnectProgressPort();
  hideBanner(activeById(READING_OFFLINE_ASR_BANNER_ID), true);
  bannerState = null;
}
