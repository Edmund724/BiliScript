import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOfflineAsrModelPortEvent,
  type OfflineAsrModelMessage,
  type OfflineAsrModelResponse,
  type OfflineModelStatusSnapshot
} from "../asr/offline-model-protocol.js";
import {
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  getAlternateOfflineModelSource,
  getOfflineModelSourcePermissionOrigins,
  getOfflineModelSpec,
  isOfflineModelSourceId,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "../asr/offline-model-registry.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";

export interface OfflineAsrModelPanelOptions {
  readonly container: HTMLElement;
  readonly insertBefore?: Element | null;
  readonly modelId?: string;
  readonly onStatus?: (message: string, isError?: boolean) => void;
  readonly requestOrigins?: (origins: string[]) => Promise<{ ok: boolean; error?: string }>;
  readonly sendModelOp?: (
    message: OfflineAsrModelMessage
  ) => Promise<OfflineAsrModelResponse | null | undefined>;
  readonly connectProgressPort?: () => chrome.runtime.Port | null;
}

export interface OfflineAsrModelPanelController {
  readonly element: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

const OFFLINE_ASR_STYLE_ID = "biliscript-offline-asr-model-styles" as const;
const OFFLINE_ASR_STYLE_TEXT = `@scope (#biliscript-reading-view){.offline-asr-status,.offline-asr-meta{font-variant-numeric:tabular-nums}.offline-asr-meta{display:flex;justify-content:space-between;font-size:var(--biliscript-font-size-sm);color:var(--biliscript-reader-muted)}.offline-asr-bar,.offline-asr-fill{border-radius:var(--biliscript-radius-pill)}.offline-asr-bar{height:6px;background:var(--biliscript-reader-surface-3);overflow:hidden}.offline-asr-fill{width:0;height:100%;background:var(--biliscript-reader-accent);transition:width 160ms ease-out}.offline-asr-err{color:var(--biliscript-reader-danger)}.offline-asr-act{justify-content:flex-end;flex-wrap:wrap}.offline-asr-act [data-tone="danger"]{background:var(--biliscript-reader-danger-soft);color:var(--biliscript-reader-danger)}@media (prefers-reduced-motion:reduce){.offline-asr-fill{transition:none}}}`;

function ensureOfflineAsrPanelStyle(doc: Document): void {
  if (doc.getElementById(OFFLINE_ASR_STYLE_ID)) return;
  const styleEl = doc.createElement("style");
  styleEl.id = OFFLINE_ASR_STYLE_ID;
  styleEl.textContent = OFFLINE_ASR_STYLE_TEXT;
  (doc.head ?? doc.documentElement).appendChild(styleEl);
}

function formatMegabytes(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return mb >= 100 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(1)} MB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  const mbPerSec = bytesPerSec / (1024 * 1024);
  if (mbPerSec >= 1) {
    return `${mbPerSec.toFixed(1)} MB/s`;
  }
  const kbPerSec = bytesPerSec / 1024;
  return `${Math.round(kbPerSec)} KB/s`;
}

function defaultConnectProgressPort(): chrome.runtime.Port | null {
  try {
    if (typeof chrome !== "undefined" && typeof chrome.runtime?.connect === "function") {
      return chrome.runtime.connect({ name: OFFLINE_ASR_MODEL_PORT_NAME });
    }
  } catch {
  }
  return null;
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
    speedBytesPerSec: 0
  };
}

