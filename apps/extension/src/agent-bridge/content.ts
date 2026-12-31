import { extractAid, extractVideoId, parseBiliUrlTarget } from "../bilibili/video-id-shared.js";
import { BILI_HOST_SELECTORS } from "../bilibili/host-selectors.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { clipState, state } from "@biliscript/reader/state/page-state";
import {
  detectActiveSite,
  extractYoutubeVideoId,
  resolveVideoStorageKey,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import type { ContentScriptMessage } from "../shared/messaging-protocol.js";
import type { AgentBridgeRemoteTarget, AgentBridgeTabSnapshot } from "./protocol.js";
import { createBridgeError } from "./error-meta.js";

export { createBridgeError, serializeBridgeErrorFields } from "./error-meta.js";

const YOUTUBE_TITLE_SELECTORS = [
  "ytd-watch-metadata h1 yt-formatted-string",
  "ytd-watch-metadata h1",
  "#title h1 yt-formatted-string",
  "#title h1"
] as const;

function finiteTime(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function readHostTitle(site: SiteId): string {
  switch (site) {
    case "youtube": {
      for (const selector of YOUTUBE_TITLE_SELECTORS) {
        const text = document.querySelector(selector)?.textContent?.trim();
        if (text) return text;
      }
      return document.title.replace(/\s*-\s*YouTube$/i, "").trim();
    }
    case "bilibili": {
      for (const selector of BILI_HOST_SELECTORS.videoTitles) {
        const text = document.querySelector(selector)?.textContent?.trim();
        if (text) return text;
      }
      return "";
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

function resolveFallbackBiliId(url: string): string {
  const id = extractVideoId(url);
  if (id) return id;
  const parsed = parseBiliUrlTarget(url);
  if (parsed?.kind === "bangumi" || parsed?.kind === "cheese") {
    return `${parsed.kind}:${parsed.targetType}${parsed.id}`;
  }
  const aid = extractAid(url);
  return aid ? `av${aid}` : "";
}

function resolveSnapshotVideoRef(site: SiteId): VideoRef | null {
  switch (site) {
    case "youtube":
      return (
        fromLegacyVideoStoragePair({
          site: "youtube",
          bvid: clipState.bvid,
          cid: clipState.cid
        }) ?? createYoutubeVideoRef(extractYoutubeVideoId(location.href))
      );
    case "bilibili":
      return fromLegacyVideoStoragePair({
        site: "bilibili",
        bvid: clipState.bvid || extractVideoId(location.href),
        cid: clipState.cid
      });
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export function collectAgentBridgeTabSnapshot(): Omit<AgentBridgeTabSnapshot, "tabId"> {
  const site: SiteId = clipState.site === "youtube" || detectActiveSite() === "youtube" ? "youtube" : "bilibili";
  const video =
    state.reader.readingVideoEl ??
    getSiteRuntimeVideoElement() ??
    document.querySelector<HTMLVideoElement>("video");
  const ref = resolveSnapshotVideoRef(site);
  let bvid: string;
  let cid: string;
  if (ref) {
    const pair = toLegacyVideoStoragePair(ref);
    switch (ref.site) {
      case "youtube":
      case "bilibili":
        bvid = pair.bvid;
        cid = pair.cid;
        break;
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  } else {
    switch (site) {
      case "youtube":
        bvid = clipState.bvid || extractYoutubeVideoId(location.href);
        cid = clipState.cid || resolveVideoStorageKey("youtube", "").cid;
        break;
      case "bilibili":
        bvid = clipState.bvid || resolveFallbackBiliId(location.href);
        cid = clipState.cid;
        break;
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  }
  const contentKind = site === "bilibili" && clipState.contentKind !== "ugc" ? clipState.contentKind : undefined;
  const epId = site === "bilibili" && clipState.epId ? clipState.epId : undefined;
  const seasonId = site === "bilibili" && clipState.seasonId ? clipState.seasonId : undefined;
  return {
    site,
    bvid,
    cid,
    remoteVideo: true,
    pageIndex: site === "youtube" ? 1 : clipState.pageIndex,
    ...(contentKind ? { contentKind } : {}),
    ...(epId ? { epId } : {}),
    ...(seasonId ? { seasonId } : {}),
    title: clipState.title || readHostTitle(site) || document.title,
    currentTime: finiteTime(video?.currentTime),
    duration: finiteTime(video?.duration, finiteTime(clipState.videoDuration)),
    subtitlesReady: clipState.subtitleFetchState === "ready" && clipState.subtitleBody.length > 0
  };
}

export async function handleAgentBridgeSubtitles(remote?: AgentBridgeRemoteTarget) {
  const mod = await import("./content-subtitles.js");
  return { ok: true as const, result: await mod.getAgentBridgeSubtitles(remote ? { remote } : {}) };
}

export async function handleAgentBridgeTranscribe(force?: boolean, remote?: AgentBridgeRemoteTarget) {
  if (remote && !remote.allowTranscribe) throw createBridgeError("当前远程连接未获语音转写权限。", "NO_SUBTITLE");
  const mod = await import("./content-subtitles.js");
  const result = await mod.withBridgeTarget(remote, () => mod.transcribeAgentBridgeSubtitles(force ? { force: true } : {}));
  return { ok: true as const, result };
}

export async function handleAgentBridgeComments(remote?: AgentBridgeRemoteTarget) {
  const mod = await import("./content-subtitles.js");
  return { ok: true as const, result: await mod.withBridgeTarget(remote, () => mod.getAgentBridgeComments()) };
}

export async function handleAgentBridgeFrame(
  message: Extract<ContentScriptMessage, { type: "agent-bridge-frame" }>
) {
  const mod = await import("./frame.js");
  const { remote } = message;
  if (!remote) return { ok: true as const, result: await mod.captureAgentBridgeFrames(message) };
  if (!remote.allowPrivate && message.targetTime === undefined && !message.times &&
      (!message.mode || message.mode === "single")) {
    throw createBridgeError("读取当前画面需要个人数据权限。", "INVALID_URL");
  }
  const { withBridgeTarget } = await import("./content-subtitles.js");
  const result = await withBridgeTarget(remote, () => mod.captureAgentBridgeFrames(message));
  return { ok: true as const, result };
}
