import { DEFAULT_SETTINGS, type KnownSettings, type Settings } from "@biliscript/core/settings/defaults";
import {
  clipState,
  registerSubtitleSessionBoundaryHooks,
  state,
  triggerSubtitleSessionBoundary,
  type SecondarySubtitleState
} from "@biliscript/reader/core/state";
import { isReaderTranscribing } from "../core/reader-transcribing.js";
import {
  normalizeBilingualDisplayOrder,
  normalizeReaderBilingualTargetLang
} from "@biliscript/core/settings/validators";
import type { SubtitleTrack } from "../bilibili/gateway.js";
import type { LiveInterpretTargetLang } from "@biliscript/core/settings/interpret-subtitle-preferences";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { extractYoutubeVideoId } from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { shortsSwipeCoordinator } from "../youtube/shorts-swipe-coordinator.js";
import {
  buildBilingualVideoKey,
  formatYoutubeOfficialFallbackNotice,
  resolveBilingualPlan,
  resolveMainTrackSourceLan,
  resolveNativeSecondaryPartner,
  type BilingualAiRefineAction,
  type BilingualPlan,
  type BilingualTranslationOption,
  type NativeSecondaryPartnerMissReason,
  type NativeSecondaryPartnerResolution
} from "@biliscript/core/subtitle/bilingual-policy";
import { resolveSubtitleLangLabel } from "@biliscript/core/subtitle/labels";
import { ensureSummarizeChain } from "../subtitle/lazy.js";
import {
  findManualForeignTrackForAiRefine,
  findTrackByRef,
  isMainSubtitleTrack,
  isSameLangFamily,
  parseInterpretTargetLang,
  resolveTargetLang,
  resolveTrackTarget,
  resolveYoutubeTlangSourceTrack,
  type SubtitleTrackRef,
  type SubtitleTrackTarget,
  type YoutubeOfficialSecondaryResolution
} from "@biliscript/core/subtitle/selection";
import { clearSecondary } from "../subtitle/slot.js";
import {
  extractYoutubeTlangFromUrl,
  getYoutubeTranslationLanguages,
  isYoutubeAutoTranslateTrackId
} from "@biliscript/core/subtitle/youtube-tlang";
import { notifyReaderPresenter, persistReaderSettingsThroughSeam } from "./reader-bus.js";

export type { BilingualAiRefineAction, BilingualTranslationOption };

export type BilingualSecondaryMode = "native" | "translation";

export interface BilingualSecondaryAction {
  kind: "retry" | "start" | "fill";
  label: string;
  disabled: boolean;
}

export interface BilingualPickerView {
  mode: BilingualSecondaryMode;
  bilingual: boolean;
  switchDisabled: boolean;
  heading: string;
  note: string;
  footerNote: string;
  selectedValue: string;
  selectDisabled: boolean;
  busy: boolean;
  canRegenerate?: boolean;
  action: BilingualSecondaryAction | null;
  aiRefineAction: BilingualAiRefineAction | null;
  translationOptions: ReadonlyArray<BilingualTranslationOption>;
}

export type SecondaryTarget = SubtitleTrackTarget;

export type SecondaryTargetMissReason = NativeSecondaryPartnerMissReason;

export type SecondaryEnsureSkipReason = SecondaryTargetMissReason | "bilingual-off" | "slot-busy";

export interface SecondaryLoadSettlement {
  error: unknown | null;
  fallbackStarted?: boolean;
}

export interface TranslationEnsureResult {
  kind: "done" | "pending" | "skipped";
}

export type SecondaryEnsureOutcome =
  | { kind: "started"; target: SecondaryTarget; settled: Promise<SecondaryLoadSettlement> }
  | { kind: "translation"; settled: Promise<TranslationEnsureResult> }
  | { kind: "skipped"; reason: SecondaryEnsureSkipReason };

export interface SecondaryOptionSelection extends SubtitleTrackRef {
  value?: string;
}

export type SecondarySelectionOutcome =
  | { kind: "started"; target: SecondaryTarget; settled: Promise<SecondaryLoadSettlement> }
  | { kind: "translation"; settled: Promise<TranslationEnsureResult> }
  | { kind: "main-track" }
  | { kind: "skipped"; reason: "in-flight" | "no-track" };

export interface BilingualStorageSyncResult {
  changed: boolean;
  loadOutcome: SecondaryEnsureOutcome;
}

const SUB_HEAD_TEXT_TRACK = "副字幕";
const SUB_HEAD_TEXT_TRANSLATION = "译文";
const SECONDARY_EMPTY_PICK_TEXT = "选择副字幕语言";
const SECONDARY_COLLISION_TEXT = "主副字幕相同";
const SECONDARY_MISSING_PREFIX = "本视频没有";
const SECONDARY_MISSING_SUFFIX = "轨";
const SECONDARY_RETRY_TEXT = "加载失败 · 重试";

type TranslationEnsureMode = "cache-only" | "translate";

