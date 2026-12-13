import type { KnownSettings, Settings } from "@biliscript/core/settings/defaults";
import { logWarn } from "@biliscript/core/shared/logging";
import { publishSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import {
  clipState,
  isReaderViewOpen,
  state,
  triggerSubtitleSessionBoundary
} from "@biliscript/reader/core/state";
import { getSettings } from "../core/runtime.js";
import { bindSettingsWatcher } from "../reader/init-essentials.js";
import { ensureReaderDomain, type ReaderDomain } from "../reader/lazy-reader.js";
import { applyPrePaintReaderTheme } from "../reader/lazy-reader-presentation.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import {
  notifyReaderPresenter,
  readerPorts,
  registerContentCapabilities,
  requestUiCommand,
  subscribeReaderPresenter,
  subscribeSubtitleRefresh,
  type UiSettingsTarget
} from "../reader/reader-bus.js";
import type { EnterReaderShellOptions } from "../reader/shell.js";
import { contentEventBus, resetClipScope } from "../shared/content-event-bus.js";
import { registerDebugLogGate } from "../shared/debug-log-gate.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type {
  SidePanelBridgeCommentsResult,
  SidePanelBridgeContentMessage,
  SidePanelBridgeResolveAudioSourceMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelIntent,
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

export type SendTabMessageFn = (
  tabId: number,
  message: SidePanelBridgeContentMessage
) => Promise<unknown>;

