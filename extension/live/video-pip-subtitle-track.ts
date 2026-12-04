import type { SubtitleBodyItem } from "../core/state.js";
import { buildSecondaryAlignment } from "../subtitle/alignment.js";
import {
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type LiveInterpretTargetLang
} from "./interpret-subtitle-preferences.js";
import { resolveInterpretSubtitleLines } from "./interpret-subtitle-lines.js";
import type { InterpretSessionKind } from "./interpret-session-controller.js";

const MANAGED_TRACK_LABEL = "BiliScript";

export interface VideoPipSubtitleCueSource {
  overlayActive: boolean;
  sessionKind: InterpretSessionKind;
  primaryItems: readonly SubtitleBodyItem[];
  secondaryItems: readonly SubtitleBodyItem[];
  targetLang: LiveInterpretTargetLang;
  displayMode: InterpretSubtitleDisplayMode;
  displayOrder: BilingualDisplayOrder;
}

export interface VideoPipSupportOptions {
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
  targetPlatform?: string;
}

export interface VideoPipSubtitleTrackDeps {
  getVideoElement: () => HTMLVideoElement | null;
  getCueSource: () => VideoPipSubtitleCueSource;
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
  targetPlatform?: string;
  onPictureInPictureChange?: (active: boolean, video: HTMLVideoElement | null) => void;
}

export interface VideoPipSubtitleTrackController {
  attachVideo(video: HTMLVideoElement | null): void;
  sync(sourceOverride?: VideoPipSubtitleCueSource): void;
  clearCues(): void;
  isInPictureInPicture(): boolean;
  getBoundVideo(): HTMLVideoElement | null;
  dispose(): void;
}

interface NormalizedPrimaryCue {
  from: number;
  to: number;
  original: string;
}

interface SuppressedHostTrackRegistry {
  refs: Array<WeakRef<TextTrack>>;
  seen: WeakSet<TextTrack>;
}

const managedTrackByVideo = new WeakMap<HTMLVideoElement, TextTrack>();
const managedTrackSet = new WeakSet<TextTrack>();
const suppressedHostTracksByVideo = new WeakMap<HTMLVideoElement, SuppressedHostTrackRegistry>();

function resolveTargetPlatform(override?: string): string {
  if (typeof override === "string" && override) {
    return override;
  }
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__) {
    return __BILISCRIPT_TARGET__;
  }
  return "chromium";
}

function resolveDefaultDocument(override?: Document | null): Document | null {
  if (override !== undefined) {
    return override;
  }
  return typeof document !== "undefined" ? document : null;
}

function resolveDefaultVttCueCtor(override?: (typeof VTTCue) | null): (typeof VTTCue) | null {
  if (override !== undefined) {
    return override;
  }
  return typeof VTTCue === "function" ? VTTCue : null;
}

export function isVideoPipSubtitleSupported(options: VideoPipSupportOptions = {}): boolean {
  if (resolveTargetPlatform(options.targetPlatform) === "firefox") {
    return false;
  }
  const doc = resolveDefaultDocument(options.doc);
  if (!doc || !("pictureInPictureEnabled" in doc)) {
    return false;
  }
  if ((doc as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled === false) {
    return false;
  }
  const ctor = resolveDefaultVttCueCtor(options.vttCueCtor);
  return typeof ctor === "function";
}

export function formatVideoPipCueText(params: {
  original: string;
  translation: string;
  sessionKind: InterpretSessionKind;
  targetLang: LiveInterpretTargetLang;
  displayMode: InterpretSubtitleDisplayMode;
  displayOrder: BilingualDisplayOrder;
}): string {
  const original = params.original.trim();
  const translation = params.translation.trim();
  if (params.sessionKind === "native-single") {
    return original;
  }
  const lines = resolveInterpretSubtitleLines(original, params.targetLang, params.displayMode);
  if (lines.showOriginal && lines.showTranslation) {
    if (translation) {
      return params.displayOrder === "translation-first"
        ? `${translation}\n${original}`
        : `${original}\n${translation}`;
    }
    return original;
  }
  if (lines.showTranslation) {
    return translation;
  }
  if (lines.showOriginal) {
    return original;
  }
  return "";
}

function normalizePrimaryItems(items: readonly SubtitleBodyItem[]): NormalizedPrimaryCue[] {
  const out: NormalizedPrimaryCue[] = [];
  for (const item of items) {
    const from = Number(item?.from ?? 0);
    const to = Number(item?.to ?? 0);
    const original = String(item?.content ?? "").trim();
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from) || !original) {
      continue;
    }
    out.push({ from, to, original });
  }
  return out;
}