function currentTracks(): SubtitleTrack[] {
  return state.clip.subtitles || [];
}

function isCurrentMainTrackYoutubeTlang(): boolean {
  return (
    state.clip.site === "youtube" &&
    (isYoutubeAutoTranslateTrackId(state.clip.selectedSubtitleId) ||
      Boolean(extractYoutubeTlangFromUrl(state.clip.selectedSubtitleUrl)))
  );
}

function resolveCurrentMainTrackLan(
  tracks: ReadonlyArray<SubtitleTrack> = currentTracks()
): string {
  return resolveMainTrackSourceLan({
    tracks,
    selectedSubtitleId: state.clip.selectedSubtitleId,
    selectedSubtitleUrl: state.clip.selectedSubtitleUrl,
    asrLanguage: state.settings?.asrLanguage
  });
}

let loadToken = 0;
const inFlightLoads = new Set<number>();

function isSecondarySubtitleLoadInFlight(): boolean {
  return inFlightLoads.size > 0;
}

function resolveCurrentBilingualPlan(options?: {
  tracks?: SubtitleTrack[];
  targetLangOverride?: LiveInterpretTargetLang;
}): BilingualPlan {
  const tracks = options?.tracks ?? currentTracks();
  const sourceLan = resolveCurrentMainTrackLan(tracks);
  const targetLang =
    options?.targetLangOverride ?? resolveTargetLang(sourceLan, state.settings.readerBilingualTargetLang);
  const translationLanguages =
    state.clip.site === "youtube" ? getYoutubeTranslationLanguages(state.clip.bvid) : undefined;
  return resolveBilingualPlan({
    site: state.clip.site,
    bvid: state.clip.bvid,
    cid: state.clip.cid,
    tracks,
    selectedSubtitleId: state.clip.selectedSubtitleId,
    selectedSubtitleUrl: state.clip.selectedSubtitleUrl,
    asrLanguage: state.settings?.asrLanguage,
    configuredTargetLang: state.settings.readerBilingualTargetLang,
    ...(options?.targetLangOverride !== undefined
      ? { targetLangOverride: options.targetLangOverride }
      : {}),
    secondarySubtitleLang: state.settings.secondarySubtitleLang,
    defaultSecondarySubtitleLang: DEFAULT_SETTINGS.secondarySubtitleLang,
    fallbackToDifferentFamily: false,
    aiRefineActive: isAiRefineOverrideActive(),
    youtubeFallbackDisabled: youtubeOfficialFallbackKeys.has(buildYoutubeFallbackKey(targetLang)),
    ...(translationLanguages !== undefined ? { translationLanguages } : {})
  });
}

function resolveSecondaryTarget(ref?: SubtitleTrackRef): NativeSecondaryPartnerResolution {
  const tracks = currentTracks();
  if (ref) {
    return resolveNativeSecondaryPartner({
      tracks,
      mainTrackId: state.clip.selectedSubtitleId,
      explicitRef: ref
    });
  }
  const plan = resolveCurrentBilingualPlan({ tracks });
  return plan.kind === "native-pair" ? plan.partner : { kind: "none", reason: "no-track" };
}

function startNativeSecondaryLoad(target: SecondaryTarget, forceRefresh: boolean): SecondaryEnsureOutcome {
  const token = ++loadToken;
  const expectedRunId = state.clip.fetchRunId;
  inFlightLoads.add(token);
  const settled = (async (): Promise<SecondaryLoadSettlement> => {
    let error: unknown = null;
    try {
      const chain = await ensureSummarizeChain();
      await chain.loadSecondarySubtitle({
        url: target.url,
        lang: target.lang,
        runId: expectedRunId,
        subtitleId: target.id,
        forceRefresh
      });
    } catch (failure) {
      error = failure;
      logWarn("[BILISCRIPT] failed to load secondary subtitle", failure);
    } finally {
      inFlightLoads.delete(token);
    }
    return { error };
  })();
  return { kind: "started", target, settled };
}

function ensureNativeSecondaryLoaded(options?: {
  target?: SecondaryTarget;
  forceRefresh?: boolean;
}): SecondaryEnsureOutcome {
  const target = options?.target;
  const forceRefresh = options?.forceRefresh === true;
  if (target) {
    return startNativeSecondaryLoad(target, forceRefresh);
  }
  if (state.settings.bilingualSubtitles !== true) {
    return { kind: "skipped", reason: "bilingual-off" };
  }
  if (isTranslationSecondaryScenario(currentTracks())) {
    return { kind: "skipped", reason: "no-track" };
  }
  const slot = state.clip.secondarySubtitle;
  if (!slot || slot.state !== "idle") {
    return { kind: "skipped", reason: "slot-busy" };
  }
  const resolution = resolveSecondaryTarget();
  if (resolution.kind === "none") {
    return { kind: "skipped", reason: resolution.reason };
  }
  return startNativeSecondaryLoad(resolution.target, forceRefresh);
}

