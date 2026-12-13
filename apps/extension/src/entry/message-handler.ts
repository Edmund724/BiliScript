import { state, uiState, clipState, isReaderViewOpen, getReaderShellState, triggerSubtitleSessionBoundary } from "@biliscript/reader/core/state";

import { startUrlWatcher } from "../core/url-watcher.js";
import { contentEventBus, getCurrentClipScope } from "../shared/content-event-bus.js";
import {
  createClipSwitchTransaction,
  isIdempotentClipSignatureRewrite
} from "./clip-switch-transaction.js";
import {
  getErrorMessage,
  isStaleRunError
} from "@biliscript/core/shared/error-helpers";

import { ensureSummarizeChain } from "../subtitle/lazy.js";
import { ensureUiReady } from "../ui/lazy-ui.js";

import { isPlayerAiLoaded } from "../ai/lazy-player-ai.js";

import { ensureReaderShell } from "../reader/lazy-shell.js";
import { enforceNormalPageStateIfNeeded } from "../reader/page-state.js";
import {
  isAutoOpenSuppressedForUrl,
  reconcileAutoOpenSuppressionForUrl
} from "../reader/auto-open-suppression.js";
import { requestLiveCompanionStop, requestSubtitleRefresh } from "../reader/reader-bus.js";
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
  SendResponse
} from "../shared/messaging-protocol.js";
import { registerContentScriptDispatcher } from "../shared/messaging.js";

export function bindRuntimeEvents() {
  if (state.ui.runtimeEventsBound) {
    return;
  }
  uiState.setRuntimeEventsBound(true);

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
  return runAsyncMessage(
    sendResponse,
    async () => {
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
      return { ok: true };
    },
    "[BILISCRIPT] reading shell enter failed"
  );
}

function handleAgentBridgeMessage<K extends ContentScriptMessageType>(
  sendResponse: ContentScriptReply<K>,
  run: (mod: typeof import("../agent-bridge/content.js")) => Promise<ResponseOf<Msg<K>>>
): boolean {
  if (!getSiteCapabilities(state.clip.site).supportsAgentBridge) {
    sendResponse({ ok: false, error: "当前站点不支持 Agent 桥接" } as ResponseOf<Msg<K>>);
    return false;
  }
  return runAsyncMessage(sendResponse, async () => run(await import("../agent-bridge/content.js")));
}

const contentMessageHandlerTable = {
  "reader-enter": handleReaderShellEnter,
  "reader-restore": handleReaderShellEnter,
  "reader-close": (_message, sendResponse) =>
    runAsyncMessage(sendResponse, async () => {
      await (await ensureReaderShell()).exitReaderShell({ reason: "manual" });
      return { ok: true };
    }),
  "reader-toggle": (message, sendResponse) =>
    runAsyncMessage(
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
    ),
  "live-session-takeover": (_message, sendResponse) => {
    try {
      requestLiveCompanionStop("takeover");
      sendResponse({ ok: true });
    } catch {
      sendResponse({ ok: false });
    }
    return false;
  },
  "side-panel-state-changed": (message, sendResponse) => {
    contentEventBus.emit("side-panel:state-changed", { open: Boolean(message.open) });
    sendResponse({ ok: true });
    return false;
  },
  "agent-bridge-snapshot": (_m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, async (mod) => ({
      ok: true,
      snapshot: mod.collectAgentBridgeTabSnapshot()
    })),
  "agent-bridge-subtitles": (_m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeSubtitles()),
  "agent-bridge-transcribe": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeTranscribe(m.force)),
  "agent-bridge-comments": (_m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeComments()),
  "agent-bridge-frame": (m, sendResponse) =>
    handleAgentBridgeMessage(sendResponse, (mod) => mod.handleAgentBridgeFrame(m))
} satisfies { [K in ContentScriptMessageType]: ContentScriptHandler<K> };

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

let urlChangeHandlerBound = false;

export function bindUrlChangeHandler() {
  if (urlChangeHandlerBound) {
    return;
  }
  urlChangeHandlerBound = true;

  const transaction = createClipSwitchTransaction({
    readUrl: () => location.href,
    computeSignature: () => computeCurrentClipSignature(location.href, readActiveEpisodeHint(location.href)),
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
    isReaderMode: (url: string) => supportsReaderModeUrlSync(url) && isReaderMode(url),
    isSupportedVideoPage,
    shouldAutoOpen: (url: string) =>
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

  const handleUrlChange = () => transaction.handleUrlChange();
  window.addEventListener("popstate", handleUrlChange);
  window.addEventListener("hashchange", handleUrlChange);
  contentEventBus.on("host:url-change", handleUrlChange);
  startUrlWatcher({
    getObservationKey: () =>
      `${location.href}|${computeCurrentClipSignature(location.href, readActiveEpisodeHint(location.href))}`
  });
}
