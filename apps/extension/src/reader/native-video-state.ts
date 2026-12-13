import {
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  evaluateYoutubeNativeVideoEligibility,
  type NativeVideoContextPayload,
  type NativeVideoEligibility,
  type YoutubeNativeVideoMeta
} from "@biliscript/core/ai/youtube-native-video";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  animateBannerTextCrossFade,
  collapseBanner,
  expandBanner,
  isBannerVisuallyOpen
} from "@biliscript/reader/ui/banner-motion";
import {
  decodeVideoStorageBvid,
  detectSiteFromUrl,
  isEncodedYoutubeStorageBvid,
  type SiteId,
  type YoutubeBroadcastPhase
} from "@biliscript/reader/shared/site";

export type NativeVideoScope = "overview" | "chat";

export const NATIVE_VIDEO_ACTIVE_NOTICE = "已开启原生看片：Token 消耗较高，仅公开视频可用";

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
  youtubeBroadcastPhase?: YoutubeBroadcastPhase;
  youtubeIsPrivate?: boolean;
  youtubeIsUnlisted?: boolean;
  youtubePlayabilityStatus?: string;
  youtubePlayabilityReason?: string;
}

export type NativeVideoClipSource = NativeVideoClipLike | (() => NativeVideoClipLike);

export type NativeVideoProviderResolver = (options?: {
  providerId?: string;
}) => Promise<NativeVideoProviderLike | null>;

export interface CreateNativeVideoStateStoreOptions {
  resolveProvider?: NativeVideoProviderResolver;
}

export interface NativeVideoStateStore {
  getState(): NativeVideoStateSnapshot;
  isActive(scope?: NativeVideoScope): boolean;
  getActivePayload(scope?: NativeVideoScope): NativeVideoContextPayload | null;
  setEnabled(next: boolean, scope?: NativeVideoScope): boolean;
  toggle(scope?: NativeVideoScope): boolean;
  syncClip(clip: NativeVideoClipSource, options?: { ensureProvider?: boolean }): NativeVideoEligibility;
  setProvider(provider: NativeVideoProviderLike | null, clip?: NativeVideoClipLike): NativeVideoEligibility;
  setChatProvider(provider: NativeVideoProviderLike | null, clip?: NativeVideoClipLike): NativeVideoEligibility;
  refresh(clip: NativeVideoClipSource, options?: { providerId?: string }): Promise<NativeVideoEligibility>;
  resetForClipSwitch(newClipSignature?: string): void;
  subscribe(listener: (state: NativeVideoStateSnapshot) => void): () => void;
}

