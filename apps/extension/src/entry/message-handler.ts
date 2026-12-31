import { state, uiState, clipState, isReaderViewOpen, getReaderShellState, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import { BILISCRIPT_VERSION } from "@biliscript/core/settings/defaults";

import { startUrlWatcher } from "../core/url-watcher.js";
import { contentEventBus, getCurrentClipScope } from "../shared/content-event-bus.js";
import {
  createClipSwitchTransaction,
  isIdempotentClipSignatureRewrite
} from "./clip-switch-transaction.js";
import { syncWatchLaterRemoveForCurrentRoute } from "./watchlater-route-sync.js";
import {
  getErrorMessage,
  isStaleRunError
} from "@biliscript/core/shared/error-helpers";
import { createBridgeError, serializeBridgeErrorFields } from "../agent-bridge/error-meta.js";

import { ensureSummarizeChain } from "../subtitle/lazy.js";
import { ensureUiReady } from "../ui/lazy-ui.js";

import { isPlayerAiLoaded } from "../ai/lazy-player-ai.js";

import { ensureReaderShell } from "../reader/lazy-shell.js";
import { enforceNormalPageStateIfNeeded } from "../reader/page-guard.js";
import {
  isAutoOpenSuppressedForUrl,
  reconcileAutoOpenSuppressionForUrl
} from "../reader/auto-open-suppression.js";
import {
  requestLiveCompanionStop,
  requestSubtitleRefresh,
  setAutoAsrOnOpenSuppressed
} from "../reader/event-bus.js";
import { syncPlayerAiQuickAction } from "../reader/init-essentials.js";
import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  detectSiteFromUrl,
  getSiteCapabilities,
  parseYoutubeRouteSurface
} from "@biliscript/reader/shared/site";

import {
  isReaderMode,
  isSupportedVideoPage,
  isAutoOpenEligible,
  parseBiliUrlTarget,
  readDomActiveEpisodeHint,
  supportsReaderModeUrlSync,
  computeCurrentClipSignature,
  type ClipSignatureEpisodeHint
} from "../bilibili/video-id-shared.js";
import type {
  ContentScriptMessage,
  ContentScriptMessageType,
  ResponseOf,
  SendResponse,
  SidePanelBridgeContentMessage
} from "../shared/messaging-protocol.js";
import { registerContentScriptDispatcher } from "../shared/messaging.js";
import { isFirefoxRuntime, isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import {
  isBrowserSidePanelModeEnabled,
  isSidePanelOpenForTab,
  setSidePanelOpenForTab,
  syncSidePanelModePreference
} from "../shared/side-panel-page-state.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

type SidePanelTabBridgeModule = typeof import("../reader/window/side-panel-tab-bridge.js");
const sidePanelTabBridgeLoader = createLazyLoader<SidePanelTabBridgeModule>(() => import("../reader/window/side-panel-tab-bridge.js"));

function syncSidePanelBridgeForOpenState(open: boolean): void {
  if (open) {
    void sidePanelTabBridgeLoader
      .load()
      .then((mod) => mod.syncSidePanelTabBridgeOpenState(isSidePanelOpenForTab()))
      .catch((error) => logWarn("[BILISCRIPT] side-panel tab bridge load failed", error));
  } else if (sidePanelTabBridgeLoader.isLoaded()) {
    void sidePanelTabBridgeLoader
      .load()
      .then((mod) => mod.syncSidePanelTabBridgeOpenState(false))
      .catch(() => {});
  }
}

export function bindRuntimeEvents() {
  if (state.ui.runtimeEventsBound) {
    return;
  }
  uiState.setRuntimeEventsBound(true);

  contentEventBus.on("side-panel:state-changed", ({ open }) => {
    syncSidePanelBridgeForOpenState(Boolean(open));
  });
  if (isSidePanelOpenForTab()) {
    syncSidePanelBridgeForOpenState(true);
  }

  registerContentScriptDispatcher(dispatchContentScriptMessage);
  chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse: SendResponse) => {
    return dispatchContentScriptMessage(rawMessage, sendResponse);
  });
}

type Msg<T extends ContentScriptMessageType> = Extract<ContentScriptMessage, { type: T }>;
type ContentScriptReply<K extends ContentScriptMessageType> = (response: ResponseOf<Msg<K>>) => void;

type ContentScriptHandler<K extends ContentScriptMessageType> = (
  message: Msg<K>,
  sendResponse: ContentScriptReply<K>
) => boolean;

type ReaderShellEntryType = "reader-enter" | "reader-restore";

