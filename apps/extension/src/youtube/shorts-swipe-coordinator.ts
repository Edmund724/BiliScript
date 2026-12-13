import { extractYoutubeVideoId } from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "./broadcast-phase.js";

export const SHORTS_PAID_DWELL_MS = 2500;
export const SHORTS_DRAFT_MAX_ENTRIES = 30;

export interface ShortsSwipeCoordinatorState {
  activeVideoId: string;
  dwellTimerId: ReturnType<typeof setTimeout> | null;
  paidRequestAbortController: AbortController | null;
  draftByVideoId: Map<string, string>;
}

export interface ShortsSwipeCoordinatorDeps {
  dwellMs?: number;
  maxDraftEntries?: number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  isShortsSurface?: () => boolean;
  getCurrentVideoId?: () => string;
}

export interface SchedulePaidWorkOptions {
  videoId?: string;
  manual?: boolean;
  onStart: (signal: AbortSignal) => void | Promise<void>;
}

export interface ShortsSwipeCoordinator {
  getState(): Readonly<ShortsSwipeCoordinatorState>;
  isDwellSatisfied(videoId?: string): boolean;
  getActiveSignal(): AbortSignal;
  onVideoSwitch(nextVideoId: string, options?: { startDwellTimer?: boolean }): AbortSignal;
  schedulePaidWork(options: SchedulePaidWorkOptions): {
    scheduled: "immediate" | "debounced";
    cancel: () => void;
    signal: AbortSignal;
  };
  saveDraft(videoId: string, draft: string): void;
  loadDraft(videoId: string): string;
  clearDraft(videoId: string): void;
  abortInflightPaidRequests(): void;
  reset(options?: { clearDrafts?: boolean }): void;
}

