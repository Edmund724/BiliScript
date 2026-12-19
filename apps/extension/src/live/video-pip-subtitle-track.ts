import {
  registerSubtitleSessionBoundaryHooks,
  type SubtitleBodyItem,
  type SubtitleSessionBoundarySnapshot
} from "@biliscript/reader/state/page-state";
import { contentEventBus } from "../shared/content-event-bus.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { buildSecondaryAlignment } from "@biliscript/reader/subtitle/alignment";
import {
  normalizeInterpretDisplayMode,
  normalizeLiveInterpretTargetLang,
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type LiveInterpretTargetLang
} from "@biliscript/core/settings/interpret-subtitle-preferences";
import { resolveInterpretSubtitleLines } from "./interpret-subtitle-lines.js";
import type {
  InterpretSessionKind,
  InterpretSessionSnapshot
} from "./interpret-session-controller.js";
import type { InterpretSubtitleMenuChoice } from "./player-interpret.js";
import type { ReaderPresenterEvent } from "../reader/event-bus.js";

const MANAGED_TRACK_LABEL = "BiliScript";

export interface VideoPipSupportOptions {
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
  targetPlatform?: string;
}

export interface VideoPipSubtitleSettingsSnapshot {
  bilingualSubtitles?: boolean;
  liveInterpretTargetLang?: string;
  liveInterpretDisplayMode?: string;
  bilingualDisplayOrder?: BilingualDisplayOrder;
}

export interface VideoPipClipSubtitleSnapshot {
  subtitleFetchState: string;
  selectedSubtitleId: string;
  subtitleBody: readonly SubtitleBodyItem[];
  secondarySubtitleBody: readonly SubtitleBodyItem[];
}

export interface VideoPipExternalFollowState {
  active: boolean;
  sessionKind: InterpretSessionKind;
}

export interface VideoPipSubtitleCoordinatorPorts {
  getVideoElement: () => HTMLVideoElement | null;
  getInterpretSnapshot: () => InterpretSessionSnapshot | null;
  getActiveTrackItems?: () => {
    primaryItems?: readonly SubtitleBodyItem[] | null;
    secondaryItems?: readonly SubtitleBodyItem[] | null;
  };
  getClipSubtitleState: () => VideoPipClipSubtitleSnapshot;
  getSettings: () => VideoPipSubtitleSettingsSnapshot | null | undefined;
  canResumeInterpret: () => boolean;
  applyResumeChoice: (choice: InterpretSubtitleMenuChoice) => Promise<void> | void;
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
  targetPlatform?: string;
}

export interface VideoPipSubtitleCoordinator {
  sync(): void;
  onInterpretStateChange(snapshot: InterpretSessionSnapshot): void;
  onUserModeApplied(choice: InterpretSubtitleMenuChoice): void;
  onOverlayStopped(): void;
  onPresenterEvent(event: ReaderPresenterEvent): void;
  getExternalFollowState(): VideoPipExternalFollowState;
  dispose(): void;
}

interface VideoPipSubtitleCueSource {
  overlayActive: boolean;
  sessionKind: InterpretSessionKind;
  translationSkipped?: boolean;
  primaryItems: readonly SubtitleBodyItem[];
  secondaryItems: readonly SubtitleBodyItem[];
  targetLang: LiveInterpretTargetLang;
  displayMode: InterpretSubtitleDisplayMode;
  displayOrder: BilingualDisplayOrder;
}

interface VideoPipSubtitleTrackDeps {
  getVideoElement: () => HTMLVideoElement | null;
  getCueSource: () => VideoPipSubtitleCueSource;
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
  targetPlatform?: string;
  onPictureInPictureChange?: (active: boolean, video: HTMLVideoElement | null) => void;
}

interface VideoPipSubtitleTrackController {
  sync(sourceOverride?: VideoPipSubtitleCueSource): void;
  clearCues(): void;
  isInPictureInPicture(): boolean;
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
  if (doc.pictureInPictureEnabled === false) {
    return false;
  }
  const ctor = resolveDefaultVttCueCtor(options.vttCueCtor);
  return typeof ctor === "function";
}

