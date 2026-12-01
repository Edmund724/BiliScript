import {
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  evaluateYoutubeNativeVideoEligibility,
  type NativeVideoContextPayload,
  type NativeVideoEligibility,
  type YoutubeNativeVideoMeta
} from "../ai/youtube-native-video.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  decodeVideoStorageBvid,
  detectSiteFromUrl,
  isEncodedYoutubeStorageBvid,
  type SiteId
} from "../shared/site.js";

export interface NativeVideoStateSnapshot {
  readonly enabled: boolean;
  readonly eligibility: NativeVideoEligibility;
  readonly clipSignature: string;
}

export interface NativeVideoProviderLike {
  protocol?: unknown;
  baseUrl?: unknown;
}

export interface NativeVideoClipLike {
  site?: SiteId;
  bvid?: string;
  currentUrl?: string;
  currentClipSignature?: string;
  videoDuration?: number;
  youtubeIsLiveNow?: boolean;
  youtubeIsPrivate?: boolean;
  youtubeIsUnlisted?: boolean;
  youtubePlayabilityStatus?: string;
  youtubePlayabilityReason?: string;
}

export interface NativeVideoStateStore {
  getState(): NativeVideoStateSnapshot;
  isActive(): boolean;
  getActivePayload(): NativeVideoContextPayload | null;
  setEnabled(next: boolean): boolean;
  toggle(): boolean;
  updateEligibility(eligibility: NativeVideoEligibility, clipSignature?: string): void;
  resetForClipSwitch(newClipSignature?: string): void;
  subscribe(listener: (state: NativeVideoStateSnapshot) => void): () => void;
}

function isSameEligibility(a: NativeVideoEligibility, b: NativeVideoEligibility): boolean {
  if (a.visible !== b.visible) {
    return false;
  }
  if (!a.visible || !b.visible) {
    return true;
  }
  if (a.eligible !== b.eligible) {
    return false;
  }
  if (a.eligible && b.eligible) {
    return a.videoUrl === b.videoUrl && a.durationSeconds === b.durationSeconds;
  }
  if (!a.eligible && !b.eligible) {
    return a.reasonCode === b.reasonCode && a.reasonText === b.reasonText;
  }
  return false;
}

export function createNativeVideoStateStore(): NativeVideoStateStore {
  let snapshot: NativeVideoStateSnapshot = {
    enabled: false,
    eligibility: { visible: false },
    clipSignature: ""
  };
  const listeners = new Set<(state: NativeVideoStateSnapshot) => void>();

  function emit(): void {
    const current = snapshot;
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch {
      }
    }
  }

  function isActive(): boolean {
    return Boolean(snapshot.enabled && snapshot.eligibility.visible && snapshot.eligibility.eligible);
  }

  function getActivePayload(): NativeVideoContextPayload | null {
    if (!snapshot.enabled || !snapshot.eligibility.visible || !snapshot.eligibility.eligible) {
      return null;
    }
    return {
      enabled: true,
      videoUrl: snapshot.eligibility.videoUrl,
      ...(snapshot.eligibility.durationSeconds !== undefined
        ? { durationSeconds: snapshot.eligibility.durationSeconds }
        : {}),
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    };
  }

  function setEnabled(next: boolean): boolean {
    const target = Boolean(next);
    if (target && (!snapshot.eligibility.visible || !snapshot.eligibility.eligible)) {
      if (snapshot.enabled) {
        snapshot = { ...snapshot, enabled: false };
        emit();
      }
      return false;
    }
    if (snapshot.enabled === target) {
      return snapshot.enabled;
    }
    snapshot = { ...snapshot, enabled: target };
    emit();
    return snapshot.enabled;
  }

  function toggle(): boolean {
    return setEnabled(!snapshot.enabled);
  }

  function updateEligibility(eligibility: NativeVideoEligibility, clipSignature?: string): void {
    const nextSignature = clipSignature !== undefined ? String(clipSignature) : snapshot.clipSignature;
    const clipChanged = clipSignature !== undefined && nextSignature !== snapshot.clipSignature;
    const canKeepEnabled = !clipChanged && eligibility.visible && eligibility.eligible;
    const nextEnabled = canKeepEnabled ? snapshot.enabled : false;
    if (
      snapshot.enabled === nextEnabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.eligibility, eligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: nextEnabled,
      eligibility,
      clipSignature: nextSignature
    };
    emit();
  }

  function resetForClipSwitch(newClipSignature = ""): void {
    const nextSignature = String(newClipSignature);
    const nextEligibility: NativeVideoEligibility = { visible: false };
    if (
      !snapshot.enabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.eligibility, nextEligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: false,
      eligibility: nextEligibility,
      clipSignature: nextSignature
    };
    emit();
  }

  function subscribe(listener: (state: NativeVideoStateSnapshot) => void): () => void {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    getState: () => snapshot,
    isActive,
    getActivePayload,
    setEnabled,
    toggle,
    updateEligibility,
    resetForClipSwitch,
    subscribe
  };
}

