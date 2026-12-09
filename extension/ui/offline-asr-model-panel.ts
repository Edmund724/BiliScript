import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { BUILTIN_OFFLINE_ASR_PRESET_ID } from "../core/presets.js";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOfflineAsrModelPortEvent,
  isOfflineModelStatusSnapshot,
  type OfflineAsrBackend,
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
import { testAsrConnection, type AsrProbeResult } from "../asr/provider-test.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import { ensureOfflineAsrStyles } from "../shared/style-injector.js";
import { initToggleSwitch, syncToggleSwitch } from "./toggle-switch.js";

export interface OfflineAsrModelPanelOptions {
  readonly container: HTMLElement;
  readonly insertBefore?: Element | null;
  readonly modelId?: string;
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

function formatBackend(backend: OfflineAsrBackend | null | undefined): string {
  return backend === "webgpu" ? "WebGPU" : backend === "wasm" ? "WASM (CPU)" : "待运行检测";
}

function defaultConnectProgressPort(): chrome.runtime.Port | null {
  try {
    return typeof chrome !== "undefined" && typeof chrome.runtime?.connect === "function"
      ? chrome.runtime.connect({ name: OFFLINE_ASR_MODEL_PORT_NAME })
      : null;
  } catch {
    return null;
  }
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
    activeBackend: null,
    forceWasm: false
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
  const probeModel =
    options.probeModel ??
    ((modelId: string) =>
      testAsrConnection({
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline",
        baseUrl: "",
        model: modelId
      }));
  const connectProgressPort = options.connectProgressPort ?? defaultConnectProgressPort;

  const doc = options.container.ownerDocument;
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };

  ensureOfflineAsrStyles();

  const section = mk("section", "biliscript-set-group");
  section.dataset.settingsSection = "offline-asr-model";
  section.style.contain = "layout style";
  const card = mk("div", "biliscript-set-card");
  section.append(mk("div", "biliscript-set-h", "离线语音模型"), card);

  const statusBadge = mk("span", "biliscript-entry-summary-text offline-asr-status");
  const statusRow = mk("div", "biliscript-set-row");
  statusRow.append(mk("span", "biliscript-set-label", spec.name), statusBadge);

  const backendValue = mk("span", "biliscript-entry-summary-text offline-asr-backend");
  const backendRow = mk("div", "biliscript-set-row");
  backendRow.append(mk("span", "biliscript-set-label", "运行后端"), backendValue);

  const forceWasmInput = mk("input", "biliscript-toggle-input offline-asr-force-wasm");
  forceWasmInput.type = "checkbox";
  forceWasmInput.setAttribute("aria-label", "强制使用 WASM（CPU）");
  const forceWasmTrack = mk("span", "biliscript-toggle-track");
  forceWasmTrack.setAttribute("aria-hidden", "true");
  forceWasmTrack.appendChild(mk("span", "biliscript-toggle-thumb"));
  const forceWasmSwitch = mk("label", "biliscript-toggle-switch");
  forceWasmSwitch.append(forceWasmInput, forceWasmTrack);
  initToggleSwitch(forceWasmInput);
  const forceWasmRow = mk("div", "biliscript-set-check biliscript-toggle-row");
  forceWasmRow.append(mk("span", "biliscript-toggle-text", "强制使用 WASM（CPU）"), forceWasmSwitch);

  const sourceSelect = mk("select", "biliscript-set-select");
  sourceSelect.setAttribute("aria-label", "离线模型下载源");
  for (const sourceId of spec.fallbackOrder) {
    const opt = mk("option", "", spec.sources[sourceId].label);
    opt.value = sourceId;
    sourceSelect.appendChild(opt);
  }
  sourceSelect.value = spec.defaultSource;
  const sourceRow = mk("div", "biliscript-set-row");
  sourceRow.append(mk("span", "biliscript-set-label", "下载源"), sourceSelect);

