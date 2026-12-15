import { state, uiState } from "@biliscript/reader/core/state";
import { contentEventBus } from "../shared/content-event-bus.js";
import { isExtensionContextInvalidated } from "../shared/runtime-capabilities.js";

let urlWatcherHistoryPatched = false;
let urlWatcherPollStarted = false;
let urlWatcherPollId: ReturnType<typeof setInterval> | null = null;
let lastObservedKey = "";
let observationKeyReader: () => string = () => location.href;

const URL_POLL_INTERVAL_MS = 1000;

export interface UrlWatcherOptions {
  getObservationKey?: () => string;
}

function readObservationKey(): string {
  try {
    return observationKeyReader();
  } catch {
    return location.href;
  }
}

function emitUrlChange(): void {
  contentEventBus.emit("host:url-change", { url: location.href });
}

function teardownUrlWatcherOnInvalidation(): boolean {
  if (!isExtensionContextInvalidated()) {
    return false;
  }
  stopUrlPolling();
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleUrlWatcherVisibility);
  }
  return true;
}

function pollUrlChange(): void {
  if (teardownUrlWatcherOnInvalidation()) {
    return;
  }
  const nextKey = readObservationKey();
  if (nextKey === lastObservedKey) {
    return;
  }
  lastObservedKey = nextKey;
  emitUrlChange();
}

function startUrlPolling(): void {
  if (urlWatcherPollId !== null) {
    return;
  }
  urlWatcherPollId = window.setInterval(pollUrlChange, URL_POLL_INTERVAL_MS);
}

function stopUrlPolling(): void {
  if (urlWatcherPollId !== null) {
    clearInterval(urlWatcherPollId);
    urlWatcherPollId = null;
  }
}

function handleUrlWatcherVisibility(): void {
  if (teardownUrlWatcherOnInvalidation()) {
    return;
  }
  const hidden = typeof document.hidden === "boolean" ? document.hidden : false;
  if (hidden) {
    stopUrlPolling();
    return;
  }
  pollUrlChange();
  startUrlPolling();
}

export function startUrlWatcher(options?: UrlWatcherOptions): void {
  if (options?.getObservationKey) {
    observationKeyReader = options.getObservationKey;
    lastObservedKey = readObservationKey();
  }
  if (state.ui.urlWatcherStarted) {
    return;
  }
  uiState.setUrlWatcherStarted(true);

  if (!urlWatcherHistoryPatched) {
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    history.pushState = function pushState(
      this: History,
      ...args: Parameters<typeof history.pushState>
    ): void {
      const result = originalPushState.apply(this, args);
      lastObservedKey = readObservationKey();
      emitUrlChange();
      return result;
    };
    history.replaceState = function replaceState(
      this: History,
      ...args: Parameters<typeof history.replaceState>
    ): void {
      const result = originalReplaceState.apply(this, args);
      lastObservedKey = readObservationKey();
      emitUrlChange();
      return result;
    };
    urlWatcherHistoryPatched = true;
  }

  if (!urlWatcherPollStarted) {
    urlWatcherPollStarted = true;
    lastObservedKey = readObservationKey();
    document.addEventListener("visibilitychange", handleUrlWatcherVisibility);
    const hidden = typeof document.hidden === "boolean" && document.hidden;
    if (!hidden) {
      startUrlPolling();
    }
  }
}