function activatePreferredNativeSecondary(): SecondaryEnsureOutcome {
  if (isSecondarySubtitleLoadInFlight()) {
    return { kind: "skipped", reason: "slot-busy" };
  }
  return ensureNativeSecondaryLoaded();
}

function clearSecondarySubtitleIfShadowedByMain(): boolean {
  const slot = state.clip.secondarySubtitle;
  const tracks = currentTracks();
  const isStaleTranslatedSlot =
    !isTranslationSecondaryScenario(tracks) &&
    !slot.url &&
    (Boolean(slot.id) || slot.state !== "idle");
  const mainTrack = findTrackByRef(tracks, { id: state.clip.selectedSubtitleId, url: state.clip.selectedSubtitleUrl });
  const subTrack = slot.url ? findTrackByRef(tracks, { id: slot.id, url: slot.url }) : null;
  if (
    !isStaleTranslatedSlot &&
    !isMainSubtitleTrack(slot, state.clip.selectedSubtitleId) &&
    !(mainTrack && subTrack && isSameLangFamily(mainTrack.lan, subTrack.lan))
  ) {
    return false;
  }
  clearSecondary();
  return true;
}

let activeAbort: AbortController | null = null;
let progress: { total: number; done: number; failed: number } = { total: 0, done: 0, failed: 0 };
let startRequested = false;
let contextKey = "";
let aiRefineVideoKey = "";
const youtubeOfficialFallbackKeys = new Set<string>();

function currentVideoKey(): string {
  return buildBilingualVideoKey(state.clip.site, state.clip.bvid, state.clip.cid);
}

function currentContextKey(): string {
  return `${currentVideoKey()}|${clipState.fetchRunId}|${state.clip.selectedSubtitleId}`;
}

function buildYoutubeFallbackKey(targetLang: string): string {
  return `${currentContextKey()}|${targetLang}`;
}

function syncTranslationContext(): void {
  const videoKey = currentVideoKey();
  if (aiRefineVideoKey && aiRefineVideoKey !== videoKey) {
    aiRefineVideoKey = "";
  }
  const next = currentContextKey();
  if (next === contextKey) {
    return;
  }
  contextKey = next;
  youtubeOfficialFallbackKeys.clear();
  activeAbort?.abort();
  activeAbort = null;
  progress = { total: 0, done: 0, failed: 0 };
  startRequested = false;
}

function isAiRefineOverrideActive(): boolean {
  const key = currentVideoKey();
  return Boolean(aiRefineVideoKey && aiRefineVideoKey === key);
}

function setAiRefineOverride(enabled: boolean): void {
  aiRefineVideoKey = enabled ? currentVideoKey() : "";
}

function resolveActiveYoutubeOfficial(
  tracks: SubtitleTrack[] = currentTracks(),
  targetLangOverride?: LiveInterpretTargetLang
): YoutubeOfficialSecondaryResolution | null {
  const plan = resolveCurrentBilingualPlan({
    tracks,
    ...(targetLangOverride !== undefined ? { targetLangOverride } : {})
  });
  return plan.kind === "youtube-official" ? plan.official : null;
}

function startYoutubeOfficialSecondaryLoad(
  official: YoutubeOfficialSecondaryResolution,
  forceRefresh: boolean
): SecondaryEnsureOutcome {
  const token = ++loadToken;
  const expectedRunId = state.clip.fetchRunId;
  const needsRestoreMain =
    isCurrentMainTrackYoutubeTlang() &&
    Boolean(official.sourceTrack.subtitleUrl) &&
    String(state.clip.selectedSubtitleId || "") !== String(official.sourceTrack.id || "");
  let activeContext = currentContextKey();
  let fallbackKey = buildYoutubeFallbackKey(official.targetLang);
  inFlightLoads.add(token);
  const settled = (async (): Promise<SecondaryLoadSettlement> => {
    let error: unknown = null;
    let fallbackStarted = false;
    let mainRestored = !needsRestoreMain;
    try {
      const chain = await ensureSummarizeChain();
      if (needsRestoreMain) {
        const sourceTarget = resolveTrackTarget(official.sourceTrack, currentTracks());
        await chain.loadSubtitle({
          url: sourceTarget.url,
          lang: sourceTarget.lang,
          runId: expectedRunId,
          subtitleId: sourceTarget.id,
          forceRefresh: false,
          preferTimedtextPot: true
        });
        mainRestored = true;
        contextKey = currentContextKey();
        activeContext = contextKey;
        fallbackKey = buildYoutubeFallbackKey(official.targetLang);
      }
      await chain.loadSecondarySubtitle({
        url: official.target.url,
        lang: official.target.lang,
        runId: expectedRunId,
        subtitleId: official.target.id,
        forceRefresh
      });
    } catch (failure) {
      error = failure;
      if (!mainRestored) {
        logWarn("[BILISCRIPT] failed to restore native YouTube main subtitle for bilingual mode", failure);
        if (state.clip.fetchRunId === expectedRunId && state.settings.bilingualSubtitles === true) {
          const patch: Partial<KnownSettings> = { bilingualSubtitles: false };
          state.patchSettings(patch);
          persistReaderSettingsThroughSeam(patch);
        }
      } else {
        logWarn("[BILISCRIPT] YouTube official secondary subtitle failed, falling back to AI translation", failure);
        const stillActive =
          currentContextKey() === activeContext &&
          state.clip.fetchRunId === expectedRunId &&
          state.settings.bilingualSubtitles === true &&
          !isAiRefineOverrideActive();
        if (stillActive) {
          youtubeOfficialFallbackKeys.add(fallbackKey);
          clipState.clearSecondarySubtitle();
          notifyReaderPresenter({
            kind: "notice",
            text: formatYoutubeOfficialFallbackNotice(official.kind)
          });
          fallbackStarted = true;
          void ensureTranslation("translate", { manual: false });
        }
      }
    } finally {
      inFlightLoads.delete(token);
      notifyReaderPresenter({ kind: "rerender" });
    }
    return { error, fallbackStarted };
  })();
  return { kind: "started", target: official.target, settled };
}