export const nativeVideoState: NativeVideoStateStore = createNativeVideoStateStore();

let cachedProvider: NativeVideoProviderLike | null = null;
let providerResolvedOnce = false;
let refreshSeq = 0;

export function buildYoutubeMetaFromClip(
  clip: NativeVideoClipLike,
  fallbackUrl = typeof location !== "undefined" ? location.href : ""
): YoutubeNativeVideoMeta {
  const url = String(clip.currentUrl || fallbackUrl || "").trim();
  const site: SiteId = clip.site ?? detectSiteFromUrl(url);
  const rawBvid = String(clip.bvid || "").trim();
  const videoId =
    site === "youtube" && rawBvid
      ? isEncodedYoutubeStorageBvid(rawBvid)
        ? decodeVideoStorageBvid(rawBvid)
        : rawBvid
      : "";
  const durationSeconds = Number(clip.videoDuration);
  return {
    site,
    ...(videoId ? { videoId } : {}),
    ...(url ? { url } : {}),
    ...(Number.isFinite(durationSeconds) && durationSeconds > 0 ? { durationSeconds } : {}),
    ...(clip.youtubeIsLiveNow ? { isLiveNow: true } : {}),
    ...(clip.youtubeIsPrivate ? { isPrivate: true } : {}),
    ...(clip.youtubeIsUnlisted ? { isUnlisted: true } : {}),
    ...(clip.youtubePlayabilityStatus ? { playabilityStatus: clip.youtubePlayabilityStatus } : {}),
    ...(clip.youtubePlayabilityReason ? { playabilityReason: clip.youtubePlayabilityReason } : {})
  };
}

export function syncNativeVideoEligibilityFromClip(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null = cachedProvider,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  const meta = buildYoutubeMetaFromClip(clip);
  const eligibility = evaluateYoutubeNativeVideoEligibility({
    ...(meta.site !== undefined ? { site: meta.site } : {}),
    provider,
    meta
  });
  const clipSignature = String(clip.currentClipSignature || "");
  store.updateEligibility(eligibility, clipSignature);
  return eligibility;
}

export function syncNativeVideoEligibilityForProvider(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  refreshSeq += 1;
  cachedProvider = provider;
  providerResolvedOnce = true;
  return syncNativeVideoEligibilityFromClip(clip, provider, store);
}

export function hasResolvedNativeVideoProvider(): boolean {
  return providerResolvedOnce;
}

export async function refreshNativeVideoEligibility(
  getClip: () => NativeVideoClipLike,
  options: {
    providerId?: string;
    resolveProvider?: () => Promise<NativeVideoProviderLike | null>;
    store?: NativeVideoStateStore;
  } = {}
): Promise<NativeVideoEligibility> {
  const seq = ++refreshSeq;
  const providerId = typeof options.providerId === "string" ? options.providerId.trim() : "";
  const resolveProvider =
    options.resolveProvider ??
    (async (): Promise<NativeVideoProviderLike | null> => {
      try {
        const resp = await sendRuntimeMessage({
          type: "resolve-ai-provider",
          ...(providerId ? { providerId } : {})
        });
        if (!resp?.ok || !resp.provider) {
          return null;
        }
        return {
          protocol: resp.provider.protocol,
          baseUrl: resp.provider.baseUrl
        };
      } catch {
        return null;
      }
    });

  const provider = await resolveProvider();
  if (seq !== refreshSeq) {
    return (options.store ?? nativeVideoState).getState().eligibility;
  }
  cachedProvider = provider;
  providerResolvedOnce = true;
  return syncNativeVideoEligibilityFromClip(getClip(), provider, options.store ?? nativeVideoState);
}