function isSamePrimaryStructure(
  prev: readonly NormalizedPrimaryCue[],
  next: readonly NormalizedPrimaryCue[]
): boolean {
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b || a.from !== b.from || a.to !== b.to || a.original !== b.original) {
      return false;
    }
  }
  return true;
}

function isPrimaryPrefixExtension(
  prev: readonly NormalizedPrimaryCue[],
  next: readonly NormalizedPrimaryCue[]
): boolean {
  if (prev.length === 0 || next.length <= prev.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b || a.from !== b.from || a.to !== b.to || a.original !== b.original) {
      return false;
    }
  }
  return true;
}

function listTextTracks(video: HTMLVideoElement): TextTrack[] {
  const tracks = video.textTracks;
  if (!tracks) {
    return [];
  }
  const result: TextTrack[] = [];
  const length = typeof tracks.length === "number" ? tracks.length : 0;
  for (let i = 0; i < length; i += 1) {
    const track = tracks[i];
    if (track) {
      result.push(track);
    }
  }
  return result;
}

function clearTrackCues(track: TextTrack): void {
  const cues = track.cues;
  if (!cues || typeof track.removeCue !== "function") {
    return;
  }
  const snapshot: TextTrackCue[] = [];
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    if (cue) {
      snapshot.push(cue);
    }
  }
  for (let i = snapshot.length - 1; i >= 0; i -= 1) {
    const cue = snapshot[i];
    if (!cue) {
      continue;
    }
    try {
      track.removeCue(cue);
    } catch {
    }
  }
}

function getExistingManagedTrack(video: HTMLVideoElement): TextTrack | null {
  const cached = managedTrackByVideo.get(video);
  if (cached) {
    const present = listTextTracks(video);
    if (present.length === 0 || present.includes(cached)) {
      return cached;
    }
    managedTrackByVideo.delete(video);
  }
  for (const track of listTextTracks(video)) {
    if (managedTrackSet.has(track)) {
      managedTrackByVideo.set(video, track);
      return track;
    }
  }
  return null;
}

function getOrCreateManagedTrack(video: HTMLVideoElement): TextTrack | null {
  const existing = getExistingManagedTrack(video);
  if (existing) {
    return existing;
  }
  if (typeof video.addTextTrack !== "function") {
    return null;
  }
  try {
    const created = video.addTextTrack("subtitles", MANAGED_TRACK_LABEL, "");
    if (!created) {
      return null;
    }
    managedTrackByVideo.set(video, created);
    managedTrackSet.add(created);
    return created;
  } catch {
    return null;
  }
}

function suppressHostShowingTracks(video: HTMLVideoElement, managedTrack: TextTrack): void {
  let registry = suppressedHostTracksByVideo.get(video);
  for (const track of listTextTracks(video)) {
    if (track === managedTrack || managedTrackSet.has(track)) {
      continue;
    }
    if (track.mode !== "showing") {
      continue;
    }
    if (!registry) {
      registry = { refs: [], seen: new WeakSet<TextTrack>() };
      suppressedHostTracksByVideo.set(video, registry);
    }
    if (!registry.seen.has(track)) {
      registry.seen.add(track);
      registry.refs.push(new WeakRef(track));
    }
    track.mode = "hidden";
  }
}

function restoreHostTracks(video: HTMLVideoElement): void {
  const registry = suppressedHostTracksByVideo.get(video);
  if (!registry) {
    return;
  }
  suppressedHostTracksByVideo.delete(video);
  for (const ref of registry.refs) {
    const track = ref.deref();
    if (track && track.mode === "hidden") {
      track.mode = "showing";
    }
  }
}

function createNoopController(): VideoPipSubtitleTrackController {
  return {
    attachVideo() {},
    sync() {},
    clearCues() {},
    isInPictureInPicture() {
      return false;
    },
    getBoundVideo() {
      return null;
    },
    dispose() {}
  };
}

