import type { PlayerBridge } from "../shared/player-bridge.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/state/page-state";
import { activeById, getActiveReaderWindow, getOpenerDocument, isReaderDetached } from "@biliscript/reader/shared/active-host";
import { advanceToNextVideo, canAdvanceToNextVideo } from "./player-next-video.js";
import { isElementNode, requireActiveById } from "@biliscript/reader/shared/cross-doc";
import {
  findActiveSubtitleIndexInItems,
  findActiveChapterIndex,
  getActiveAsrPreviewSession,
  getRenderableReadingSubtitleItems,
  getRenderableSubtitleItems
} from "../subtitle/core.js";
import { getRuntimeVideoElement } from "../bilibili/video-probe.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { getReaderActiveScriptTab, isReadingOverviewBodyVisible, isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import { syncWidgetPlayback } from "../ui/widget-render.js";
import {
  projectReaderFollowUi,
  subtitleScrollFollow
} from "./subtitle/scroll-follow.js";
import { bindReadingViewVideo, unbindReadingViewVideoSync } from "./video-bind.js";
import { showSubtitleNotice } from "./subtitle/notice.js";
import { readerPorts } from "./event-bus.js";
import { findNearestSubtitleItem, syncTranscribeStatus } from "./subtitle/transcribe-banner.js";
import { isReaderExplainCardOpen } from "./explain-card.js";
import { closestSubtitleItem, findSubtitleItem, getMainLineText, getSubtextNode, isSubtextReady, SUBTITLE_ITEM_CLASS } from "@biliscript/reader/views/subtitle-item-dom";
import { toggleReadingSpeech } from "./speech.js";
import { isSubtitleClickOutsideAbLoop } from "./subtitle/loop.js";
import { getActiveVideoPlayerController } from "./video-player-controller.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";

let syncScope: DisposableContext | null = null;
let resumeScrollPending = false;
let hadSelectionOnPointerDown = false;
let lastObservedPlaybackClipSig = "";
let lastObservedPlaybackTime = -1;

export function startReadingViewSync() {
  syncScope?.dispose();
  const scope = createDisposableContext();
  syncScope = scope;
  scope.setInterval(() => {
    syncReadingViewPlayback();
  }, 250);
}

export function stopReadingViewSync() {
  syncScope?.dispose();
  syncScope = null;
  resumeScrollPending = false;
  lastObservedPlaybackClipSig = "";
  lastObservedPlaybackTime = -1;
  unbindReadingViewVideoSync();
}

export function syncReadingViewPlayback(forceScroll = false, overrideTime?: number) {
  if (!state.reader.readingViewOpen) {
    return;
  }

  const bridge = getSidePanelBridgeRuntime();
  let currentTime: number;
  if (bridge) {
    const rawTime = overrideTime !== undefined ? overrideTime : bridge.getPlaybackState().currentTime;
    currentTime = Number.isFinite(Number(rawTime)) && Number(rawTime) >= 0 ? Number(rawTime) : 0;
  } else {
    const bound = bindReadingViewVideo(getRuntimeVideoElement() || state.reader.readingVideoEl);
    if (!bound) {
      return;
    }
    currentTime = overrideTime !== undefined ? overrideTime : (Number(bound.currentTime || 0) || 0);
  }
  const clipSig = String(state.clip.currentClipSignature || "");
  const isLoopReplayReset =
    overrideTime === undefined &&
    Boolean(clipSig) &&
    clipSig === lastObservedPlaybackClipSig &&
    lastObservedPlaybackTime > 2 &&
    currentTime >= 0 &&
    currentTime <= 1.5 &&
    currentTime < lastObservedPlaybackTime - 1;
  lastObservedPlaybackClipSig = clipSig;
  lastObservedPlaybackTime = currentTime;

  if (isLoopReplayReset) {
    state.reader.setNextScrollBehavior("smooth");
  }
  if (isReadingSubtitleBodyVisible()) {
    const subtitleIndex = findActiveSubtitleIndexInItems(getRenderableSubtitleItems(), currentTime);
    const chapterIndex = findActiveChapterIndex(currentTime);
    const shouldScroll =
      forceScroll ||
      resumeScrollPending ||
      isLoopReplayReset ||
      subtitleIndex !== state.reader.readingActiveSubtitleIndex ||
      chapterIndex !== state.reader.readingActiveChapterIndex;

    setActiveReadingItems(subtitleIndex, chapterIndex, shouldScroll, currentTime);
    if (!shouldScroll && state.reader.readingNextScrollBehavior === "auto") {
      state.reader.setNextScrollBehavior("smooth");
    }
  }
  if (isReadingOverviewBodyVisible()) {
    syncReadingOverviewActiveChapter(currentTime);
  }
  if (getReaderActiveScriptTab() === "chat" && !state.reader.readingSettingsExpanded) {
    syncWidgetPlayback(currentTime);
  }
  updateReaderFollowState(currentTime);
  syncTranscribeStatus({ syncAuxiliaryBanners: false });
}

