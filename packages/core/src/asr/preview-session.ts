import type { SubtitleSegmentationStrategy } from "../settings/defaults.js";
import { normalizeSubtitleSegmentationStrategy } from "../settings/validators.js";
import type { SubtitleBodyItem } from "../shared/video-dto.js";
import { segmentSubtitles } from "../subtitle/segmentation.js";
import {
  ASR_SUBTITLE_TRACK_ID,
  getLangFamily,
  resolveAsrTrackLan,
  sortSubtitleBodyByFrom,
  toAsrTrackLan
} from "../subtitle/selection.js";
import { resolveChunkPlan, type AudioChunkPlan, type AudioChunkPlanInput } from "./chunker.js";
import {
  createProgressiveChunkMerger,
  type AsrChunkStreamEvent,
  type AsrProgressiveIsland
} from "./pipeline.js";

export interface AsrPreviewChunkMeta {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
}

export interface AsrPreviewIsland {
  startChunkIndex: number;
  endChunkIndex: number;
  startSec: number;
  endSec: number;
  items: SubtitleBodyItem[];
  itemStartOffset: number;
  itemEndOffset: number;
}

export interface AsrPreviewSessionSnapshot {
  runId: number;
  clipKey: string;
  plan: AudioChunkPlan;
  knownChunks: Record<number, AsrPreviewChunkMeta>;
  maxKnownChunkIndex: number;
  slicingCompleted: boolean;
  totalChunks: number | null;
  completedChunkIndices: number[];
  coveredDurationSec: number;
  islands: AsrPreviewIsland[];
  segmentedPreviewItems: SubtitleBodyItem[];
  detectedTrackLan?: string;
}