export function mountOfflineAsrModelPanel(
  options: OfflineAsrModelPanelOptions
): OfflineAsrModelPanelController {
  const maybeSpec =
    getOfflineModelSpec(options.modelId ?? SENSEVOICE_SMALL_INT8_MODEL_ID) ??
    getOfflineModelSpec(SENSEVOICE_SMALL_INT8_MODEL_ID);
  if (!maybeSpec) {
    throw new Error("未找到内置离线语音模型配置");
  }
  const spec: OfflineModelSpec = maybeSpec;

  const requestOrigins = options.requestOrigins ?? requestProviderOriginsViaBackground;
  const sendModelOp =
    options.sendModelOp ?? ((message: OfflineAsrModelMessage) => sendRuntimeMessage(message));
  const connectProgressPort = options.connectProgressPort ?? defaultConnectProgressPort;

  const doc = options.container.ownerDocument;
  ensureOfflineAsrPanelStyle(doc);
  const section = doc.createElement("section");
  section.className = "biliscript-set-group";
  section.dataset.settingsSection = "offline-asr-model";
  section.style.contain = "layout style";

  const heading = doc.createElement("div");
  heading.className = "biliscript-set-h";
  heading.textContent = "离线语音模型";
  section.appendChild(heading);

  const card = doc.createElement("div");
  card.className = "biliscript-set-card";
  section.appendChild(card);

  const statusRow = doc.createElement("div");
  statusRow.className = "biliscript-set-row";
  const modelLabel = doc.createElement("span");
  modelLabel.className = "biliscript-set-label";
  modelLabel.textContent = spec.name;
  const statusBadge = doc.createElement("span");
  statusBadge.className = "biliscript-entry-summary-text offline-asr-status";
  statusRow.append(modelLabel, statusBadge);
  card.appendChild(statusRow);

  const sourceRow = doc.createElement("div");
  sourceRow.className = "biliscript-set-row";
  const sourceLabel = doc.createElement("span");
  sourceLabel.className = "biliscript-set-label";
  sourceLabel.textContent = "下载源";
  const sourceSelect = doc.createElement("select");
  sourceSelect.className = "biliscript-set-select";
  sourceSelect.setAttribute("aria-label", "离线模型下载源");
  for (const sourceId of spec.fallbackOrder) {
    const opt = doc.createElement("option");
    opt.value = sourceId;
    opt.textContent = spec.sources[sourceId].label;
    sourceSelect.appendChild(opt);
  }
  sourceSelect.value = spec.defaultSource;
  sourceRow.append(sourceLabel, sourceSelect);
  card.appendChild(sourceRow);

  const progressRow = doc.createElement("div");
  progressRow.className = "biliscript-set-row biliscript-set-row-stack";
  progressRow.hidden = true;
  const progressMeta = doc.createElement("div");
  progressMeta.className = "offline-asr-meta";
  const progressLabel = doc.createElement("span");
  const progressPercent = doc.createElement("span");
  progressMeta.append(progressLabel, progressPercent);
  const progressTrack = doc.createElement("div");
  progressTrack.className = "offline-asr-bar";
  progressTrack.setAttribute("role", "progressbar");
  progressTrack.setAttribute("aria-valuemin", "0");
  progressTrack.setAttribute("aria-valuemax", "100");
  progressTrack.setAttribute("aria-valuenow", "0");
  const progressFill = doc.createElement("div");
  progressFill.className = "offline-asr-fill";
  progressTrack.appendChild(progressFill);
  progressRow.append(progressMeta, progressTrack);
  card.appendChild(progressRow);

  const errorRow = doc.createElement("div");
  errorRow.className = "biliscript-set-row biliscript-set-row-stack";
  errorRow.hidden = true;
  const errorText = doc.createElement("span");
  errorText.className = "biliscript-set-row-sub offline-asr-err";
  errorText.setAttribute("role", "alert");
  errorRow.appendChild(errorText);
  card.appendChild(errorRow);

  const actionRow = doc.createElement("div");
  actionRow.className = "biliscript-set-row offline-asr-act";
  const primaryBtn = doc.createElement("button");
  primaryBtn.type = "button";
  primaryBtn.className = "add-property-btn";
  const secondaryBtn = doc.createElement("button");
  secondaryBtn.type = "button";
  secondaryBtn.className = "add-property-btn";
  secondaryBtn.hidden = true;
  actionRow.append(primaryBtn, secondaryBtn);
  card.appendChild(actionRow);

  if (options.insertBefore && options.insertBefore.parentNode === options.container) {
    options.container.insertBefore(section, options.insertBefore);
  } else {
    options.container.appendChild(section);
  }

  let disposed = false;
  let busy = false;
  let selectedSource: OfflineModelSourceId = spec.defaultSource;
  let snapshot: OfflineModelStatusSnapshot = defaultSnapshot(spec);
  let localError = "";
  let progressPort: chrome.runtime.Port | null = null;
  let refreshSeq = 0;

  function disconnectPort(): void {
    if (!progressPort) return;
    const port = progressPort;
    progressPort = null;
    try {
      port.disconnect();
    } catch {
    }
  }

  function ensureProgressPort(): void {
    if (disposed || progressPort) return;
    const port = connectProgressPort();
    if (!port) return;
    progressPort = port;
    port.onMessage.addListener((rawMessage: unknown) => {
      if (disposed || progressPort !== port) return;
      if (!isOfflineAsrModelPortEvent(rawMessage)) return;
      if (rawMessage.status.modelId !== spec.id) return;
      localError = "";
      snapshot = rawMessage.status;
      selectedSource = snapshot.sourceId;
      render();
      if (snapshot.phase === "ready") {
        options.onStatus?.("离线语音模型已下载就绪");
        disconnectPort();
      } else if (snapshot.phase === "error") {
        if (snapshot.error) {
          options.onStatus?.(snapshot.error, true);
        }
        disconnectPort();
      } else if (snapshot.phase === "not-installed") {
        disconnectPort();
      }
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (progressPort === port) {
        progressPort = null;
      }
    });
  }

  function render(): void {
    if (disposed) return;
    const phase = snapshot.phase;
    const effectiveError = localError || (phase === "error" ? snapshot.error ?? "下载失败" : "");
    statusBadge.dataset.phase = phase;
    sourceSelect.value = selectedSource;

    const percent = Math.round(Math.max(0, Math.min(1, snapshot.progress)) * 100);
    progressTrack.setAttribute("aria-valuenow", String(percent));
    progressFill.style.width = `${percent}%`;
    progressPercent.textContent = `${percent}%`;

    errorText.textContent = effectiveError;
    errorRow.hidden = !effectiveError;

    secondaryBtn.hidden = true;
    secondaryBtn.disabled = busy;
    primaryBtn.disabled = busy;
    delete primaryBtn.dataset.tone;

    switch (phase) {
      case "not-installed": {
        const approxMb = Math.round(spec.totalBytes / (1024 * 1024));
        statusBadge.textContent = `未下载（约 ${approxMb} MB）`;
        sourceRow.hidden = false;
        sourceSelect.disabled = busy;
        progressRow.hidden = true;
        primaryBtn.textContent = busy ? "请求权限…" : "下载模型";
        break;
      }
      case "downloading": {
        statusBadge.textContent = "下载中";
        sourceRow.hidden = false;
        sourceSelect.disabled = true;
        progressRow.hidden = false;
        const speedText = formatSpeed(snapshot.speedBytesPerSec);
        const bytesText = `${formatMegabytes(snapshot.downloadedBytes)} / ${formatMegabytes(snapshot.totalBytes)}`;
        progressLabel.textContent = speedText ? `${bytesText} · ${speedText}` : bytesText;
        primaryBtn.textContent = busy ? "取消中…" : "取消下载";
        break;
      }
      case "verifying": {
        statusBadge.textContent = "校验中";
        sourceRow.hidden = false;
        sourceSelect.disabled = true;
        progressRow.hidden = false;
        progressLabel.textContent = "校验文件完整性…";
        primaryBtn.textContent = "校验中…";
        primaryBtn.disabled = true;
        break;
      }
      case "ready": {
        statusBadge.textContent = `已就绪 · ${formatMegabytes(snapshot.installedBytes || spec.totalBytes)}`;
        sourceRow.hidden = true;
        sourceSelect.disabled = false;
        progressRow.hidden = true;
        primaryBtn.textContent = busy ? "删除中…" : "删除本地模型";
        primaryBtn.dataset.tone = "danger";
        break;
      }
      case "error": {
        statusBadge.textContent = "下载失败";
        sourceRow.hidden = false;
        sourceSelect.disabled = busy;
        progressRow.hidden = true;
        primaryBtn.textContent = busy ? "重试中…" : "重试下载";
        const alternateSource = getAlternateOfflineModelSource(spec, selectedSource);
        if (alternateSource) {
          secondaryBtn.hidden = false;
          secondaryBtn.textContent = `切换至 ${spec.sources[alternateSource].label}`;
        }
        break;
      }
      default: {
        const _exhaustive: never = phase;
        return _exhaustive;
      }
    }
  }

  async function startDownloadFromSource(sourceId: OfflineModelSourceId): Promise<void> {
    if (disposed || busy) return;
    selectedSource = sourceId;
    localError = "";
    busy = true;
    render();
    try {
      const origins = [...getOfflineModelSourcePermissionOrigins(spec, sourceId)];
      const permissionResult = await requestOrigins(origins);
      if (disposed) return;
      if (!permissionResult.ok) {
        localError = permissionResult.error || "未授予模型下载域名权限，已中止下载";
        options.onStatus?.(localError, true);
        return;
      }
      const response = await sendModelOp({
        type: "offline-asr-model",
        op: "download",
        modelId: spec.id,
        sourceId,
        allowFallback: true
      });
      if (disposed) return;
      if (!response?.ok) {
        localError = response?.error || "启动离线模型下载失败";
        options.onStatus?.(localError, true);
        return;
      }
      snapshot = response.status;
      selectedSource = snapshot.sourceId;
      if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
        ensureProgressPort();
      }
    } catch (error) {
      if (!disposed) {
        localError = readErrorMessage(error, "启动离线模型下载失败");
        options.onStatus?.(localError, true);
      }
    } finally {
      if (!disposed) {
        busy = false;
        render();
      }
    }
  }

  async function cancelDownload(): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    render();
    try {
      const response = await sendModelOp({
        type: "offline-asr-model",
        op: "cancel",
        modelId: spec.id
      });
      if (disposed) return;
      if (response?.ok) {
        localError = "";
        snapshot = response.status;
        disconnectPort();
        options.onStatus?.("已取消离线模型下载");
      } else {
        localError = response?.error || "取消下载失败";
        options.onStatus?.(localError, true);
      }
    } catch (error) {
      if (!disposed) {
        localError = readErrorMessage(error, "取消下载失败");
        options.onStatus?.(localError, true);
      }
    } finally {
      if (!disposed) {
        busy = false;
        render();
      }
    }
  }

  async function deleteLocalModel(): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    render();
    try {
      const response = await sendModelOp({
        type: "offline-asr-model",
        op: "delete",
        modelId: spec.id
      });
      if (disposed) return;
      if (response?.ok) {
        localError = "";
        snapshot = response.status;
        disconnectPort();
        options.onStatus?.("已删除本地离线语音模型");
      } else {
        localError = response?.error || "删除本地模型失败";
        options.onStatus?.(localError, true);
      }
    } catch (error) {
      if (!disposed) {
        localError = readErrorMessage(error, "删除本地模型失败");
        options.onStatus?.(localError, true);
      }
    } finally {
      if (!disposed) {
        busy = false;
        render();
      }
    }
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const seq = ++refreshSeq;
    try {
      const response = await sendModelOp({
        type: "offline-asr-model",
        op: "status",
        modelId: spec.id
      });
      if (disposed || seq !== refreshSeq) return;
      if (response?.ok) {
        snapshot = response.status;
        if (snapshot.phase !== "not-installed") {
          selectedSource = snapshot.sourceId;
        }
        if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
          ensureProgressPort();
        } else {
          disconnectPort();
        }
      }
    } catch {
    }
    if (!disposed && seq === refreshSeq) {
      render();
    }
  }

  sourceSelect.addEventListener("change", () => {
    if (isOfflineModelSourceId(sourceSelect.value)) {
      selectedSource = sourceSelect.value;
      localError = "";
      render();
    }
  });

  primaryBtn.addEventListener("click", () => {
    if (snapshot.phase === "downloading") {
      void cancelDownload();
    } else if (snapshot.phase === "ready") {
      void deleteLocalModel();
    } else if (snapshot.phase === "not-installed" || snapshot.phase === "error") {
      void startDownloadFromSource(selectedSource);
    }
  });

  secondaryBtn.addEventListener("click", () => {
    const alternate = getAlternateOfflineModelSource(spec, selectedSource);
    if (alternate) {
      void startDownloadFromSource(alternate);
    }
  });

  render();

  return {
    element: section,
    refresh,
    dispose() {
      disposed = true;
      refreshSeq += 1;
      disconnectPort();
      section.remove();
    }
  };
}