function ensureYoutubeOfficialSecondary(options?: {
  targetLang?: LiveInterpretTargetLang;
  forceRefresh?: boolean;
}): SecondaryEnsureOutcome | null {
  syncTranslationContext();
  const forceRefresh = options?.forceRefresh === true;
  if (forceRefresh && options?.targetLang) {
    youtubeOfficialFallbackKeys.delete(buildYoutubeFallbackKey(options.targetLang));
  } else if (forceRefresh) {
    youtubeOfficialFallbackKeys.clear();
  }
  const official = resolveActiveYoutubeOfficial(currentTracks(), options?.targetLang);
  if (!official) {
    return null;
  }
  if (isSecondarySubtitleLoadInFlight()) {
    return { kind: "skipped", reason: "slot-busy" };
  }
  const slot = state.clip.secondarySubtitle;
  if (
    !forceRefresh &&
    !isCurrentMainTrackYoutubeTlang() &&
    slot &&
    slot.state === "ready" &&
    String(slot.id || "") === official.target.id &&
    slot.body.length > 0
  ) {
    return { kind: "skipped", reason: "slot-busy" };
  }
  return startYoutubeOfficialSecondaryLoad(official, forceRefresh);
}

function isTranslationSecondaryScenario(
  tracks: SubtitleTrack[] = currentTracks()
): boolean {
  return resolveCurrentBilingualPlan({ tracks }).isTranslationScenario;
}

function resolveTranslationLang(
  sourceLan: unknown = resolveCurrentMainTrackLan()
): LiveInterpretTargetLang {
  return resolveTargetLang(sourceLan, state.settings.readerBilingualTargetLang);
}

let cancelPendingShortsTranslationDwell: (() => void) | null = null;

function cancelTranslationInternal(options: { notify?: boolean } = {}): void {
  startRequested = false;
  cancelPendingShortsTranslationDwell?.();
  cancelPendingShortsTranslationDwell = null;
  activeAbort?.abort();
  activeAbort = null;
  progress = { total: 0, done: 0, failed: 0 };
  if (options.notify !== false) {
    notifyReaderPresenter({ kind: "rerender" });
  }
}

async function runTranslationWithAbort(
  effectiveMode: TranslationEnsureMode,
  lang: LiveInterpretTargetLang,
  externalSignal?: AbortSignal,
  forceRefresh = false
): Promise<TranslationEnsureResult> {
  if (externalSignal?.aborted || activeAbort) {
    return { kind: "skipped" };
  }
  if ((state.clip.subtitleBody || []).length === 0) {
    return { kind: "skipped" };
  }
  const abort = new AbortController();
  const onExternalAbort = () => abort.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  activeAbort = abort;
  const unregisterBoundary = registerSubtitleSessionBoundaryHooks({
    onAbortAndClear: () => cancelTranslationInternal()
  });
  progress = { total: 0, done: 0, failed: 0 };
  notifyReaderPresenter({ kind: "rerender" });
  try {
    const chain = await ensureSummarizeChain();
    if (abort.signal.aborted) {
      return { kind: "skipped" };
    }
    const result = await chain.ensureAsrTranslation({
      mode: effectiveMode,
      targetLang: lang,
      ...(forceRefresh ? { forceRefresh: true } : {}),
      runId: clipState.fetchRunId,
      signal: abort.signal,
      isStale: () => resolveTranslationLang() !== lang,
      onProgress: (next) => {
        if (activeAbort !== abort) {
          return;
        }
        progress = { total: next.total, done: next.done, failed: next.failed };
        notifyReaderPresenter({ kind: "rerender" });
      },
      onNotice: (text) => {
        if (activeAbort !== abort) {
          return;
        }
        notifyReaderPresenter({ kind: "notice", text });
      }
    });
    return { kind: result.kind === "pending" ? "pending" : "done" };
  } catch (error) {
    if (abort.signal.aborted) {
      return { kind: "skipped" };
    }
    logWarn("[BILISCRIPT] subtitle translation failed", error);
    notifyReaderPresenter({ kind: "notice", text: `译文生成失败：${getErrorMessage(error)}` });
    return { kind: "skipped" };
  } finally {
    externalSignal?.removeEventListener("abort", onExternalAbort);
    unregisterBoundary();
    if (activeAbort === abort) {
      activeAbort = null;
    }
    notifyReaderPresenter({ kind: "rerender" });
  }
}

