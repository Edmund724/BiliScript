import type { CapturedVideoFrame } from "@biliscript/core/ai/types";
import { resolveSafeVideoNavigationUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { PlayerAdvanceResult } from "../shared/player-bridge.js";
import type { KnownSettings, Settings } from "@biliscript/core/settings/defaults";
import { logWarn } from "@biliscript/core/shared/logging";
import { publishSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import {
  clipState,
  isReaderViewOpen,
  state,
  triggerSubtitleSessionBoundary
} from "@biliscript/reader/state/page-state";
import { resolveSettingsUiTarget } from "@biliscript/reader/ui/settings/sections";
import { setMarkdownTableWindowOpener } from "@biliscript/reader/ui/table-viewer-opener";
import { getSettings } from "../core/runtime.js";
import { bindSettingsWatcher } from "../reader/init-essentials.js";
import { ensureReaderDomain, type ReaderDomain } from "../reader/lazy-reader.js";
import { applyPrePaintReaderTheme } from "../reader/lazy-reader-presentation.js";
import { openSidePanelTableViewer } from "../reader/table-viewer-window.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import {
  notifyReaderPresenter,
  readerPorts,
  registerContentCapabilities,
  requestUiCommand,
  subscribeReaderPresenter,
  subscribeSubtitleRefresh,
  type UiSettingsTarget
} from "../reader/event-bus.js";
import type { EnterReaderShellOptions } from "../reader/shell.js";
import { contentEventBus, resetClipScope } from "../shared/content-event-bus.js";
import { registerDebugLogGate } from "../shared/debug-log-gate.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type {
  SidePanelBridgeCaptureScreenshotResponse,
  SidePanelBridgeCaptureVideoFramesMessage,
  SidePanelBridgeCaptureVideoFramesResponse,
  SidePanelBridgeCommentsResult,
  SidePanelBridgeContentMessage,
  SidePanelBridgeResolveAudioSourceMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelIntent,
  SidePanelLiveAction,
  SidePanelLiveStatusSnapshot,
  SidePanelMigrationSnapshot,
  SidePanelPlaybackState,
  SidePanelPlayerCommand,
  SidePanelResolvedAudioSource,
  SidePanelTabVideoContext
} from "../shared/side-panel-protocol.js";
import {
  registerSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../shared/side-panel-runtime-hooks.js";
import {
  mountSidePanelHost,
  type MountSidePanelHostOptions,
  type SidePanelHostHandle
} from "./host-bootstrap.js";

const DEFAULT_RETRY_DELAYS_MS = [120, 250, 500, 900, 1400] as const;

setMarkdownTableWindowOpener(openSidePanelTableViewer);

export type SendTabMessageFn = (
  tabId: number,
  message: SidePanelBridgeContentMessage
) => Promise<unknown>;

export type UpdateTabFn = (
  tabId: number,
  updateProperties: { url: string }
) => Promise<unknown>;

export interface StartSidePanelRuntimeOptions {
  host?: SidePanelHostHandle;
  hostOptions?: MountSidePanelHostOptions;
  sendTabMessage?: SendTabMessageFn;
  updateTab?: UpdateTabFn;
  loadSettings?: () => Promise<Settings>;
  saveSettings?: (patch: Partial<KnownSettings>) => Promise<void>;
  retryDelaysMs?: readonly number[];
  enterReaderShell?: (options: EnterReaderShellOptions) => Promise<void>;
  ensureReaderDomain?: () => Promise<
    Pick<ReaderDomain, "focusReadingView"> & Partial<Pick<ReaderDomain, "toggleCurrentSubtitleLoop">>
  >;
  bindSettingsWatcher?: () => void;
  applyPrePaintTheme?: (settings?: Partial<Settings> | null) => Promise<void>;
  applyMigrationSnapshot?: (snapshot: SidePanelMigrationSnapshot) => Promise<void>;
}

export interface SidePanelRuntimeHandle {
  readonly host: SidePanelHostHandle;
  readonly bridge: SidePanelBridgeRuntime | null;
  readonly ready: Promise<void>;
  getContext(): SidePanelTabVideoContext | null;
  dispose(): void;
}

function defaultPlaybackState(): SidePanelPlaybackState {
  return {
    currentTime: 0,
    duration: 0,
    paused: true,
    playbackRate: 1,
    loopRange: null
  };
}

function defaultLiveStatusSnapshot(): SidePanelLiveStatusSnapshot {
  return {
    state: "idle",
    reconnecting: false,
    muted: false,
    outputMuted: false,
    textToolRecords: []
  };
}

function cloneLiveStatusSnapshot(status: SidePanelLiveStatusSnapshot): SidePanelLiveStatusSnapshot {
  return {
    state: status.state,
    reconnecting: Boolean(status.reconnecting),
    muted: Boolean(status.muted),
    outputMuted: Boolean(status.outputMuted),
    ...(status.error !== undefined ? { error: status.error } : {}),
    ...(status.failureKind !== undefined ? { failureKind: status.failureKind } : {}),
    textToolRecords: Array.isArray(status.textToolRecords)
      ? status.textToolRecords.map((record) => ({ ...record }))
      : []
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isOkContextResponse(
  value: unknown
): value is { ok: true; context: SidePanelTabVideoContext } {
  return isRecord(value) && value.ok === true && isRecord(value.context);
}

function isOkSubtitlesResponse(
  value: unknown
): value is { ok: true; result: SidePanelBridgeSubtitlesResult } {
  return isRecord(value) && value.ok === true && isRecord(value.result);
}

function isOkCancelAsrResponse(value: unknown): value is { ok: true; cancelled: boolean } {
  return isRecord(value) && value.ok === true && typeof value.cancelled === "boolean";
}

function isOkCommentsResponse(
  value: unknown
): value is { ok: true; result: SidePanelBridgeCommentsResult } {
  return isRecord(value) && value.ok === true && isRecord(value.result);
}

function isOkPlaybackResponse(
  value: unknown
): value is { ok: true; playback: SidePanelPlaybackState } {
  return isRecord(value) && value.ok === true && isRecord(value.playback);
}

function isOkAudioSourceResponse(
  value: unknown
): value is { ok: true; source: SidePanelResolvedAudioSource } {
  return isRecord(value) && value.ok === true && isRecord(value.source);
}

function isScreenshotResponse(value: unknown): value is SidePanelBridgeCaptureScreenshotResponse {
  if (!isRecord(value)) {
    return false;
  }
  if (value.ok === true) {
    return isRecord(value.result);
  }
  return value.ok === false;
}

function isVideoFramesResponse(value: unknown): value is SidePanelBridgeCaptureVideoFramesResponse {
  if (!isRecord(value)) {
    return false;
  }
  if (value.ok === true) {
    return isRecord(value.frame) || Array.isArray(value.frames);
  }
  return value.ok === false;
}

function isOkLiveStatusResponse(
  value: unknown
): value is { ok: true; status: SidePanelLiveStatusSnapshot } {
  return isRecord(value) && value.ok === true && isRecord(value.status);
}

function isPlayerAdvanceResult(value: unknown): value is PlayerAdvanceResult {
  if (!isRecord(value) || typeof value.triggered !== "boolean") {
    return false;
  }
  return (
    value.reason === undefined ||
    value.reason === "no-next-button" ||
    value.reason === "player-unavailable"
  );
}

function defaultSendTabMessage(
  tabId: number,
  message: SidePanelBridgeContentMessage
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        if (chrome.runtime?.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(isRecord(resp) ? resp : { ok: false });
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function defaultUpdateTab(
  tabId: number,
  updateProperties: { url: string }
): Promise<unknown> {
  return chrome.tabs.update(tabId, updateProperties);
}

function waitDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function racePromiseWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (!signal) {
    return promise.then((value) => ({ aborted: false as const, value }));
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.resolve({ aborted: true as const });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ aborted: true as const });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          return;
        }
        settled = true;
        resolve({ aborted: false as const, value });
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          return;
        }
        settled = true;
        reject(error);
      }
    );
  });
}