  const progressLabel = mk("span");
  const progressPercent = mk("span");
  const progressMeta = mk("div", "offline-asr-meta");
  progressMeta.append(progressLabel, progressPercent);
  const progressFill = mk("div", "offline-asr-fill");
  const progressTrack = mk("div", "offline-asr-bar");
  progressTrack.setAttribute("role", "progressbar");
  progressTrack.setAttribute("aria-valuemin", "0");
  progressTrack.setAttribute("aria-valuemax", "100");
  progressTrack.setAttribute("aria-valuenow", "0");
  progressTrack.appendChild(progressFill);
  const progressRow = mk("div", "biliscript-set-row biliscript-set-row-stack");
  progressRow.hidden = true;
  progressRow.append(progressMeta, progressTrack);

  const noticeText = mk("span", "biliscript-set-row-sub offline-asr-ok");
  noticeText.setAttribute("role", "status");
  noticeText.hidden = true;

  const errorText = mk("span", "biliscript-set-row-sub offline-asr-err");
  errorText.setAttribute("role", "alert");
  const errorRow = mk("div", "biliscript-set-row biliscript-set-row-stack");
  errorRow.hidden = true;
  errorRow.appendChild(errorText);

  const primaryBtn = mk("button", "add-property-btn");
  primaryBtn.type = "button";
  const secondaryBtn = mk("button", "add-property-btn");
  secondaryBtn.type = "button";
  secondaryBtn.hidden = true;
  const actionRow = mk("div", "biliscript-set-row offline-asr-act");
  actionRow.append(noticeText, primaryBtn, secondaryBtn);

  card.append(statusRow, backendRow, forceWasmRow, sourceRow, progressRow, errorRow, actionRow);

  if (options.insertBefore && options.insertBefore.parentNode === options.container) {
    options.container.insertBefore(section, options.insertBefore);
  } else {
    options.container.appendChild(section);
  }

  let disposed = false;
  let busyOp: "download" | "cancel" | "delete" | "set-force-wasm" | "probe" | null = null;
  let selectedSource: OfflineModelSourceId = spec.defaultSource;
  let snapshot: OfflineModelStatusSnapshot = defaultSnapshot(spec);
  let localNotice = "";
  let localError = "";
  let progressPort: chrome.runtime.Port | null = null;
  let refreshSeq = 0;

  function disconnectPort(): void {
    const port = progressPort;
    progressPort = null;
    if (port) {
      try {
        port.disconnect();
      } catch {
      }
    }
  }