function isVideoElementLike(value: unknown): value is HTMLVideoElement {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (typeof HTMLVideoElement !== "undefined" && value instanceof HTMLVideoElement) {
    return true;
  }
  const candidate = value as Partial<HTMLVideoElement>;
  return (
    String(candidate.tagName || "").toUpperCase() === "VIDEO" &&
    typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
  );
}

export function createVideoPipSubtitleTrackController(
  deps: VideoPipSubtitleTrackDeps
): VideoPipSubtitleTrackController {
  const rawDoc = resolveDefaultDocument(deps.doc);
  const rawCueCtor = resolveDefaultVttCueCtor(deps.vttCueCtor);
  if (
    !isVideoPipSubtitleSupported({
      doc: rawDoc,
      vttCueCtor: rawCueCtor,
      ...(deps.targetPlatform !== undefined ? { targetPlatform: deps.targetPlatform } : {})
    }) ||
    !rawDoc ||
    !rawCueCtor
  ) {
    return createNoopController();
  }
  const doc: Document = rawDoc;
  const vttCueCtor: typeof VTTCue = rawCueCtor;

  let disposed = false;
  let boundVideo: HTMLVideoElement | null = null;
  let inPictureInPicture = false;
  let activeManagedTrack: TextTrack | null = null;
  let renderedPrimary: NormalizedPrimaryCue[] = [];
  let videoRemovalObserver: MutationObserver | null = null;
  const cueByPrimaryIndex = new Map<number, VTTCue>();

  const docListenerAbort = new AbortController();

  function disconnectVideoRemovalObserver(): void {
    videoRemovalObserver?.disconnect();
    videoRemovalObserver = null;
  }

  function observeBoundVideoParent(video: HTMLVideoElement): void {
    disconnectVideoRemovalObserver();
    if (typeof MutationObserver === "undefined") {
      return;
    }
    const parent = video.parentElement;
    if (!parent) {
      return;
    }
    videoRemovalObserver = new MutationObserver(() => {
      if (disposed || !boundVideo) {
        return;
      }
      if (!boundVideo.isConnected) {
        reconcileVideoElement();
      }
    });
    videoRemovalObserver.observe(parent, { childList: true });
  }

  function reconcileVideoElement(): void {
    if (disposed) {
      return;
    }
    const pipEl = doc.pictureInPictureElement;
    if (isVideoElementLike(pipEl) && pipEl !== boundVideo) {
      const candidate = deps.getVideoElement();
      if (!candidate || candidate === pipEl) {
        attachVideoInternal(pipEl, true);
        return;
      }
    }
    const candidate = deps.getVideoElement();
    if (candidate && candidate !== boundVideo) {
      attachVideoInternal(candidate, true);
      return;
    }
    if (boundVideo && !boundVideo.isConnected && doc.pictureInPictureElement !== boundVideo) {
      const wasInPip = inPictureInPicture;
      detachVideoInternal();
      if (wasInPip) {
        deps.onPictureInPictureChange?.(false, null);
      }
    }
  }

  function resetRenderedCueState(): void {
    renderedPrimary = [];
    cueByPrimaryIndex.clear();
  }

  function deactivateVideo(video: HTMLVideoElement | null): void {
    if (!video) {
      activeManagedTrack = null;
      resetRenderedCueState();
      return;
    }
    const existing = getExistingManagedTrack(video);
    if (existing) {
      clearTrackCues(existing);
      existing.mode = "disabled";
    }
    if (activeManagedTrack && activeManagedTrack !== existing) {
      clearTrackCues(activeManagedTrack);
      activeManagedTrack.mode = "disabled";
    }
    activeManagedTrack = null;
    resetRenderedCueState();
    restoreHostTracks(video);
  }

  function syncManagedTrackCues(track: TextTrack, source: VideoPipSubtitleCueSource): void {
    const normalized = normalizePrimaryItems(source.primaryItems);
    const alignment =
      source.secondaryItems.length > 0 ? buildSecondaryAlignment(source.secondaryItems) : null;

    if (normalized.length === 0) {
      clearTrackCues(track);
      resetRenderedCueState();
      return;
    }

    const sameStructure = activeManagedTrack === track && isSamePrimaryStructure(renderedPrimary, normalized);
    const prefixExtension =
      !sameStructure &&
      activeManagedTrack === track &&
      isPrimaryPrefixExtension(renderedPrimary, normalized);

    if (sameStructure || prefixExtension) {
      for (let i = 0; i < normalized.length; i += 1) {
        const item = normalized[i];
        if (!item) continue;
        const translation = alignment ? (alignment.query({ from: item.from, to: item.to }) ?? "") : "";
        const nextText = formatVideoPipCueText({
          original: item.original,
          translation,
          sessionKind: source.sessionKind,
          targetLang: source.targetLang,
          displayMode: source.displayMode,
          displayOrder: source.displayOrder
        });
        const existingCue = cueByPrimaryIndex.get(i);
        if (existingCue) {
          if (nextText) {
            if (existingCue.text !== nextText) {
              existingCue.text = nextText;
            }
          } else {
            try {
              track.removeCue(existingCue);
            } catch {
            }
            cueByPrimaryIndex.delete(i);
          }
        } else if (nextText) {
          const cue = new vttCueCtor(item.from, item.to, nextText);
          track.addCue(cue);
          cueByPrimaryIndex.set(i, cue);
        }
      }
      renderedPrimary = normalized;
      activeManagedTrack = track;
      return;
    }

    clearTrackCues(track);
    resetRenderedCueState();
    for (let i = 0; i < normalized.length; i += 1) {
      const item = normalized[i];
      if (!item) continue;
      const translation = alignment ? (alignment.query({ from: item.from, to: item.to }) ?? "") : "";
      const text = formatVideoPipCueText({
        original: item.original,
        translation,
        sessionKind: source.sessionKind,
        targetLang: source.targetLang,
        displayMode: source.displayMode,
        displayOrder: source.displayOrder
      });
      if (!text) {
        continue;
      }
      const cue = new vttCueCtor(item.from, item.to, text);
      track.addCue(cue);
      cueByPrimaryIndex.set(i, cue);
    }
    renderedPrimary = normalized;
    activeManagedTrack = track;
  }

  function applySync(sourceOverride?: VideoPipSubtitleCueSource): void {
    if (disposed) {
      return;
    }

    const pipEl = doc.pictureInPictureElement;
    if (isVideoElementLike(pipEl) && pipEl !== boundVideo) {
      const candidate = deps.getVideoElement();
      if (!candidate || candidate === pipEl) {
        attachVideoInternal(pipEl, false);
      }
    } else if (!boundVideo || !boundVideo.isConnected) {
      const candidate = deps.getVideoElement();
      if (candidate && candidate !== boundVideo) {
        attachVideoInternal(candidate, false);
      } else if (boundVideo && !boundVideo.isConnected && !inPictureInPicture) {
        detachVideoInternal();
      }
    } else {
      const candidate = deps.getVideoElement();
      if (candidate && candidate !== boundVideo && doc.pictureInPictureElement !== boundVideo) {
        attachVideoInternal(candidate, false);
      }
    }

    if (!boundVideo || !inPictureInPicture) {
      deactivateVideo(boundVideo);
      return;
    }

    const source = sourceOverride ?? deps.getCueSource();
    if (!source.overlayActive) {
      deactivateVideo(boundVideo);
      return;
    }

    const track = getOrCreateManagedTrack(boundVideo);
    if (!track) {
      return;
    }
    suppressHostShowingTracks(boundVideo, track);
    if (track.mode !== "showing") {
      track.mode = "showing";
    }
    syncManagedTrackCues(track, source);
  }

  function handleEnterPictureInPicture(target: HTMLVideoElement): void {
    if (disposed) {
      return;
    }
    if (boundVideo !== target) {
      attachVideoInternal(target, false);
    }
    const wasInPip = inPictureInPicture;
    inPictureInPicture = true;
    if (!wasInPip) {
      deps.onPictureInPictureChange?.(true, boundVideo);
    }
    applySync();
  }

  function handleLeavePictureInPicture(target: HTMLVideoElement): void {
    if (disposed) {
      return;
    }
    if (boundVideo && target !== boundVideo) {
      return;
    }
    const wasInPip = inPictureInPicture;
    inPictureInPicture = false;
    deactivateVideo(boundVideo);
    if (wasInPip) {
      deps.onPictureInPictureChange?.(false, boundVideo);
    }
  }

  const onVideoEnterPip = (event: Event) => {
    const target = event.currentTarget;
    if (isVideoElementLike(target)) {
      handleEnterPictureInPicture(target);
    }
  };

  const onVideoLeavePip = (event: Event) => {
    const target = event.currentTarget;
    if (isVideoElementLike(target)) {
      handleLeavePictureInPicture(target);
    }
  };

  function detachVideoInternal(): void {
    disconnectVideoRemovalObserver();
    if (!boundVideo) {
      inPictureInPicture = false;
      activeManagedTrack = null;
      resetRenderedCueState();
      return;
    }
    const prev = boundVideo;
    prev.removeEventListener("enterpictureinpicture", onVideoEnterPip);
    prev.removeEventListener("leavepictureinpicture", onVideoLeavePip);
    deactivateVideo(prev);
    boundVideo = null;
    inPictureInPicture = false;
  }

  function attachVideoInternal(video: HTMLVideoElement | null, shouldSync: boolean): void {
    if (disposed) {
      return;
    }
    if (!video) {
      const wasInPip = inPictureInPicture;
      detachVideoInternal();
      if (wasInPip) {
        deps.onPictureInPictureChange?.(false, null);
      }
      return;
    }
    if (boundVideo === video) {
      if (!videoRemovalObserver && video.parentElement) {
        observeBoundVideoParent(video);
      }
      if (doc.pictureInPictureElement === video && !inPictureInPicture) {
        inPictureInPicture = true;
        deps.onPictureInPictureChange?.(true, video);
      }
      if (shouldSync) {
        applySync();
      }
      return;
    }
    const wasInPip = inPictureInPicture;
    detachVideoInternal();
    boundVideo = video;
    boundVideo.addEventListener("enterpictureinpicture", onVideoEnterPip);
    boundVideo.addEventListener("leavepictureinpicture", onVideoLeavePip);
    observeBoundVideoParent(boundVideo);
    inPictureInPicture = doc.pictureInPictureElement === video;
    if (inPictureInPicture !== wasInPip) {
      deps.onPictureInPictureChange?.(inPictureInPicture, boundVideo);
    }
    if (shouldSync && inPictureInPicture) {
      applySync();
    }
  }

  doc.addEventListener(
    "enterpictureinpicture",
    (event) => {
      const target = event.target;
      if (!isVideoElementLike(target)) {
        return;
      }
      const expected = deps.getVideoElement();
      if (target !== boundVideo && target !== expected && target !== doc.pictureInPictureElement) {
        return;
      }
      handleEnterPictureInPicture(target);
    },
    { capture: true, signal: docListenerAbort.signal }
  );

  doc.addEventListener(
    "leavepictureinpicture",
    (event) => {
      const target = event.target;
      if (!isVideoElementLike(target)) {
        return;
      }
      if (boundVideo && target === boundVideo) {
        handleLeavePictureInPicture(target);
      }
    },
    { capture: true, signal: docListenerAbort.signal }
  );

  const initialVideo =
    (isVideoElementLike(doc.pictureInPictureElement) ? doc.pictureInPictureElement : null) ??
    deps.getVideoElement();
  if (initialVideo) {
    attachVideoInternal(initialVideo, true);
  }

  return {
    attachVideo(video: HTMLVideoElement | null): void {
      attachVideoInternal(video, true);
    },
    sync(sourceOverride?: VideoPipSubtitleCueSource): void {
      applySync(sourceOverride);
    },
    clearCues(): void {
      if (disposed || !boundVideo) {
        return;
      }
      const existing = getExistingManagedTrack(boundVideo);
      if (existing) {
        clearTrackCues(existing);
      }
      resetRenderedCueState();
    },
    isInPictureInPicture(): boolean {
      return inPictureInPicture;
    },
    getBoundVideo(): HTMLVideoElement | null {
      return boundVideo;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      docListenerAbort.abort();
      detachVideoInternal();
    }
  };
}