export function mapSidePanelSettingsSectionToTarget(
  section?: string
): UiSettingsTarget | undefined {
  return resolveSettingsUiTarget(section);
}

function buildClipIdentity(context: SidePanelTabVideoContext): string {
  const clipKey = String(context.clipKey || "").trim();
  const cid = String(context.cid || "").trim();
  const bvid = String(context.bvid || context.youtubeVideoId || "").trim();
  return `${context.site}|${clipKey || context.url}|${bvid}|${cid}|${context.pageIndex ?? 1}`;
}

function buildSubtitleSyncSignature(): string {
  const { clip } = state;
  const { subtitleBody: primary, secondarySubtitle: secondary } = clip;
  return [
    clip.currentClipSignature,
    clip.selectedSubtitleId,
    clip.selectedSubtitleUrl,
    clip.selectedSubtitleLang,
    primary.length,
    primary[primary.length - 1]?.content,
    secondary.state,
    secondary.id,
    secondary.url,
    secondary.body.length,
    secondary.body[secondary.body.length - 1]?.content
  ].join("|");
}

function resolvePageTitle(context: SidePanelTabVideoContext): string {
  if (!Array.isArray(context.pages) || context.pages.length === 0) {
    return "";
  }
  const byCid = context.cid
    ? context.pages.find((item) => item.cid && item.cid === context.cid)
    : undefined;
  if (byCid?.part) {
    return byCid.part;
  }
  const pageIndex = Number(context.pageIndex) || 1;
  const byPage = context.pages.find((item) => item.page === pageIndex);
  return byPage?.part ?? "";
}

function applyContextToClipState(context: SidePanelTabVideoContext): void {
  clipState.setSite(context.site);
  clipState.setCurrentUrl(context.url || "");
  clipState.setCurrentClipSignature(context.clipKey || "");
  clipState.setTitle(context.title || "");
  clipState.setAuthor(context.author || "");
  clipState.setDescription(context.description || "");
  clipState.setUploadDate(context.uploadDate || "");
  clipState.setVideoDuration(Number(context.duration) || 0);
  clipState.setBvid(context.bvid || context.youtubeVideoId || "");
  clipState.setAid(context.aid || "");
  clipState.setCid(context.cid || "");
  clipState.setContentKind(context.contentKind || "ugc");
  clipState.setEpId(context.epId || "");
  clipState.setSeasonId(context.seasonId || "");
  clipState.setPageIndex(Number(context.pageIndex) || 1);
  clipState.setPageCount(Number(context.totalPages) || 1);
  clipState.setPageTitle(resolvePageTitle(context));
  clipState.setYoutubeBroadcastPhase(context.youtubePlaybackRestricted ? "live-now" : "vod");
  clipState.setYoutubeIsLiveNow(Boolean(context.youtubePlaybackRestricted));
}