export interface StartSidePanelRuntimeOptions {
  host?: SidePanelHostHandle;
  hostOptions?: MountSidePanelHostOptions;
  sendTabMessage?: SendTabMessageFn;
  loadSettings?: () => Promise<Settings>;
  saveSettings?: (patch: Partial<KnownSettings>) => Promise<void>;
  retryDelaysMs?: readonly number[];
  enterReaderShell?: (options: EnterReaderShellOptions) => Promise<void>;
  ensureReaderDomain?: () => Promise<Pick<ReaderDomain, "focusReadingView">>;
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

function waitDelay(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function mapSidePanelSettingsSectionToTarget(
  section?: string
): UiSettingsTarget | undefined {
  const normalized = String(section || "").trim().toLowerCase();
  switch (normalized) {
    case "appearance":
    case "theme":
    case "display":
      return "appearance";
    case "shortcuts":
      return "shortcuts";
    case "asr":
    case "voice":
      return "asr";
    case "live":
      return "live";
    case "gemini-key":
      return "gemini-key";
    case "note-export":
    case "export":
      return "note-export";
    case "agent":
      return "agent";
    case "agent-address":
      return "agent-address";
    default:
      return undefined;
  }
}

function buildClipIdentity(context: SidePanelTabVideoContext): string {
  const clipKey = String(context.clipKey || "").trim();
  const cid = String(context.cid || "").trim();
  const bvid = String(context.bvid || context.youtubeVideoId || "").trim();
  return `${context.site}|${clipKey || context.url}|${bvid}|${cid}|${context.pageIndex ?? 1}`;
}

function buildSubtitleSyncSignature(): string {
  const primary = state.clip.subtitleBody;
  const secondary = state.clip.secondarySubtitle;
  const primaryTail = primary.length > 0 ? primary[primary.length - 1]?.content ?? "" : "";
  const secondaryTail =
    secondary.body.length > 0 ? secondary.body[secondary.body.length - 1]?.content ?? "" : "";
  return [
    state.clip.currentClipSignature,
    state.clip.selectedSubtitleId,
    state.clip.selectedSubtitleUrl,
    state.clip.selectedSubtitleLang,
    String(primary.length),
    primaryTail,
    secondary.state,
    secondary.id,
    secondary.url,
    String(secondary.body.length),
    secondaryTail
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

export async function startSidePanelRuntime(
  options: StartSidePanelRuntimeOptions = {}
): Promise<SidePanelRuntimeHandle> {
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

  const host = options.host ?? (await mountSidePanelHost(options.hostOptions));
  const sendTabMessage = options.sendTabMessage ?? defaultSendTabMessage;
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
  let currentClipIdentity = "";
  let playbackState: SidePanelPlaybackState = defaultPlaybackState();
  let switchSeq = 0;
  let applyingBridgeSnapshot = false;
  let lastSyncedSubtitlesSignature = "";
  let hadSyncedSecondaryTrack = false;
  let intentQueue: Promise<void> = Promise.resolve();
  let mountSettled = false;

  const cleanups: Array<() => void> = [];

  async function requestTabWithRetry<R>(
    message: SidePanelBridgeContentMessage,
    guard: (value: unknown) => value is R,
    isCancelled: () => boolean = () => disposed
  ): Promise<R | null> {
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      if (isCancelled()) {
        return null;
      }
      try {
        const resp = await sendTabMessage(host.tabId, message);
        if (guard(resp)) {
          return resp;
        }
      } catch (error) {
        if (attempt === retryDelaysMs.length) {
          logWarn("[BILISCRIPT] side-panel bridge request failed", {
            tabId: host.tabId,
            type: message.type,
            error
          });
        }
      }
      const delay = retryDelaysMs[attempt];
      if (delay === undefined || isCancelled()) {
        return null;
      }
      await waitDelay(delay);
    }
    return null;
  }

  function applySubtitlesResult(result: SidePanelBridgeSubtitlesResult): void {
    applyingBridgeSnapshot = true;
    try {
      currentContext = result.context;
      currentClipIdentity = buildClipIdentity(result.context);
      playbackState = {
        ...result.context.playback,
        loopRange: result.context.playback.loopRange
          ? { ...result.context.playback.loopRange }
          : null
      };
      applyContextToClipState(result.context);
      clipState.setSubtitles([...result.subtitles]);
      clipState.setSelectedSubtitleId(result.selectedSubtitleId || "");
      clipState.setSelectedSubtitleUrl(result.selectedSubtitleUrl || "");
      clipState.setSelectedSubtitleLang(result.selectedSubtitleLang || "");
      clipState.setSubtitleTrackIsManual(Boolean(result.subtitleTrackIsManual));
      clipState.setSubtitleBody([...result.subtitleBody]);
      clipState.setRawSubtitleBody([...result.rawSubtitleBody]);
      clipState.setAiSubtitleBody([...result.aiSubtitleBody]);
      if (result.secondarySubtitle.state === "ready" && result.secondarySubtitle.body.length > 0) {
        clipState.applySecondarySubtitle({
          id: result.secondarySubtitle.id || "",
          url: result.secondarySubtitle.url || "",
          body: [...result.secondarySubtitle.body]
        });
      } else if (result.secondarySubtitle.state === "loading") {
        clipState.markSecondarySubtitleLoading({
          id: result.secondarySubtitle.id || "",
          url: result.secondarySubtitle.url || ""
        });
      } else if (result.secondarySubtitle.state === "error") {
        clipState.markSecondarySubtitleError({
          id: result.secondarySubtitle.id || "",
          url: result.secondarySubtitle.url || ""
        });
      } else {
        clipState.clearSecondarySubtitle();
      }
      clipState.setChapters([...result.chapters]);
      clipState.setNoSubtitleReason(result.noSubtitleReason ?? null);
      clipState.setNoSubtitleDetail(result.noSubtitleDetail ?? "");
      clipState.setSubtitleFetchState(result.subtitleFetchState);
      lastSyncedSubtitlesSignature = buildSubtitleSyncSignature();
      hadSyncedSecondaryTrack =
        result.secondarySubtitle.state === "ready" && result.secondarySubtitle.body.length > 0;
    } finally {
      applyingBridgeSnapshot = false;
    }

    if (result.subtitleBody.length > 0) {
      publishSubtitleStatusPhase("ready");
      notifyReaderPresenter({ kind: "subtitle-ready" });
    } else if (result.subtitleFetchState === "empty") {
      publishSubtitleStatusPhase("empty");
      notifyReaderPresenter({ kind: "rerender" });
    } else if (result.subtitleFetchState === "error") {
      publishSubtitleStatusPhase("error");
      notifyReaderPresenter({ kind: "rerender" });
    } else {
      notifyReaderPresenter({ kind: "rerender" });
    }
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
    getPlaybackState: () => ({
      ...playbackState,
      loopRange: playbackState.loopRange ? { ...playbackState.loopRange } : null
    }),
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
          playbackState = {
            ...resp.playback,
            loopRange: resp.playback.loopRange ? { ...resp.playback.loopRange } : null
          };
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
    async fetchSubtitles(opts = {}): Promise<SidePanelBridgeSubtitlesResult | null> {
      const seqAtStart = switchSeq;
      const runIdAtStart = clipState.fetchRunId;
      clipState.setSubtitleFetchState("loading");
      publishSubtitleStatusPhase("loading");
      const resp = await requestTabWithRetry(
        {
          type: "side-panel-bridge-fetch-subtitles",
          ...(opts.forceRefresh ? { forceRefresh: true } : {}),
          ...(opts.manualAsr ? { manualAsr: true } : {})
        },
        isOkSubtitlesResponse,
        () => disposed || seqAtStart !== switchSeq || runIdAtStart !== clipState.fetchRunId
      );
      if (disposed || seqAtStart !== switchSeq || runIdAtStart !== clipState.fetchRunId) {
        return null;
      }
      if (!resp) {
        clipState.setSubtitleFetchState("error");
        publishSubtitleStatusPhase("error");
        notifyReaderPresenter({ kind: "rerender" });
        return null;
      }
      applySubtitlesResult(resp.result);
      return resp.result;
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

  async function handleVideoContextSwitch(trigger: {
    url?: string;
    clipKey?: string;
    reloaded?: boolean;
  }): Promise<void> {
    const seq = ++switchSeq;
    const resp = await requestTabWithRetry(
      { type: "side-panel-bridge-get-context" },
      isOkContextResponse,
      () => disposed || seq !== switchSeq
    );
    if (disposed || seq !== switchSeq || !resp) {
      return;
    }

    const nextContext = resp.context;
    const nextIdentity = buildClipIdentity(nextContext);
    const sameClip = Boolean(currentClipIdentity) && nextIdentity === currentClipIdentity;

    playbackState = {
      ...nextContext.playback,
      loopRange: nextContext.playback.loopRange ? { ...nextContext.playback.loopRange } : null
    };

    if (sameClip) {
      currentContext = nextContext;
      applyContextToClipState(nextContext);
      if (isReaderViewOpen()) {
        try {
          readerPorts.syncReadingViewPlayback(false, playbackState.currentTime);
        } catch {
        }
      }
      if (trigger.reloaded) {
        if (state.clip.subtitleBody.length > 0) {
          void syncSubtitlesBackToTab(true);
        } else {
          await bridge.fetchSubtitles();
        }
      }
      return;
    }

    const nextRunId = clipState.fetchRunId + 1;
    clipState.setFetchRunId(nextRunId);
    resetClipScope();
    resetClipSubtitlesAndCommunity();
    currentContext = nextContext;
    currentClipIdentity = nextIdentity;
    lastSyncedSubtitlesSignature = "";
    hadSyncedSecondaryTrack = false;
    applyContextToClipState(nextContext);

    await triggerSubtitleSessionBoundary("clip-switch");
    if (disposed || seq !== switchSeq) {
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
        playbackState = {
          ...event.playback,
          loopRange: event.playback.loopRange ? { ...event.playback.loopRange } : null
        };
        if (isReaderViewOpen()) {
          try {
            readerPorts.syncReadingViewPlayback(false, playbackState.currentTime);
          } catch {
          }
        }
        return;
      }
      if (event.kind === "clip-changed") {
        void handleVideoContextSwitch({
          url: event.url,
          ...(event.clipKey ? { clipKey: event.clipKey } : {})
        });
      }
    })
  );

  cleanups.push(
    host.onTabUpdated((event) => {
      if (disposed) {
        return;
      }
      const urlChanged = Boolean(event.url) && event.url !== (currentContext?.url || "");
      const reloaded = event.status === "complete";
      if (!urlChanged && !reloaded) {
        return;
      }
      void handleVideoContextSwitch({
        url: event.url,
        reloaded
      });
    })
  );

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    switchSeq += 1;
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

  readyPromise = (async () => {
    try {
      const settings = await loadSettings().catch(() => state.settings);
      if (disposed) {
        return;
      }
      if (settings) {
        state.setSettings(settings);
      }
      bindWatcher();
      await applyPrePaint(state.settings).catch(() => {});

      const ctxResp = await requestTabWithRetry(
        { type: "side-panel-bridge-get-context" },
        isOkContextResponse
      );
      if (disposed) {
        return;
      }
      if (ctxResp) {
        currentContext = ctxResp.context;
        currentClipIdentity = buildClipIdentity(ctxResp.context);
        playbackState = {
          ...ctxResp.context.playback,
          loopRange: ctxResp.context.playback.loopRange
            ? { ...ctxResp.context.playback.loopRange }
            : null
        };
        applyContextToClipState(ctxResp.context);
      }

      const initialUrl = currentContext?.url || host.getCurrentUrl() || "";
      await enterShell({ readerUrl: initialUrl, intent: "open" });
      if (!disposed && host.root) {
        host.root.dataset.sidePanelState = "mounted";
      }
    } catch (error) {
      logWarn("[BILISCRIPT] side-panel runtime bootstrap failed", error);
      if (host.root) {
        host.root.dataset.sidePanelState = "error";
      }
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