function runAsyncMessage<K extends ContentScriptMessageType>(
  sendResponse: ContentScriptReply<K>,
  task: () => Promise<ResponseOf<Msg<K>>>,
  warnLabel?: string
): boolean {
  void (async () => {
    try {
      sendResponse(await task());
    } catch (error) {
      if (warnLabel) {
        logWarn(warnLabel, error);
      }
      sendResponse({ ok: false, error: getErrorMessage(error) } as ResponseOf<Msg<K>>);
    }
  })();
  return true;
}

function handleReaderShellEnter(
  message: Msg<ReaderShellEntryType>,
  sendResponse: ContentScriptReply<ReaderShellEntryType>
): boolean {
  const migration = message.type === "reader-enter" ? message.migration : undefined;
  if (!migration && !isNativeSidePanelHost() && isBrowserSidePanelModeEnabled()) {
    sendResponse({ ok: true });
    return false;
  }
  return runAsyncMessage(
    sendResponse,
    async () => {
      if (migration) {
        syncSidePanelModePreference(false);
        setSidePanelOpenForTab(false);
        state.patchSettings({ readerSplitLayout: false });
      }
      const shell = await ensureReaderShell();
      const chat = message.type === "reader-enter" ? message.chat : undefined;
      const overview = message.type === "reader-enter" ? message.overview : undefined;
      await shell.enterReaderShell({
        readerUrl: String(message.readerUrl || ""),
        intent:
          message.type === "reader-restore"
            ? "restore"
            : overview?.manual
              ? "overview"
              : chat
                ? "chat"
                : "open",
        ...(chat?.prompt !== undefined ? { prompt: chat.prompt } : {}),
        ...(chat?.mode !== undefined ? { chatMode: chat.mode } : {}),
        ...(chat?.turnKind !== undefined ? { chatTurnKind: chat.turnKind } : {})
      });
      if (migration) {
        await shell.applyReaderMigrationSnapshot(migration);
      }
      return { ok: true };
    },
    "[BILISCRIPT] reading shell enter failed"
  );
}

type AgentBridgeContentMessageType =
  | "agent-bridge-snapshot"
  | "agent-bridge-subtitles"
  | "agent-bridge-transcribe"
  | "agent-bridge-comments"
  | "agent-bridge-frame";

function sendAgentBridgeError<K extends AgentBridgeContentMessageType>(
  sendResponse: ContentScriptReply<K>,
  error: unknown
): void {
  sendResponse({ ok: false, ...serializeBridgeErrorFields(error) } as ResponseOf<Msg<K>>);
}

function handleAgentBridgeMessage<K extends AgentBridgeContentMessageType>(
  sendResponse: ContentScriptReply<K>,
  run: (mod: typeof import("../agent-bridge/content.js")) => Promise<ResponseOf<Msg<K>>>
): boolean {
  if (!getSiteCapabilities(state.clip.site).supportsAgentBridge) {
    sendAgentBridgeError(sendResponse, createBridgeError("当前站点不支持 Agent 桥接", "INVALID_URL"));
    return false;
  }
  void (async () => {
    try {
      sendResponse(await run(await import("../agent-bridge/content.js")));
    } catch (error) {
      sendAgentBridgeError(sendResponse, error);
    }
  })();
  return true;
}

function handleSidePanelBridgeMessage<K extends SidePanelBridgeContentMessage["type"]>(
  sendResponse: ContentScriptReply<K>,
  run: (mod: SidePanelTabBridgeModule) => Promise<ResponseOf<Msg<K>>> | ResponseOf<Msg<K>>
): boolean {
  return runAsyncMessage(sendResponse, async () => run(await sidePanelTabBridgeLoader.load()));
}

type SidePanelContentMessageType =
  | "side-panel-state-changed"
  | SidePanelBridgeContentMessage["type"];
type BaseContentMessageType = Exclude<ContentScriptMessageType, SidePanelContentMessageType>;