async function ensureTranslation(
  mode: TranslationEnsureMode = "cache-only",
  options: { manual?: boolean; forceRefresh?: boolean } = {}
): Promise<TranslationEnsureResult> {
  syncTranslationContext();
  if (!isTranslationSecondaryScenario(state.clip.subtitles)) {
    return { kind: "skipped" };
  }
  if (mode === "translate") {
    startRequested = true;
  }
  if (activeAbort) {
    return { kind: "skipped" };
  }
  if ((state.clip.subtitleBody || []).length === 0) {
    return { kind: "skipped" };
  }
  const effectiveMode: TranslationEnsureMode = startRequested ? "translate" : mode;
  startRequested = false;
  const lang = resolveTranslationLang();
  const currentUrl = String(state.clip.currentUrl || (typeof location !== "undefined" ? location.href : ""));
  const isManual = options.manual !== false;
  const forceRefresh = options.forceRefresh === true;

  if (effectiveMode === "translate" && !isManual && isYoutubeShortsPage(currentUrl)) {
    const cachedResult = await runTranslationWithAbort("cache-only", lang);
    if (cachedResult.kind === "done" || cachedResult.kind === "skipped") {
      return cachedResult;
    }
    const expectedRunId = clipState.fetchRunId;
    const expectedContext = currentContextKey();
    const { resolveSubtitleTranslateProvider, isFreeSubtitleTranslateProvider } = await import(
      "../ai/subtitle-translate-config.js"
    );
    const resolvedProvider = await resolveSubtitleTranslateProvider().catch(() => null);
    if (clipState.fetchRunId !== expectedRunId || currentContextKey() !== expectedContext) {
      return { kind: "skipped" };
    }
    if (isFreeSubtitleTranslateProvider(resolvedProvider)) {
      return runTranslationWithAbort("translate", lang);
    }
    cancelPendingShortsTranslationDwell?.();
    const shortsVideoId = extractYoutubeVideoId(currentUrl);
    return new Promise<TranslationEnsureResult>((resolve) => {
      const scheduled = shortsSwipeCoordinator.schedulePaidWork({
        videoId: shortsVideoId,
        manual: false,
        onStart: (shortsSignal) => {
          cancelPendingShortsTranslationDwell = null;
          if (
            shortsSignal.aborted ||
            clipState.fetchRunId !== expectedRunId ||
            currentContextKey() !== expectedContext
          ) {
            resolve({ kind: "skipped" });
            return;
          }
          void runTranslationWithAbort("translate", lang, shortsSignal).then(resolve);
        }
      });
      cancelPendingShortsTranslationDwell = () => {
        scheduled.cancel();
        resolve({ kind: "skipped" });
      };
    });
  }

  cancelPendingShortsTranslationDwell?.();
  cancelPendingShortsTranslationDwell = null;
  return runTranslationWithAbort(effectiveMode, lang, undefined, forceRefresh);
}

async function activateAiTranslationRefineInternal(options?: {
  preferManualForeignSource?: boolean;
}): Promise<TranslationEnsureResult> {
  const tracks = currentTracks();
  const foreignTrack = options?.preferManualForeignSource
    ? findManualForeignTrackForAiRefine(tracks)
    : null;

  cancelTranslationInternal({ notify: false });
  setAiRefineOverride(true);
  clipState.clearSecondarySubtitle();

  const sourceLan = foreignTrack ? foreignTrack.lan : resolveCurrentMainTrackLan(tracks);
  const nextTargetLang: LiveInterpretTargetLang = foreignTrack
    ? "zh"
    : resolveTargetLang(sourceLan, state.settings.readerBilingualTargetLang);

  const patch: Partial<KnownSettings> = {
    bilingualSubtitles: true,
    readerBilingualTargetLang: nextTargetLang
  };
  state.patchSettings(patch);
  persistReaderSettingsThroughSeam(patch);

  if (
    foreignTrack &&
    foreignTrack.subtitleUrl &&
    String(state.clip.selectedSubtitleId || "") !== String(foreignTrack.id || "")
  ) {
    const target = resolveTrackTarget(foreignTrack, tracks);
    const chain = await ensureSummarizeChain();
    await chain.loadSubtitle({
      url: target.url,
      lang: target.lang,
      runId: clipState.fetchRunId,
      subtitleId: target.id
    });
    contextKey = currentContextKey();
  } else {
    await triggerSubtitleSessionBoundary("processing-switch");
  }

  notifyReaderPresenter({ kind: "rerender" });
  return ensureTranslation("translate");
}