function formatVideoPipCueText(params: {
  original: string;
  translation: string;
  sessionKind: InterpretSessionKind;
  translationSkipped?: boolean;
  targetLang: LiveInterpretTargetLang;
  displayMode: InterpretSubtitleDisplayMode;
  displayOrder: BilingualDisplayOrder;
}): string {
  const original = params.original.trim();
  const translation = params.translation.trim();
  if (params.sessionKind === "native-single" || params.translationSkipped === true) {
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

function createNoopTrackController(): VideoPipSubtitleTrackController {
  return {
    sync() {},
    clearCues() {},
    isInPictureInPicture() {
      return false;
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
  return (
    "tagName" in value &&
    typeof value.tagName === "string" &&
    value.tagName.toUpperCase() === "VIDEO" &&
    "addEventListener" in value &&
    typeof value.addEventListener === "function" &&
    "removeEventListener" in value &&
    typeof value.removeEventListener === "function"
  );
}

function createVideoPipSubtitleTrackController(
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
    return createNoopTrackController();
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

  function reconcileBoundVideo(shouldSyncOnChange: boolean): void {
    if (disposed) {
      return;
    }
    const pipEl = doc.pictureInPictureElement;
    if (isVideoElementLike(pipEl) && pipEl !== boundVideo) {
      const candidate = deps.getVideoElement();
      if (!candidate || candidate === pipEl) {
        attachVideoInternal(pipEl, shouldSyncOnChange);
        return;
      }
    }
    if (!boundVideo || !boundVideo.isConnected) {
      const candidate = deps.getVideoElement();
      if (candidate && candidate !== boundVideo) {
        attachVideoInternal(candidate, shouldSyncOnChange);
        return;
      }
      if (boundVideo && !boundVideo.isConnected && !inPictureInPicture && doc.pictureInPictureElement !== boundVideo) {
        detachVideoInternal();
      }
      return;
    }
    const candidate = deps.getVideoElement();
    if (
      candidate &&
      candidate !== boundVideo &&
      !inPictureInPicture &&
      doc.pictureInPictureElement !== boundVideo
    ) {
      attachVideoInternal(candidate, shouldSyncOnChange);
    }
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
        reconcileBoundVideo(true);
      }
    });
    videoRemovalObserver.observe(parent, { childList: true });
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
          ...(source.translationSkipped !== undefined
            ? { translationSkipped: source.translationSkipped }
            : {}),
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
        ...(source.translationSkipped !== undefined
          ? { translationSkipped: source.translationSkipped }
          : {}),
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

    reconcileBoundVideo(false);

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
    if (boundVideo === target && inPictureInPicture) {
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
    if (!inPictureInPicture && !activeManagedTrack) {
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

function createNoopCoordinator(): VideoPipSubtitleCoordinator {
  return {
    sync() {},
    onInterpretStateChange() {},
    onUserModeApplied() {},
    onOverlayStopped() {},
    onPresenterEvent() {},
    getExternalFollowState(): VideoPipExternalFollowState {
      return { active: false, sessionKind: "idle" };
    },
    dispose() {}
  };
}

export function createVideoPipSubtitleCoordinator(
  ports: VideoPipSubtitleCoordinatorPorts
): VideoPipSubtitleCoordinator {
  const supportOptions: VideoPipSupportOptions = {
    ...(ports.doc !== undefined ? { doc: ports.doc } : {}),
    ...(ports.vttCueCtor !== undefined ? { vttCueCtor: ports.vttCueCtor } : {}),
    ...(ports.targetPlatform !== undefined ? { targetPlatform: ports.targetPlatform } : {})
  };
  if (!isVideoPipSubtitleSupported(supportOptions)) {
    return createNoopCoordinator();
  }

  let disposed = false;
  let userOverlayEnabled = false;
  let lastActiveSessionKind: InterpretSessionKind = "idle";
  let lastUserChoice: InterpretSubtitleMenuChoice | null = null;
  let externalSyncMode: "none" | "reader-secondary" = "none";
  let externalSessionKind: InterpretSessionKind = "cc-translate";
  let pendingResumeChoice: InterpretSubtitleMenuChoice | null = null;
  let awaitingSourceTrackReady = false;
  let resumingInFlight = false;
  let commandEpoch = 0;
  let trackController: VideoPipSubtitleTrackController | null = null;

  function isExternalFollowActive(controllerActive: boolean): boolean {
    return (
      !controllerActive &&
      userOverlayEnabled &&
      externalSyncMode === "reader-secondary" &&
      Boolean(trackController?.isInPictureInPicture())
    );
  }

  function buildCueSource(): VideoPipSubtitleCueSource {
    const snapshot = ports.getInterpretSnapshot();
    const controllerActive =
      snapshot?.state === "connecting" || snapshot?.state === "connected";
    const externalFollowActive = isExternalFollowActive(controllerActive);
    const overlayActive = controllerActive || externalFollowActive;
    const settings = ports.getSettings();
    const clip = ports.getClipSubtitleState();
    const externalBilingualOff =
      externalFollowActive && settings?.bilingualSubtitles === false;
    const sessionKind: InterpretSessionKind = controllerActive
      ? (snapshot?.sessionKind ?? "idle")
      : externalFollowActive
        ? externalBilingualOff
          ? "native-single"
          : externalSessionKind
        : "idle";
    const activeTrackItems = controllerActive ? ports.getActiveTrackItems?.() : undefined;
    const primaryItems = awaitingSourceTrackReady
      ? []
      : controllerActive
        ? (activeTrackItems?.primaryItems ?? clip.subtitleBody)
        : clip.subtitleBody;
    const secondaryItems = awaitingSourceTrackReady
      ? []
      : controllerActive
        ? sessionKind === "native-single" || snapshot?.translationSkipped === true
          ? []
          : (activeTrackItems?.secondaryItems ?? [])
        : sessionKind === "native-single" || externalBilingualOff
          ? []
          : clip.secondarySubtitleBody;
    const resolvedTargetLang = normalizeLiveInterpretTargetLang(
      controllerActive
        ? (snapshot?.targetLang ?? settings?.liveInterpretTargetLang)
        : settings?.liveInterpretTargetLang
    );
    const resolvedDisplayMode = normalizeInterpretDisplayMode(
      controllerActive || snapshot?.localTrackLabel
        ? (snapshot?.displayMode ?? settings?.liveInterpretDisplayMode)
        : settings?.liveInterpretDisplayMode
    );
    return {
      overlayActive,
      sessionKind,
      translationSkipped: controllerActive && snapshot?.translationSkipped === true,
      primaryItems,
      secondaryItems,
      targetLang: resolvedTargetLang,
      displayMode: resolvedDisplayMode,
      displayOrder: settings?.bilingualDisplayOrder ?? "original-first"
    };
  }

  function inferCurrentResumeChoice(): InterpretSubtitleMenuChoice {
    if (lastUserChoice && lastUserChoice.kind !== "off") {
      return lastUserChoice;
    }
    const snapshot = ports.getInterpretSnapshot();
    const settings = ports.getSettings();
    if (snapshot?.sessionKind === "native-single") {
      return {
        kind: "native-single",
        trackId: snapshot.activeNativePrimaryId || snapshot.nativeTracks[0]?.id || ""
      };
    }
    if (snapshot?.sessionKind === "native-pair") {
      return { kind: "native-bilingual" };
    }
    const displayMode = normalizeInterpretDisplayMode(
      snapshot?.displayMode ?? settings?.liveInterpretDisplayMode
    );
    const targetLang = normalizeLiveInterpretTargetLang(
      snapshot?.translationSkipped === true
        ? settings?.liveInterpretTargetLang
        : (snapshot?.targetLang ?? settings?.liveInterpretTargetLang)
    );
    return displayMode === "translation"
      ? { kind: "translation", targetLang }
      : { kind: "bilingual", targetLang };
  }

  function sync(): void {
    if (disposed) {
      return;
    }
    trackController?.sync();
  }

  function scheduleClipSwitchClearAndResume(): void {
    if (disposed || !trackController?.isInPictureInPicture()) {
      return;
    }
    const currentState = ports.getInterpretSnapshot()?.state ?? "idle";
    const wasActive =
      userOverlayEnabled || currentState === "connecting" || currentState === "connected";
    if (wasActive && !pendingResumeChoice) {
      pendingResumeChoice = inferCurrentResumeChoice();
    }
    externalSyncMode = "none";
    trackController.clearCues();
  }

  async function maybeResume(): Promise<void> {
    if (disposed || resumingInFlight || !pendingResumeChoice || !userOverlayEnabled) {
      return;
    }
    if (!trackController?.isInPictureInPicture()) {
      pendingResumeChoice = null;
      return;
    }
    if (!ports.canResumeInterpret()) {
      return;
    }
    const snapshot = ports.getInterpretSnapshot();
    const currentState = snapshot?.state ?? "idle";
    if (currentState === "connecting" || currentState === "connected") {
      pendingResumeChoice = null;
      sync();
      return;
    }
    const clip = ports.getClipSubtitleState();
    if (clip.subtitleFetchState !== "ready" && clip.subtitleFetchState !== "empty") {
      return;
    }
    const choice = pendingResumeChoice;
    pendingResumeChoice = null;
    resumingInFlight = true;
    const resumeEpoch = commandEpoch;
    try {
      const settings = ports.getSettings();
      const selectedPrimaryId = clip.selectedSubtitleId.trim();
      const targetLang = normalizeLiveInterpretTargetLang(
        settings?.liveInterpretTargetLang ??
          (choice.kind === "bilingual" || choice.kind === "translation" ? choice.targetLang : "zh")
      );
      if (disposed || resumeEpoch !== commandEpoch || !userOverlayEnabled) {
        return;
      }
      if (snapshot?.localTrackLabel) {
        if (choice.kind === "asr-single" || choice.kind === "native-single") return;
        await ports.applyResumeChoice({
          kind: snapshot.displayMode === "bilingual" ? "bilingual" : "translation",
          targetLang: snapshot.targetLang
        });
      } else if (choice.kind === "asr-single") {
        if (selectedPrimaryId === "asr") await ports.applyResumeChoice(choice);
      } else if (choice.kind === "native-single") {
        const nextTrack =
          snapshot?.nativeTracks.find((track) => track.id === selectedPrimaryId) ??
          snapshot?.nativeTracks[0];
        if (nextTrack) {
          await ports.applyResumeChoice({ kind: "native-single", trackId: nextTrack.id });
        }
      } else if (choice.kind === "native-bilingual") {
        if (snapshot?.nativePairAvailable) {
          await ports.applyResumeChoice({
            kind: "native-bilingual",
            ...(selectedPrimaryId ? { primaryTrackId: selectedPrimaryId } : {})
          });
        } else {
          await ports.applyResumeChoice({
            kind: "bilingual",
            targetLang,
            ...(selectedPrimaryId ? { sourceTrackId: selectedPrimaryId } : {})
          });
        }
      } else if (choice.kind === "translation") {
        await ports.applyResumeChoice({ kind: "translation", targetLang });
      } else {
        await ports.applyResumeChoice({
          kind: "bilingual",
          targetLang,
          ...(selectedPrimaryId ? { sourceTrackId: selectedPrimaryId } : {})
        });
      }
    } catch (error) {
      logWarn("[BILISCRIPT] failed to resume interpret session in Video PiP", error);
    } finally {
      resumingInFlight = false;
      sync();
    }
  }

  function onOverlayStopped(): void {
    if (disposed) {
      return;
    }
    commandEpoch += 1;
    userOverlayEnabled = false;
    lastActiveSessionKind = "idle";
    externalSyncMode = "none";
    pendingResumeChoice = null;
    awaitingSourceTrackReady = false;
    sync();
  }

  trackController = createVideoPipSubtitleTrackController({
    getVideoElement: ports.getVideoElement,
    getCueSource: buildCueSource,
    ...(ports.doc !== undefined ? { doc: ports.doc } : {}),
    ...(ports.vttCueCtor !== undefined ? { vttCueCtor: ports.vttCueCtor } : {}),
    ...(ports.targetPlatform !== undefined ? { targetPlatform: ports.targetPlatform } : {}),
    onPictureInPictureChange: (active) => {
      if (!active) {
        pendingResumeChoice = null;
        awaitingSourceTrackReady = false;
        externalSyncMode = "none";
        const currentState = ports.getInterpretSnapshot()?.state ?? "idle";
        if (currentState === "idle") {
          userOverlayEnabled = false;
          lastActiveSessionKind = "idle";
        }
      }
    }
  });

  const unsubscribeClipSwitchStart = contentEventBus.on("clip:switch-start", () => {
    scheduleClipSwitchClearAndResume();
  });

  const unsubscribeUrlChange = contentEventBus.on("host:url-change", () => {
    const currentState = ports.getInterpretSnapshot()?.state ?? "idle";
    if (
      trackController?.isInPictureInPicture() &&
      (userOverlayEnabled || currentState === "connecting" || currentState === "connected")
    ) {
      scheduleClipSwitchClearAndResume();
    }
  });

  const unsubscribeClipSwitchSettled = contentEventBus.on("clip:switch-settled", () => {
    sync();
    void maybeResume();
  });

  const unregisterBoundaryHooks = registerSubtitleSessionBoundaryHooks({
    onAbortAndClear: (boundarySnapshot: SubtitleSessionBoundarySnapshot) => {
      if (disposed || !trackController?.isInPictureInPicture()) {
        return;
      }
      if (boundarySnapshot.reason === "clip-switch") {
        scheduleClipSwitchClearAndResume();
        return;
      }
      if (!userOverlayEnabled) {
        return;
      }
      if (
        boundarySnapshot.reason === "processing-switch" ||
        boundarySnapshot.reason === "source-track-switch"
      ) {
        const snapshot = ports.getInterpretSnapshot();
        const controllerActive =
          snapshot?.state === "connecting" || snapshot?.state === "connected";
        if (boundarySnapshot.reason === "processing-switch" && controllerActive) {
          return;
        }
        const prevSessionKind =
          lastActiveSessionKind !== "idle"
            ? lastActiveSessionKind
            : snapshot?.sessionKind;
        if (prevSessionKind && prevSessionKind !== "idle") {
          externalSessionKind = prevSessionKind;
        } else if (externalSyncMode === "none") {
          externalSessionKind =
            lastUserChoice?.kind === "native-single" ? "native-single" : "cc-translate";
        }
        externalSyncMode = "reader-secondary";
        if (boundarySnapshot.reason === "source-track-switch") {
          awaitingSourceTrackReady = true;
          trackController.clearCues();
          if (!ports.getSettings()?.bilingualSubtitles) {
            pendingResumeChoice = inferCurrentResumeChoice();
          }
          return;
        }
        sync();
      }
    }
  });

  return {
    sync,
    onInterpretStateChange(snapshot: InterpretSessionSnapshot): void {
      if (disposed) {
        return;
      }
      const active = snapshot.state === "connecting" || snapshot.state === "connected";
      if (active) {
        userOverlayEnabled = true;
        if (snapshot.sessionKind !== "idle") {
          lastActiveSessionKind = snapshot.sessionKind;
        }
        externalSyncMode = "none";
      } else if (!trackController?.isInPictureInPicture()) {
        userOverlayEnabled = false;
        lastActiveSessionKind = "idle";
        externalSyncMode = "none";
      }
      sync();
    },
    onUserModeApplied(choice: InterpretSubtitleMenuChoice): void {
      if (disposed) {
        return;
      }
      if (choice.kind === "off") {
        onOverlayStopped();
        return;
      }
      commandEpoch += 1;
      userOverlayEnabled = true;
      externalSyncMode = "none";
      pendingResumeChoice = null;
      awaitingSourceTrackReady = false;
      lastUserChoice = choice;
    },
    onOverlayStopped,
    onPresenterEvent(event: ReaderPresenterEvent): void {
      if (disposed) {
        return;
      }
      if (
        event.kind !== "reset" &&
        event.kind !== "rerender" &&
        event.kind !== "subtitle-ready" &&
        event.kind !== "secondary-subtitle-ready"
      ) {
        return;
      }
      if (event.kind === "subtitle-ready") {
        awaitingSourceTrackReady = false;
      } else if (event.kind === "reset") {
        awaitingSourceTrackReady = false;
        if (trackController?.isInPictureInPicture()) {
          trackController.clearCues();
        }
      }
      sync();
      if (event.kind === "subtitle-ready") {
        void maybeResume();
      }
    },
    getExternalFollowState(): VideoPipExternalFollowState {
      if (disposed) {
        return { active: false, sessionKind: "idle" };
      }
      const snapshot = ports.getInterpretSnapshot();
      const controllerActive =
        snapshot?.state === "connecting" || snapshot?.state === "connected";
      const active = isExternalFollowActive(controllerActive);
      return {
        active,
        sessionKind: active ? externalSessionKind : "idle"
      };
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      commandEpoch += 1;
      unsubscribeClipSwitchStart();
      unsubscribeUrlChange();
      unsubscribeClipSwitchSettled();
      unregisterBoundaryHooks();
      userOverlayEnabled = false;
      lastActiveSessionKind = "idle";
      lastUserChoice = null;
      externalSyncMode = "none";
      externalSessionKind = "cc-translate";
      pendingResumeChoice = null;
      awaitingSourceTrackReady = false;
      resumingInFlight = false;
      trackController?.dispose();
      trackController = null;
    }
  };
}