function resetClipSubtitlesAndCommunity(): void {
  clipState.setSubtitles([]);
  clipState.setSelectedSubtitleId("");
  clipState.setSelectedSubtitleUrl("");
  clipState.setSelectedSubtitleLang("");
  clipState.setSubtitleTrackIsManual(false);
  clipState.setSubtitleBody([]);
  clipState.setRawSubtitleBody([]);
  clipState.setAiSubtitleBody([]);
  clipState.clearSecondarySubtitle();
  clipState.setChapters([]);
  clipState.setHotComments([]);
  clipState.setHotCommentsStatus("empty");
  clipState.setHotCommentsNotice("");
  clipState.setDanmakuDigest(null);
  clipState.setDanmakuStatus("empty");
  clipState.setDanmakuNotice("");
  clipState.setNoSubtitleReason(null);
  clipState.setNoSubtitleDetail("");
  clipState.setAsrPreviewSession(null);
  clipState.setSubtitleFetchState("idle");
  clipState.setMarkdown("");
  clipState.setSrt("");
  clipState.setTxt("");
}

function ensureContentCapabilitiesRegistered(
  saveSettings: (patch: Partial<KnownSettings>) => Promise<void>
): void {
  try {
    registerContentCapabilities({ saveSettings });
  } catch {
  }
}

export function renderSidePanelStatus(
  root: HTMLElement | null,
  status: "unbound" | "error",
  message: string,
  onRetry?: () => void
): void {
  if (!root) return;
  const doc = root.ownerDocument || document;
  root.dataset.sidePanelState = status;
  root.replaceChildren();
  const box = doc.createElement("div");
  box.setAttribute("role", status === "error" ? "alert" : "status");
  box.style.cssText =
    "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;" +
    "min-height:100vh;padding:24px;text-align:center;box-sizing:border-box;" +
    "font-size:14px;line-height:1.6;";
  const text = doc.createElement("p");
  text.style.margin = "0";
  text.textContent = message;
  box.appendChild(text);
  if (onRetry) {
    const retryBtn = doc.createElement("button");
    retryBtn.type = "button";
    retryBtn.textContent = "重新连接";
    retryBtn.style.cssText =
      "min-height:32px;padding:0 16px;border-radius:8px;cursor:pointer;font-size:13px;" +
      "border:1px solid currentColor;background:transparent;color:inherit;";
    retryBtn.addEventListener("click", () => {
      onRetry();
    });
    box.appendChild(retryBtn);
  }
  root.appendChild(box);
}

function initializePanel(options: StartSidePanelRuntimeOptions) {
  registerDebugLogGate();

  const saveSettingsImpl =
    options.saveSettings ??
    (async (patch: Partial<KnownSettings>) => {
      const result = await sendRuntimeMessage({ type: "save-settings", settings: patch });
      if (!result?.ok) {
        throw new Error(result?.error || "阅读设置保存失败，请重试。");
      }
    });
  ensureContentCapabilitiesRegistered(saveSettingsImpl);
}

export async function startGeneralReader(): Promise<void> {
  document.documentElement.dataset.generalChat = "1";
  initializePanel({});
  state.setSettings(await getSettings());
  bindSettingsWatcher();
  await applyPrePaintReaderTheme(state.settings);
  const shell = await ensureReaderShell();
  await shell.enterReaderShell({ readerUrl: "", intent: "open" });
}