export function resolveBilingualPickerView(): BilingualPickerView {
  syncTranslationContext();
  const plan = resolveCurrentBilingualPlan();
  const bilingual = state.settings.bilingualSubtitles === true;
  const switchDisabled = !plan.hasLoadableTracks || isReaderTranscribing();
  const aiRefineAction = plan.aiRefineAction;
  const slotState: SecondarySubtitleState = state.clip.secondarySubtitle.state;

  if (plan.kind === "youtube-official") {
    const busy = isSecondarySubtitleLoadInFlight() || slotState === "loading";
    const action: BilingualSecondaryAction | null =
      !busy && slotState === "error"
        ? { kind: "retry", label: SECONDARY_RETRY_TEXT, disabled: false }
        : null;
    return {
      mode: "translation",
      bilingual,
      switchDisabled,
      heading: plan.official.kind === "native" ? SUB_HEAD_TEXT_TRACK : SUB_HEAD_TEXT_TRANSLATION,
      note: "",
      footerNote: "",
      selectedValue: plan.targetLang,
      selectDisabled: busy,
      busy,
      canRegenerate: false,
      action,
      aiRefineAction,
      translationOptions: plan.availableTargetLangOptions
    };
  }

  if (plan.kind === "ai-translation") {
    const inFlight = activeAbort !== null;
    const hasBody = (state.clip.subtitleBody || []).length > 0;
    let note = "";
    let action: BilingualSecondaryAction | null = null;

    if (inFlight) {
      note = progress.total > 0 ? `正在生成译文 ${progress.done}/${progress.total} 片` : "";
    } else if (slotState === "error") {
      action = { kind: "retry", label: "重试", disabled: false };
    } else if (slotState === "ready") {
      if (progress.failed > 0) {
        note = "译文已生成，部分分片失败";
        action = { kind: "fill", label: `补齐失败的 ${progress.failed} 片`, disabled: false };
      }
    } else if (hasBody) {
      action = { kind: "start", label: "开始生成译文", disabled: false };
    }

    return {
      mode: "translation",
      bilingual,
      switchDisabled,
      heading: SUB_HEAD_TEXT_TRANSLATION,
      note,
      footerNote: "",
      selectedValue: plan.targetLang,
      selectDisabled: false,
      busy: inFlight,
      canRegenerate: bilingual && !switchDisabled && (hasBody || inFlight),
      action,
      aiRefineAction,
      translationOptions: plan.availableTargetLangOptions
    };
  }

  const resolution = plan.partner;
  const busy = isSecondarySubtitleLoadInFlight() || slotState === "loading";
  let note = "";
  let footerNote = "";
  let selectedValue = "";
  let action: BilingualSecondaryAction | null = null;

  if (resolution.kind === "none") {
    if (resolution.reason === "no-preference") {
      note = SECONDARY_EMPTY_PICK_TEXT;
    } else if (resolution.reason === "no-track") {
      const pick = String(state.settings.secondarySubtitleLang || "").trim();
      const label = resolveSubtitleLangLabel(pick);
      const name = label === pick ? ` ${label} ` : label;
      note = `${SECONDARY_MISSING_PREFIX}${name}${SECONDARY_MISSING_SUFFIX}`;
    } else {
      footerNote = SECONDARY_COLLISION_TEXT;
    }
  } else {
    selectedValue = resolution.target.url;
    if (slotState === "error") {
      action = { kind: "retry", label: SECONDARY_RETRY_TEXT, disabled: false };
    }
  }

  return {
    mode: "native",
    bilingual,
    switchDisabled,
    heading: SUB_HEAD_TEXT_TRACK,
    note,
    footerNote,
    selectedValue,
    selectDisabled: busy,
    busy,
    canRegenerate: false,
    action,
    aiRefineAction,
    translationOptions: []
  };
}

export function ensureSecondarySubtitleForCurrentClip(): SecondaryEnsureOutcome {
  if (state.settings.bilingualSubtitles !== true) {
    return { kind: "skipped", reason: "bilingual-off" };
  }
  const ytOfficial = ensureYoutubeOfficialSecondary();
  if (ytOfficial) {
    return ytOfficial;
  }
  if (isTranslationSecondaryScenario(currentTracks())) {
    return { kind: "translation", settled: ensureTranslation("cache-only") };
  }
  return ensureNativeSecondaryLoaded();
}

