import {
  canReuseProgressiveSnapshot,
  createProgressiveChunkMerger,
  interpolateSentenceTimestamps,
  mergeChunkResults,
  mergeShortSentences,
  splitTextIntoSentences,
  synthesizeChunk,
  type AsrChunkStreamEvent,
  type AsrProgressiveIsland,
  type AsrProgressiveMergeSnapshot,
  type RichSubtitleItem,
  type SynthesizedWord
} from "@biliscript/core/asr/pipeline";
import {
  projectAsrFailureSummary,
  readAsrFailureSummary,
  type AsrAttemptOutcome,
  type AsrChunkRecord,
  type AsrTriggerMode,
  type AsrVideoMetadata
} from "@biliscript/core/asr/protocol";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import type { AsrRetryData } from "@biliscript/reader/state/page-state";
import { logWarn } from "@biliscript/core/shared/logging";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import { getSourceAudioUrl, PlayurlRestrictedError } from "./audio-source.js";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import {
  createOffscreenChunkHost,
  type AudioStreamSource,
  type OffscreenChunkHost
} from "./offscreen-bridge.page.js";

export {
  createProgressiveChunkMerger,
  interpolateSentenceTimestamps,
  mergeChunkResults,
  mergeShortSentences,
  splitTextIntoSentences,
  synthesizeChunk,
  type AsrAttemptOutcome,
  type AsrChunkStreamEvent,
  type AsrProgressiveIsland,
  type AsrProgressiveMergeSnapshot,
  type RichSubtitleItem,
  type SynthesizedWord
};

const youtubeAudioSourceLoader = createLazyLoader(() => import("../youtube/audio-source.js"));

export interface ResolveSiteAsrStreamSourceOptions {
  site?: SiteId;
  bvid: string;
  onProgress?: (message: string) => void;
}

export type SiteAsrStreamSourceResolver = (
  options: ResolveSiteAsrStreamSourceOptions
) => Promise<AudioStreamSource | undefined> | AudioStreamSource | undefined;

export async function resolveSiteAsrAudioStreamSource(
  options: ResolveSiteAsrStreamSourceOptions
): Promise<AudioStreamSource | undefined> {
  if (options.site !== "youtube") {
    return undefined;
  }
  if (!options.bvid) {
    throw new Error("YouTube 语音转写缺少视频 ID");
  }
  const mod = await youtubeAudioSourceLoader.load();
  return mod.createYoutubeAudioStreamSource({
    videoId: options.bvid,
    ...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {})
  });
}

export interface AsrPipelineOutcome extends AsrAttemptOutcome {
  skippedSegments?: number;
  retry?: AsrRetryData;
}

export interface RunAsrPipelineArgs {
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
  onProgress?: (message: string) => void;
  onStreamEvent?: (event: AsrChunkStreamEvent) => void;
  site?: SiteId;
  trigger?: AsrTriggerMode;
  videoMeta?: AsrVideoMetadata;
  streamSource?: AudioStreamSource;
  resolveStreamSource?: SiteAsrStreamSourceResolver;
  chunkHost?: OffscreenChunkHost;
  sourceTransport?: JsonTransport;
  onEmptyDiagnostic?: (diagText: string) => void;
  retry?: AsrRetryData;
  onAttemptOutcome?: (outcome: AsrPipelineOutcome) => void;
  signal?: AbortSignal | null;
}

