import {
  YOUTUBE_SABR_CHANNEL,
  YOUTUBE_SABR_SNIFFER_SLOT_KEY,
  YOUTUBE_SABR_WORKER_SLOT_KEY
} from "./sabr-channel.js";
import { SABR_BODY_LIMIT, isGooglevideoUrlFresh } from "./sabr-protocol.js";
import {
  parseSabrPlayerResponse,
  probeYoutubeSabrAudioTrack,
  runYoutubeSabrAudioSession,
  runYoutubeSabrVideoWindow,
  type SabrClientToWorkerMessage,
  type SabrPlayerResponse,
  type SabrSessionHost,
  type SabrWorkerToClientMessage,
  type SabrWorkerToClientPayload
} from "./sabr-session.js";
import type { SabrSnifferSlot, SniffedSabrTemplate } from "./sabr-sniffer.main.js";

interface PlayerLike extends HTMLElement {
  getPlayerResponse?: () => unknown;
  getVideoData?: () => { video_id?: unknown; isLive?: unknown } | null;
  getAudioTrack?: () => { id?: unknown; languageCode?: unknown; displayName?: unknown } | null;
}

const SABR_REQUEST_TIMEOUT_MS = 30_000;

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractRouteVideoId(): { videoId: string; isShorts: boolean } {
  try {
    const parsed = new URL(location.href);
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    if (normalizedPath === "/watch") {
      const v = parsed.searchParams.get("v") || "";
      return { videoId: /^[A-Za-z0-9_-]{11}$/.test(v) ? v : "", isShorts: false };
    }
    const shortsMatch = normalizedPath.match(/^\/shorts\/([A-Za-z0-9_-]{11})$/);
    if (shortsMatch?.[1]) {
      return { videoId: shortsMatch[1], isShorts: true };
    }
    const liveMatch = normalizedPath.match(/^\/live\/([A-Za-z0-9_-]{11})$/);
    if (liveMatch?.[1]) {
      return { videoId: liveMatch[1], isShorts: false };
    }
  } catch {
  }
  return { videoId: "", isShorts: false };
}

function getMoviePlayer(): PlayerLike | null {
  const { videoId, isShorts } = extractRouteVideoId();
  if (isShorts) {
    const active = document.querySelector<HTMLElement & PlayerLike>(
      "ytd-reel-video-renderer[is-active] #shorts-player"
    );
    if (active) return active;
    const players = Array.from(document.querySelectorAll<HTMLElement & PlayerLike>("#shorts-player"));
    if (videoId) {
      const matched = players.find((p) => {
        try {
          return String(p.getVideoData?.()?.video_id || "").trim() === videoId;
        } catch {
          return false;
        }
      });
      if (matched) return matched;
    }
    if (players[0]) return players[0];
  }
  return document.querySelector<HTMLElement & PlayerLike>("#movie_player");
}