export function refreshSecondaryForSegmentationChange(): SecondaryEnsureOutcome {
  const plan = resolveCurrentBilingualPlan();
  if (state.settings.bilingualSubtitles !== true) {
    if (plan.kind === "ai-translation") {
      cancelTranslationInternal({ notify: false });
      clipState.clearSecondarySubtitle();
    }
    return { kind: "skipped", reason: "bilingual-off" };
  }
  if (plan.kind === "ai-translation") {
    const slotState = clipState.secondarySubtitle.state;
    const wasActive =
      activeAbort !== null ||
      slotState === "ready" ||
      slotState === "loading" ||
      slotState === "error";
    cancelTranslationInternal({ notify: false });
    clipState.clearSecondarySubtitle();
    return {
      kind: "translation",
      settled: ensureTranslation(wasActive ? "translate" : "cache-only")
    };
  }
  const ytOfficial = ensureYoutubeOfficialSecondary();
  if (ytOfficial) {
    return ytOfficial;
  }
  return ensureNativeSecondaryLoaded();
}

export function handleMainSubtitleSwitched(switched: boolean): SecondaryEnsureOutcome {
  if (!switched) {
    clearSecondarySubtitleIfShadowedByMain();
    return { kind: "skipped", reason: "bilingual-off" };
  }
  const nextTranslationScenario = isTranslationSecondaryScenario(currentTracks());
  if (nextTranslationScenario) {
    cancelTranslationInternal({ notify: false });
    clipState.clearSecondarySubtitle();
    if (state.settings.bilingualSubtitles === true) {
      const ytOfficial = ensureYoutubeOfficialSecondary();
      if (ytOfficial) {
        return ytOfficial;
      }
      return { kind: "translation", settled: ensureTranslation("cache-only") };
    }
    return { kind: "skipped", reason: "bilingual-off" };
  }
  cancelTranslationInternal({ notify: false });
  clearSecondarySubtitleIfShadowedByMain();
  if (state.settings.bilingualSubtitles === true) {
    return activatePreferredNativeSecondary();
  }
  return { kind: "skipped", reason: "bilingual-off" };
}

export function toggleBilingualSubtitles(
  enabled: boolean = state.settings.bilingualSubtitles !== true
): SecondaryEnsureOutcome {
  const tracks = currentTracks();
  const patch: Partial<KnownSettings> = { bilingualSubtitles: enabled };
  if (enabled && isCurrentMainTrackYoutubeTlang()) {
    setAiRefineOverride(false);
    youtubeOfficialFallbackKeys.clear();
    const activeTlang = extractYoutubeTlangFromUrl(state.clip.selectedSubtitleUrl);
    const parsedLang = parseInterpretTargetLang(activeTlang);
    const sourceTrack = resolveYoutubeTlangSourceTrack(
      tracks,
      state.clip.selectedSubtitleId,
      state.clip.selectedSubtitleUrl
    );
    if (sourceTrack && parsedLang && !isSameLangFamily(parsedLang, sourceTrack.lan)) {
      patch.readerBilingualTargetLang = parsedLang;
    }
  }
  state.patchSettings(patch);
  persistReaderSettingsThroughSeam(patch);
  if (isTranslationSecondaryScenario(tracks)) {
    if (enabled) {
      const ytOfficial = ensureYoutubeOfficialSecondary();
      if (ytOfficial) {
        notifyReaderPresenter({ kind: "rerender" });
        return ytOfficial;
      }
      const settled = ensureTranslation("translate");
      notifyReaderPresenter({ kind: "rerender" });
      return { kind: "translation", settled };
    }
    cancelTranslationInternal({ notify: false });
    notifyReaderPresenter({ kind: "rerender" });
    return { kind: "skipped", reason: "bilingual-off" };
  }
  const outcome: SecondaryEnsureOutcome = enabled
    ? activatePreferredNativeSecondary()
    : { kind: "skipped", reason: "bilingual-off" };
  notifyReaderPresenter({ kind: "rerender" });
  return outcome;
}

export function selectSecondaryOption(selection: SecondaryOptionSelection): SecondarySelectionOutcome {
  if (isTranslationSecondaryScenario(currentTracks())) {
    const rawValue = selection.value ?? selection.lang;
    const lang = resolveTargetLang(resolveCurrentMainTrackLan(), rawValue);
    const patch: Partial<KnownSettings> = { readerBilingualTargetLang: lang };
    state.patchSettings(patch);
    persistReaderSettingsThroughSeam(patch);
    youtubeOfficialFallbackKeys.delete(buildYoutubeFallbackKey(lang));
    cancelTranslationInternal({ notify: false });
    void triggerSubtitleSessionBoundary("processing-switch");
    clipState.clearSecondarySubtitle();
    const ytOfficial = ensureYoutubeOfficialSecondary({ targetLang: lang });
    notifyReaderPresenter({ kind: "rerender" });
    if (ytOfficial) {
      return ytOfficial.kind === "started"
        ? ytOfficial
        : { kind: "skipped", reason: "in-flight" };
    }
    return { kind: "translation", settled: ensureTranslation("translate") };
  }

  if (isSecondarySubtitleLoadInFlight()) {
    return { kind: "skipped", reason: "in-flight" };
  }
  const url = String(selection.url || selection.value || "");
  if (!url) {
    return { kind: "skipped", reason: "no-track" };
  }
  setAiRefineOverride(false);
  cancelTranslationInternal({ notify: false });
  const lang = String(selection.lang || "");
  const patch: Partial<KnownSettings> = { secondarySubtitleLang: lang };
  state.patchSettings(patch);
  persistReaderSettingsThroughSeam(patch);
  const resolution = resolveSecondaryTarget({
    ...(selection.id !== undefined ? { id: selection.id } : {}),
    url,
    lang
  });
  if (resolution.kind === "none") {
    if (resolution.reason === "main-track") {
      clearSecondary();
      notifyReaderPresenter({ kind: "rerender" });
      return { kind: "main-track" };
    }
    return { kind: "skipped", reason: "no-track" };
  }
  const outcome = ensureNativeSecondaryLoaded({ target: resolution.target });
  if (outcome.kind !== "started") {
    return { kind: "skipped", reason: "no-track" };
  }
  return outcome;
}

