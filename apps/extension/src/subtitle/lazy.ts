// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import type {
  AsrTranslationArgs,
  AsrTranslationResult
} from "./asr-translation.js";
import type { SubtitleSegmentationStrategy } from "@biliscript/core/subtitle/segmentation";
import type { LoadSubtitleArgs } from "./fetcher.js";
import type { AsrFallbackOutcome } from "../asr/fallback.js";

export type { LoadSubtitleArgs };

export interface SummarizeChain {
  refreshClip(options?: {
    forceRefresh?: boolean;
    manualAsr?: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
  loadSubtitle(args: LoadSubtitleArgs): Promise<void>;
  loadAsrSubtitle(options?: {
    runId?: number;
    sourceLabel?: string;
    allowTranscribe?: boolean;
    force?: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
  runOnDemandAsr?(options?: { runId?: number; signal?: AbortSignal }): Promise<AsrFallbackOutcome>;
  fetchSubtitleTrackBody?(args: LoadSubtitleArgs): Promise<SubtitleBodyItem[]>;
  loadSecondarySubtitle(args: LoadSubtitleArgs): Promise<void>;
  isYoutubeCoarseTranscriptLoaded?(videoId: string, url: string): Promise<boolean>;
  handleYoutubeLiveRoute?(mode?: "startup" | "nav"): Promise<boolean>;
  resetClipState(options?: { keepFetchState?: boolean }): void;
  ensureAsrTranslation(args: AsrTranslationArgs): Promise<AsrTranslationResult>;
  copySubtitleTranscript(): Promise<boolean>;
  downloadSubtitle(options?: { format?: string }): Promise<boolean>;
  resegmentCurrentSubtitles?(options?: {
    strategy?: SubtitleSegmentationStrategy;
    notify?: boolean;
  }): Promise<boolean>;
}

async function loadAsrSubtitleViaTrigger(options?: {
  runId?: number;
  sourceLabel?: string;
  allowTranscribe?: boolean;
  force?: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  const trigger = await import("../asr/asr-trigger.js");
  return trigger.loadAsrSubtitle(options);
}

async function runOnDemandAsrViaTrigger(options?: {
  runId?: number;
  signal?: AbortSignal;
}): Promise<AsrFallbackOutcome> {
  const trigger = await import("../asr/asr-trigger.js");
  return trigger.runOnDemandAsr(options);
}

async function loadSummarizeChain(): Promise<SummarizeChain> {
  const [fetcher, chainUi, asrTranslation] = await Promise.all([
    import("./fetcher.js"),
    import("./ui.js"),
    import("./asr-translation.js")
  ]);
  fetcher.initSummarizeChain();
  return {
    refreshClip: fetcher.refreshClip,
    loadSubtitle: fetcher.loadSubtitle,
    loadAsrSubtitle: loadAsrSubtitleViaTrigger,
    runOnDemandAsr: runOnDemandAsrViaTrigger,
    fetchSubtitleTrackBody: fetcher.fetchSubtitleTrackBody,
    loadSecondarySubtitle: fetcher.loadSecondarySubtitle,
    isYoutubeCoarseTranscriptLoaded: fetcher.isYoutubeCoarseTranscriptLoaded,
    handleYoutubeLiveRoute: fetcher.handleYoutubeLiveRoute,
    resetClipState: fetcher.resetClipState,
    ensureAsrTranslation: asrTranslation.ensureAsrSecondarySubtitle,
    copySubtitleTranscript: chainUi.copySubtitleTranscript,
    downloadSubtitle: chainUi.downloadSubtitle,
    resegmentCurrentSubtitles: fetcher.resegmentCurrentSubtitles
  };
}

const chainLoader = createLazyLoader(loadSummarizeChain);

export function ensureSummarizeChain(): Promise<SummarizeChain> {
  return chainLoader.load();
}
