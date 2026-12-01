import { createLazyLoader } from "../shared/lazy-import.js";
import type { SiteId } from "../shared/site.js";
import { getSubtitleCacheKey } from "../subtitle/cache.js";
import { buildAsrSubtitleLabel } from "../subtitle/labels.js";
import type { TrackIdentity } from "../subtitle/source-key.js";
import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type ResolveActiveAsrRuntimeDeps
} from "./asr-setup.js";
import type { AudioStreamSource } from "./offscreen-bridge.page.js";

const youtubeAudioSourceLoader = createLazyLoader(() => import("../youtube/audio-source.js"));

export interface ResolveSiteAsrStreamSourceOptions {
  site?: SiteId;
  bvid: string;
  onProgress?: (message: string) => void;
}

export type SiteAsrStreamSourceResolver = (
  options: ResolveSiteAsrStreamSourceOptions
) => Promise<AudioStreamSource | undefined> | AudioStreamSource | undefined;

export async function resolveSiteAsrAudioStreamSource(
  options: ResolveSiteAsrStreamSourceOptions
): Promise<AudioStreamSource | undefined> {
  if (options.site !== "youtube") {
    return undefined;
  }
  if (!options.bvid) {
    throw new Error("YouTube 语音转写缺少视频 ID");
  }
  const mod = await youtubeAudioSourceLoader.load();
  return mod.createYoutubeAudioStreamSource({
    videoId: options.bvid,
    ...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {})
  });
}

export type YoutubeAudioTrackProber = (
  videoId: string
) => Promise<{ audioTrackId: string } | null>;

export interface PrepareSiteAsrTargetDeps extends ResolveActiveAsrRuntimeDeps {
  probeYoutubeAudioTrack?: YoutubeAudioTrackProber;
}

export interface PrepareSiteAsrTargetInput {
  site: SiteId;
  bvid: string;
  cid: string;
  probeWithoutProvider?: boolean;
  deps?: PrepareSiteAsrTargetDeps;
}

export interface SiteAsrTarget {
  runtime: ActiveAsrRuntimeState;
  site: SiteId;
  bvid: string;
  cid: string;
  audioTrackId: string;
  identity: TrackIdentity | null;
  cacheKey: string;
  sourceLabel: string;
}

async function resolveYoutubeAudioTrackId(
  site: SiteId,
  videoId: string,
  customProber?: YoutubeAudioTrackProber
): Promise<string> {
  if (site !== "youtube" || !videoId) {
    return "";
  }
  try {
    const prober =
      customProber ?? (await youtubeAudioSourceLoader.load()).probeYoutubeAudioTrack;
    const probed = await prober(videoId);
    return String(probed?.audioTrackId || "").trim();
  } catch {
    return "";
  }
}

export async function prepareSiteAsrTarget(
  input: PrepareSiteAsrTargetInput
): Promise<SiteAsrTarget> {
  const { site, bvid, cid, probeWithoutProvider = false, deps = {} } = input;
  const runtime = await resolveActiveAsrRuntimeState({
    ...(deps.loadProviders !== undefined ? { loadProviders: deps.loadProviders } : {}),
    ...(deps.getSettings !== undefined ? { getSettings: deps.getSettings } : {})
  });
  const sourceLabel = buildAsrSubtitleLabel(runtime.asrLanguage);
  const shouldProbeAudioTrack =
    site === "youtube" && Boolean(bvid) && (Boolean(runtime.activeProvider) || probeWithoutProvider);
  const audioTrackId = shouldProbeAudioTrack
    ? await resolveYoutubeAudioTrackId(site, bvid, deps.probeYoutubeAudioTrack)
    : "";

  const identity: TrackIdentity | null = runtime.activeProvider
    ? {
        kind: "asr",
        providerId: runtime.activeId,
        model: String(runtime.activeProvider.model || "").trim(),
        lang: runtime.asrLanguage,
        ...(audioTrackId ? { audioTrackId } : {})
      }
    : null;

  const cacheKey = identity
    ? getSubtitleCacheKey({
        bvid,
        cid,
        site,
        identity
      })
    : "";

  return {
    runtime,
    site,
    bvid,
    cid,
    audioTrackId,
    identity,
    cacheKey,
    sourceLabel
  };
}
