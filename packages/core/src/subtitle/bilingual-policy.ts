import { isLocalSubtitleOrigin } from "./source-key.js";
import type { SubtitleTrack } from "../shared/video-dto.js";
import type {
  LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  LiveInterpretTargetLang
} from "../settings/interpret-subtitle-preferences.js";
import type { SiteId } from "../shared/site.js";
import {
  canUseNativeBilingualPair,
  classifySubtitleTrack,
  findManualForeignTrackForAiRefine,
  findSecondaryTrackByPreferredLang,
  findTrackByPreferredLang,
  findTrackByRef,
  translationLanguageView,
  getLangFamily,
  inferSubtitleLangFromItems,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  isMainSubtitleTrack,
  isSameLangFamily,
  resolveTargetLang,
  resolveTrackTarget,
  resolveYoutubeOfficialSecondaryTarget,
  resolveYoutubeTlangSourceTrack,
  type SubtitleTrackOriginLike,
  type SubtitleTrackRef,
  type SubtitleTrackTarget,
  type YoutubeOfficialSecondaryResolution
} from "./selection.js";

export type BilingualTranslationOption = (typeof LIVE_INTERPRET_TARGET_LANG_OPTIONS)[number];

export interface BilingualAiRefineAction {
  kind: "foreign-refine" | "manual-refine" | "exit-refine";
  label: string;
}

export type NativeSecondaryPartnerMissReason = "no-preference" | "no-track" | "main-track";

export type NativeSecondaryPartnerResolution =
  | { kind: "target"; target: SubtitleTrackTarget; track: SubtitleTrack | null }
  | { kind: "none"; reason: NativeSecondaryPartnerMissReason };

export interface MainTrackSourceLanInput {
  tracks: readonly SubtitleTrack[] | null | undefined;
  selectedSubtitleId?: string;
  selectedSubtitleUrl?: string;
  mainTrack?: SubtitleTrack | null;
  asrLanguage?: unknown;
  detectedAsrTrackLan?: unknown;
  subtitleBody?: readonly { content?: unknown }[] | null;
}

export interface NativeSecondaryPartnerInput {
  tracks: readonly SubtitleTrack[] | null | undefined;
  mainTrack?: SubtitleTrack | null;
  mainTrackId?: string;
  explicitRef?: SubtitleTrackRef;
  preferredTrackId?: string;
  preferredLang?: string;
  defaultPreferredLang?: string;
  fallbackToDifferentFamily?: boolean;
}

export interface BilingualPlanInput {
  site: SiteId;
  bvid: string;
  cid: string;
  tracks: readonly SubtitleTrack[] | null | undefined;
  selectedSubtitleId?: string;
  selectedSubtitleUrl?: string;
  mainTrack?: SubtitleTrack | null;
  asrLanguage?: unknown;
  detectedAsrTrackLan?: unknown;
  subtitleBody?: readonly { content?: unknown }[] | null;
  configuredTargetLang?: unknown;
  targetLangOverride?: LiveInterpretTargetLang;
  secondarySubtitleLang?: string;
  defaultSecondarySubtitleLang?: string;
  preferredNativeSecondaryId?: string;
  fallbackToDifferentFamily?: boolean;
  aiRefineActive?: boolean;
  youtubeFallbackDisabled?: boolean;
  translationLanguages?: readonly string[] | null;
}

interface BilingualPlanBase {
  videoKey: string;
  sourceLan: string;
  targetLang: LiveInterpretTargetLang;
  canNativePair: boolean;
  hasLoadableTracks: boolean;
  isTranslationScenario: boolean;
  mainTrack: SubtitleTrack | null;
  mainTrackIsAsr: boolean;
  foreignRefineTrack: SubtitleTrack | null;
  youtubeOfficialCandidate: YoutubeOfficialSecondaryResolution | null;
  aiRefineAction: BilingualAiRefineAction | null;
  availableTargetLangOptions: ReadonlyArray<BilingualTranslationOption>;
}

export type BilingualPlan =
  | (BilingualPlanBase & {
      kind: "native-pair";
      partner: NativeSecondaryPartnerResolution;
    })
  | (BilingualPlanBase & {
      kind: "youtube-official";
      official: YoutubeOfficialSecondaryResolution;
    })
  | (BilingualPlanBase & {
      kind: "ai-translation";
    });

export function buildBilingualVideoKey(site: SiteId, bvid: string, cid: string): string {
  return `${site}|${bvid}|${cid}`;
}

