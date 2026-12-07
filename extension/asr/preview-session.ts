import {
  clipState,
  state,
  type ReaderAsrPreviewChunkMeta,
  type ReaderAsrPreviewIsland,
  type ReaderAsrPreviewSession,
  type SubtitleBodyItem
} from "../core/state.js";
import { normalizeSubtitleSegmentationStrategy } from "../core/validators.js";
import { segmentSubtitles } from "../subtitle/segmentation.js";
import { ASR_SUBTITLE_TRACK_ID, sortSubtitleBodyByFrom } from "../subtitle/selection.js";
import { resolveChunkPlan, type AudioChunkPlan, type AudioChunkPlanInput } from "./chunker.js";
import type {
  AsrChunkQueuedMeta,
  AsrChunkRecord,
  AsrChunkStreamEvent
} from "./port-session.js";
import {
  createProgressiveChunkMerger,
  type AsrProgressiveIsland,
  type AsrProgressiveMergeSnapshot
} from "./pipeline.js";

function computeCoveredDurationSec(records: readonly ReaderAsrPreviewChunkMeta[]): number {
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

export interface AsrPreviewSessionControllerOptions {
  runId: number;
  clipKey: string;
  plan?: AudioChunkPlanInput | null;
  sourceLabel: string;
  signal: AbortSignal;
  isActive: () => boolean;
  onUpdate: () => void;
}

export interface AsrPreviewSessionController {
  handleStreamEvent(event: AsrChunkStreamEvent): void;
  clearIfCurrent(): void;
  onChunkPlan(plan: AudioChunkPlan): void;
  onChunkQueued(chunk: AsrChunkQueuedMeta): void;
  onSlicingDone(info: { totalChunks: number }): void;
  onChunkResult(
    record: AsrChunkRecord,
    items?: SubtitleBodyItem[],
    snapshot?: AsrProgressiveMergeSnapshot
  ): void;
}

interface IslandSegmentCacheEntry {
  rawItemsRef: SubtitleBodyItem[];
  segmented: SubtitleBodyItem[];
}

export function createAsrPreviewSessionController(
  options: AsrPreviewSessionControllerOptions
): AsrPreviewSessionController {
  const { runId, clipKey, sourceLabel, signal, isActive, onUpdate } = options;
  let plan: AudioChunkPlan = resolveChunkPlan(options.plan);
  const knownChunks: Record<number, ReaderAsrPreviewChunkMeta> = {};
  const completedMeta = new Map<number, ReaderAsrPreviewChunkMeta>();
  let maxKnownChunkIndex = -1;
  let slicingCompleted = false;
  let totalChunks: number | null = null;
  let latestIslands: ReaderAsrPreviewIsland[] = [];
  let latestSegmentedItems: SubtitleBodyItem[] = [];
  let latestCompletedIndices: number[] = [];
  let latestCoveredDurationSec = 0;

  let islandSegmentCache = new Map<string, IslandSegmentCacheEntry>();
  let fallbackMerger: ReturnType<typeof createProgressiveChunkMerger> | null = null;

  function isSessionGuardPassing(): boolean {
    if (signal.aborted || !isActive()) {
      return false;
    }
    if (state.clip.fetchRunId !== runId) {
      return false;
    }
    const current = state.clip.asrPreviewSession;
    return Boolean(current && current.runId === runId && current.clipKey === clipKey);
  }

  function buildSessionSnapshot(): ReaderAsrPreviewSession {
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
      segmentedPreviewItems: latestSegmentedItems
    };
  }

  function commitAndNotify(): void {
    clipState.setAsrPreviewSession(buildSessionSnapshot());
    onUpdate();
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
    const strategy = normalizeSubtitleSegmentationStrategy(
      state.settings?.subtitleSegmentationStrategy
    );
    const segmented = segmentSubtitles(sortedInput, {
      strategy,
      selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
      selectedSubtitleLang: sourceLabel,
      origin: "asr"
    });
    const sorted = sortSubtitleBodyByFrom(segmented);
    return Array.isArray(sorted) ? sorted : [];
  }

  clipState.setAsrPreviewSession(buildSessionSnapshot());

  function handleStreamEvent(event: AsrChunkStreamEvent): void {
    if (!isSessionGuardPassing()) return;
    switch (event.type) {
      case "chunk-plan": {
        const resolved = resolveChunkPlan(event.plan);
        if (!(resolved.chunkSeconds > 0)) return;
        plan = resolved;
        commitAndNotify();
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
        commitAndNotify();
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
        commitAndNotify();
        return;
      }
      case "chunk-result": {
        const { record, snapshot: providedSnapshot } = event;
        const idx = Math.max(0, Math.floor(Number(record.index) || 0));
        const meta: ReaderAsrPreviewChunkMeta = {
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
        const nextCache = new Map<string, IslandSegmentCacheEntry>();
        const nextIslands: ReaderAsrPreviewIsland[] = [];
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
        latestCoveredDurationSec = computeCoveredDurationSec(Array.from(completedMeta.values()));
        commitAndNotify();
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
      const current = state.clip.asrPreviewSession;
      if (current && current.runId === runId && current.clipKey === clipKey) {
        clipState.setAsrPreviewSession(null);
        onUpdate();
      }
    },
    onChunkPlan: (nextPlan) => handleStreamEvent({ type: "chunk-plan", plan: nextPlan }),
    onChunkQueued: (chunk) => handleStreamEvent({ type: "chunk-queued", chunk }),
    onSlicingDone: (info) => handleStreamEvent({ type: "slicing-done", totalChunks: info.totalChunks }),
    onChunkResult: (record, _items, snapshot) =>
      handleStreamEvent({
        type: "chunk-result",
        record,
        ...(snapshot !== undefined ? { snapshot } : {})
      })
  };
}
