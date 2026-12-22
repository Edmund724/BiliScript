import { findLiveRoomPlayerHost } from "../bilibili/host-selectors.js";
import {
  applyControlBarPlacement, observePlayerContainer, resolveControlBarPlacement
} from "../bilibili/player-control-mount.js";
import { isLiveRoomPage, parseLiveRoomId } from "../bilibili/video-id-shared.js";
import { openLiveCompanionSettings } from "./live-companion-session.js";
import {
  downloadCaptionModel,
  startLiveCaptionSession,
  type CaptionErrorOptions,
  type CaptionSource
} from "./live-caption-session.js";
import { createCaptionView } from "./live-caption-view.js";

function currentRoom(): string {
  return isLiveRoomPage() ? parseLiveRoomId() : "";
}

export function startLiveCaptions(): () => void {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const view = createCaptionView(toggle, download, stop, retry, switchPlatform);
  let room = currentRoom();
  let video: HTMLVideoElement | null = null;
  let binding: AbortController | undefined;
  let session: AbortController | undefined;
  let downloading: AbortController | undefined;
  let enabled = false;
  let notice = false;
  let sourceLabel = "";

  function suspend() {
    session?.abort();
    session = undefined;
    view.clear();
  }

  function stop() {
    enabled = false;
    notice = false;
    sourceLabel = "";
    downloading?.abort();
    downloading = undefined;
    suspend();
    view.setActive(false);
  }

  function notify(
    message: string,
    options: { missing?: boolean; retryable?: boolean; canSwitch?: boolean; error?: boolean } = {}
  ) {
    const source = sourceLabel;
    stop();
    notice = true;
    view.show(message, { ...options, ...(source ? { source } : {}) });
  }

  function download() {
    if (downloading || !notice || !room || room !== currentRoom()) return;
    downloading = new AbortController();
    const task = downloading.signal;
    view.show("正在准备下载语音模型…");
    void downloadCaptionModel(task, (message) => {
      if (!task.aborted) view.show(message);
    }).then(() => {
      if (!task.aborted) notify("语音模型已就绪，请点击「字幕」开启。");
    }, (error: unknown) => {
      if (!task.aborted) notify(error instanceof Error ? error.message : "语音模型下载失败，请重试。", { missing: true });
    });
  }

  function retry() {
    if (downloading || !notice || !room || room !== currentRoom()) return;
    notice = false;
    stop();
    enabled = true;
    view.setActive(true);
    resume();
  }

  function switchPlatform() {
    void openLiveCompanionSettings("asr-settings").catch(() => {});
  }

  function resume() {
    if (!enabled || session || document.hidden || !video?.isConnected) return;
    if (video.paused || video.ended) {
      view.show("请播放直播以开始识别。");
      return;
    }
    session = new AbortController();
    const task = session.signal;
    view.show("正在启动直播字幕…");
    const fail = (message: string, options?: CaptionErrorOptions) => {
      if (task.aborted) return;
      const canSwitch = options?.canSwitch !== false;
      notify(message, {
        retryable: options?.retryable === true || canSwitch,
        canSwitch,
        error: true
      });
    };
    void startLiveCaptionSession(video, task, {
      onReady(source: CaptionSource) {
        if (task.aborted) return;
        sourceLabel = source.label;
        view.show("正在等待语音…", { source: source.label });
      },
      onStatus(text) {
        if (!task.aborted) view.show(text);
      },
      onCaption(text, final, id) {
        if (task.aborted) return;
        if (currentRoom() !== room) {
          sync();
          return;
        }
        view.caption(text, final, id);
      },
      onMissing() {
        if (!task.aborted) notify("本地实时字幕需要语音模型。", { missing: true });
      },
      onRevoked: dispose,
      onError: fail
    }).catch(() => fail("无法开启直播字幕，请重新播放直播后重试。"));
  }

  function toggle() {
    if (enabled || downloading) {
      stop();
      return;
    }
    sync();
    if (!video || !room || document.hidden) return;
    stop();
    enabled = true;
    view.setActive(true);
    resume();
  }

  function bind(next: HTMLVideoElement | null) {
    if (next === video) return;
    binding?.abort();
    suspend();
    video = next;
    if (!next) return;
    binding = new AbortController();
    const opts = { signal: binding.signal };
    next.addEventListener("playing", resume, opts);
    next.addEventListener("pause", () => { if (enabled) suspend(); }, opts);
    next.addEventListener("emptied", () => { if (enabled) suspend(); }, opts);
    next.addEventListener("ended", stop, opts);
    resume();
  }

  function sync() {
    const id = currentRoom();
    if (id !== room) {
      stop();
      room = id;
    }
    const host = room ? findLiveRoomPlayerHost() : null;
    const next = host?.querySelector("video");
    if (!host || !next) {
      view.controls.remove();
      view.stage.remove();
      bind(null);
      return;
    }
    const full = document.fullscreenElement;
    const parent = full instanceof HTMLElement && full !== next && host.contains(full) && full.contains(next) ? full : host;
    if (view.stage.parentNode !== parent) parent.append(view.stage);
    const placement = resolveControlBarPlacement({
      host,
      preferLiveRoomExtNodes: true,
      allowDocumentFallback: false
    });
    if (placement && view.controls.parentNode !== placement.parent) {
      applyControlBarPlacement(view.controls, placement);
    }
    bind(next);
  }

  observePlayerContainer({
    containerSelector: () => findLiveRoomPlayerHost(),
    signal,
    onMutations() {
      if (!video?.isConnected || !view.controls.isConnected || !view.stage.isConnected || currentRoom() !== room) sync();
    }
  });
  const nav: unknown = Reflect.get(window, "navigation");
  if (nav instanceof EventTarget) nav.addEventListener("navigatesuccess", sync, { signal });
  window.addEventListener("popstate", sync, { signal });
  window.addEventListener("pagehide", stop, { signal });
  document.addEventListener("loadedmetadata", sync, { capture: true, signal });
  document.addEventListener("fullscreenchange", sync, { signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (enabled) suspend();
      return;
    }
    sync();
    resume();
  }, { signal });
  sync();

  function dispose() {
    stop();
    lifetime.abort();
    binding?.abort();
    view.dispose();
  }
  return dispose;
}
