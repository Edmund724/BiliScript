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

export type NativeVideoScope = "overview" | "chat";

export interface NativeVideoStateSnapshot {
  readonly enabled: boolean;
  readonly eligibility: NativeVideoEligibility;
  readonly chatEligibility: NativeVideoEligibility;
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
  isChatActive(): boolean;
  getChatActivePayload(): NativeVideoContextPayload | null;
  setEnabled(next: boolean, scope?: NativeVideoScope): boolean;
  toggle(scope?: NativeVideoScope): boolean;
  updateEligibility(eligibility: NativeVideoEligibility, clipSignature?: string): void;
  updateChatEligibility(eligibility: NativeVideoEligibility | null, clipSignature?: string): void;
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

function isEligibilityActionable(eligibility: NativeVideoEligibility): boolean {
  return Boolean(eligibility.visible && eligibility.eligible);
}

function buildPayloadFromEligibility(eligibility: NativeVideoEligibility): NativeVideoContextPayload | null {
  if (!eligibility.visible || !eligibility.eligible) {
    return null;
  }
  return {
    enabled: true,
    videoUrl: eligibility.videoUrl,
    ...(eligibility.durationSeconds !== undefined
      ? { durationSeconds: eligibility.durationSeconds }
      : {}),
    mode: "STATIC",
    mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
  };
}

export function createNativeVideoStateStore(): NativeVideoStateStore {
  let hasChatOverride = false;
  let snapshot: NativeVideoStateSnapshot = {
    enabled: false,
    eligibility: { visible: false },
    chatEligibility: { visible: false },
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
    return Boolean(snapshot.enabled && isEligibilityActionable(snapshot.eligibility));
  }

  function getActivePayload(): NativeVideoContextPayload | null {
    return snapshot.enabled ? buildPayloadFromEligibility(snapshot.eligibility) : null;
  }

  function isChatActive(): boolean {
    return Boolean(snapshot.enabled && isEligibilityActionable(snapshot.chatEligibility));
  }

  function getChatActivePayload(): NativeVideoContextPayload | null {
    return snapshot.enabled ? buildPayloadFromEligibility(snapshot.chatEligibility) : null;
  }

  function canEnableForScope(scope?: NativeVideoScope): boolean {
    if (scope === "overview") {
      return isEligibilityActionable(snapshot.eligibility);
    }
    if (scope === "chat") {
      return isEligibilityActionable(snapshot.chatEligibility);
    }
    return isEligibilityActionable(snapshot.eligibility) || isEligibilityActionable(snapshot.chatEligibility);
  }

  function setEnabled(next: boolean, scope?: NativeVideoScope): boolean {
    const target = Boolean(next);
    if (target && !canEnableForScope(scope)) {
      if (snapshot.enabled && !canEnableForScope()) {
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

  function toggle(scope?: NativeVideoScope): boolean {
    return setEnabled(!snapshot.enabled, scope);
  }

  function updateEligibility(eligibility: NativeVideoEligibility, clipSignature?: string): void {
    const nextSignature = clipSignature !== undefined ? String(clipSignature) : snapshot.clipSignature;
    const clipChanged = clipSignature !== undefined && nextSignature !== snapshot.clipSignature;
    if (clipChanged) {
      hasChatOverride = false;
    }
    const nextChatEligibility = hasChatOverride ? snapshot.chatEligibility : eligibility;
    const canKeepEnabled =
      !clipChanged &&
      (isEligibilityActionable(eligibility) || isEligibilityActionable(nextChatEligibility));
    const nextEnabled = canKeepEnabled ? snapshot.enabled : false;
    if (
      snapshot.enabled === nextEnabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.eligibility, eligibility) &&
      isSameEligibility(snapshot.chatEligibility, nextChatEligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: nextEnabled,
      eligibility,
      chatEligibility: nextChatEligibility,
      clipSignature: nextSignature
    };
    emit();
  }

  function updateChatEligibility(eligibility: NativeVideoEligibility | null, clipSignature?: string): void {
    const nextSignature = clipSignature !== undefined ? String(clipSignature) : snapshot.clipSignature;
    const clipChanged = clipSignature !== undefined && nextSignature !== snapshot.clipSignature;
    let nextChatEligibility: NativeVideoEligibility;
    if (eligibility === null) {
      hasChatOverride = false;
      nextChatEligibility = snapshot.eligibility;
    } else {
      hasChatOverride = true;
      nextChatEligibility = eligibility;
    }
    const canKeepEnabled =
      !clipChanged &&
      (isEligibilityActionable(snapshot.eligibility) || isEligibilityActionable(nextChatEligibility));
    const nextEnabled = canKeepEnabled ? snapshot.enabled : false;
    if (
      snapshot.enabled === nextEnabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.chatEligibility, nextChatEligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: nextEnabled,
      eligibility: snapshot.eligibility,
      chatEligibility: nextChatEligibility,
      clipSignature: nextSignature
    };
    emit();
  }

  function resetForClipSwitch(newClipSignature = ""): void {
    const nextSignature = String(newClipSignature);
    const nextEligibility: NativeVideoEligibility = { visible: false };
    hasChatOverride = false;
    if (
      !snapshot.enabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.eligibility, nextEligibility) &&
      isSameEligibility(snapshot.chatEligibility, nextEligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: false,
      eligibility: nextEligibility,
      chatEligibility: nextEligibility,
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
    isChatActive,
    getChatActivePayload,
    setEnabled,
    toggle,
    updateEligibility,
    updateChatEligibility,
    resetForClipSwitch,
    subscribe
  };
}

export const nativeVideoState: NativeVideoStateStore = createNativeVideoStateStore();

let cachedProvider: NativeVideoProviderLike | null = null;
let providerResolvedOnce = false;
let refreshSeq = 0;
let hasChatProviderOverride = false;
let cachedChatProvider: NativeVideoProviderLike | null = null;
let chatRefreshSeq = 0;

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

function evaluateClipEligibility(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null
): NativeVideoEligibility {
  const meta = buildYoutubeMetaFromClip(clip);
  return evaluateYoutubeNativeVideoEligibility({
    ...(meta.site !== undefined ? { site: meta.site } : {}),
    provider,
    meta
  });
}

export function syncNativeVideoEligibilityFromClip(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null = cachedProvider,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  const eligibility = evaluateClipEligibility(clip, provider);
  const clipSignature = String(clip.currentClipSignature || "");
  store.updateEligibility(eligibility, clipSignature);
  if (store === nativeVideoState && hasChatProviderOverride) {
    const chatEligibility = evaluateClipEligibility(clip, cachedChatProvider);
    store.updateChatEligibility(chatEligibility, clipSignature);
  }
  return eligibility;
}

export function syncNativeVideoEligibilityForProvider(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  if (store === nativeVideoState) {
    refreshSeq += 1;
    cachedProvider = provider;
    providerResolvedOnce = true;
  }
  return syncNativeVideoEligibilityFromClip(clip, provider, store);
}

export function syncChatNativeVideoEligibility(
  clip: NativeVideoClipLike,
  provider: NativeVideoProviderLike | null,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  if (store === nativeVideoState) {
    chatRefreshSeq += 1;
    hasChatProviderOverride = true;
    cachedChatProvider = provider;
  }
  const chatEligibility = evaluateClipEligibility(clip, provider);
  const clipSignature = String(clip.currentClipSignature || "");
  store.updateChatEligibility(chatEligibility, clipSignature);
  return chatEligibility;
}

export function setChatProviderOverride(
  provider: NativeVideoProviderLike | null,
  clip?: NativeVideoClipLike,
  store: NativeVideoStateStore = nativeVideoState
): NativeVideoEligibility {
  if (provider === null) {
    if (store === nativeVideoState) {
      chatRefreshSeq += 1;
      hasChatProviderOverride = false;
      cachedChatProvider = null;
    }
    store.updateChatEligibility(null, clip ? String(clip.currentClipSignature || "") : undefined);
    return store.getState().chatEligibility;
  }
  if (store === nativeVideoState) {
    chatRefreshSeq += 1;
    hasChatProviderOverride = true;
    cachedChatProvider = provider;
  }
  if (!clip) {
    return store.getState().chatEligibility;
  }
  const chatEligibility = evaluateClipEligibility(clip, provider);
  store.updateChatEligibility(chatEligibility, String(clip.currentClipSignature || ""));
  return chatEligibility;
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
  const store = options.store ?? nativeVideoState;
  const providerId = typeof options.providerId === "string" ? options.providerId.trim() : "";
  const isChatScoped = Boolean(providerId);
  const seq = isChatScoped ? ++chatRefreshSeq : ++refreshSeq;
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
  if (isChatScoped) {
    if (seq !== chatRefreshSeq) {
      return store.getState().chatEligibility;
    }
    return syncChatNativeVideoEligibility(getClip(), provider, store);
  }
  if (seq !== refreshSeq) {
    return store.getState().eligibility;
  }
  if (store === nativeVideoState) {
    cachedProvider = provider;
    providerResolvedOnce = true;
  }
  return syncNativeVideoEligibilityFromClip(getClip(), provider, store);
}
