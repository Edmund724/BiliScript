import { spaceAsrLines } from "./spacing.js";
import type { SubtitleSegmentationStrategy } from "../settings/defaults.js";
import { normalizeSubtitleSegmentationStrategy } from "../settings/validators.js";
import type { SubtitleBodyItem } from "../shared/video-dto.js";
import {
  segmentSubtitlesIncremental,
  type IncrementalSubtitleSegmentationState
} from "../subtitle/segmentation.js";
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
  segState: IncrementalSubtitleSegmentationState | null;
  segmented: SubtitleBodyItem[];
}

const STAGE2_VISIBLE_TAIL_LOOKAHEAD = 12;

function isNonDecreasingByFrom(items: readonly SubtitleBodyItem[]): boolean {
  let prev = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < items.length; i += 1) {
    const from = Number(items[i]?.from) || 0;
    if (from < prev) {
      return false;
    }
    prev = from;
  }
  return true;
}

function ensureSortedSubtitleItems(items: SubtitleBodyItem[]): SubtitleBodyItem[] {
  if (items.length <= 1 || isNonDecreasingByFrom(items)) {
    return items;
  }
  const sorted = sortSubtitleBodyByFrom(items);
  return Array.isArray(sorted) ? sorted : [];
}

function chunkMetaEqual(a: AsrPreviewChunkMeta | undefined, b: AsrPreviewChunkMeta): boolean {
  if (!a) return false;
  return (
    a.index === b.index &&
    a.startSec === b.startSec &&
    a.durationSec === b.durationSec &&
    a.overlapLeadSec === b.overlapLeadSec
  );
}

function insertCoveredRange(
  ranges: Array<[number, number]>,
  start: number,
  end: number
): number {
  if (!(end > start)) {
    return 0;
  }
  const n = ranges.length;
  const last = n > 0 ? ranges[n - 1] : undefined;
  if (!last) {
    ranges.push([start, end]);
    return end - start;
  }
  if (start > last[1]) {
    ranges.push([start, end]);
    return end - start;
  }
  if (start >= last[0]) {
    if (end <= last[1]) {
      return 0;
    }
    const delta = end - last[1];
    last[1] = end;
    return delta;
  }

  let insertPos = 0;
  while (insertPos < n) {
    const cur = ranges[insertPos];
    if (!cur || cur[1] >= start) {
      break;
    }
    insertPos += 1;
  }
  let mergeEnd = insertPos;
  let newStart = start;
  let newEnd = end;
  let removedDuration = 0;
  while (mergeEnd < n) {
    const r = ranges[mergeEnd];
    if (!r || r[0] > newEnd) {
      break;
    }
    if (r[0] < newStart) newStart = r[0];
    if (r[1] > newEnd) newEnd = r[1];
    removedDuration += r[1] - r[0];
    mergeEnd += 1;
  }
  ranges.splice(insertPos, mergeEnd - insertPos, [newStart, newEnd]);
  return newEnd - newStart - removedDuration;
}