const baseContentMessageHandlers = {
  "host-url-changed": (_message, sendResponse) => {
    checkHostUrl?.();
    sendResponse({ ok: true, version: BILISCRIPT_VERSION });
    return false;
  },
  "reader-enter": handleReaderShellEnter,
  "reader-restore": handleReaderShellEnter,
  "reader-toggle": (message, sendResponse) => {
    if (!isNativeSidePanelHost() && isBrowserSidePanelModeEnabled()) {
      sendResponse({ ok: true, open: false });
      return false;
    }
    return runAsyncMessage(
      sendResponse,
      async () => {
        const shell = await ensureReaderShell();
        if (isReaderViewOpen() || getReaderShellState() === "entering") {
          await shell.exitReaderShell({ reason: "manual" });
          return { ok: true, open: false };
        }
        await shell.enterReaderShell({ readerUrl: String(message.readerUrl || ""), intent: "open" });
        return { ok: true, open: true };
      },
      "[BILISCRIPT] reading shell toggle failed"
    );
  },
  "toggle-player-subtitles": (_message, sendResponse) => {
    return runAsyncMessage(
      sendResponse,
      async () => {
        const mod = await import("../live/player-interpret.js");
        return mod.togglePlayerSubtitleFromShortcut();
      },
      "[BILISCRIPT] toggle player subtitles failed"
    );
  },
  "live-session-takeover": (_message, sendResponse) => {
    try {
      requestLiveCompanionStop("takeover");
      sendResponse({ ok: true });
    } catch {
      sendResponse({ ok: false });
    }
    return false;
  },
  "agent-bridge-snapshot": (_m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, async (mod) => ({
      ok: true,
      snapshot: mod.collectAgentBridgeTabSnapshot()
    })),
  "agent-bridge-subtitles": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeSubtitles(m.remote)),
  "agent-bridge-transcribe": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeTranscribe(m.force, m.remote)),
  "agent-bridge-comments": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeComments(m.remote)),
  "agent-bridge-frame": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeFrame(m))
} satisfies { [K in BaseContentMessageType]: ContentScriptHandler<K> };

const sidePanelContentMessageHandlers = {
  "side-panel-state-changed": (message, sendResponse) => {
    const open = Boolean(message.open);
    setSidePanelOpenForTab(open);
    if (!open) {
      setAutoAsrOnOpenSuppressed(false);
    }
    contentEventBus.emit("side-panel:state-changed", { open });
    if (
      open &&
      !isNativeSidePanelHost() &&
      (isReaderViewOpen() || getReaderShellState() === "entering" || isReaderMode())
    ) {
      if (isFirefoxRuntime() && isReaderViewOpen()) {
        return runAsyncMessage(sendResponse, async () => {
          const shell = await ensureReaderShell();
          const migration = shell.captureReaderMigrationSnapshot();
          await shell.closeOverlayForSidePanelMigration();
          return { ok: true, migration };
        });
      }
      void ensureReaderShell()
        .then((shell) => shell.closeOverlayForSidePanelMigration())
        .catch((error) => logWarn("[BILISCRIPT] close overlay on side-panel open failed", error));
    }
    sendResponse({ ok: true });
    return false;
  },
  "side-panel-bridge-get-context": (_m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) => ({
      ok: true,
      context: mod.collectSidePanelTabContext()
    })),
  "side-panel-bridge-fetch-subtitles": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeFetchSubtitles(m)
    ),
  "side-panel-bridge-cancel-asr": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeCancelAsr(m)
    ),
  "side-panel-bridge-fetch-comments": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeFetchComments(m)
    ),
  "side-panel-bridge-player-command": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgePlayerCommand(m)
    ),
  "side-panel-bridge-sync-player-subtitles": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeSyncPlayerSubtitles(m)
    ),
  "side-panel-bridge-resolve-audio-source": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeResolveAudioSource(m)
    ),
  "side-panel-bridge-capture-screenshot": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeCaptureScreenshot(m)
    ),
  "side-panel-bridge-cancel-screenshot": (_m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeCancelScreenshot()
    ),
  "side-panel-bridge-capture-video-frames": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeCaptureVideoFrames(m)
    ),
  "side-panel-bridge-live-action": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeLiveAction(m)
    ),
  "side-panel-bridge-set-auto-asr-suppressed": (m, sendResponse) =>
    handleSidePanelBridgeMessage(sendResponse, (mod) =>
      mod.handleSidePanelBridgeSetAutoAsrSuppressed(m)
    )
} satisfies { [K in SidePanelContentMessageType]: ContentScriptHandler<K> };

const contentMessageHandlerTable: Partial<{ [K in ContentScriptMessageType]: ContentScriptHandler<K> }> =
  { ...baseContentMessageHandlers, ...sidePanelContentMessageHandlers };

export function dispatchContentScriptMessage(rawMessage: unknown, sendResponse: SendResponse): boolean {
  if (!rawMessage || typeof rawMessage !== "object" || !("type" in rawMessage)) {
    return false;
  }
  const t = rawMessage.type;
  if (typeof t !== "string" || !Object.prototype.hasOwnProperty.call(contentMessageHandlerTable, t)) {
    return false;
  }
  const handler: unknown = Reflect.get(contentMessageHandlerTable, t);
  if (typeof handler !== "function") {
    return false;
  }
  return Boolean(handler(rawMessage, sendResponse));
}