const lastActiveItems: { subtitle: ActiveItemCache; overviewChapter: OverviewChapterCache } = {
  subtitle: { index: -1, node: null },
  overviewChapter: { nodes: [], minTime: 0, maxTime: -1 }
};

interface OverviewChapterCache {
  nodes: HTMLElement[];
  minTime: number;
  maxTime: number;
}

interface ActiveItemCache {
  index: number;
  node: HTMLElement | null;
}

export function syncReadingOverviewActiveChapter(
  currentTime: unknown = getSidePanelBridgeRuntime()?.getPlaybackState().currentTime ??
    state.reader.readingVideoEl?.currentTime ??
    0,
  chaptersChanged = false
): void {
  const seconds = Number(currentTime);
  const time = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const cached = lastActiveItems.overviewChapter;
  if (!chaptersChanged && cached.nodes.length && cached.nodes.every((node) => node.isConnected) &&
      time >= cached.minTime && time < cached.maxTime) {
    return;
  }

  const body = activeById(ids.readingOverviewBody);
  if (!body) return;
  const cards = Array.from(body.querySelectorAll<HTMLElement>(".biliscript-reading-ov-chapter"));
  const next: HTMLElement[] = [];
  let minTime = 0;
  let maxTime = Number.POSITIVE_INFINITY;

  for (const card of cards) {
    const from = Number(card.dataset.seconds) || 0;
    const to = Number(card.dataset.to) || 0;
    if (time < from) {
      maxTime = Math.min(maxTime, from);
      continue;
    }
    if (to > from && time >= to) {
      minTime = Math.max(minTime, to);
      continue;
    }
    if (next.at(-1)?.parentElement === card.parentElement) continue;
    next.push(card);
    minTime = Math.max(minTime, from);
    if (to > from) {
      maxTime = Math.min(maxTime, to);
    }
  }

  const current = chaptersChanged
    ? cards.filter((card) => card.classList.contains("is-active"))
    : cached.nodes;
  cached.nodes = next;
  cached.minTime = minTime;
  cached.maxTime = maxTime;

  for (const card of current) {
    if (next.includes(card)) continue;
    card.classList.remove("is-active");
    card.removeAttribute("aria-current");
  }
  for (const card of next) {
    if (current.includes(card)) continue;
    card.classList.add("is-active");
    card.setAttribute("aria-current", "true");
  }
}

function resolveActiveItem(cached: ActiveItemCache, index: number, list: HTMLElement, className: string) {
  if (cached.node?.isConnected && cached.index === index) {
    return { next: cached.node, current: cached.node, unchanged: true };
  }
  const next = findSubtitleItem(list, index);
  const current = cached.node?.isConnected
    ? cached.node
    : list.querySelector<HTMLElement>(`.${className}.is-active`);
  return { next, current, unchanged: false };
}

function setActiveReadingItems(
  subtitleIndex: number,
  chapterIndex: number,
  shouldScroll: boolean,
  currentTime: number
) {
  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const subtitleHit = resolveActiveItem(lastActiveItems.subtitle, subtitleIndex, subtitleList, SUBTITLE_ITEM_CLASS);

  if (!subtitleHit.unchanged) {
    if (subtitleHit.current && subtitleHit.current !== subtitleHit.next) {
      subtitleHit.current.classList.remove("is-active");
    }
    if (subtitleHit.next) {
      subtitleHit.next.classList.add("is-active");
    }
    lastActiveItems.subtitle.index = subtitleIndex;
    lastActiveItems.subtitle.node = subtitleHit.next;
  }

  let scrollDeferred = false;

  if (shouldScroll && !subtitleScrollFollow.isManualPaused()) {
    let scrollSubtitleNode = subtitleHit.next;
    const scrollIndex = resumeScrollPending && subtitleIndex < 0
      ? findNearestSubtitleItem(getRenderableReadingSubtitleItems(), currentTime)?.index ?? -1
      : subtitleIndex;
    if (!scrollSubtitleNode && scrollIndex >= 0) {
      scrollDeferred = readerPorts.flushReadingSubtitleToIndex(scrollIndex) === false;
      scrollSubtitleNode = findSubtitleItem(subtitleList, scrollIndex);
      if (scrollSubtitleNode && scrollIndex === subtitleIndex) {
        if (subtitleHit.current && subtitleHit.current !== scrollSubtitleNode) {
          subtitleHit.current.classList.remove("is-active");
        }
        scrollSubtitleNode.classList.add("is-active");
        lastActiveItems.subtitle.index = subtitleIndex;
        lastActiveItems.subtitle.node = scrollSubtitleNode;
        scrollDeferred = false;
      }
    }
    if (scrollSubtitleNode && !isReaderExplainCardOpen()) {
      scrollReadingSubtitleItemIntoView(scrollSubtitleNode);
    }
  }

  if (!scrollDeferred) {
    resumeScrollPending = false;
    state.reader.setActiveSubtitleIndex(subtitleIndex);
  }
  state.reader.setActiveChapterIndex(chapterIndex);
}