export function createShortsSwipeCoordinator(
  deps: ShortsSwipeCoordinatorDeps = {}
): ShortsSwipeCoordinator {
  const dwellMs = Math.max(0, Number(deps.dwellMs ?? SHORTS_PAID_DWELL_MS));
  const maxDraftEntries = Math.max(1, Math.floor(Number(deps.maxDraftEntries ?? SHORTS_DRAFT_MAX_ENTRIES)));
  const setTimer = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimeout ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  const isShortsSurface =
    deps.isShortsSurface ??
    (() => isYoutubeShortsPage(typeof location !== "undefined" ? location.href : ""));
  const getCurrentVideoId =
    deps.getCurrentVideoId ??
    (() => extractYoutubeVideoId(typeof location !== "undefined" ? location.href : ""));

  const state: ShortsSwipeCoordinatorState = {
    activeVideoId: "",
    dwellTimerId: null,
    paidRequestAbortController: null,
    draftByVideoId: new Map<string, string>()
  };

  let dwellSatisfied = false;
  let pendingCallbacks: Array<{ videoId: string; onStart: (signal: AbortSignal) => void | Promise<void> }> = [];

  function clearDwellTimer(): void {
    if (state.dwellTimerId !== null) {
      clearTimer(state.dwellTimerId);
      state.dwellTimerId = null;
    }
  }

  function ensureAbortController(): AbortController {
    if (!state.paidRequestAbortController || state.paidRequestAbortController.signal.aborted) {
      state.paidRequestAbortController = new AbortController();
    }
    return state.paidRequestAbortController;
  }

  function abortInflightPaidRequests(): void {
    clearDwellTimer();
    pendingCallbacks = [];
    dwellSatisfied = false;
    if (state.paidRequestAbortController && !state.paidRequestAbortController.signal.aborted) {
      state.paidRequestAbortController.abort();
    }
    state.paidRequestAbortController = null;
  }

  function flushPendingFor(videoId: string, controller: AbortController): void {
    const queued = pendingCallbacks.filter((item) => item.videoId === videoId);
    pendingCallbacks = [];
    for (const item of queued) {
      if (controller.signal.aborted || state.activeVideoId !== videoId) {
        return;
      }
      void item.onStart(controller.signal);
    }
  }

  function startDwellTimerFor(videoId: string, controller: AbortController): void {
    clearDwellTimer();
    dwellSatisfied = false;
    state.dwellTimerId = setTimer(() => {
      state.dwellTimerId = null;
      if (controller.signal.aborted || state.activeVideoId !== videoId) {
        return;
      }
      dwellSatisfied = true;
      flushPendingFor(videoId, controller);
    }, dwellMs);
  }

  function onVideoSwitch(
    nextVideoId: string,
    options: { startDwellTimer?: boolean } = {}
  ): AbortSignal {
    const cleanId = String(nextVideoId || "").trim();
    abortInflightPaidRequests();
    state.activeVideoId = cleanId;
    const controller = ensureAbortController();
    if (cleanId && isShortsSurface() && options.startDwellTimer !== false) {
      startDwellTimerFor(cleanId, controller);
    } else {
      dwellSatisfied = true;
    }
    return controller.signal;
  }

  function schedulePaidWork(options: SchedulePaidWorkOptions): {
    scheduled: "immediate" | "debounced";
    cancel: () => void;
    signal: AbortSignal;
  } {
    const targetVideoId = String(options.videoId || state.activeVideoId || getCurrentVideoId() || "").trim();
    if (targetVideoId && state.activeVideoId !== targetVideoId) {
      abortInflightPaidRequests();
      state.activeVideoId = targetVideoId;
      dwellSatisfied = false;
    }
    const controller = ensureAbortController();

    if (options.manual === true || !isShortsSurface() || !targetVideoId || dwellSatisfied) {
      void options.onStart(controller.signal);
      return {
        scheduled: "immediate",
        cancel: () => {},
        signal: controller.signal
      };
    }

    const entry = { videoId: targetVideoId, onStart: options.onStart };
    pendingCallbacks.push(entry);
    if (state.dwellTimerId === null) {
      startDwellTimerFor(targetVideoId, controller);
    }

    return {
      scheduled: "debounced",
      cancel: () => {
        pendingCallbacks = pendingCallbacks.filter((item) => item !== entry);
      },
      signal: controller.signal
    };
  }

  function saveDraft(videoId: string, draft: string): void {
    const cleanId = String(videoId || "").trim();
    if (!cleanId) return;
    const value = String(draft ?? "");
    state.draftByVideoId.delete(cleanId);
    if (!value) {
      return;
    }
    state.draftByVideoId.set(cleanId, value);
    while (state.draftByVideoId.size > maxDraftEntries) {
      const oldestKey = state.draftByVideoId.keys().next().value;
      if (oldestKey === undefined) break;
      state.draftByVideoId.delete(oldestKey);
    }
  }

  function loadDraft(videoId: string): string {
    const cleanId = String(videoId || "").trim();
    if (!cleanId) return "";
    return state.draftByVideoId.get(cleanId) ?? "";
  }

  function clearDraft(videoId: string): void {
    const cleanId = String(videoId || "").trim();
    if (!cleanId) return;
    state.draftByVideoId.delete(cleanId);
  }

  function reset(options: { clearDrafts?: boolean } = {}): void {
    abortInflightPaidRequests();
    state.activeVideoId = "";
    if (options.clearDrafts) {
      state.draftByVideoId.clear();
    }
  }

  return {
    getState: () => state,
    isDwellSatisfied: (videoId?: string) => {
      const target = String(videoId || state.activeVideoId || "").trim();
      return !isShortsSurface() || (Boolean(target) && state.activeVideoId === target && dwellSatisfied);
    },
    getActiveSignal: () => ensureAbortController().signal,
    onVideoSwitch,
    schedulePaidWork,
    saveDraft,
    loadDraft,
    clearDraft,
    abortInflightPaidRequests,
    reset
  };
}

export const shortsSwipeCoordinator = createShortsSwipeCoordinator();