export function formatYoutubeOfficialFallbackNotice(kind: "native" | "tlang"): string {
  return kind === "tlang"
    ? "YouTube 自动翻译暂不可用，已切换扩展 AI 翻译"
    : "YouTube 官方副字幕加载失败，已切换扩展 AI 翻译";
}

function hasAsrPseudoTrack(
  tracks: ReadonlyArray<SubtitleTrackOriginLike | null | undefined> | null | undefined
): boolean {
  return (tracks || []).some((track) => isAsrSubtitleTrack(track));
}

function resolveMainTrack(
  tracks: readonly SubtitleTrack[],
  selectedSubtitleId?: string,
  selectedSubtitleUrl?: string,
  explicitMainTrack?: SubtitleTrack | null
): SubtitleTrack | null {
  if (explicitMainTrack) {
    return explicitMainTrack;
  }
  const selectedId = String(selectedSubtitleId || "").trim();
  const selectedUrl = String(selectedSubtitleUrl || "").trim();
  return (
    findTrackByRef(tracks, { id: selectedId, url: selectedUrl }) ??
    resolveYoutubeTlangSourceTrack(tracks, selectedId, selectedUrl) ??
    tracks[0] ??
    null
  );
}

function isSelectedMainTrackAsr(
  tracks: readonly SubtitleTrack[],
  selectedSubtitleId?: string,
  selectedSubtitleUrl?: string,
  explicitMainTrack?: SubtitleTrack | null
): boolean {
  if (explicitMainTrack) {
    return isAsrSubtitleTrack(explicitMainTrack);
  }
  const selectedId = String(selectedSubtitleId || "").trim();
  const selectedUrl = String(selectedSubtitleUrl || "").trim();
  if (!selectedId && !selectedUrl) {
    return false;
  }
  const current = findTrackByRef(tracks, { id: selectedId, url: selectedUrl });
  return current
    ? isAsrSubtitleTrack(current)
    : isAsrSubtitleTrack({ id: selectedId, subtitleUrl: selectedUrl });
}

export function resolveMainTrackSourceLan(input: MainTrackSourceLanInput): string {
  const tracks = input.tracks || [];
  const current = resolveMainTrack(
    tracks,
    input.selectedSubtitleId,
    input.selectedSubtitleUrl,
    input.mainTrack
  );
  if (!current) {
    return "";
  }
  if (classifySubtitleTrack(current) === "asr") {
    const trackFamily = getLangFamily(current.lan);
    if (trackFamily) {
      return `asr-${trackFamily}`;
    }
    const detectedFamily = getLangFamily(input.detectedAsrTrackLan);
    if (detectedFamily) {
      return `asr-${detectedFamily}`;
    }
    const inferred = inferSubtitleLangFromItems(input.subtitleBody);
    if (inferred) {
      return `asr-${inferred}`;
    }
    const asrFamily = getLangFamily(input.asrLanguage);
    return asrFamily ? `asr-${asrFamily}` : "auto";
  }
  return String(current.lan || "");
}