function scrollReadingItemIntoViewFallback(node: HTMLElement) {
  const token = subtitleScrollFollow.beginProgrammaticScroll({ behavior: "smooth" });
  const scrollResult = node.scrollIntoView({
    behavior: "smooth",
    block: "center",
    inline: "nearest"
  });
  subtitleScrollFollow.attachProgrammaticScrollPromise(token, scrollResult);
}

function scrollReadingSubtitleItemIntoView(node: HTMLElement) {
  if (!node) {
    return;
  }

  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const listRect = subtitleList.getBoundingClientRect();
  const itemRect = node.getBoundingClientRect();
  if (!(listRect.height > 0) || !(itemRect.height > 0)) {
    scrollReadingItemIntoViewFallback(node);
    return;
  }

  const behavior = state.reader.readingNextScrollBehavior === "auto" ? "auto" : "smooth";
  state.reader.setNextScrollBehavior("smooth");
  if (subtitleList.scrollHeight <= subtitleList.clientHeight + 8) {
    return;
  }

  const maxScrollTop = Math.max(0, subtitleList.scrollHeight - subtitleList.clientHeight);
  const centeredTop =
    subtitleList.scrollTop + (itemRect.top - listRect.top) - Math.max(0, (listRect.height - itemRect.height) / 2);
  const targetScrollTop = Math.min(maxScrollTop, Math.max(0, Math.round(centeredTop)));
  const token = subtitleScrollFollow.beginProgrammaticScroll({
    behavior,
    startTop: subtitleList.scrollTop,
    targetTop: targetScrollTop
  });
  const scrollResult = subtitleList.scrollTo?.({
    top: targetScrollTop,
    behavior
  });
  subtitleScrollFollow.attachProgrammaticScrollPromise(token, scrollResult);
}

export function shouldAutoPlayOnTimestampSeek(): boolean {
  return state.settings?.timestampSeekAutoPlay !== false;
}

const PLAYER_MISSING = "当前页面没有找到可联动的视频播放器。";

export function seekReadingTarget(
  seconds: number | string,
  {
    resumePlayback = shouldAutoPlayOnTimestampSeek(),
    scrollBehavior = "auto"
  }: { resumePlayback?: boolean; scrollBehavior?: "auto" | "smooth" } = {}
) {
  const raw = Number(seconds);
  const nextTime = Math.max(0, Number.isFinite(raw) ? raw : 0);
  const bridge = getSidePanelBridgeRuntime();
  if (bridge) {
    subtitleScrollFollow.resumeAuto();
    state.reader.setNextScrollBehavior(scrollBehavior);
    updateReaderFollowState(nextTime);
    void bridge
      .sendPlayerCommand({
        command: "seek",
        time: nextTime,
        autoPlay: resumePlayback
      })
      .catch((error) => logWarn("[BILISCRIPT] side-panel seek command failed", error));
    syncReadingViewPlayback(true, nextTime);
    return nextTime;
  }

  const video = bindReadingViewVideo();
  if (!video) {
    showSubtitleNotice(PLAYER_MISSING);
    return null;
  }

  subtitleScrollFollow.resumeAuto();
  state.reader.setNextScrollBehavior(scrollBehavior);
  updateReaderFollowState(nextTime);
  video.currentTime = nextTime;
  if (resumePlayback && video.paused) {
    const playResult = video.play?.();
    if (playResult && typeof playResult.catch === "function") {
      playResult.catch(() => {});
    }
  }
  if (isReaderDetached()) {
    getActiveReaderWindow().focus?.();
  }
  syncReadingViewPlayback(true, nextTime);
  return nextTime;
}

