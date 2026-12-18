import {
  buildChunkSubtitleContext,
  buildSubtitleContextPromptBlock,
  cleanVideoDescription,
  extractPreviousBilingualLines,
  extractPreviousBilingualLinesBeforeTime,
  extractVideoStaticContext,
  filterGlossaryForText,
  formatGlossaryEntries,
  formatL1IndexSummaryBrief,
  formatMultiPartTitle,
  formatOverviewSummaryBrief,
  normalizePreviousLines,
  parseSubtitleGlossary,
  resolveL1ChapterTranslateContext,
  resolveSubtitlePromptContext,
  resolveSubtitleTranslateGlossary,
  SUBTITLE_CONTEXT_CHAPTER_MAX_CHARS,
  SUBTITLE_CONTEXT_DESCRIPTION_MAX_CHARS,
  SUBTITLE_CONTEXT_PREVIOUS_LINES_MAX,
  SUBTITLE_CONTEXT_REFERENCE_ENTITIES_MAX,
  SUBTITLE_CONTEXT_SUMMARY_MAX_CHARS,
  truncateTextSafe,
  type BuildChunkSubtitleContextInput,
  type CleanVideoDescriptionInput,
  type ExtractPreviousBilingualLinesInput,
  type FormatMultiPartTitleInput,
  type L1ChapterTranslateContext,
  type OverviewSummarySourceInput,
  type ReadCachedOverviewSummaryInput,
  type ResolveL1ChapterContextInput,
  type ResolveRuntimeSubtitleContextInput,
  type ResolveSubtitlePromptContextHostDeps,
  type SubtitleGlossaryEntry,
  type SubtitleGlossaryInput,
  type SubtitlePreviousLine,
  type SubtitleTimeItemHint,
  type SubtitleTranslatePromptContext,
  type VideoStaticContext,
  type VideoStaticContextInput
} from "@biliscript/core/ai/subtitle-context";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import { isSameVideoRef, parseVideoRef } from "@biliscript/core/shared/video-ref";
import { state } from "@biliscript/reader/state/page-state";
import { getReaderOverviewSource } from "../reader/overview/live-source.js";
import {
  readCachedClipL1Index,
  readCachedClipOverviewArtifacts
} from "./l1-chapter-index.js";

export {
  buildChunkSubtitleContext,
  buildSubtitleContextPromptBlock,
  cleanVideoDescription,
  extractPreviousBilingualLines,
  extractPreviousBilingualLinesBeforeTime,
  extractVideoStaticContext,
  filterGlossaryForText,
  formatGlossaryEntries,
  formatL1IndexSummaryBrief,
  formatMultiPartTitle,
  formatOverviewSummaryBrief,
  normalizePreviousLines,
  parseSubtitleGlossary,
  resolveL1ChapterTranslateContext,
  resolveSubtitlePromptContext,
  resolveSubtitleTranslateGlossary,
  SUBTITLE_CONTEXT_CHAPTER_MAX_CHARS,
  SUBTITLE_CONTEXT_DESCRIPTION_MAX_CHARS,
  SUBTITLE_CONTEXT_PREVIOUS_LINES_MAX,
  SUBTITLE_CONTEXT_REFERENCE_ENTITIES_MAX,
  SUBTITLE_CONTEXT_SUMMARY_MAX_CHARS,
  truncateTextSafe
};

export type {
  BuildChunkSubtitleContextInput,
  CleanVideoDescriptionInput,
  ExtractPreviousBilingualLinesInput,
  FormatMultiPartTitleInput,
  L1ChapterTranslateContext,
  OverviewSummarySourceInput,
  ReadCachedOverviewSummaryInput,
  ResolveL1ChapterContextInput,
  ResolveRuntimeSubtitleContextInput,
  ResolveSubtitlePromptContextHostDeps,
  SubtitleGlossaryEntry,
  SubtitleGlossaryInput,
  SubtitlePreviousLine,
  SubtitleTimeItemHint,
  SubtitleTranslatePromptContext,
  VideoStaticContext,
  VideoStaticContextInput
};

async function readCachedStorageOverviewArtifacts(
  input: ReadCachedOverviewSummaryInput | null | undefined
): Promise<{ finalSummary: string; l1Index: L1VideoIndexCacheRecord | null }> {
  const { analysisFinal, l1Index } = await readCachedClipOverviewArtifacts(input);
  return {
    finalSummary: formatOverviewSummaryBrief(analysisFinal),
    l1Index
  };
}

export async function readCachedL1VideoIndex(
  input: ReadCachedOverviewSummaryInput | null = state.clip
): Promise<L1VideoIndexCacheRecord | null> {
  return readCachedClipL1Index(input);
}

export async function readCachedOverviewSummary(
  input: ReadCachedOverviewSummaryInput | null | undefined
): Promise<string> {
  if (!input) {
    return "";
  }

  if (input.overviewAnalysis) {
    const direct = formatOverviewSummaryBrief(input.overviewAnalysis);
    if (direct) {
      return direct;
    }
  }

  const inputRef = parseVideoRef(input);
  const clipRef = parseVideoRef(state.clip);
  const bvid = String(input.bvid ?? "").trim();
  const cid = String(input.cid ?? "").trim();
  const matchesLiveClip =
    inputRef && clipRef
      ? isSameVideoRef(inputRef, clipRef)
      : (!bvid || bvid === state.clip.bvid) && (!cid || cid === state.clip.cid);

  if (matchesLiveClip) {
    const liveSnapshot = getReaderOverviewSource();
    const liveBrief = formatOverviewSummaryBrief(liveSnapshot?.analysis);
    if (liveBrief) {
      return liveBrief;
    }
  }

  const { finalSummary, l1Index } = await readCachedStorageOverviewArtifacts(input);
  if (finalSummary) {
    return finalSummary;
  }
  return formatL1IndexSummaryBrief(l1Index);
}

export async function resolveRuntimeSubtitleContext(
  input: ResolveRuntimeSubtitleContextInput = {}
): Promise<SubtitleTranslatePromptContext | undefined> {
  const liveSnapshot = getReaderOverviewSource();
  return resolveSubtitlePromptContext(input, {
    clip: state.clip,
    defaultGlossary: resolveSubtitleTranslateGlossary(state.settings),
    liveOverviewAnalysis: liveSnapshot?.analysis ?? null,
    loadOverviewArtifacts: () => readCachedStorageOverviewArtifacts(state.clip)
  });
}