export async function startSidePanelRuntime(
  options: StartSidePanelRuntimeOptions = {}
): Promise<SidePanelRuntimeHandle> {
  initializePanel(options);

  const host = options.host ?? (await mountSidePanelHost(options.hostOptions));
  const sendTabMessage = options.sendTabMessage ?? defaultSendTabMessage;
  const updateTab = options.updateTab ?? defaultUpdateTab;
  const loadSettings = options.loadSettings ?? getSettings;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const enterShell =
    options.enterReaderShell ??
    (async (entryOptions: EnterReaderShellOptions) => {
      const shell = await ensureReaderShell();
      await shell.enterReaderShell(entryOptions);
    });
  const loadReaderDomain = options.ensureReaderDomain ?? ensureReaderDomain;
  const bindWatcher = options.bindSettingsWatcher ?? bindSettingsWatcher;
  const applyPrePaint = options.applyPrePaintTheme ?? applyPrePaintReaderTheme;
  const applyMigration =
    options.applyMigrationSnapshot ??
    (async (snapshot: SidePanelMigrationSnapshot) => {
      const shell = await ensureReaderShell();
      await shell.applyReaderMigrationSnapshot(snapshot);
    });

  if (host.tabId <= 0) {
    renderSidePanelStatus(
      host.root,
      "unbound",
      "未绑定视频标签页，请切换到 B 站或 YouTube 视频页面后点击「重新连接」。",
      () => {
        host.dispose();
        void startSidePanelRuntime(options);
      }
    );
    return {
      host,
      bridge: null,
      ready: Promise.resolve(),
      getContext: () => null,
      dispose: () => host.dispose()
    };
  }

  let disposed = false;
  let currentContext: SidePanelTabVideoContext | null = null;
  let playbackState: SidePanelPlaybackState = defaultPlaybackState();
  const playbackListeners = new Set<(playback: SidePanelPlaybackState) => void>();
  let liveStatus: SidePanelLiveStatusSnapshot = defaultLiveStatusSnapshot();
  const liveStatusListeners = new Set<(status: SidePanelLiveStatusSnapshot) => void>();
  let contextRequestSeq = 0;

  function clonePlaybackState(playback: SidePanelPlaybackState): SidePanelPlaybackState {
    return {
      ...playback,
      loopRange: playback.loopRange ? { ...playback.loopRange } : null
    };
  }

  function applyPlaybackUpdate(next: SidePanelPlaybackState): void {
    playbackState = clonePlaybackState(next);
    for (const listener of [...playbackListeners]) {
      try {
        listener(clonePlaybackState(playbackState));
      } catch {
      }
    }
  }

  function applyLiveStatus(next: SidePanelLiveStatusSnapshot): SidePanelLiveStatusSnapshot {
    liveStatus = cloneLiveStatusSnapshot(next);
    const snapshot = cloneLiveStatusSnapshot(liveStatus);
    for (const listener of [...liveStatusListeners]) {
      try {
        listener(snapshot);
      } catch {
      }
    }
    return snapshot;
  }
  let applyingBridgeSnapshot = false;
  let lastSyncedSubtitlesSignature = "";
  let hadSyncedSecondaryTrack = false;
  let autoAsrSuppressedSent = false;
  let autoAsrSyncChain: Promise<void> = Promise.resolve();
  let intentQueue: Promise<void> = Promise.resolve();
  let mountSettled = false;
  let asrRequestSeq = 0;
  let fetchSubtitlesSeq = 0;
  const inFlightAsrRequests = new Map<
    string,
    { cancelDispatched: boolean; abortLocal: () => void }
  >();

  const cleanups: Array<() => void> = [];

  function nextBridgeAsrRequestId(): string {
    asrRequestSeq += 1;
    return `sp-asr-rt-${Date.now()}-${asrRequestSeq}`;
  }

  async function dispatchRemoteCancelAsr(
    requestId: string,
    allowWhenDisposed = false
  ): Promise<boolean> {
    const normalizedId = String(requestId || "").trim();
    if (!normalizedId) {
      return false;
    }
    const inFlight = inFlightAsrRequests.get(normalizedId);
    if (inFlight) {
      if (inFlight.cancelDispatched) {
        return false;
      }
      inFlight.cancelDispatched = true;
      inFlight.abortLocal();
    }
    if (disposed && !allowWhenDisposed && !inFlight) {
      return false;
    }
    try {
      const resp = await sendTabMessage(host.tabId, {
        type: "side-panel-bridge-cancel-asr",
        requestId: normalizedId
      });
      return isOkCancelAsrResponse(resp) ? resp.cancelled : false;
    } catch (error) {
      logWarn("[BILISCRIPT] side-panel cancel-asr failed", {
        tabId: host.tabId,
        requestId: normalizedId,
        error
      });
      return false;
    }
  }

  function cancelAllInFlightAsrRequests(allowWhenDisposed = false): void {
    for (const requestId of [...inFlightAsrRequests.keys()]) {
      void dispatchRemoteCancelAsr(requestId, allowWhenDisposed);
    }
  }

  async function requestTabWithRetry<R>(
    message: SidePanelBridgeContentMessage,
    guard: (value: unknown) => value is R,
    isCancelled: () => boolean = () => disposed,
    signal?: AbortSignal
  ): Promise<R | null> {
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      if (isCancelled() || signal?.aborted) {
        return null;
      }
      try {
        const outcome = await racePromiseWithAbort(sendTabMessage(host.tabId, message), signal);
        if (outcome.aborted || isCancelled()) {
          return null;
        }
        if (guard(outcome.value)) {
          return outcome.value;
        }
      } catch (error) {
        if (isCancelled() || signal?.aborted) {
          return null;
        }
        if (attempt === retryDelaysMs.length) {
          logWarn("[BILISCRIPT] side-panel bridge request failed", {
            tabId: host.tabId,
            type: message.type,
            error
          });
        }
      }
      if (message.type === "side-panel-bridge-fetch-subtitles" &&
          (message.retryAsrId !== undefined || message.resumeAsrId !== undefined)) return null;
      const delay = retryDelaysMs[attempt];
      if (delay === undefined || isCancelled() || signal?.aborted) {
        return null;
      }
      await waitDelay(delay, signal);
    }
    return null;
  }

  function applyContext(context: SidePanelTabVideoContext): void {
    currentContext = context;
    playbackState = clonePlaybackState(context.playback);
    applyContextToClipState(context);
  }

  function applySubtitlesResult(result: SidePanelBridgeSubtitlesResult): void {
    applyingBridgeSnapshot = true;
    try {
      applyContext(result.context);
      clipState.setSubtitles([...result.subtitles]);
      clipState.setSelectedSubtitleId(result.selectedSubtitleId || "");
      clipState.setSelectedSubtitleUrl(result.selectedSubtitleUrl || "");
      clipState.setSelectedSubtitleLang(result.selectedSubtitleLang || "");
      clipState.setSubtitleTrackIsManual(Boolean(result.subtitleTrackIsManual));
      clipState.setSubtitleBody([...result.subtitleBody]);
      clipState.setRawSubtitleBody([...result.rawSubtitleBody]);
      clipState.setAiSubtitleBody([...result.aiSubtitleBody]);
      clipState.setAsrPartial(result.asrPartial ?? null);
      const secondary = result.secondarySubtitle;
      const target = { id: secondary.id || "", url: secondary.url || "" };
      hadSyncedSecondaryTrack = secondary.state === "ready" && secondary.body.length > 0;
      if (hadSyncedSecondaryTrack) {
        clipState.applySecondarySubtitle({ ...target, body: [...secondary.body] });
      } else if (secondary.state === "loading") {
        clipState.markSecondarySubtitleLoading(target);
      } else if (secondary.state === "error") {
        clipState.markSecondarySubtitleError(target);
      } else {
        clipState.clearSecondarySubtitle();
      }
      clipState.setChapters([...result.chapters]);
      clipState.setNoSubtitleReason(result.noSubtitleReason ?? null);
      clipState.setNoSubtitleDetail(result.noSubtitleDetail ?? "");
      clipState.setSubtitleFetchState(result.subtitleFetchState);
      lastSyncedSubtitlesSignature = buildSubtitleSyncSignature();
    } finally {
      applyingBridgeSnapshot = false;
    }

    if (result.subtitleBody.length > 0) {
      publishSubtitleStatusPhase("ready");
      notifyReaderPresenter({ kind: "subtitle-ready" });
      return;
    }
    if (result.subtitleFetchState === "empty" || result.subtitleFetchState === "error") {
      publishSubtitleStatusPhase(result.subtitleFetchState);
    }
    notifyReaderPresenter({ kind: "rerender" });
  }

  async function syncSubtitlesBackToTab(force = false): Promise<void> {
    if (disposed || applyingBridgeSnapshot) {
      return;
    }
    const signature = buildSubtitleSyncSignature();
    if (!force && signature === lastSyncedSubtitlesSignature) {
      return;
    }

    const payload: Omit<SidePanelBridgeSyncPlayerSubtitlesMessage, "type"> = {};
    if (state.clip.subtitleBody.length > 0) {
      payload.primary = {
        id: state.clip.selectedSubtitleId || "",
        url: state.clip.selectedSubtitleUrl || "",
        lang: state.clip.selectedSubtitleLang || "",
        body: [...state.clip.subtitleBody]
      };
    }

    const sec = state.clip.secondarySubtitle;
    if (sec.state === "ready" && sec.body.length > 0) {
      payload.secondary = {
        id: sec.id || "",
        url: sec.url || "",
        body: [...sec.body]
      };
      hadSyncedSecondaryTrack = true;
    } else if (hadSyncedSecondaryTrack && sec.state === "idle") {
      payload.secondary = null;
      hadSyncedSecondaryTrack = false;
    }

    if (!payload.primary && payload.secondary === undefined) {
      return;
    }

    lastSyncedSubtitlesSignature = signature;
    try {
      await sendTabMessage(host.tabId, {
        type: "side-panel-bridge-sync-player-subtitles",
        ...payload
      });
    } catch (error) {
      logWarn("[BILISCRIPT] side-panel sync-player-subtitles failed", {
        tabId: host.tabId,
        error
      });
    }
  }

  const bridge: SidePanelBridgeRuntime = {
    tabId: host.tabId,
    getVideoUrl: () => state.clip.currentUrl || currentContext?.url || host.getCurrentUrl() || "",
    getPlaybackState: () => clonePlaybackState(playbackState),
    subscribePlayback(listener) {
      playbackListeners.add(listener);
      return () => {
        playbackListeners.delete(listener);
      };
    },
    async sendPlayerCommand(payload: SidePanelPlayerCommand): Promise<SidePanelPlaybackState | null> {
      if (disposed) {
        return null;
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-player-command",
          payload
        });
        if (isOkPlaybackResponse(resp)) {
          playbackState = clonePlaybackState(resp.playback);
          return bridge.getPlaybackState();
        }
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel player command failed", {
          tabId: host.tabId,
          command: payload.command,
          error
        });
      }
      return null;
    },
    async canAdvanceToNextVideo(): Promise<boolean> {
      if (disposed) {
        return false;
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-player-command",
          payload: { command: "canAdvanceToNextVideo" }
        });
        return isRecord(resp) && resp.ok === true && resp.canAdvance === true;
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel canAdvanceToNextVideo failed", {
          tabId: host.tabId,
          error
        });
        return false;
      }
    },
    async advanceToNextVideo(): Promise<PlayerAdvanceResult> {
      if (disposed) {
        return { triggered: false, reason: "player-unavailable" };
      }
      await autoAsrSyncChain.catch(() => {});
      if (disposed) {
        return { triggered: false, reason: "player-unavailable" };
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-player-command",
          payload: { command: "advanceToNextVideo" }
        });
        if (isRecord(resp) && resp.ok === true && isPlayerAdvanceResult(resp.advanceResult)) {
          return resp.advanceResult;
        }
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel advanceToNextVideo failed", {
          tabId: host.tabId,
          error
        });
      }
      return { triggered: false, reason: "player-unavailable" };
    },
    async navigateVideoTab(rawUrl: string): Promise<boolean> {
      if (disposed) {
        return false;
      }
      const safeUrl = resolveSafeVideoNavigationUrl(rawUrl);
      if (!safeUrl) {
        return false;
      }
      try {
        await updateTab(host.tabId, { url: safeUrl });
        return true;
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel navigateVideoTab failed", {
          tabId: host.tabId,
          url: safeUrl,
          error
        });
        return false;
      }
    },
    async setAutoAsrSuppressed(suppressed: boolean): Promise<void> {
      const next = Boolean(suppressed);
      if (disposed && next) {
        return;
      }
      autoAsrSuppressedSent = next;
      const task = autoAsrSyncChain
        .catch(() => {})
        .then(async () => {
          try {
            await sendTabMessage(host.tabId, {
              type: "side-panel-bridge-set-auto-asr-suppressed",
              suppressed: next
            });
          } catch (error) {
            logWarn("[BILISCRIPT] side-panel set-auto-asr-suppressed failed", {
              tabId: host.tabId,
              suppressed: next,
              error
            });
          }
        });
      autoAsrSyncChain = task;
      await task;
    },
    async fetchSubtitles(opts = {}): Promise<SidePanelBridgeSubtitlesResult | null> {
      if (disposed || opts.signal?.aborted) {
        return null;
      }
      const runIdAtStart = clipState.fetchRunId;
      const fetchSeq = ++fetchSubtitlesSeq;
      const prevFetchState = clipState.subtitleFetchState;
      const restoreFetchState =
        prevFetchState !== "loading"
          ? prevFetchState
          : clipState.subtitleBody.length > 0
            ? "ready"
            : clipState.noSubtitleReason
              ? "empty"
              : "idle";
      const retrying = opts.retryAsrId !== undefined || opts.resumeAsrId !== undefined;
      const isAsrFetch = Boolean(opts.manualAsr || opts.onDemandAsr || retrying);
      const asrRequestId = isAsrFetch
        ? String(opts.requestId || "").trim() || nextBridgeAsrRequestId()
        : undefined;
      const localAbort = new AbortController();
      const isStale = (): boolean =>
        disposed ||
        runIdAtStart !== clipState.fetchRunId ||
        fetchSeq !== fetchSubtitlesSeq;
      const isStaleOrAborted = (): boolean =>
        isStale() || localAbort.signal.aborted || Boolean(opts.signal?.aborted);

      let fetchStateRestored = false;
      const restoreFetchStateIfCurrent = (): void => {
        if (fetchStateRestored || isStale()) {
          return;
        }
        fetchStateRestored = true;
        if (clipState.subtitleFetchState !== "loading") {
          return;
        }
        clipState.setSubtitleFetchState(restoreFetchState);
        if (
          restoreFetchState === "ready" ||
          restoreFetchState === "empty" ||
          restoreFetchState === "error"
        ) {
          publishSubtitleStatusPhase(restoreFetchState);
        }
        notifyReaderPresenter({ kind: "rerender" });
      };

      const entry = asrRequestId
        ? {
            cancelDispatched: false,
            abortLocal: () => {
              localAbort.abort();
              restoreFetchStateIfCurrent();
            }
          }
        : null;
      if (asrRequestId && entry) {
        inFlightAsrRequests.set(asrRequestId, entry);
      }

      const onExternalAbort = (): void => {
        localAbort.abort();
        restoreFetchStateIfCurrent();
        if (asrRequestId) {
          void dispatchRemoteCancelAsr(asrRequestId);
        }
      };
      opts.signal?.addEventListener("abort", onExternalAbort, { once: true });

      if (!retrying) {
        clipState.setSubtitleFetchState("loading");
        publishSubtitleStatusPhase("loading");
      }
      try {
        const resp = await requestTabWithRetry(
          {
            type: "side-panel-bridge-fetch-subtitles",
            ...(opts.retryAsrId !== undefined ? { retryAsrId: opts.retryAsrId } : {}),
            ...(opts.resumeAsrId !== undefined ? { resumeAsrId: opts.resumeAsrId } : {}),
            ...(opts.forceRefresh ? { forceRefresh: true } : {}),
            ...(opts.manualAsr ? { manualAsr: true } : {}),
            ...(opts.onDemandAsr ? { onDemandAsr: true } : {}),
            ...(asrRequestId ? { requestId: asrRequestId } : {})
          },
          isOkSubtitlesResponse,
          isStaleOrAborted,
          localAbort.signal
        );
        if (isStaleOrAborted()) {
          if (localAbort.signal.aborted || Boolean(opts.signal?.aborted)) {
            restoreFetchStateIfCurrent();
          }
          return null;
        }
        if (!resp) {
          if (retrying) return null;
          clipState.setSubtitleFetchState("error");
          publishSubtitleStatusPhase("error");
          notifyReaderPresenter({ kind: "rerender" });
          return null;
        }
        if (currentContext?.clipKey && resp.result.context.clipKey !== currentContext.clipKey) {
          restoreFetchStateIfCurrent();
          return null;
        }
        if (retrying) {
          if (resp.result.retryAsrError) return resp.result;
          await triggerSubtitleSessionBoundary("source-track-switch");
          if (isStaleOrAborted()) return null;
        }
        applySubtitlesResult(resp.result);
        return resp.result;
      } finally {
        opts.signal?.removeEventListener("abort", onExternalAbort);
        if (asrRequestId && entry && inFlightAsrRequests.get(asrRequestId) === entry) {
          inFlightAsrRequests.delete(asrRequestId);
        }
      }
    },
    async cancelAsr(requestId: string): Promise<boolean> {
      return dispatchRemoteCancelAsr(requestId);
    },
    async fetchComments(limit = 20): Promise<SidePanelBridgeCommentsResult | null> {
      if (disposed) {
        return null;
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-fetch-comments",
          limit
        });
        return isOkCommentsResponse(resp) ? resp.result : null;
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel fetch-comments failed", {
          tabId: host.tabId,
          error
        });
        return null;
      }
    },
    async syncPlayerSubtitles(
      payload: Omit<SidePanelBridgeSyncPlayerSubtitlesMessage, "type">
    ): Promise<void> {
      if (disposed) {
        return;
      }
      await sendTabMessage(host.tabId, {
        type: "side-panel-bridge-sync-player-subtitles",
        ...payload
      });
    },
    async resolveAudioSource(
      payload: Omit<SidePanelBridgeResolveAudioSourceMessage, "type">
    ): Promise<SidePanelResolvedAudioSource | null> {
      if (disposed) {
        return null;
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-resolve-audio-source",
          ...payload
        });
        return isOkAudioSourceResponse(resp) ? resp.source : null;
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel resolve-audio-source failed", {
          tabId: host.tabId,
          error
        });
        return null;
      }
    },
    async captureScreenshot(opts: {
      theme: "light" | "dark";
      palette: "flyme" | "editorial";
    }): Promise<SidePanelBridgeCaptureScreenshotResponse> {
      if (disposed) {
        return { ok: true, result: { kind: "cancel", reason: "user" } };
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-capture-screenshot",
          theme: opts.theme,
          palette: opts.palette
        });
        if (isScreenshotResponse(resp)) {
          return resp;
        }
        return { ok: false, error: "截图请求未收到有效响应，请重试" };
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel capture-screenshot failed", {
          tabId: host.tabId,
          error
        });
        return {
          ok: false,
          error: error instanceof Error && error.message ? error.message : "截图请求失败，请重试"
        };
      }
    },
    async cancelScreenshot(): Promise<void> {
      if (disposed) {
        return;
      }
      try {
        await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-cancel-screenshot"
        });
      } catch {
      }
    },
    async captureVideoFrames(
      payload: Omit<SidePanelBridgeCaptureVideoFramesMessage, "type">,
      signal?: AbortSignal
    ): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
      if (disposed || signal?.aborted) {
        throw new DOMException("视频截帧已中止", "AbortError");
      }
      const rpcPromise = sendTabMessage(host.tabId, {
        type: "side-panel-bridge-capture-video-frames",
        ...payload
      });
      const outcome = await racePromiseWithAbort(rpcPromise, signal);
      if (outcome.aborted) {
        throw new DOMException("视频截帧已中止", "AbortError");
      }
      const resp = outcome.value;
      if (!isVideoFramesResponse(resp)) {
        throw new Error("跨上下文视频截帧未返回有效响应");
      }
      if (!resp.ok) {
        throw new Error(resp.error || "跨上下文视频截帧失败");
      }
      if ("frames" in resp) {
        return resp.frames;
      }
      return resp.frame;
    },
    getLiveStatus: () => cloneLiveStatusSnapshot(liveStatus),
    subscribeLiveStatus(listener) {
      liveStatusListeners.add(listener);
      return () => {
        liveStatusListeners.delete(listener);
      };
    },
    async sendLiveAction(payload: SidePanelLiveAction): Promise<SidePanelLiveStatusSnapshot | null> {
      if (disposed) {
        return null;
      }
      try {
        const resp = await sendTabMessage(host.tabId, {
          type: "side-panel-bridge-live-action",
          payload
        });
        if (isOkLiveStatusResponse(resp)) {
          return applyLiveStatus(resp.status);
        }
      } catch (error) {
        logWarn("[BILISCRIPT] side-panel live-action failed", {
          tabId: host.tabId,
          action: payload.action,
          error
        });
      }
      return null;
    }
  };

  cleanups.push(registerSidePanelBridgeRuntime(bridge));
  cleanups.push(subscribeSubtitleRefresh((opts) => bridge.fetchSubtitles(opts)));
  cleanups.push(
    subscribeReaderPresenter((event) => {
      if (
        !applyingBridgeSnapshot &&
        (event.kind === "subtitle-ready" ||
          event.kind === "secondary-subtitle-ready" ||
          event.kind === "segmentation-updated")
      ) {
        void syncSubtitlesBackToTab();
      }
    })
  );

  function requestContext(seq: number) {
    return requestTabWithRetry(
      { type: "side-panel-bridge-get-context" },
      isOkContextResponse,
      () => disposed || seq !== contextRequestSeq
    );
  }

  async function handleVideoContextSwitch(reloaded: boolean): Promise<void> {
    const seq = ++contextRequestSeq;
    const resp = await requestContext(seq);
    if (disposed || seq !== contextRequestSeq || !resp) {
      return;
    }

    const nextContext = resp.context;
    if (currentContext && buildClipIdentity(currentContext) === buildClipIdentity(nextContext)) {
      applyContext(nextContext);
      if (isReaderViewOpen()) {
        try {
          readerPorts.syncReadingViewPlayback(false, playbackState.currentTime);
        } catch {
        }
      }
      if (reloaded) {
        if (state.clip.subtitleBody.length > 0) {
          void syncSubtitlesBackToTab(true);
        } else {
          await bridge.fetchSubtitles();
        }
      }
      return;
    }

    cancelAllInFlightAsrRequests();
    const nextRunId = clipState.fetchRunId + 1;
    clipState.setFetchRunId(nextRunId);
    resetClipScope();
    resetClipSubtitlesAndCommunity();
    lastSyncedSubtitlesSignature = "";
    hadSyncedSecondaryTrack = false;
    applyContext(nextContext);

    await triggerSubtitleSessionBoundary("clip-switch");
    if (disposed || nextRunId !== clipState.fetchRunId) {
      return;
    }

    notifyReaderPresenter({ kind: "reset" });
    contentEventBus.emit("clip:switch-start", {
      url: nextContext.url,
      signature: nextContext.clipKey,
      runId: nextRunId
    });
    contentEventBus.emit("host:url-change", { url: nextContext.url });
    contentEventBus.emit("clip:switch-settled", {
      url: nextContext.url,
      signature: nextContext.clipKey
    });

    await bridge.fetchSubtitles();
  }

  async function executeIntent(intent: SidePanelIntent): Promise<void> {
    if (disposed) {
      return;
    }
    const readerUrl =
      ("readerUrl" in intent && intent.readerUrl) || bridge.getVideoUrl();

    switch (intent.action) {
      case "open": {
        await enterShell({ readerUrl, intent: "open" });
        const reader = await loadReaderDomain();
        reader.focusReadingView();
        return;
      }
      case "focus": {
        if (!isReaderViewOpen()) {
          await enterShell({ readerUrl, intent: "open" });
        }
        const reader = await loadReaderDomain();
        reader.focusReadingView();
        return;
      }
      case "overview": {
        await enterShell({ readerUrl, intent: "overview" });
        return;
      }
      case "quick-action": {
        const chat = intent.chat;
        await enterShell({
          readerUrl,
          intent: "chat",
          ...(chat?.prompt !== undefined ? { prompt: chat.prompt } : {}),
          ...(chat?.mode !== undefined ? { chatMode: chat.mode } : {}),
          ...(chat?.turnKind !== undefined ? { chatTurnKind: chat.turnKind } : {})
        });
        return;
      }
      case "open-settings": {
        if (!isReaderViewOpen()) {
          await enterShell({ readerUrl, intent: "open" });
        }
        const target = mapSidePanelSettingsSectionToTarget(intent.section);
        if (target) {
          requestUiCommand("open-settings", { target });
        } else {
          requestUiCommand("open-settings");
        }
        return;
      }
      case "hydrate-migration": {
        if (!isReaderViewOpen()) {
          await enterShell({ readerUrl, intent: "open" });
        }
        if (intent.migration) {
          await applyMigration(intent.migration);
        }
        if (!intent.migration?.settings?.open) {
          const reader = await loadReaderDomain();
          reader.focusReadingView();
        }
        return;
      }
      default: {
        const _exhaustive: never = intent;
        void _exhaustive;
      }
    }
  }

  let readyPromise: Promise<void> = Promise.resolve();

  function enqueueIntent(intent: SidePanelIntent): void {
    intentQueue = intentQueue
      .then(async () => {
        if (!mountSettled) {
          await readyPromise;
        }
        await executeIntent(intent);
      })
      .catch((error) => {
        logWarn("[BILISCRIPT] side-panel intent handling failed", {
          action: intent.action,
          error
        });
      });
  }

  cleanups.push(
    host.onTabEvent((event) => {
      if (disposed) {
        return;
      }
      if (event.kind === "playback-update") {
        applyPlaybackUpdate(event.playback);
        if (isReaderViewOpen()) {
          try {
            readerPorts.syncReadingViewPlayback(false, playbackState.currentTime);
          } catch {
          }
        }
        return;
      }
      if (event.kind === "clip-changed") {
        void handleVideoContextSwitch(false);
        return;
      }
      if (event.kind === "live-status-changed") {
        applyLiveStatus(event.status);
        return;
      }
      if (event.kind === "shortcut-action" && event.action === "toggleSubtitleLoop") {
        void loadReaderDomain()
          .then((reader) => reader.toggleCurrentSubtitleLoop?.())
          .catch(() => {});
      }
    })
  );

  cleanups.push(
    host.onTabUpdated((event) => {
      if (disposed) {
        return;
      }
      if (event.type === "side-panel-reconnected") {
        void handleVideoContextSwitch(false);
        return;
      }
      const urlChanged = Boolean(event.url) && event.url !== (currentContext?.url || "");
      const reloaded = event.status === "complete";
      if (!urlChanged && !reloaded) {
        return;
      }
      void handleVideoContextSwitch(reloaded);
    })
  );

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    cancelAllInFlightAsrRequests(true);
    try {
      contentEventBus.emit("side-panel:state-changed", { open: false });
    } catch {
    }
    if (autoAsrSuppressedSent) {
      void bridge.setAutoAsrSuppressed(false);
    }
    playbackListeners.clear();
    liveStatusListeners.clear();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn?.();
      } catch {
      }
    }
    host.dispose();
  }

  cleanups.push(
    host.onClose(() => {
      dispose();
    })
  );
  if (typeof window !== "undefined") {
    const onUnloadDispose = () => {
      dispose();
    };
    window.addEventListener("beforeunload", onUnloadDispose);
    window.addEventListener("pagehide", onUnloadDispose);
    cleanups.push(() => {
      window.removeEventListener("beforeunload", onUnloadDispose);
      window.removeEventListener("pagehide", onUnloadDispose);
    });
  }

  readyPromise = (async () => {
    try {
      const startupSeq = contextRequestSeq;
      const context = requestContext(startupSeq);
      const settings = await loadSettings().catch(() => state.settings);
      if (disposed) {
        return;
      }
      if (settings) {
        state.setSettings(settings);
      }
      bindWatcher();
      await applyPrePaint(state.settings).catch(() => {});

      const ctxResp = await context;
      if (disposed) {
        return;
      }
      if (ctxResp && startupSeq === contextRequestSeq) {
        applyContext(ctxResp.context);
      }

      await enterShell({ readerUrl: bridge.getVideoUrl(), intent: "open" });
      if (!disposed && host.root) {
        host.root.dataset.sidePanelState = "mounted";
      }
    } catch (error) {
      logWarn("[BILISCRIPT] side-panel runtime bootstrap failed", error);
      renderSidePanelStatus(
        host.root,
        "error",
        "侧栏连接失败，请点击「重新连接」重试。",
        () => {
          dispose();
          void startSidePanelRuntime(options);
        }
      );
    } finally {
      mountSettled = true;
    }
  })();

  cleanups.push(
    host.onIntent((intent) => {
      enqueueIntent(intent);
    })
  );

  await readyPromise;

  return {
    host,
    bridge,
    ready: readyPromise,
    getContext: () => currentContext,
    dispose
  };
}
