import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { BUILTIN_OFFLINE_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOfflineAsrModelPortEvent,
  isOfflineModelStatusSnapshot,
  type OfflineAsrModelMessage,
  type OfflineAsrModelResponse,
  type OfflineModelStatusSnapshot
} from "../asr/offline-model-protocol.js";
import {
  OCR_MODEL_ID,
  getAlternateOfflineModelSource,
  getOfflineModelSource,
  getOfflineModelSourcePermissionOrigins,
  getOfflineModelSpec,
  isOfflineModelSourceId,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "../asr/offline-model-registry.js";
import { testAsrConnection, type AsrProbeResult } from "../asr/provider-test.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  OffscreenPortAckError,
  OffscreenPortClientError,
  openOffscreenPort,
  waitForOffscreenPortAck,
  type OffscreenPortConnection
} from "../core/offscreen-port-client.js";
import { isOffscreenPortAckFrame } from "../core/offscreen-port-protocol.js";
import { ensureCustomSelectStyles, ensureOfflineAsrStyles } from "../shared/style-injector.js";
import {
  initCustomSelect,
  setCustomSelectState,
  setCustomSelectValue
} from "@biliscript/reader/ui/custom-select";
import { activeById } from "@biliscript/reader/shared/active-host";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { confirmDialog, isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";

export interface OfflineAsrModelPanelOptions {
  readonly container: HTMLElement;
  readonly insertBefore?: Element | null;
  readonly modelId?: string;
  readonly layout?: "settings" | "compact";
  readonly primaryActionLabel?: string;
  readonly readyActionLabel?: string;
  readonly onReadyAction?: () => void;
  readonly onDownloadReady?: () => void;
  readonly onStatus?: (message: string, isError?: boolean) => void;
  readonly requestOrigins?: (origins: string[]) => Promise<{ ok: boolean; error?: string }>;
  readonly sendModelOp?: (
    message: OfflineAsrModelMessage
  ) => Promise<OfflineAsrModelResponse | null | undefined>;
  readonly probeModel?: (modelId: string) => Promise<AsrProbeResult>;
  readonly connectProgressPort?: () => chrome.runtime.Port | null;
}

export interface OfflineAsrModelPanelController {
  readonly element: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

function formatMb(bytes: number): string {
  return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  return bps >= 1024 * 1024 ? `${(bps / (1024 * 1024)).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
}

function formatBackend(snapshot: OfflineModelStatusSnapshot): string {
  if (typeof snapshot.wasmThreads === "number" && snapshot.wasmThreads > 1) {
    return `WASM 多线程 (CPU · ${snapshot.wasmThreads} 线程)`;
  }
  if (snapshot.wasmThreads === 1) {
    return "WASM 单线程 (CPU)";
  }
  return snapshot.activeBackend === "wasm" ? "WASM (CPU)" : "待运行检测";
}

type ProgressPortConnection = Pick<OffscreenPortConnection, "onMessage" | "onDisconnect" | "close">;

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

export function mountOfflineAsrModelPanel(
  options: OfflineAsrModelPanelOptions
): OfflineAsrModelPanelController {
  const maybeSpec = getOfflineModelSpec(options.modelId);
  if (!maybeSpec) {
    throw new Error("未找到离线模型配置");
  }
  const spec: OfflineModelSpec = maybeSpec;
  const isOcr = spec.id === OCR_MODEL_ID;
  const isCompact = options.layout === "compact";
  const readyMessage = isOcr ? "画面字幕模型已就绪" : "离线语音模型已下载就绪";
  const formatSize = isOcr ? (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB` : formatMb;
  const requestOrigins = options.requestOrigins ?? requestProviderOriginsViaBackground;
  const sendModelOp =
    options.sendModelOp ?? ((message: OfflineAsrModelMessage) => sendRuntimeMessage(message));
  const probeModel =
    options.probeModel ??
    ((modelId: string) =>
      testAsrConnection({
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline",
        baseUrl: "",
        model: modelId
      }));

  const doc = options.container.ownerDocument;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };

  ensureOfflineAsrStyles();
  ensureCustomSelectStyles();

  const section = mk(
    "section",
    isCompact
      ? isOcr
        ? "offline-ocr-model offline-model-compact"
        : "offline-asr-model offline-model-compact"
      : isOcr
        ? "offline-ocr-model biliscript-set-card"
        : "biliscript-set-group"
  );
  section.dataset.settingsSection = isOcr ? "offline-ocr-model" : "offline-asr-model";
  if (isCompact) {
    section.dataset.layout = "compact";
  } else if (isOcr) {
    section.dataset.searchIgnore = "true";
  } else {
    section.dataset.settingKey = "asr.offlineModel";
  }

  const statusBadge = mk("span", "biliscript-entry-summary-text offline-asr-status");
  statusBadge.setAttribute("role", "status");
  const statusRow = mk("div", "biliscript-set-row");
  statusRow.append(mk("span", "biliscript-set-label", spec.name), statusBadge);

  const backendValue = mk("span", "biliscript-entry-summary-text offline-asr-backend");
  const backendRow = mk("div", "biliscript-set-row");
  backendRow.append(mk("span", "biliscript-set-label", "运行后端"), backendValue);

  const sourceSelect = mk("select", "biliscript-set-select");
  sourceSelect.setAttribute("aria-label", "离线模型下载源");
  for (const sourceId of spec.fallbackOrder) {
    const opt = mk("option", "", getOfflineModelSource(spec, sourceId).label);
    opt.value = sourceId;
    sourceSelect.appendChild(opt);
  }
  sourceSelect.value = spec.defaultSource;
  const sourceRow = mk("div", isCompact ? "offline-model-compact-source" : "biliscript-set-row");
  if (isCompact) {
    sourceRow.append(sourceSelect);
  } else {
    sourceRow.append(mk("span", "biliscript-set-label", "下载源"), sourceSelect);
  }
  initCustomSelect(sourceSelect, "custom-select-wrapper");

  const progressLabel = mk("span");
  const progressPercent = mk("span");
  const progressMeta = mk("div", "offline-asr-meta");
  progressMeta.append(progressLabel, progressPercent);
  const progressFill = mk("div", "offline-asr-fill");
  const progressTrack = mk("div", "offline-asr-bar");
  progressTrack.setAttribute("role", "progressbar");
  progressTrack.setAttribute("aria-label", `${spec.name} 下载进度`);
  progressTrack.setAttribute("aria-valuemin", "0");
  progressTrack.setAttribute("aria-valuemax", "100");
  progressTrack.setAttribute("aria-valuenow", "0");
  progressTrack.appendChild(progressFill);
  const progressRow = mk("div", isCompact ? "offline-model-compact-progress" : "biliscript-set-row biliscript-set-row-stack");
  progressRow.hidden = true;
  progressRow.append(progressMeta, progressTrack);

  const noticeText = mk("span", "biliscript-set-row-sub offline-asr-ok");
  noticeText.setAttribute("role", "status");
  noticeText.hidden = true;

  const errorText = mk("span", isCompact ? "offline-model-compact-error offline-asr-err" : "biliscript-set-row-sub offline-asr-err");
  errorText.setAttribute("role", "alert");
  const errorRow = isCompact ? errorText : mk("div", "biliscript-set-row biliscript-set-row-stack");
  errorRow.hidden = true;
  if (!isCompact) {
    errorRow.appendChild(errorText);
  }

  const primaryBtn = mk(
    "button",
    isCompact ? "biliscript-reading-mini-btn is-primary offline-model-compact-primary" : "add-property-btn"
  );
  primaryBtn.type = "button";
  const secondaryBtn = mk("button", "add-property-btn");
  secondaryBtn.type = "button";
  secondaryBtn.hidden = true;
  const actionRow = mk("div", isCompact ? "offline-model-compact-controls" : "biliscript-set-row offline-asr-act");
  if (isCompact) {
    actionRow.append(sourceRow, primaryBtn);
    section.append(errorRow, progressRow, actionRow);
  } else {
    actionRow.append(noticeText, primaryBtn, secondaryBtn);
    const rowHost = isOcr ? section : mk("div", "biliscript-set-card");
    rowHost.append(statusRow, backendRow, sourceRow, progressRow, errorRow, actionRow);
    if (!isOcr) {
      section.append(mk("div", "biliscript-set-h", "离线语音模型"), rowHost);
    }
  }

  if (options.insertBefore && options.insertBefore.parentNode === options.container) {
    options.container.insertBefore(section, options.insertBefore);
  } else {
    options.container.appendChild(section);
  }

  let disposed = false;
  let busyOp: "download" | "download-alt" | "cancel" | "delete" | "probe" | null = null;
  let confirmingDelete = false;
  let autoStartOnReady = false;
  let emittingSelfStatus = false;
  let selectedSource: OfflineModelSourceId = spec.defaultSource;
  let snapshot: OfflineModelStatusSnapshot = defaultSnapshot(spec);
  let localNotice = "";
  let localError = "";
  let progressPort: ProgressPortConnection | null = null;
  let progressAbort: AbortController | null = null;
  let progressOpening = false;
  let refreshSeq = 0;

  function triggerDownloadReadyIfPending(): void {
    if (!autoStartOnReady || disposed) return;
    autoStartOnReady = false;
    options.onDownloadReady?.();
  }

  function disconnectPort(): void {
    const abort = progressAbort;
    progressAbort = null;
    progressOpening = false;
    abort?.abort();
    const port = progressPort;
    progressPort = null;
    port?.close();
  }

  function emitStatusChanged(): void {
    emittingSelfStatus = true;
    try {
      contentEventBus.emit("offline-asr:status-changed", {
        modelId: spec.id,
        source: "panel"
      });
    } finally {
      emittingSelfStatus = false;
    }
  }

  async function recoverAfterPortDisconnect(): Promise<void> {
    const seq = ++refreshSeq;
    try {
      const res = await sendModelOp({ type: "offline-asr-model", op: "status", modelId: spec.id });
      if (disposed || seq !== refreshSeq) return;
      if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
        snapshot = res.status;
        if (snapshot.phase !== "not-installed") selectedSource = snapshot.sourceId;
        busyOp = null;
        if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
          ensureProgressPort();
          render();
          return;
        }
        if (snapshot.phase === "ready") {
          localError = "";
          options.onStatus?.(readyMessage);
          emitStatusChanged();
          render();
          triggerDownloadReadyIfPending();
          return;
        } else {
          autoStartOnReady = false;
          localError =
            snapshot.phase === "error"
              ? snapshot.error || "下载连接已中断，请重试"
              : "下载连接已中断，请重试";
          options.onStatus?.(localError, true);
        }
        render();
        return;
      }
    } catch {
      if (disposed || seq !== refreshSeq) return;
    }
    busyOp = null;
    snapshot = {
      ...defaultSnapshot(spec),
      sourceId: selectedSource,
      phase: "error",
      error: "下载连接已中断，请重试"
    };
    localError = "下载连接已中断，请重试";
    options.onStatus?.(localError, true);
    render();
  }

  function showProgressConnectionError(): void {
    if (disposed) return;
    busyOp = null;
    snapshot = {
      ...defaultSnapshot(spec),
      sourceId: selectedSource,
      phase: "error",
      error: "下载连接已中断，请重试"
    };
    localError = "下载连接已中断，请重试";
    options.onStatus?.(localError, true);
    render();
  }

  function ensureProgressPort(): void {
    if (disposed || progressPort || progressOpening) return;
    progressOpening = true;
    const abort = new AbortController();
    progressAbort = abort;
    void openProgressConnection(options.connectProgressPort, abort.signal).then(
      (connection) => {
        if (progressAbort !== abort) {
          connection?.close();
          return;
        }
        progressAbort = null;
        progressOpening = false;
        if (!connection) return;
        if (disposed) {
          connection.close();
          return;
        }
        progressPort = connection;
        const isCurrent = (): boolean => !disposed && progressPort === connection;
        connection.onMessage((rawMessage: unknown) => {
          if (!isCurrent() || !isOfflineAsrModelPortEvent(rawMessage)) return;
          if (rawMessage.status.modelId !== spec.id) return;
          localError = "";
          snapshot = rawMessage.status;
          selectedSource = snapshot.sourceId;
          render();
          if (snapshot.phase === "ready") {
            options.onStatus?.(readyMessage);
            disconnectPort();
            emitStatusChanged();
            triggerDownloadReadyIfPending();
          } else if (snapshot.phase === "error") {
            autoStartOnReady = false;
            if (snapshot.error) options.onStatus?.(snapshot.error, true);
            disconnectPort();
          } else if (snapshot.phase === "not-installed") {
            autoStartOnReady = false;
            disconnectPort();
          }
        });
        connection.onDisconnect(() => {
          if (progressPort !== connection) return;
          progressPort = null;
          if (disposed) return;
          if (snapshot.phase !== "downloading" && snapshot.phase !== "verifying") return;
          void recoverAfterPortDisconnect();
        });
      },
      () => {
        if (progressAbort !== abort) return;
        progressAbort = null;
        progressOpening = false;
        if (disposed || abort.signal.aborted) return;
        showProgressConnectionError();
      }
    );
  }

  function render(): void {
    if (disposed) return;
    const busy = busyOp !== null;
    const phase = snapshot.phase;
    const effectiveError = localError || (phase === "error" ? snapshot.error ?? "下载失败" : "");
    section.dataset.phase = phase;
    statusBadge.dataset.phase = phase;
    backendValue.textContent = formatBackend(snapshot);
    backendValue.dataset.backend =
      snapshot.activeBackend ?? (typeof snapshot.wasmThreads === "number" ? "wasm" : "pending");
    setCustomSelectValue(sourceSelect, selectedSource);

    const percent = Math.round(Math.max(0, Math.min(1, snapshot.progress)) * 100);
    progressTrack.setAttribute("aria-valuenow", String(percent));
    progressFill.style.width = `${percent}%`;
    progressPercent.textContent = `${percent}%`;

    errorText.textContent = effectiveError;
    errorRow.hidden = !effectiveError;
    const effectiveNotice = effectiveError ? "" : localNotice;
    noticeText.textContent = effectiveNotice;
    noticeText.hidden = !effectiveNotice;
    secondaryBtn.hidden = true;
    secondaryBtn.disabled = busy;
    primaryBtn.disabled = busy;
    const primaryBusy = busyOp === "download" || busyOp === "cancel" || busyOp === "delete" || phase === "verifying";
    const secondaryBusy = busyOp === "probe" || busyOp === "download-alt";
    if (primaryBusy) {
      primaryBtn.setAttribute("aria-busy", "true");
    } else {
      primaryBtn.removeAttribute("aria-busy");
    }
    if (secondaryBusy) {
      secondaryBtn.setAttribute("aria-busy", "true");
    } else {
      secondaryBtn.removeAttribute("aria-busy");
    }
    delete primaryBtn.dataset.tone;

    switch (phase) {
      case "not-installed": {
        const estimateText = isOcr ? formatSize(spec.totalBytes) : `${Math.round(spec.totalBytes / (1024 * 1024))} MB`;
        statusBadge.textContent = `未下载（约 ${estimateText}）`;
        sourceRow.hidden = false;
        setCustomSelectState(sourceSelect, { disabled: busy, busy: false });
        progressRow.hidden = true;
        if (isCompact) {
          actionRow.classList.remove("is-end");
          primaryBtn.classList.add("is-primary");
          primaryBtn.classList.remove("biliscript-ocr-start");
          primaryBtn.hidden = false;
          primaryBtn.textContent = busyOp === "download" ? "请求权限…" : (options.primaryActionLabel ?? "下载模型");
        } else {
          primaryBtn.textContent = busyOp === "download" ? "请求权限…" : "下载模型";
        }
        break;
      }
      case "downloading": {
        statusBadge.textContent = "下载中";
        sourceRow.hidden = isCompact;
        setCustomSelectState(sourceSelect, { disabled: true, busy: false });
        progressRow.hidden = false;
        const speedText = formatSpeed(snapshot.speedBytesPerSec);
        const bytesText = `${formatSize(snapshot.downloadedBytes)} / ${formatSize(snapshot.totalBytes)}`;
        progressLabel.textContent = speedText ? `${bytesText} · ${speedText}` : bytesText;
        if (isCompact) {
          actionRow.classList.add("is-end");
          primaryBtn.classList.remove("is-primary", "biliscript-ocr-start");
          primaryBtn.hidden = false;
        }
        primaryBtn.textContent = busyOp === "cancel" ? "取消中…" : "取消下载";
        break;
      }
      case "verifying":
        statusBadge.textContent = "校验中";
        sourceRow.hidden = isCompact;
        setCustomSelectState(sourceSelect, { disabled: true, busy: false });
        progressRow.hidden = false;
        progressLabel.textContent = "校验文件完整性…";
        if (isCompact) {
          actionRow.classList.add("is-end");
          primaryBtn.classList.remove("is-primary", "biliscript-ocr-start");
          primaryBtn.hidden = false;
        }
        primaryBtn.textContent = "校验中…";
        primaryBtn.disabled = true;
        break;
      case "ready":
        statusBadge.textContent = `已就绪 · ${formatSize(snapshot.installedBytes || spec.totalBytes)}`;
        sourceRow.hidden = true;
        setCustomSelectState(sourceSelect, { disabled: false, busy: false });
        progressRow.hidden = true;
        if (isCompact) {
          actionRow.classList.add("is-end");
          primaryBtn.classList.add("is-primary", "biliscript-ocr-start");
          primaryBtn.hidden = !options.onReadyAction;
          primaryBtn.textContent = options.readyActionLabel ?? "开始识别";
        } else {
          primaryBtn.textContent = busyOp === "delete" ? "删除中…" : "删除本地模型";
          primaryBtn.dataset.tone = "danger";
          secondaryBtn.hidden = isOcr;
          secondaryBtn.textContent = busyOp === "probe" ? "检测中…" : "检测运行";
        }
        break;
      case "error": {
        statusBadge.textContent = "下载失败";
        sourceRow.hidden = false;
        setCustomSelectState(sourceSelect, { disabled: busy, busy: false });
        progressRow.hidden = true;
        if (isCompact) {
          actionRow.classList.remove("is-end");
          primaryBtn.classList.add("is-primary");
          primaryBtn.classList.remove("biliscript-ocr-start");
          primaryBtn.hidden = false;
          primaryBtn.textContent = busyOp === "download" ? "重试中…" : "重试下载";
        } else {
          primaryBtn.textContent = busyOp === "download" ? "重试中…" : "重试下载";
          const alt = getAlternateOfflineModelSource(spec, selectedSource);
          if (alt) {
            secondaryBtn.hidden = false;
            secondaryBtn.textContent =
              busyOp === "download-alt" ? "切换中…" : `切换至 ${getOfflineModelSource(spec, alt).label}`;
          }
        }
        break;
      }
      default: {
        const _exhaustive: never = phase;
        return _exhaustive;
      }
    }
  }

  async function runOp(
    op: NonNullable<typeof busyOp>,
    action: () => Promise<void>,
    fallbackError: string
  ): Promise<void> {
    if (disposed || busyOp !== null) return;
    busyOp = op;
    localNotice = "";
    localError = "";
    render();
    try {
      await action();
    } catch (error) {
      if (!disposed) {
        localError = readErrorMessage(error, fallbackError);
        options.onStatus?.(localError, true);
      }
    } finally {
      if (!disposed) {
        busyOp = null;
        render();
      }
    }
  }

  function startDownloadFromSource(
    sourceId: OfflineModelSourceId,
    op: "download" | "download-alt" = "download"
  ): Promise<void> {
    selectedSource = sourceId;
    if (options.onDownloadReady) autoStartOnReady = true;
    return runOp(op, async () => {
      const perm = await requestOrigins([...getOfflineModelSourcePermissionOrigins(spec, sourceId)]);
      if (disposed) return;
      if (!perm.ok) {
        autoStartOnReady = false;
        localError = perm.error || "未授予模型下载域名权限，已中止下载";
        render();
        options.onStatus?.(localError, true);
        return;
      }
      const res = await sendModelOp({
        type: "offline-asr-model",
        op: "download",
        modelId: spec.id,
        sourceId,
        allowFallback: true
      });
      if (disposed) return;
      if (!res?.ok || !isOfflineModelStatusSnapshot(res.status)) {
        autoStartOnReady = false;
        localError = (!res?.ok ? res?.error : undefined) || "启动离线模型下载失败";
        options.onStatus?.(localError, true);
        return;
      }
      snapshot = res.status;
      selectedSource = snapshot.sourceId;
      if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
        ensureProgressPort();
      } else if (snapshot.phase !== "ready") {
        autoStartOnReady = false;
      }
      emitStatusChanged();
      if (snapshot.phase === "ready") {
        render();
        triggerDownloadReadyIfPending();
      }
    }, "启动离线模型下载失败").catch(() => {
      autoStartOnReady = false;
    });
  }

  function sendSimpleOp(
    op: "cancel" | "delete",
    okText: string,
    errText: string,
    extra: Partial<OfflineAsrModelMessage> = {}
  ): Promise<void> {
    return runOp(op, async () => {
      const res = await sendModelOp({
        type: "offline-asr-model",
        op,
        modelId: spec.id,
        ...extra
      });
      if (disposed) return;
      if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
        snapshot = res.status;
        disconnectPort();
        options.onStatus?.(okText);
        emitStatusChanged();
      } else {
        localError = (!res?.ok ? res?.error : undefined) || errText;
        options.onStatus?.(localError, true);
      }
    }, errText);
  }

  function runProbe(): Promise<void> {
    return runOp("probe", async () => {
      const res = await probeModel(spec.id);
      if (disposed) return;
      try {
        const statusRes = await sendModelOp({
          type: "offline-asr-model",
          op: "status",
          modelId: spec.id
        });
        if (!disposed && statusRes?.ok && isOfflineModelStatusSnapshot(statusRes.status)) {
          snapshot = statusRes.status;
        }
      } catch {
      }
      if (disposed) return;
      emitStatusChanged();
      if (!res?.ok) {
        localError = res?.error || "离线模型运行检测失败";
        options.onStatus?.(localError, true);
        return;
      }
      localNotice = res.message || "离线模型运行检测通过";
      options.onStatus?.(localNotice);
    }, "离线模型运行检测失败");
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const seq = ++refreshSeq;
    try {
      const res = await sendModelOp({ type: "offline-asr-model", op: "status", modelId: spec.id });
      if (disposed || seq !== refreshSeq) return;
      if (res?.ok && isOfflineModelStatusSnapshot(res.status)) {
        snapshot = res.status;
        if (snapshot.phase !== "not-installed") selectedSource = snapshot.sourceId;
        if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
          ensureProgressPort();
        } else {
          disconnectPort();
        }
      }
    } catch {
    }
    if (!disposed && seq === refreshSeq) render();
  }

  sourceSelect.addEventListener("change", () => {
    if (isOfflineModelSourceId(sourceSelect.value)) {
      selectedSource = sourceSelect.value;
      localError = "";
      render();
    }
  });

  async function confirmAndDeleteModel(): Promise<void> {
    if (disposed || busyOp !== null || snapshot.phase !== "ready" || confirmingDelete || isConfirmDialogOpen()) {
      return;
    }
    confirmingDelete = true;
    const sizeText = formatSize(snapshot.installedBytes || spec.totalBytes);
    const mountHost =
      activeById(ids.readingView) ?? doc.getElementById(ids.readingView) ?? doc.body ?? undefined;
    let confirmed = false;
    try {
      confirmed = await confirmDialog({
        title: isOcr ? "删除画面字幕模型" : "删除离线语音模型",
        message: isOcr
          ? `确定要删除本机画面字幕模型（约 ${sizeText}）吗？将删除本地模型文件，重新启用需重新下载。`
          : `确定要删除本机离线语音模型（约 ${sizeText}）吗？将删除本地模型文件，重新启用需重新下载。`,
        confirmText: "删除模型",
        danger: true,
        ...(mountHost ? { mountHost } : {})
      });
    } finally {
      confirmingDelete = false;
    }
    if (!confirmed || disposed || busyOp !== null || snapshot.phase !== "ready") {
      return;
    }
    await sendSimpleOp(
      "delete",
      isOcr ? "已删除画面字幕模型" : "已删除本地离线语音模型",
      "删除本地模型失败"
    );
  }

  primaryBtn.addEventListener("click", () => {
    if (snapshot.phase === "downloading") {
      autoStartOnReady = false;
      void sendSimpleOp("cancel", "已取消离线模型下载", "取消下载失败");
    } else if (snapshot.phase === "ready") {
      if (isCompact) {
        options.onReadyAction?.();
      } else {
        void confirmAndDeleteModel();
      }
    } else if (snapshot.phase === "not-installed" || snapshot.phase === "error") {
      void startDownloadFromSource(selectedSource);
    }
  });

  secondaryBtn.addEventListener("click", () => {
    if (snapshot.phase === "ready") {
      void runProbe();
      return;
    }
    const alt = getAlternateOfflineModelSource(spec, selectedSource);
    if (alt) void startDownloadFromSource(alt, "download-alt");
  });

  const unsubStatusChanged = contentEventBus.on("offline-asr:status-changed", (event) => {
    if (disposed || emittingSelfStatus) return;
    if (!isOcr && event?.source === "panel") return;
    if (event?.modelId && event.modelId !== spec.id) return;
    void refresh();
  });

  render();

  return {
    element: section,
    refresh,
    dispose() {
      disposed = true;
      refreshSeq += 1;
      unsubStatusChanged();
      disconnectPort();
      section.remove();
    }
  };
}