export const desktopPlayer: PlayerBridge = {
  async seek({ clipKey, pageIndex, seconds = 0, autoplay }) {
    if (clipKey !== state.clip.currentClipSignature || (pageIndex !== undefined && pageIndex !== state.clip.pageIndex)) {
      throw new Error("当前视频或分 P 已切换，请在目标视频中重新跳播。");
    }
    const time = seekReadingTarget(seconds, {
      scrollBehavior: "smooth",
      ...(autoplay !== undefined ? { resumePlayback: autoplay } : {})
    });
    if (time === null) throw new Error(PLAYER_MISSING);
  },
  async canAdvanceToNextVideo() {
    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      return bridge.canAdvanceToNextVideo();
    }
    return canAdvanceToNextVideo(getOpenerDocument(), state.clip.site);
  },
  async advanceToNextVideo() {
    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      return bridge.advanceToNextVideo();
    }
    return advanceToNextVideo(getOpenerDocument(), state.clip.site);
  }
};

export async function jumpReadingTarget(seconds: number | string): Promise<boolean> {
  try {
    await desktopPlayer.seek({
      clipKey: state.clip.currentClipSignature,
      pageIndex: state.clip.pageIndex,
      seconds: Number(seconds)
    });
    return true;
  } catch (error) {
    logWarn("[BILISCRIPT] reader seek failed", error);
    return false;
  }
}

export function markSubtitlePointerDownSelection(hasSelection?: boolean) {
  hadSelectionOnPointerDown =
    hasSelection ?? Boolean(getActiveReaderWindow().getSelection()?.toString().trim());
}

function resolveClickedSubtitleSeconds(target: HTMLElement): number | null {
  const indexRaw = target.dataset.subtitleIndex ?? target.dataset.index;
  const parsedIndex = indexRaw !== undefined ? Number(indexRaw) : Number.NaN;
  const hasValidIndex = Number.isInteger(parsedIndex) && parsedIndex >= 0;
  const renderableItems = getRenderableSubtitleItems();
  const inPreviewSession = getActiveAsrPreviewSession() !== null;

  if (inPreviewSession) {
    if (hasValidIndex && parsedIndex < renderableItems.length) {
      const from = Number(renderableItems[parsedIndex]?.from);
      if (Number.isFinite(from)) {
        return from;
      }
    }
    return null;
  }

  if (target.dataset.seconds !== undefined) {
    const rawSeconds = Number(target.dataset.seconds);
    return Number.isFinite(rawSeconds) ? rawSeconds : 0;
  }
  if (hasValidIndex && parsedIndex < renderableItems.length) {
    const from = Number(renderableItems[parsedIndex]?.from);
    if (Number.isFinite(from)) {
      return from;
    }
  }
  return 0;
}

export function onReadingSubtitleClick(event: MouseEvent) {
  const hadSelection = hadSelectionOnPointerDown;
  hadSelectionOnPointerDown = false;
  const target = closestSubtitleItem(isElementNode(event.target) ? event.target : null);
  if (!target) {
    return;
  }
  const button = isElementNode(event.target) ? event.target.closest<HTMLButtonElement>("button[data-speech-action]") : null;
  if (button) {
    if (button.dataset.speechAction === "original") toggleReadingSpeech(button, getMainLineText(target));
    else if (isSubtextReady(target)) toggleReadingSpeech(button, getSubtextNode(target)?.textContent ?? "");
    return;
  }
  if (hadSelection || getActiveReaderWindow().getSelection()?.toString().trim()) {
    return;
  }
  const targetSeconds = resolveClickedSubtitleSeconds(target);
  if (targetSeconds === null) {
    return;
  }
  const activeController = getActiveVideoPlayerController();
  if (
    activeController &&
    isSubtitleClickOutsideAbLoop(activeController.getRangeState(), targetSeconds)
  ) {
    activeController.clearAbLoop("seek-outside");
  }
  jumpReadingTarget(targetSeconds);
}

export function noteManualReaderInteraction(durationMs?: number) {
  subtitleScrollFollow.pauseManual(durationMs);
  updateReaderFollowState();
}

export function resumeReaderFollowPlayback() {
  subtitleScrollFollow.resumeAuto();
  resumeScrollPending = true;
  state.reader.setNextScrollBehavior("smooth");
  updateReaderFollowState();
  syncReadingViewPlayback();
}

export function resetReaderScrollFollow() {
  resumeScrollPending = false;
  subtitleScrollFollow.resetForVideoSwitch();
  const readingView = activeById(ids.readingView);
  if (
    state.reader.readingViewOpen ||
    readingView?.getAttribute("data-biliscript-reader-follow") === "manual"
  ) {
    updateReaderFollowState();
  }
}

export function updateReaderFollowState(currentTime?: number) {
  projectReaderFollowUi(subtitleScrollFollow.getMode(), currentTime);
}
