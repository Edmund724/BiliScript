import { uiState } from "@biliscript/reader/state/page-state";
import { parseBiliUrlTarget } from "../bilibili/video-id-shared.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { isExtensionContextInvalidated } from "../shared/runtime-capabilities.js";

function watchEpisodes(checkUrl: () => void): () => void {
  let list: Element | null = null;
  let retry = 0;
  let delay = 64;
  const observer = new MutationObserver(() => {
    if (!list?.isConnected) bind();
    checkUrl();
  });

  function bind(): void {
    observer.disconnect();
    clearTimeout(retry);
    const item = document.querySelector(".ep-item, [data-ep-id], a[href*='/play/ep']");
    list = document.querySelector(".ep-list-wrapper, .cheese-right-container") ??
      item?.closest(".ep-item, [data-ep-id], [class*='active'], [class*='cursor']")?.parentElement ??
      item?.parentElement?.parentElement ?? null;
    if (list === document.body || list === document.documentElement) list = item;
    if (list) {
      observer.observe(list, {
        childList: true,
        subtree: true,
        attributeFilter: ["class", "href", "data-ep-id", "data-cid"]
      });
      for (let parent = list.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
        observer.observe(parent, { childList: true });
      }
      delay = 64;
    } else {
      observer.observe(document.body, { childList: true });
      if (delay <= 4096) {
        retry = window.setTimeout(() => {
          bind();
          checkUrl();
        }, delay);
        delay *= 2;
      }
    }
    observer.observe(document.head, { childList: true, subtree: true, attributeFilter: ["href"] });
  }

  bind();
  return () => {
    clearTimeout(retry);
    observer.disconnect();
  };
}

export function startUrlWatcher(readSignature: () => string, onChange: () => void): () => void {
  uiState.setUrlWatcherStarted(true);

  const controller = new AbortController();
  const { signal } = controller;
  let lastUrl = location.href;
  let lastSignature = readSignature();
  let stopEpisodes: (() => void) | undefined;

  function bindRoute(): void {
    stopEpisodes?.();
    const target = parseBiliUrlTarget(location.href);
    stopEpisodes = target && "targetType" in target && target.targetType === "ss"
      ? watchEpisodes(checkUrl)
      : undefined;
  }

  function stop(): void {
    controller.abort();
    stopEpisodes?.();
    uiState.setUrlWatcherStarted(false);
  }

  function checkUrl(): void {
    if (signal.aborted) return;
    if (isExtensionContextInvalidated()) return stop();
    const url = location.href;
    const signature = readSignature();
    if (lastUrl === url && lastSignature === signature) return;
    if (lastUrl !== url) bindRoute();
    lastUrl = url;
    lastSignature = signature;
    contentEventBus.emit("host:url-change", { url });
  }

  contentEventBus.on("host:url-change", onChange, { signal });
  window.addEventListener("popstate", checkUrl, { signal });
  window.addEventListener("hashchange", checkUrl, { signal });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) stop();
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkUrl();
  }, { signal });
  if (location.hostname === "www.youtube.com") {
    document.addEventListener("yt-navigate-finish", checkUrl, { capture: true, signal });
  }
  bindRoute();
  return checkUrl;
}