export function computeAsrCoveredDurationSec(records: readonly AsrPreviewChunkMeta[]): number {
  const ranges: Array<[number, number]> = [];
  for (const rec of records) {
    const start = Math.max(0, Number(rec.startSec) || 0);
    const dur = Math.max(0, Number(rec.durationSec) || 0);
    if (dur <= 0) continue;
    ranges.push([start, start + dur]);
  }
  if (ranges.length === 0) {
    return 0;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const first = ranges[0];
  if (!first) {
    return 0;
  }
  let total = 0;
  let curStart = first[0];
  let curEnd = first[1];
  for (let i = 1; i < ranges.length; i += 1) {
    const range = ranges[i];
    if (!range) continue;
    const [s, e] = range;
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

export interface HeadlessAsrPreviewSessionControllerOptions {
  runId: number;
  clipKey: string;
  plan?: AudioChunkPlanInput | null;
  sourceLabel: string;
  configuredLanguage?: string;
  signal: AbortSignal;
  getSegmentationStrategy?: () => SubtitleSegmentationStrategy | unknown;
  isGuardPassing: () => boolean;
  onCommitSnapshot: (snapshot: AsrPreviewSessionSnapshot) => void;
  onClearSnapshot: () => void;
}

export interface AsrPreviewSessionController {
  handleStreamEvent(event: AsrChunkStreamEvent): void;
  clearIfCurrent(): void;
}

interface IslandSegmentCacheEntry {
  rawItemsRef: SubtitleBodyItem[];
  segmented: SubtitleBodyItem[];
}

export function createHeadlessAsrPreviewSessionController(
  options: HeadlessAsrPreviewSessionControllerOptions
): AsrPreviewSessionController {
  const {
    runId,
    clipKey,
    sourceLabel,
    signal,
    getSegmentationStrategy,
    isGuardPassing,
    onCommitSnapshot,
    onClearSnapshot
  } = options;
  let plan: AudioChunkPlan = resolveChunkPlan(options.plan);
  const knownChunks: Record<number, AsrPreviewChunkMeta> = {};
  const completedMeta = new Map<number, AsrPreviewChunkMeta>();
  let maxKnownChunkIndex = -1;
  let slicingCompleted = false;
  let totalChunks: number | null = null;
  let latestIslands: AsrPreviewIsland[] = [];
  let latestSegmentedItems: SubtitleBodyItem[] = [];
  let latestCompletedIndices: number[] = [];
  let latestCoveredDurationSec = 0;
  let detectedTrackLan = toAsrTrackLan(options.configuredLanguage);

  let islandSegmentCache = new Map<string, IslandSegmentCacheEntry>();
  let fallbackMerger: ReturnType<typeof createProgressiveChunkMerger> | null = null;

  function buildSessionSnapshot(): AsrPreviewSessionSnapshot {
    return {
      runId,
      clipKey,
      plan: { firstChunkSeconds: plan.firstChunkSeconds, chunkSeconds: plan.chunkSeconds },
      knownChunks: { ...knownChunks },
      maxKnownChunkIndex,
      slicingCompleted,
      totalChunks,
      completedChunkIndices: latestCompletedIndices,
      coveredDurationSec: latestCoveredDurationSec,
      islands: latestIslands,
      segmentedPreviewItems: latestSegmentedItems,
      detectedTrackLan
    };
  }

  function commit(): void {
    onCommitSnapshot(buildSessionSnapshot());
  }

  function segmentIslandItems(island: AsrProgressiveIsland): SubtitleBodyItem[] {
    const rawItems = island.items;
    if (rawItems.length === 0) {
      return [];
    }
    const sortedInput = sortSubtitleBodyByFrom(rawItems) ?? [];
    if (sortedInput.length === 0) {
      return [];
    }
    const strategy = normalizeSubtitleSegmentationStrategy(getSegmentationStrategy?.());
    const segmented = segmentSubtitles(sortedInput, {
      strategy,
      selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
      selectedSubtitleLang: sourceLabel,
      trackLan: detectedTrackLan,
      origin: "asr"
    });
    const sorted = sortSubtitleBodyByFrom(segmented);
    return Array.isArray(sorted) ? sorted : [];
  }

  commit();

  function handleStreamEvent(event: AsrChunkStreamEvent): void {
    if (signal.aborted || !isGuardPassing()) return;
    switch (event.type) {
      case "chunk-plan": {
        const resolved = resolveChunkPlan(event.plan);
        if (!(resolved.chunkSeconds > 0)) return;
        plan = resolved;
        commit();
        return;
      }
      case "chunk-queued": {
        const chunk = event.chunk;
        const idx = Math.max(0, Math.floor(Number(chunk.index) || 0));
        knownChunks[idx] = {
          index: idx,
          startSec: Math.max(0, Number(chunk.startSec) || 0),
          durationSec: Math.max(0, Number(chunk.durationSec) || 0),
          ...(chunk.overlapLeadSec !== undefined
            ? { overlapLeadSec: Math.max(0, Number(chunk.overlapLeadSec) || 0) }
            : {})
        };
        if (idx > maxKnownChunkIndex) {
          maxKnownChunkIndex = idx;
        }
        commit();
        return;
      }
      case "slicing-done": {
        slicingCompleted = true;
        const count = Math.max(0, Math.floor(Number(event.totalChunks) || 0));
        if (count > 0) {
          totalChunks = count;
          if (count - 1 > maxKnownChunkIndex) {
            maxKnownChunkIndex = count - 1;
          }
        }
        commit();
        return;
      }
      case "chunk-result": {
        const { record, snapshot: providedSnapshot } = event;
        const idx = Math.max(0, Math.floor(Number(record.index) || 0));
        const meta: AsrPreviewChunkMeta = {
          index: idx,
          startSec: Math.max(0, Number(record.startSec) || 0),
          durationSec: Math.max(0, Number(record.durationSec) || 0),
          ...(record.overlapLeadSec !== undefined
            ? { overlapLeadSec: Math.max(0, Number(record.overlapLeadSec) || 0) }
            : {})
        };
        knownChunks[idx] = meta;
        completedMeta.set(idx, meta);
        if (idx > maxKnownChunkIndex) {
          maxKnownChunkIndex = idx;
        }

        const snapshot =
          providedSnapshot ??
          (fallbackMerger ?? (fallbackMerger = createProgressiveChunkMerger())).push(record);
        if (!getLangFamily(detectedTrackLan)) {
          const allRawItems: SubtitleBodyItem[] = [];
          for (const island of snapshot.islands) {
            for (const item of island.items) {
              allRawItems.push(item);
            }
          }
          const nextLan = resolveAsrTrackLan({
            configuredLanguage: options.configuredLanguage,
            trackLan: detectedTrackLan,
            items: allRawItems
          });
          if (nextLan !== detectedTrackLan) {
            detectedTrackLan = nextLan;
            islandSegmentCache.clear();
          }
        }
        const nextCache = new Map<string, IslandSegmentCacheEntry>();
        const nextIslands: AsrPreviewIsland[] = [];
        const nextSegmentedItems: SubtitleBodyItem[] = [];

        for (const island of snapshot.islands) {
          const key = `${island.startChunkIndex}:${island.endChunkIndex}`;
          const cached = islandSegmentCache.get(key);
          const segmented =
            cached && cached.rawItemsRef === island.items
              ? cached.segmented
              : segmentIslandItems(island);
          nextCache.set(key, { rawItemsRef: island.items, segmented });

          const itemStartOffset = nextSegmentedItems.length;
          for (const item of segmented) {
            nextSegmentedItems.push(item);
          }
          const itemEndOffset = nextSegmentedItems.length;

          nextIslands.push({
            startChunkIndex: island.startChunkIndex,
            endChunkIndex: island.endChunkIndex,
            startSec: island.startSec,
            endSec: island.endSec,
            items: segmented,
            itemStartOffset,
            itemEndOffset
          });
        }

        islandSegmentCache = nextCache;
        latestIslands = nextIslands;
        latestSegmentedItems = nextSegmentedItems;
        latestCompletedIndices = snapshot.completedChunkIndices.slice();
        latestCoveredDurationSec = computeAsrCoveredDurationSec(Array.from(completedMeta.values()));
        commit();
        return;
      }
      default: {
        const _exhaustive: never = event;
        void _exhaustive;
      }
    }
  }

  return {
    handleStreamEvent,
    clearIfCurrent(): void {
      onClearSnapshot();
    }
  };
}