export function startSubtitlePrefetch(): void {
  void kickSubtitleFetch(() => requestSubtitleRefresh(), {
    skipIfInHandOrInFlight: true,
    awaitVideoMetadata: true,
    signal: getCurrentClipScope().signal,
    onChainLoadFailed: (error) => logWarn("[BILISCRIPT] prefetch load failed", { error }),
    continueAfterChainLoadFailed: true,
    onRefreshFailed: (error) => logWarn("[BILISCRIPT] prefetch failed", { error })
  }).catch((error) => {
    logWarn("[BILISCRIPT] prefetch failed", error);
  });
}

function reportAutoRefreshFailure(error: unknown): void {
  if (!isStaleRunError(error)) {
    logWarn("[BILISCRIPT] auto refresh failed", error);
  }
}

function readActiveEpisodeHint(url: string): ClipSignatureEpisodeHint | undefined {
  const t = parseBiliUrlTarget(url);
  if (!t || (t.kind !== "bangumi" && t.kind !== "cheese") || t.targetType !== "ss") return undefined;
  const fromDom = readDomActiveEpisodeHint(url);
  if (fromDom) return fromDom;
  const c = state.clip;
  return c.contentKind === t.kind && (!c.seasonId || c.seasonId === t.id) && (c.epId || c.cid)
    ? { kind: t.kind, epId: c.epId, cid: c.cid }
    : undefined;
}

let checkHostUrl: (() => void) | undefined;

export function bindUrlChangeHandler() {
  if (state.ui.urlWatcherStarted) return;

  const computeSignature = () => computeCurrentClipSignature(location.href, readActiveEpisodeHint(location.href));
  const transaction = createClipSwitchTransaction({
    readUrl: () => location.href,
    computeSignature,
    readSignature: () => state.clip.currentClipSignature,
    writeIdentity: (url, signature) => {
      clipState.setSite(detectSiteFromUrl(url));
      clipState.setCurrentUrl(url);
      clipState.setCurrentClipSignature(signature);
    },
    isEquivalentClipTransition: ({ previousSignature, nextSignature }) =>
      isIdempotentClipSignatureRewrite(previousSignature, nextSignature, state.clip),
    onClipSwitch: ({ nextUrl }) => {
      reconcileAutoOpenSuppressionForUrl(nextUrl);
    },
    readRunId: () => clipState.fetchRunId,
    writeRunId: (runId) => {
      clipState.setFetchRunId(runId);
      void triggerSubtitleSessionBoundary("clip-switch");
    },
    enforceNormalPageStateIfNeeded,
    isReaderViewOpen,
    isReaderMode: (url: string) =>
      !isBrowserSidePanelModeEnabled() && supportsReaderModeUrlSync(url) && isReaderMode(url),
    isSupportedVideoPage,
    shouldAutoOpen: (url: string) =>
      !isBrowserSidePanelModeEnabled() &&
      Boolean(
        state.settings?.autoOpenReader &&
          isAutoOpenEligible(url) &&
          parseYoutubeRouteSurface(url)?.surface !== "live" &&
          !isAutoOpenSuppressedForUrl(url)
      ),
    isPlayerAiLoaded: () => getSiteCapabilities(state.clip.site).supportsPlayerQuickAiButton && isPlayerAiLoaded(),
    ensureUiReady,
    resetClipState: async () => {
      const chain = await ensureSummarizeChain();
      chain.resetClipState();
    },
    syncPlayerAiQuickAction,
    enterReaderShellOnUrlNavigation: async (nextUrl) => {
      const shell = await ensureReaderShell();
      await shell.enterReaderShellOnUrlNavigation({ readerUrl: nextUrl });
    },
    refreshReaderClip: async () => {
      void kickSubtitleFetch((chain) => chain.refreshClip(), {
        awaitVideoMetadata: true,
        signal: getCurrentClipScope().signal,
        onChainLoadFailed: reportAutoRefreshFailure,
        onRefreshFailed: reportAutoRefreshFailure
      });
    },
    exitReaderShell: async () => {
      const shell = await ensureReaderShell();
      await shell.exitReaderShell({ reason: "navigation" });
    },
    startSubtitlePrefetch: () => {
      if (parseYoutubeRouteSurface(location.href)?.surface === "live") {
        void ensureSummarizeChain().then((c) => c.handleYoutubeLiveRoute?.("nav"));
        return;
      }
      startSubtitlePrefetch();
    },
    logWarn
  });

  checkHostUrl = startUrlWatcher(computeSignature, () => {
    transaction.handleUrlChange();
    void syncWatchLaterRemoveForCurrentRoute();
  });
}