export function resolveNativeSecondaryPartner(
  input: NativeSecondaryPartnerInput
): NativeSecondaryPartnerResolution {
  const tracks = input.tracks || [];
  const mainId = String(input.mainTrackId || input.mainTrack?.id || "");
  const mainTrack =
    input.mainTrack ??
    (mainId ? tracks.find((item) => String(item?.id || "") === mainId) ?? null : null);

  if (input.explicitRef) {
    const ref = input.explicitRef;
    const track = findTrackByRef(tracks, ref);
    if (
      isMainSubtitleTrack(track ?? ref, mainId) ||
      (mainTrack && isSameLangFamily((track ?? ref)?.lan ?? ref.lang, mainTrack.lan))
    ) {
      return { kind: "none", reason: "main-track" };
    }
    if (!track && !String(ref.url || ref.subtitleUrl || "")) {
      return { kind: "none", reason: "no-track" };
    }
    return {
      kind: "target",
      target: resolveTrackTarget(track ?? ref, tracks),
      track: track ?? null
    };
  }

  const loadable = tracks.filter(isLoadableNativeTrack);
  const effectiveMainId = mainTrack ? resolveTrackTarget(mainTrack, loadable).id : mainId;

  const preferredTrackId = String(input.preferredTrackId || "").trim();
  if (preferredTrackId) {
    const byId =
      loadable.find((track) => resolveTrackTarget(track, loadable).id === preferredTrackId) ??
      loadable.find((track) => String(track.id || "") === preferredTrackId) ??
      null;
    if (byId && resolveTrackTarget(byId, loadable).id !== effectiveMainId) {
      return {
        kind: "target",
        target: resolveTrackTarget(byId, loadable),
        track: byId
      };
    }
  }

  const pick = String(input.preferredLang || "").trim();
  if (!pick && !input.fallbackToDifferentFamily) {
    return { kind: "none", reason: "no-preference" };
  }

  if (pick) {
    const byPref = findSecondaryTrackByPreferredLang(loadable, pick, effectiveMainId);
    if (byPref) {
      return {
        kind: "target",
        target: resolveTrackTarget(byPref, loadable),
        track: byPref
      };
    }
  }

  const allowZhFallback =
    Boolean(mainTrack) &&
    Boolean(pick) &&
    isSameLangFamily(pick, mainTrack?.lan) &&
    getLangFamily(mainTrack?.lan) !== "zh" &&
    (!input.defaultPreferredLang || pick === input.defaultPreferredLang);
  if (allowZhFallback) {
    const zhPartner = findSecondaryTrackByPreferredLang(loadable, "zh-CN", effectiveMainId);
    if (zhPartner) {
      return {
        kind: "target",
        target: resolveTrackTarget(zhPartner, loadable),
        track: zhPartner
      };
    }
  }

  if (input.fallbackToDifferentFamily) {
    const diffFamily =
      loadable.find(
        (item) =>
          String(item.id || "") !== effectiveMainId &&
          (!mainTrack || !isSameLangFamily(item.lan, mainTrack.lan))
      ) ??
      loadable.find((item) => resolveTrackTarget(item, loadable).id !== effectiveMainId) ??
      null;
    if (diffFamily) {
      return {
        kind: "target",
        target: resolveTrackTarget(diffFamily, loadable),
        track: diffFamily
      };
    }
  }

  return {
    kind: "none",
    reason: pick && findTrackByPreferredLang(loadable, pick) ? "main-track" : "no-track"
  };
}

function resolveAiRefineActionInternal(params: {
  site: SiteId;
  tracks: readonly SubtitleTrack[];
  mainTrackIsAsr: boolean;
  canNativePair: boolean;
  aiRefineActive: boolean;
  youtubeOfficialCandidate: YoutubeOfficialSecondaryResolution | null;
  foreignRefineTrack: SubtitleTrack | null;
}): BilingualAiRefineAction | null {
  if (params.mainTrackIsAsr) {
    return null;
  }
  if (params.site === "youtube") {
    if (!params.youtubeOfficialCandidate) {
      return null;
    }
    if (params.aiRefineActive) {
      return {
        kind: "exit-refine",
        label:
          params.youtubeOfficialCandidate.kind === "tlang"
            ? "返回 YouTube 自动翻译"
            : "返回原生副字幕"
      };
    }
    if (params.foreignRefineTrack) {
      return { kind: "foreign-refine", label: "基于原版外语轨 AI 精翻" };
    }
    return { kind: "manual-refine", label: "改用 AI 重新精翻" };
  }
  if (!params.canNativePair) {
    return null;
  }
  if (params.aiRefineActive) {
    return { kind: "exit-refine", label: "返回原生副字幕" };
  }
  if (params.foreignRefineTrack) {
    return { kind: "foreign-refine", label: "基于原版外语轨 AI 精翻" };
  }
  return { kind: "manual-refine", label: "改用 AI 重新精翻" };
}