function getSnifferSlot(): SabrSnifferSlot | undefined {
  const slotSym = Symbol.for(YOUTUBE_SABR_SNIFFER_SLOT_KEY);
  return (globalThis as Record<symbol, SabrSnifferSlot | undefined>)[slotSym];
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function postToIsolated(payload: SabrWorkerToClientPayload, transfer?: Transferable[]): void {
  const origin = window.location.origin;
  const message: SabrWorkerToClientMessage = { channel: YOUTUBE_SABR_CHANNEL, ...payload };
  if (transfer && transfer.length > 0) {
    window.postMessage(message, origin, transfer);
  } else {
    window.postMessage(message, origin);
  }
}

function parseSabrClientMessage(event: MessageEvent): SabrClientToWorkerMessage | null {
  if (event.source !== window) return null;
  const msg = asObj(event.data);
  if (!msg || msg.channel !== YOUTUBE_SABR_CHANNEL) return null;
  const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
  if (!sessionId) return null;
  const type = msg.type;
  if (type === "probe-audio-track") {
    return {
      channel: YOUTUBE_SABR_CHANNEL,
      type,
      sessionId,
      expectedVideoId: String(msg.expectedVideoId || "").trim()
    };
  }
  if (type === "abort-stream" || type === "abort-video-window") {
    return { channel: YOUTUBE_SABR_CHANNEL, type, sessionId };
  }
  if (type === "start-stream") {
    return {
      channel: YOUTUBE_SABR_CHANNEL,
      type,
      sessionId,
      expectedVideoId: String(msg.expectedVideoId || "").trim()
    };
  }
  if (type === "capture-video-window") {
    const startMs = Math.max(0, Number(msg.startMs) || 0);
    const endMs = Math.max(startMs, Number(msg.endMs) || startMs);
    return {
      channel: YOUTUBE_SABR_CHANNEL,
      type,
      sessionId,
      expectedVideoId: String(msg.expectedVideoId || "").trim(),
      startMs,
      endMs
    };
  }
  return null;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("SABR 会话已中止"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function createMainWorldSabrHost(): SabrSessionHost {
  return {
    isAdPlaying(): boolean {
      const player = getMoviePlayer();
      if (!player) return false;
      return (
        player.classList.contains("ad-showing") ||
        player.classList.contains("ad-interrupting")
      );
    },

    readPlayerResponse(): SabrPlayerResponse | null {
      const { videoId: urlId } = extractRouteVideoId();
      const player = getMoviePlayer();
      try {
        const live = parseSabrPlayerResponse(player?.getPlayerResponse?.());
        if (live && (!urlId || !live.videoId || live.videoId === urlId)) return live;
      } catch {
      }
      const initialResponse =
        "ytInitialPlayerResponse" in window ? window.ytInitialPlayerResponse : undefined;
      const parsedInitial = parseSabrPlayerResponse(initialResponse);
      if (parsedInitial && (!urlId || !parsedInitial.videoId || parsedInitial.videoId === urlId)) {
        return parsedInitial;
      }
      return null;
    },

    readVideoId(playerResponse: SabrPlayerResponse | null): string {
      const { videoId: urlId } = extractRouteVideoId();
      const player = getMoviePlayer();
      try {
        const fromData = String(player?.getVideoData?.()?.video_id || "").trim();
        if (fromData && (!urlId || fromData === urlId)) return fromData;
      } catch {
      }
      if (playerResponse?.videoId && (!urlId || playerResponse.videoId === urlId)) {
        return playerResponse.videoId;
      }
      return urlId;
    },

    readActiveAudioTrackId(): string {
      const player = getMoviePlayer();
      try {
        const track = player?.getAudioTrack?.();
        const id = String(track?.id || "").trim();
        if (id) return id;
      } catch {
      }
      return "";
    },

    readYtcfg(key: string): unknown {
      if (!("ytcfg" in window)) return undefined;
      const ytcfg = asObj(window.ytcfg);
      if (!ytcfg) return undefined;
      try {
        if (typeof ytcfg.get === "function") {
          return ytcfg.get(key);
        }
      } catch {
      }
      return asObj(ytcfg.data_)?.[key];
    },

    getSniffedTemplate(expectedVideoId: string): SniffedSabrTemplate | null {
      const slot = getSnifferSlot();
      if (!slot) return null;
      const byId = expectedVideoId ? slot.byVideoId.get(expectedVideoId) : null;
      const candidate = byId || (slot.latest?.videoId === expectedVideoId ? slot.latest : null);
      if (!candidate) return null;
      if (!isGooglevideoUrlFresh(candidate.url)) return null;
      if (
        !(candidate.body instanceof Uint8Array) ||
        candidate.body.byteLength === 0 ||
        candidate.body.byteLength > SABR_BODY_LIMIT
      ) {
        return null;
      }
      return candidate;
    },

    isVideoMimeSupported(mimeType: string): boolean {
      return typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function"
        ? MediaSource.isTypeSupported(mimeType)
        : true;
    },

    async fetchRound(url: string, body: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
      const roundController = new AbortController();
      const onOuterAbort = () => roundController.abort();
      signal.addEventListener("abort", onOuterAbort, { once: true });
      const timer = setTimeout(() => roundController.abort(), SABR_REQUEST_TIMEOUT_MS);
      try {
        const slot = getSnifferSlot();
        const nativeFetch = typeof slot?.origFetch === "function" ? slot.origFetch : window.fetch;
        const res = await nativeFetch.call(window, url, {
          method: "POST",
          credentials: "omit",
          body: body.slice(),
          signal: roundController.signal
        });
        if (!res.ok) {
          throw Object.assign(new Error(`YouTube 媒体流请求失败（HTTP ${res.status}）`), {
            code: "SABR_HTTP_ERROR",
            status: res.status
          });
        }
        return new Uint8Array(await res.arrayBuffer());
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onOuterAbort);
      }
    },

    sleep: sleepAbortable
  };
}

function postSessionError(sessionId: string, type: "error" | "video-window-error", err: unknown): void {
  const code =
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
      ? err.code
      : undefined;
  const error = err instanceof Error ? err.message : String(err);
  postToIsolated({
    sessionId,
    type,
    error,
    ...(code ? { code } : {})
  });
}

(function installYoutubeSabrWorker(): void {
  const slotSym = Symbol.for(YOUTUBE_SABR_WORKER_SLOT_KEY);
  const g = globalThis as Record<symbol, { installed: boolean } | undefined>;
  if (g[slotSym]?.installed) {
    return;
  }
  g[slotSym] = { installed: true };

  const host = createMainWorldSabrHost();
  const activeSessions = new Map<string, AbortController>();

  window.addEventListener("message", (event: MessageEvent) => {
    const msg = parseSabrClientMessage(event);
    if (!msg) return;
    const { sessionId } = msg;

    switch (msg.type) {
      case "probe-audio-track": {
        try {
          const result = probeYoutubeSabrAudioTrack(msg.expectedVideoId, host);
          postToIsolated({
            sessionId,
            type: "probe-result",
            ok: true,
            ...result
          });
        } catch (err) {
          postToIsolated({
            sessionId,
            type: "probe-result",
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
        return;
      }

      case "abort-stream":
      case "abort-video-window": {
        const controller = activeSessions.get(sessionId);
        if (controller) {
          controller.abort();
          activeSessions.delete(sessionId);
        }
        return;
      }

      case "capture-video-window": {
        if (activeSessions.has(sessionId)) return;
        const controller = new AbortController();
        activeSessions.set(sessionId, controller);

        void runYoutubeSabrVideoWindow(
          {
            expectedVideoId: msg.expectedVideoId,
            startMs: msg.startMs,
            endMs: msg.endMs,
            signal: controller.signal
          },
          host
        )
          .then((result) => {
            if (controller.signal.aborted) return;
            const initBuf = toOwnedArrayBuffer(result.initSegment);
            const mediaBufs = result.mediaSegments.map(toOwnedArrayBuffer);
            postToIsolated(
              {
                sessionId,
                type: "video-window-result",
                mimeType: result.mimeType,
                durationMs: result.durationMs,
                initSegment: initBuf,
                mediaSegments: mediaBufs
              },
              [initBuf, ...mediaBufs]
            );
          })
          .catch((err) => {
            if (controller.signal.aborted) return;
            postSessionError(sessionId, "video-window-error", err);
          })
          .finally(() => {
            activeSessions.delete(sessionId);
          });
        return;
      }

      case "start-stream": {
        if (activeSessions.has(sessionId)) return;
        const controller = new AbortController();
        activeSessions.set(sessionId, controller);

        void runYoutubeSabrAudioSession(
          { expectedVideoId: msg.expectedVideoId, signal: controller.signal },
          host,
          (evt) => {
            if (controller.signal.aborted) return;
            switch (evt.type) {
              case "init": {
                const buffer = toOwnedArrayBuffer(evt.data);
                postToIsolated({ sessionId, type: "init", buffer }, [buffer]);
                break;
              }
              case "segment": {
                const buffer = toOwnedArrayBuffer(evt.data);
                postToIsolated({ sessionId, type: "segment", seq: evt.seq, buffer }, [buffer]);
                break;
              }
              case "end":
                postToIsolated({ sessionId, type: "end" });
                break;
              default: {
                const _exhaustive: never = evt;
                void _exhaustive;
              }
            }
          }
        )
          .catch((err) => {
            if (controller.signal.aborted) return;
            postSessionError(sessionId, "error", err);
          })
          .finally(() => {
            activeSessions.delete(sessionId);
          });
        return;
      }

      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
      }
    }
  });
})();