export function triggerSecondaryAction(): SecondaryEnsureOutcome {
  const ytOfficial = ensureYoutubeOfficialSecondary({ forceRefresh: true });
  if (ytOfficial) {
    return ytOfficial;
  }
  if (isTranslationSecondaryScenario(currentTracks())) {
    return { kind: "translation", settled: ensureTranslation("translate") };
  }
  if (isSecondarySubtitleLoadInFlight()) {
    return { kind: "skipped", reason: "slot-busy" };
  }
  const resolution = resolveSecondaryTarget();
  if (resolution.kind === "none") {
    return { kind: "skipped", reason: resolution.reason };
  }
  return ensureNativeSecondaryLoaded({ target: resolution.target, forceRefresh: true });
}

export function regenerateSecondaryTranslation(): SecondaryEnsureOutcome {
  syncTranslationContext();
  if (state.settings.bilingualSubtitles !== true) {
    return { kind: "skipped", reason: "bilingual-off" };
  }
  const plan = resolveCurrentBilingualPlan();
  if (plan.kind !== "ai-translation") {
    return { kind: "skipped", reason: "no-track" };
  }
  if ((state.clip.subtitleBody || []).length === 0) {
    return { kind: "skipped", reason: "no-track" };
  }
  cancelTranslationInternal({ notify: false });
  clipState.clearSecondarySubtitle();
  notifyReaderPresenter({ kind: "rerender" });
  return {
    kind: "translation",
    settled: ensureTranslation("translate", { manual: true, forceRefresh: true })
  };
}

export function triggerAiRefineAction(kind: BilingualAiRefineAction["kind"]): SecondaryEnsureOutcome {
  if (kind === "exit-refine") {
    setAiRefineOverride(false);
    youtubeOfficialFallbackKeys.clear();
    cancelTranslationInternal({ notify: false });
    clearSecondary();
    const ytOfficial = ensureYoutubeOfficialSecondary();
    const outcome = ytOfficial ?? activatePreferredNativeSecondary();
    notifyReaderPresenter({ kind: "rerender" });
    return outcome;
  }
  return {
    kind: "translation",
    settled: activateAiTranslationRefineInternal({
      preferManualForeignSource: kind === "foreign-refine"
    })
  };
}

export function syncBilingualSettingsFromStorage(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>
): BilingualStorageSyncResult {
  const bilingual = changes["bilingualSubtitles"];
  const lang = changes["secondarySubtitleLang"];
  const translateLang = changes["readerBilingualTargetLang"];
  const displayOrder = changes["bilingualDisplayOrder"];
  if (!bilingual && !lang && !translateLang && !displayOrder) {
    return {
      changed: false,
      loadOutcome: { kind: "skipped", reason: "bilingual-off" }
    };
  }
  const updates: Partial<Settings> = {};
  if (bilingual) {
    updates.bilingualSubtitles = bilingual.newValue === true;
  }
  if (lang && typeof lang.newValue === "string") {
    updates.secondarySubtitleLang = lang.newValue;
  }
  if (translateLang && typeof translateLang.newValue === "string") {
    updates.readerBilingualTargetLang = normalizeReaderBilingualTargetLang(translateLang.newValue);
  }
  if (displayOrder && typeof displayOrder.newValue === "string") {
    updates.bilingualDisplayOrder = normalizeBilingualDisplayOrder(displayOrder.newValue);
  }
  if (updates.bilingualSubtitles === true && isCurrentMainTrackYoutubeTlang()) {
    setAiRefineOverride(false);
    youtubeOfficialFallbackKeys.clear();
  }
  state.setSettings({ ...state.settings, ...updates });
  const loadOutcome: SecondaryEnsureOutcome =
    state.settings.bilingualSubtitles === true
      ? (ensureYoutubeOfficialSecondary() ?? activatePreferredNativeSecondary())
      : { kind: "skipped", reason: "bilingual-off" };
  if (displayOrder) {
    notifyReaderPresenter({ kind: "rerender" });
  }
  return { changed: true, loadOutcome };
}