export interface NativeVideoToggleBarElements {
  bar: HTMLElement | null;
  toggle: HTMLButtonElement | null;
  reason?: HTMLElement | null;
  notice?: HTMLElement | null;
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

function readClip(source: NativeVideoClipSource): NativeVideoClipLike {
  return typeof source === "function" ? source() : source;
}

function buildYoutubeMetaFromClip(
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
    ...(clip.youtubeBroadcastPhase ? { broadcastPhase: clip.youtubeBroadcastPhase } : {}),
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

async function defaultResolveProvider(options?: {
  providerId?: string;
}): Promise<NativeVideoProviderLike | null> {
  const providerId = typeof options?.providerId === "string" ? options.providerId.trim() : "";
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
}

export function createNativeVideoStateStore(
  options: CreateNativeVideoStateStoreOptions = {}
): NativeVideoStateStore {
  const resolveProvider = options.resolveProvider ?? defaultResolveProvider;
  let cachedProvider: NativeVideoProviderLike | null = null;
  let providerResolvedOnce = false;
  let refreshSeq = 0;
  let hasChatProviderOverride = false;
  let cachedChatProvider: NativeVideoProviderLike | null = null;
  let chatRefreshSeq = 0;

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

  function getEligibilityForScope(scope: NativeVideoScope): NativeVideoEligibility {
    return scope === "chat" ? snapshot.chatEligibility : snapshot.eligibility;
  }

  function isActive(scope: NativeVideoScope = "overview"): boolean {
    return Boolean(snapshot.enabled && isEligibilityActionable(getEligibilityForScope(scope)));
  }

  function getActivePayload(scope: NativeVideoScope = "overview"): NativeVideoContextPayload | null {
    return snapshot.enabled ? buildPayloadFromEligibility(getEligibilityForScope(scope)) : null;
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

  function commitSnapshot(
    nextEligibility: NativeVideoEligibility,
    nextChatEligibility: NativeVideoEligibility,
    clipSignature?: string
  ): void {
    const nextSignature = clipSignature !== undefined ? String(clipSignature) : snapshot.clipSignature;
    const clipChanged = clipSignature !== undefined && nextSignature !== snapshot.clipSignature;
    const canKeepEnabled =
      !clipChanged &&
      (isEligibilityActionable(nextEligibility) || isEligibilityActionable(nextChatEligibility));
    const nextEnabled = canKeepEnabled ? snapshot.enabled : false;
    if (
      snapshot.enabled === nextEnabled &&
      snapshot.clipSignature === nextSignature &&
      isSameEligibility(snapshot.eligibility, nextEligibility) &&
      isSameEligibility(snapshot.chatEligibility, nextChatEligibility)
    ) {
      return;
    }
    snapshot = {
      enabled: nextEnabled,
      eligibility: nextEligibility,
      chatEligibility: nextChatEligibility,
      clipSignature: nextSignature
    };
    emit();
  }

  function applyClip(clip: NativeVideoClipLike): NativeVideoEligibility {
    const eligibility = evaluateClipEligibility(clip, cachedProvider);
    const chatEligibility = hasChatProviderOverride
      ? evaluateClipEligibility(clip, cachedChatProvider)
      : eligibility;
    commitSnapshot(eligibility, chatEligibility, String(clip.currentClipSignature || ""));
    return eligibility;
  }

  function applyChatProviderOverride(
    provider: NativeVideoProviderLike | null,
    clip?: NativeVideoClipLike
  ): NativeVideoEligibility {
    hasChatProviderOverride = true;
    cachedChatProvider = provider;
    if (!clip) {
      return snapshot.chatEligibility;
    }
    const nextSignature = String(clip.currentClipSignature || "");
    const clipChanged = nextSignature !== snapshot.clipSignature;
    const nextEligibility = clipChanged
      ? evaluateClipEligibility(clip, cachedProvider)
      : snapshot.eligibility;
    const nextChatEligibility = evaluateClipEligibility(clip, provider);
    commitSnapshot(nextEligibility, nextChatEligibility, nextSignature);
    return nextChatEligibility;
  }

  function syncClip(
    clipSource: NativeVideoClipSource,
    syncOptions: { ensureProvider?: boolean } = {}
  ): NativeVideoEligibility {
    const eligibility = applyClip(readClip(clipSource));
    if (syncOptions.ensureProvider && !providerResolvedOnce) {
      void refresh(clipSource);
    }
    return eligibility;
  }

  function setProvider(
    provider: NativeVideoProviderLike | null,
    clip?: NativeVideoClipLike
  ): NativeVideoEligibility {
    refreshSeq += 1;
    cachedProvider = provider;
    providerResolvedOnce = true;
    if (!clip) {
      return snapshot.eligibility;
    }
    return applyClip(clip);
  }

  function setChatProvider(
    provider: NativeVideoProviderLike | null,
    clip?: NativeVideoClipLike
  ): NativeVideoEligibility {
    chatRefreshSeq += 1;
    if (provider === null) {
      hasChatProviderOverride = false;
      cachedChatProvider = null;
      if (!clip) {
        commitSnapshot(snapshot.eligibility, snapshot.eligibility);
        return snapshot.chatEligibility;
      }
      return applyClip(clip);
    }
    return applyChatProviderOverride(provider, clip);
  }

  async function refresh(
    clipSource: NativeVideoClipSource,
    refreshOptions: { providerId?: string } = {}
  ): Promise<NativeVideoEligibility> {
    const providerId =
      typeof refreshOptions.providerId === "string" ? refreshOptions.providerId.trim() : "";
    const isChatScoped = Boolean(providerId);
    const seq = isChatScoped ? ++chatRefreshSeq : ++refreshSeq;
    let provider: NativeVideoProviderLike | null = null;
    try {
      provider = await resolveProvider(providerId ? { providerId } : undefined);
    } catch {
      provider = null;
    }
    if (isChatScoped) {
      if (seq !== chatRefreshSeq) {
        return snapshot.chatEligibility;
      }
      return applyChatProviderOverride(provider, readClip(clipSource));
    }
    if (seq !== refreshSeq) {
      return snapshot.eligibility;
    }
    cachedProvider = provider;
    providerResolvedOnce = true;
    return applyClip(readClip(clipSource));
  }

  function resetForClipSwitch(newClipSignature = ""): void {
    refreshSeq += 1;
    chatRefreshSeq += 1;
    const nextSignature = String(newClipSignature);
    const nextEligibility: NativeVideoEligibility = { visible: false };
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
    setEnabled,
    toggle,
    syncClip,
    setProvider,
    setChatProvider,
    refresh,
    resetForClipSwitch,
    subscribe
  };
}

export const nativeVideoState: NativeVideoStateStore = createNativeVideoStateStore();

export function syncNativeVideoToggleBar(
  elements: NativeVideoToggleBarElements,
  nativeVideo: NativeVideoStateSnapshot | undefined,
  scope: NativeVideoScope
): void {
  const { bar, toggle, reason = null, notice = null } = elements;
  if (!bar || !toggle) {
    return;
  }
  const eligibility =
    scope === "chat"
      ? (nativeVideo?.chatEligibility ?? nativeVideo?.eligibility)
      : nativeVideo?.eligibility;
  if (!eligibility || !eligibility.visible) {
    collapseBanner(bar);
    toggle.disabled = false;
    toggle.setAttribute("aria-disabled", "false");
    toggle.setAttribute("aria-pressed", "false");
    toggle.classList.remove("is-active", "is-disabled");
    toggle.removeAttribute("title");
    if (reason) {
      reason.hidden = true;
      reason.textContent = "";
    }
    if (notice) {
      notice.hidden = true;
    }
    return;
  }

  const wasOpen = isBannerVisuallyOpen(bar);
  if (!eligibility.eligible) {
    toggle.disabled = true;
    toggle.setAttribute("aria-disabled", "true");
    toggle.setAttribute("aria-pressed", "false");
    toggle.classList.remove("is-active");
    toggle.classList.add("is-disabled");
    toggle.title = eligibility.reasonText;
    if (reason) {
      const prevHidden = reason.hidden;
      const prevText = reason.textContent ?? "";
      reason.hidden = false;
      reason.textContent = eligibility.reasonText;
      if (wasOpen && (prevHidden || prevText !== eligibility.reasonText)) {
        animateBannerTextCrossFade(reason);
      }
    }
    if (notice) {
      notice.hidden = true;
    }
    if (!wasOpen) {
      expandBanner(bar);
    }
    return;
  }

  const enabled = Boolean(nativeVideo?.enabled);
  toggle.disabled = false;
  toggle.setAttribute("aria-disabled", "false");
  toggle.setAttribute("aria-pressed", enabled ? "true" : "false");
  toggle.classList.remove("is-disabled");
  toggle.classList.toggle("is-active", enabled);
  toggle.title = enabled ? "关闭原生看片" : "开启原生看片";
  if (reason) {
    reason.hidden = true;
    reason.textContent = "";
  }
  if (notice) {
    const prevHidden = notice.hidden;
    const prevText = notice.textContent ?? "";
    notice.hidden = !enabled;
    notice.textContent = NATIVE_VIDEO_ACTIVE_NOTICE;
    if (wasOpen && enabled && (prevHidden || prevText !== NATIVE_VIDEO_ACTIVE_NOTICE)) {
      animateBannerTextCrossFade(notice);
    }
  }
  if (!wasOpen) {
    expandBanner(bar);
  }
}