export function resolveBilingualPlan(input: BilingualPlanInput): BilingualPlan {
  const tracks = input.tracks || [];
  const loadableNative = tracks.filter(isLoadableNativeTrack);
  const hasAsr = hasAsrPseudoTrack(tracks);
  const aiRefineActive = input.aiRefineActive === true;
  const videoKey = buildBilingualVideoKey(input.site, input.bvid, input.cid);
  const mainTrack = resolveMainTrack(
    tracks,
    input.selectedSubtitleId,
    input.selectedSubtitleUrl,
    input.mainTrack
  );
  const mainTrackIsLocal = isLocalSubtitleOrigin(classifySubtitleTrack(mainTrack));
  const hasLoadableTracks = loadableNative.length > 0 || hasAsr || mainTrackIsLocal;
  const canNativePair = !mainTrackIsLocal && canUseNativeBilingualPair(tracks, input.site);
  const mainTrackIsAsr = isSelectedMainTrackAsr(
    tracks,
    input.selectedSubtitleId,
    input.selectedSubtitleUrl,
    input.mainTrack
  );
  const sourceLan = resolveMainTrackSourceLan({
    tracks,
    ...(input.selectedSubtitleId !== undefined
      ? { selectedSubtitleId: input.selectedSubtitleId }
      : {}),
    ...(input.selectedSubtitleUrl !== undefined
      ? { selectedSubtitleUrl: input.selectedSubtitleUrl }
      : {}),
    ...(input.mainTrack !== undefined ? { mainTrack: input.mainTrack } : {}),
    ...(input.asrLanguage !== undefined ? { asrLanguage: input.asrLanguage } : {}),
    ...(input.detectedAsrTrackLan !== undefined
      ? { detectedAsrTrackLan: input.detectedAsrTrackLan }
      : {}),
    ...(input.subtitleBody !== undefined ? { subtitleBody: input.subtitleBody } : {})
  });
  const { effectiveTarget, options: availableTargetLangOptions } =
    translationLanguageView(sourceLan, input.configuredTargetLang);
  const targetLang = input.targetLangOverride ?? effectiveTarget;
  const foreignRefineTrack = findManualForeignTrackForAiRefine(tracks);

  const youtubeMainTrack =
    input.mainTrack ??
    findTrackByRef(tracks, {
      ...(input.selectedSubtitleId !== undefined ? { id: input.selectedSubtitleId } : {}),
      ...(input.selectedSubtitleUrl !== undefined ? { url: input.selectedSubtitleUrl } : {})
    }) ??
    resolveYoutubeTlangSourceTrack(tracks, input.selectedSubtitleId, input.selectedSubtitleUrl) ??
    loadableNative[0] ??
    null;

  const youtubeOfficialCandidate =
    input.site === "youtube" &&
    loadableNative.length > 0 &&
    youtubeMainTrack &&
    !isAsrSubtitleTrack(youtubeMainTrack)
      ? resolveYoutubeOfficialSecondaryTarget({
          tracks: loadableNative,
          mainTrack: youtubeMainTrack,
          targetLang:
            input.targetLangOverride ??
            resolveTargetLang(youtubeMainTrack.lan, input.configuredTargetLang),
          ...(input.translationLanguages !== undefined
            ? { translationLanguages: input.translationLanguages }
            : {})
        })
      : null;

  const isTranslationScenario =
    mainTrackIsLocal ||
    (input.site === "youtube" && hasLoadableTracks) ||
    (aiRefineActive && hasLoadableTracks) ||
    (hasAsr && (loadableNative.length === 0 || !canNativePair || mainTrackIsAsr)) ||
    (loadableNative.length > 0 && !canNativePair);

  const aiRefineAction = resolveAiRefineActionInternal({
    site: input.site,
    tracks,
    mainTrackIsAsr,
    canNativePair,
    aiRefineActive,
    youtubeOfficialCandidate,
    foreignRefineTrack
  });

  const base: BilingualPlanBase = {
    videoKey,
    sourceLan,
    targetLang,
    canNativePair,
    hasLoadableTracks,
    isTranslationScenario,
    mainTrack,
    mainTrackIsAsr,
    foreignRefineTrack,
    youtubeOfficialCandidate,
    aiRefineAction,
    availableTargetLangOptions
  };

  if (!isTranslationScenario) {
    const partner: NativeSecondaryPartnerResolution = canNativePair
      ? resolveNativeSecondaryPartner({
          tracks,
          mainTrack,
          ...(input.selectedSubtitleId !== undefined
            ? { mainTrackId: input.selectedSubtitleId }
            : {}),
          ...(input.preferredNativeSecondaryId !== undefined
            ? { preferredTrackId: input.preferredNativeSecondaryId }
            : {}),
          ...(input.secondarySubtitleLang !== undefined
            ? { preferredLang: input.secondarySubtitleLang }
            : {}),
          ...(input.defaultSecondarySubtitleLang !== undefined
            ? { defaultPreferredLang: input.defaultSecondarySubtitleLang }
            : {}),
          ...(input.fallbackToDifferentFamily !== undefined
            ? { fallbackToDifferentFamily: input.fallbackToDifferentFamily }
            : {})
        })
      : { kind: "none", reason: "no-track" };
    return {
      ...base,
      kind: "native-pair",
      partner
    };
  }

  if (
    input.site === "youtube" &&
    !aiRefineActive &&
    input.youtubeFallbackDisabled !== true &&
    youtubeOfficialCandidate
  ) {
    return {
      ...base,
      kind: "youtube-official",
      official: youtubeOfficialCandidate
    };
  }

  return {
    ...base,
    kind: "ai-translation"
  };
}