function rebuildCoveredRanges(records: Iterable<AsrPreviewChunkMeta>): {
  ranges: Array<[number, number]>;
  total: number;
} {
  const ranges: Array<[number, number]> = [];
  let total = 0;
  for (const rec of records) {
    const start = Math.max(0, Number(rec.startSec) || 0);
    const dur = Math.max(0, Number(rec.durationSec) || 0);
    if (dur > 0) {
      total += insertCoveredRange(ranges, start, start + dur);
    }
  }
  return { ranges, total };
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
  let knownChunksSnapshot: Record<number, AsrPreviewChunkMeta> = {};
  let knownChunksDirty = false;
  const completedMeta = new Map<number, AsrPreviewChunkMeta>();
  let coveredRanges: Array<[number, number]> = [];
  let maxKnownChunkIndex = -1;
  let slicingCompleted = false;
  let totalChunks: number | null = null;
  let latestIslands: AsrPreviewIsland[] = [];
  let latestSegmentedItems: SubtitleBodyItem[] = [];
  let latestCompletedIndices: number[] = [];
  let latestCoveredDurationSec = 0;
  let detectedTrackLan = toAsrTrackLan(options.configuredLanguage);
  let lastStrategy: SubtitleSegmentationStrategy | null = null;

  let islandSegmentCache = new Map<number, IslandSegmentCacheEntry>();
  let fallbackMerger: ReturnType<typeof createProgressiveChunkMerger> | null = null;

  function buildSessionSnapshot(): AsrPreviewSessionSnapshot {
    if (knownChunksDirty) {
      knownChunksSnapshot = { ...knownChunks };
      knownChunksDirty = false;
    }
    return {
      runId,
      clipKey,
      plan: { firstChunkSeconds: plan.firstChunkSeconds, chunkSeconds: plan.chunkSeconds },
      knownChunks: knownChunksSnapshot,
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

  function segmentIslandItems(
    island: AsrProgressiveIsland,
    strategy: SubtitleSegmentationStrategy,
    prevSegState: IncrementalSubtitleSegmentationState | null
  ): { segState: IncrementalSubtitleSegmentationState | null; segmented: SubtitleBodyItem[] } {
    const rawItems = island.items;
    if (rawItems.length === 0) {
      return { segState: null, segmented: [] };
    }
    const sortedInput = ensureSortedSubtitleItems(rawItems);
    if (sortedInput.length === 0) {
      return { segState: null, segmented: [] };
    }
    const segState = segmentSubtitlesIncremental(
      sortedInput,
      {
        strategy,
        selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
        selectedSubtitleLang: sourceLabel,
        trackLan: detectedTrackLan,
        origin: "asr"
      },
      prevSegState
    );
    const segmented = spaceAsrLines(ensureSortedSubtitleItems(segState.segmented));
    return { segState, segmented };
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
        const nextMeta: AsrPreviewChunkMeta = {
          index: idx,
          startSec: Math.max(0, Number(chunk.startSec) || 0),
          durationSec: Math.max(0, Number(chunk.durationSec) || 0),
          ...(chunk.overlapLeadSec !== undefined
            ? { overlapLeadSec: Math.max(0, Number(chunk.overlapLeadSec) || 0) }
            : {})
        };
        const prevMeta = knownChunks[idx];
        const metaChanged = !chunkMetaEqual(prevMeta, nextMeta);
        if (metaChanged) {
          knownChunks[idx] = nextMeta;
          knownChunksDirty = true;
        }
        if (idx > maxKnownChunkIndex) {
          maxKnownChunkIndex = idx;
        }
        if (metaChanged && latestCompletedIndices.length > 0) {
          const lastCompletedIndex = latestCompletedIndices[latestCompletedIndices.length - 1] ?? 0;
          if (idx <= lastCompletedIndex + STAGE2_VISIBLE_TAIL_LOOKAHEAD) {
            commit();
          }
        }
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
        if (!chunkMetaEqual(knownChunks[idx], meta)) {
          knownChunks[idx] = meta;
          knownChunksDirty = true;
        }
        const prevCompleted = completedMeta.get(idx);
        completedMeta.set(idx, meta);
        if (!prevCompleted) {
          if (meta.durationSec > 0) {
            latestCoveredDurationSec += insertCoveredRange(
              coveredRanges,
              meta.startSec,
              meta.startSec + meta.durationSec
            );
          }
        } else if (
          prevCompleted.startSec !== meta.startSec ||
          prevCompleted.durationSec !== meta.durationSec
        ) {
          const rebuilt = rebuildCoveredRanges(completedMeta.values());
          coveredRanges = rebuilt.ranges;
          latestCoveredDurationSec = rebuilt.total;
        }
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

        const strategy = normalizeSubtitleSegmentationStrategy(getSegmentationStrategy?.());
        if (lastStrategy !== null && lastStrategy !== strategy) {
          islandSegmentCache.clear();
        }
        lastStrategy = strategy;

        const nextCache = new Map<number, IslandSegmentCacheEntry>();
        const nextIslands: AsrPreviewIsland[] = [];
        const nextSegmentedItems: SubtitleBodyItem[] = [];

        for (const island of snapshot.islands) {
          const cacheKey = island.startChunkIndex;
          const cached = islandSegmentCache.get(cacheKey);
          let entry: IslandSegmentCacheEntry;
          if (cached && cached.rawItemsRef === island.items) {
            entry = cached;
          } else {
            const { segState, segmented } = segmentIslandItems(
              island,
              strategy,
              cached?.segState ?? null
            );
            entry = { rawItemsRef: island.items, segState, segmented };
          }
          nextCache.set(cacheKey, entry);

          const itemStartOffset = nextSegmentedItems.length;
          for (const item of entry.segmented) {
            nextSegmentedItems.push(item);
          }
          const itemEndOffset = nextSegmentedItems.length;

          nextIslands.push({
            startChunkIndex: island.startChunkIndex,
            endChunkIndex: island.endChunkIndex,
            startSec: island.startSec,
            endSec: island.endSec,
            items: entry.segmented,
            itemStartOffset,
            itemEndOffset
          });
        }

        islandSegmentCache = nextCache;
        latestIslands = nextIslands;
        latestSegmentedItems = nextSegmentedItems;
        latestCompletedIndices = snapshot.completedChunkIndices.slice();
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
