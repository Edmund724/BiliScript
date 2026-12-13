import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { SiteId } from "@biliscript/reader/shared/site";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import { getSubtitleCacheKey } from "../subtitle/cache.js";
import { buildAsrSubtitleLabel } from "@biliscript/core/subtitle/labels";
import type { TrackIdentity } from "@biliscript/core/subtitle/source-key";
import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type ResolveActiveAsrRuntimeDeps
} from "./asr-setup.js";

const youtubeAudioSourceLoader = createLazyLoader(() => import("../youtube/audio-source.js"));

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
    if (!customProber) {
      const sidePanelBridge = getSidePanelBridgeRuntime();
      if (sidePanelBridge) {
        const resolved = await sidePanelBridge.resolveAudioSource({ bvid: videoId });
        if (resolved && resolved.site === "youtube") {
          return String(resolved.audioTrackId || "").trim();
        }
        return "";
      }
    }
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