export async function runAsrPipeline({
  bvid,
  cid,
  contentKind,
  aid,
  epId,
  expectedDurationSec,
  isPreviewHint,
  site,
  trigger,
  videoMeta,
  streamSource,
  resolveStreamSource,
  onProgress,
  onStreamEvent,
  chunkHost,
  sourceTransport,
  onEmptyDiagnostic,
  retry,
  onAttemptOutcome,
  signal
}: RunAsrPipelineArgs): Promise<RichSubtitleItem[]> {
  const host = chunkHost || createOffscreenChunkHost();
  const startedAt = Date.now();
  const isYoutube = site === "youtube";

  const progressiveMerger = onStreamEvent ? createProgressiveChunkMerger() : null;
  const streamedByIndex = new Map<number, AsrChunkRecord>();
  const handleStreamEvent =
    onStreamEvent && progressiveMerger
      ? (event: AsrChunkStreamEvent): void => {
          if (event.type === "chunk-result") {
            const chunkIndex = Number(event.record.index) || 0;
            streamedByIndex.set(chunkIndex, event.record);
            const snapshot = progressiveMerger.push(event.record);
            const items = snapshot.chunkItems.get(chunkIndex) ?? [];
            try {
              onStreamEvent({
                type: "chunk-result",
                record: event.record,
                items,
                snapshot
              });
            } catch (error) {
              logWarn("[BILISCRIPT] asr onStreamEvent callback failed", {
                eventType: event.type,
                chunkIndex: event.record.index,
                error
              });
            }
            return;
          }
          try {
            onStreamEvent(event);
          } catch (error) {
            logWarn("[BILISCRIPT] asr onStreamEvent callback failed", {
              eventType: event.type,
              error
            });
          }
        }
      : undefined;

  let hostResult;
  let effectiveStreamSource = streamSource;
  if (isYoutube && typeof effectiveStreamSource !== "function") {
    const resolver = resolveStreamSource ?? resolveSiteAsrAudioStreamSource;
    effectiveStreamSource = await resolver({
      site,
      bvid,
      ...(onProgress !== undefined ? { onProgress } : {})
    });
  }
  if (isYoutube || typeof effectiveStreamSource === "function") {
    if (typeof effectiveStreamSource !== "function") {
      throw new Error("YouTube 语音转写需要页内音频流采集源");
    }
    onProgress?.("无字幕轨，正在采集音频流…");
    hostResult = await host({
      sourceMode: "stream",
      streamSource: effectiveStreamSource,
      ...(retry ? { retryChunks: retry.chunks } : {}),
      ...(trigger !== undefined ? { trigger } : {}),
      ...(videoMeta !== undefined ? { videoMeta } : {}),
      ...(onProgress !== undefined ? { onProgress } : {}),
      ...(handleStreamEvent !== undefined ? { onStreamEvent: handleStreamEvent } : {}),
      ...(signal !== undefined ? { signal } : {})
    });
  } else {
    onProgress?.("无字幕轨，正在获取音频流…");
    const sidePanelBridge = !sourceTransport ? getSidePanelBridgeRuntime() : null;
    let source: { url: string | undefined; backupUrls: string[] };
    if (sidePanelBridge) {
      const resolved = await sidePanelBridge.resolveAudioSource({
        bvid,
        cid,
        ...(contentKind !== undefined ? { contentKind } : {}),
        ...(aid !== undefined ? { aid } : {}),
        ...(epId !== undefined ? { epId } : {}),
        ...(expectedDurationSec !== undefined ? { expectedDurationSec } : {}),
        ...(isPreviewHint !== undefined ? { isPreviewHint } : {})
      });
      if (!resolved || resolved.site !== "bilibili") {
        throw new Error("无法通过侧边栏桥接解析当前视频音轨。");
      }
      if (resolved.status === "restricted") {
        throw new PlayurlRestrictedError(resolved.reason, resolved.message);
      }
      source = {
        url: resolved.url,
        backupUrls: [...resolved.backupUrls]
      };
    } else {
      source = await getSourceAudioUrl(
        {
          bvid,
          cid,
          ...(contentKind !== undefined ? { contentKind } : {}),
          ...(aid !== undefined ? { aid } : {}),
          ...(epId !== undefined ? { epId } : {}),
          ...(expectedDurationSec !== undefined ? { expectedDurationSec } : {}),
          ...(isPreviewHint !== undefined ? { isPreviewHint } : {})
        },
        sourceTransport
      );
    }

    onProgress?.("音频下载与解码中…");
    hostResult = await host({
      sourceMode: "url",
      audioUrl: source.url ?? "",
      ...(retry ? { retryChunks: retry.chunks } : {}),
      backupUrls: source.backupUrls || [],
      ...(trigger !== undefined ? { trigger } : {}),
      ...(videoMeta !== undefined ? { videoMeta } : {}),
      ...(onProgress !== undefined ? { onProgress } : {}),
      ...(handleStreamEvent !== undefined ? { onStreamEvent: handleStreamEvent } : {}),
      ...(signal !== undefined ? { signal } : {})
    });
  }
  const { totalChunks, skippedSegments, failedChunks, retryChunks } = hostResult;
  const results = retry
    ? [...retry.records, ...hostResult.results].sort((a, b) => a.index - b.index)
    : hostResult.results;
  if (retry) {
    const returned = [...hostResult.results, ...(retryChunks ?? [])].sort((a, b) => a.index - b.index);
    const matches = retry.chunks.every((chunk, i) => {
      const part = returned[i];
      return part?.index === chunk.index && part.startSec === chunk.startSec && part.durationSec === chunk.durationSec &&
        (part.overlapLeadSec ?? 0) === (chunk.overlapLeadSec ?? 0);
    });
    if (skippedSegments || !matches || totalChunks !== retry.chunks.length || returned.length !== totalChunks ||
        hostResult.results.length + failedChunks !== totalChunks) {
      throw new Error("音频分片与原转写不匹配，已保留原字幕。请检查音轨后重试。");
    }
  }

  const merged =
    progressiveMerger && canReuseProgressiveSnapshot(streamedByIndex, results)
      ? progressiveMerger.getSnapshot().mergedItems
      : mergeChunkResults(results);
  if (merged.length === 0 && typeof onEmptyDiagnostic === "function") {
    const diagnostics = results
      .map((r) => r?.result?._asrDiag)
      .filter(Boolean)
      .slice(0, 1);
    const plannedChunks = Number(totalChunks) > 0 ? Number(totalChunks) : results.length;
    let diagText =
      `分片 ${plannedChunks} 片、各片文本长度[${results.map((r) => String(r?.result?.text || "").length).join(",")}]`;
    if (diagnostics[0]) {
      diagText += `；事件诊断 ${JSON.stringify(diagnostics[0])}`;
    }
    const failureParts: string[] = [];
    if (Number(failedChunks) > 0) {
      failureParts.push(`${Number(failedChunks)} 片转写失败`);
    }
    const failureSummary = readAsrFailureSummary(hostResult);
    if (failureSummary?.failedRanges && failureSummary.failedRanges.length > 0) {
      failureParts.push(`失败区间[${failureSummary.failedRanges.join("、")}]`);
    }
    if (Number(skippedSegments) > 0) {
      failureParts.push(`${Number(skippedSegments)} 段解码失败已跳过`);
    }
    if (failureParts.length > 0) {
      diagText += `；${failureParts.join("、")}`;
    }
    try {
      onEmptyDiagnostic(diagText.slice(0, 400));
    } catch {
    }
  }
  if (typeof onAttemptOutcome === "function") {
    onAttemptOutcome({
      totalChunks: Number(totalChunks) > 0 ? Number(totalChunks) + (retry?.records.length ?? 0) : results.length,
      failedChunks: Number(failedChunks) || 0,
      skippedSegments,
      ...(retryChunks?.length && !skippedSegments && retryChunks.length === failedChunks &&
        hostResult.results.length + failedChunks === totalChunks
        ? { retry: { records: results, chunks: retryChunks } }
        : {}),
      elapsedMs: Date.now() - startedAt,
      ...projectAsrFailureSummary(readAsrFailureSummary(hostResult))
    });
  }
  return merged;
}