  function emitStatusChanged(): void {
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: spec.id,
      source: "panel"
    });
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
          options.onStatus?.("离线语音模型已下载就绪");
          emitStatusChanged();
        } else {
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

  function ensureProgressPort(): void {
    if (disposed || progressPort) return;
    const port = connectProgressPort();
    if (!port) return;
    progressPort = port;
    port.onMessage.addListener((rawMessage: unknown) => {
      if (disposed || progressPort !== port || !isOfflineAsrModelPortEvent(rawMessage)) return;
      if (rawMessage.status.modelId !== spec.id) return;
      localError = "";
      snapshot = rawMessage.status;
      selectedSource = snapshot.sourceId;
      render();
      if (snapshot.phase === "ready") {
        options.onStatus?.("离线语音模型已下载就绪");
        disconnectPort();
        emitStatusChanged();
      } else if (snapshot.phase === "error") {
        if (snapshot.error) options.onStatus?.(snapshot.error, true);
        disconnectPort();
      } else if (snapshot.phase === "not-installed") {
        disconnectPort();
      }
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (progressPort !== port) return;
      progressPort = null;
      if (disposed) return;
      if (snapshot.phase !== "downloading" && snapshot.phase !== "verifying") return;
      void recoverAfterPortDisconnect();
    });
  }

  function render(): void {
    if (disposed) return;
    const busy = busyOp !== null;
    const phase = snapshot.phase;
    const effectiveError = localError || (phase === "error" ? snapshot.error ?? "下载失败" : "");
    statusBadge.dataset.phase = phase;
    backendValue.textContent = formatBackend(snapshot.activeBackend);
    backendValue.dataset.backend = snapshot.activeBackend ?? "pending";
    forceWasmInput.checked = Boolean(snapshot.forceWasm);
    syncToggleSwitch(forceWasmInput);
    forceWasmInput.disabled = busy;
    sourceSelect.value = selectedSource;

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
    delete primaryBtn.dataset.tone;

    switch (phase) {
      case "not-installed":
        statusBadge.textContent = `未下载（约 ${Math.round(spec.totalBytes / (1024 * 1024))} MB）`;
        sourceRow.hidden = false;
        sourceSelect.disabled = busy;
        progressRow.hidden = true;
        primaryBtn.textContent = busy ? "请求权限…" : "下载模型";
        break;
      case "downloading": {
        statusBadge.textContent = "下载中";
        sourceRow.hidden = false;
        sourceSelect.disabled = true;
        progressRow.hidden = false;
        const speedText = formatSpeed(snapshot.speedBytesPerSec);
        const bytesText = `${formatMb(snapshot.downloadedBytes)} / ${formatMb(snapshot.totalBytes)}`;
        progressLabel.textContent = speedText ? `${bytesText} · ${speedText}` : bytesText;
        primaryBtn.textContent = busy ? "取消中…" : "取消下载";
        break;
      }
      case "verifying":
        statusBadge.textContent = "校验中";
        sourceRow.hidden = false;
        sourceSelect.disabled = true;
        progressRow.hidden = false;
        progressLabel.textContent = "校验文件完整性…";
        primaryBtn.textContent = "校验中…";
        primaryBtn.disabled = true;
        break;
      case "ready":
        statusBadge.textContent = `已就绪 · ${formatMb(snapshot.installedBytes || spec.totalBytes)}`;
        sourceRow.hidden = true;
        sourceSelect.disabled = false;
        progressRow.hidden = true;
        primaryBtn.textContent = busyOp === "delete" ? "删除中…" : "删除本地模型";
        primaryBtn.dataset.tone = "danger";
        secondaryBtn.hidden = false;
        secondaryBtn.textContent = busyOp === "probe" ? "检测中…" : "检测运行";
        break;
      case "error": {
        statusBadge.textContent = "下载失败";
        sourceRow.hidden = false;
        sourceSelect.disabled = busy;
        progressRow.hidden = true;
        primaryBtn.textContent = busy ? "重试中…" : "重试下载";
        const alt = getAlternateOfflineModelSource(spec, selectedSource);
        if (alt) {
          secondaryBtn.hidden = false;
          secondaryBtn.textContent = `切换至 ${spec.sources[alt].label}`;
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

  function startDownloadFromSource(sourceId: OfflineModelSourceId): Promise<void> {
    selectedSource = sourceId;
    return runOp("download", async () => {
      const perm = await requestOrigins([...getOfflineModelSourcePermissionOrigins(spec, sourceId)]);
      if (disposed) return;
      if (!perm.ok) {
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
        localError = (!res?.ok ? res?.error : undefined) || "启动离线模型下载失败";
        options.onStatus?.(localError, true);
        return;
      }
      snapshot = res.status;
      selectedSource = snapshot.sourceId;
      if (snapshot.phase === "downloading" || snapshot.phase === "verifying") {
        ensureProgressPort();
      }
      emitStatusChanged();
    }, "启动离线模型下载失败");
  }

  function sendSimpleOp(
    op: "cancel" | "delete" | "set-force-wasm",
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
        if (op !== "set-force-wasm") disconnectPort();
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

  forceWasmInput.addEventListener("change", () => {
    const next = forceWasmInput.checked;
    void sendSimpleOp(
      "set-force-wasm",
      next ? "已切换为强制 WASM（CPU）后端" : "已恢复自动优先 WebGPU 后端",
      "更新推理后端设置失败",
      { forceWasm: next }
    );
  });

  primaryBtn.addEventListener("click", () => {
    if (snapshot.phase === "downloading") {
      void sendSimpleOp("cancel", "已取消离线模型下载", "取消下载失败");
    } else if (snapshot.phase === "ready") {
      void sendSimpleOp("delete", "已删除本地离线语音模型", "删除本地模型失败");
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
    if (alt) void startDownloadFromSource(alt);
  });

  const unsubStatusChanged = contentEventBus.on("offline-asr:status-changed", (event) => {
    if (disposed) return;
    if (event?.source === "panel") return;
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
