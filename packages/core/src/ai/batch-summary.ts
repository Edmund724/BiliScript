import type { BiliDirectoryPart, BiliDirectorySource } from "../bilibili/part-directory.js";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "../settings/current-default-prompts.js";
import { shouldAutoTranscribeOnDemand } from "../settings/validators.js";

export type BatchSummaryStatus = "running" | "paused" | "completed" | "stopped";

export type BatchItemStage =
  | "loading-context"
  | "transcribing"
  | "summarizing"
  | "saving";

export type BatchItemOutcome = "success" | "skipped" | "failed";

export type BatchExistingSummaryPolicy = "skip" | "regenerate" | "overwrite";

export type BatchSkipReason = "no-subtitle-skipped" | "asr-manual-only";

export type BatchStopReason = "retry-complete" | "queue-complete" | "user-stopped";

export interface BatchSummaryConfig {
  readonly prompt: string;
  readonly existingSummaryPolicy: BatchExistingSummaryPolicy;
  readonly skipNoSubtitle: boolean;
}

export interface BatchSummaryConfigInput {
  prompt?: unknown;
  existingSummaryPolicy?: unknown;
  skipNoSubtitle?: unknown;
}

interface BatchVideo {
  readonly title: string;
  readonly url: string;
}

export interface BatchCurrentItem extends BatchVideo {
  readonly stage: BatchItemStage;
}

export interface BatchSummaryItem extends BatchVideo {
  readonly outcome: BatchItemOutcome;
  readonly reason?: string;
  readonly conversationId?: string;
}

export interface BatchSummarySnapshot {
  readonly background: {
    readonly id: string;
    readonly total: number;
    readonly waiting: readonly string[];
    readonly confirmation?: string;
    readonly notice?: string;
  };
  readonly status: BatchSummaryStatus;
  readonly currentItem: BatchCurrentItem | null;
  readonly items: readonly BatchSummaryItem[];
  readonly processedCount: number;
  readonly successCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly stopReason: BatchStopReason | null;
  readonly retryRemaining?: number;
}

export interface BackgroundBatchPart extends BiliDirectoryPart {
  readonly videoTitle?: string;
  readonly existingSummaryId?: string;
}

export interface BatchDirectoryHost {
  getBatchVideo(): { bvid: string; cid: string; pageIndex: number; mid?: string; url: string } | null;
  loadDirectory(source: BiliDirectorySource, signal: AbortSignal): Promise<BackgroundBatchPart[]>;
  onStartBackground(config: BatchSummaryConfig, parts: BackgroundBatchPart[]): Promise<void>;
}

export const BATCH_STOP_REASON_LABELS: Readonly<Record<BatchStopReason, string>> = Object.freeze({
  "retry-complete": "失败项重试结束",
  "queue-complete": "批量总结已完成",
  "user-stopped": "已手动停止"
});

export const BATCH_STATUS_LABELS: Readonly<Record<BatchSummaryStatus, string>> = Object.freeze({
  running: "进行中",
  paused: "已暂停",
  completed: "已完成",
  stopped: "已停止"
});

export const BATCH_OUTCOME_LABELS: Readonly<Record<BatchItemOutcome, string>> = Object.freeze({
  success: "成功",
  skipped: "跳过",
  failed: "失败"
});

export const BATCH_STAGE_LABELS: Readonly<Record<BatchItemStage, string>> = Object.freeze({
  "loading-context": "准备字幕",
  transcribing: "语音转写中",
  summarizing: "总结中",
  saving: "保存中"
});

export function formatBatchProgress(snapshot: Pick<BatchSummarySnapshot, "processedCount" | "retryRemaining" | "background">): string {
  return snapshot.retryRemaining
    ? `重试剩余 ${snapshot.retryRemaining} 项`
    : `${snapshot.processedCount} / ${snapshot.background.total}`;
}

export function formatBatchStage(snapshot: Pick<BatchSummarySnapshot, "status" | "currentItem" | "background">): string {
  if (snapshot.background.confirmation) return "等待确认";
  if (snapshot.status === "paused" && !snapshot.currentItem) return "已暂停";
  return snapshot.currentItem ? BATCH_STAGE_LABELS[snapshot.currentItem.stage] : "准备中";
}

export function formatBatchCounts(
  snapshot: Pick<BatchSummarySnapshot, "successCount" | "skippedCount" | "failedCount" | "background">,
  includeWaiting = false
): string {
  const base = `成功 ${snapshot.successCount} · 跳过 ${snapshot.skippedCount} · 失败 ${snapshot.failedCount}`;
  return includeWaiting ? `${base} · 排队 ${snapshot.background.waiting.length}` : base;
}

export function resolveBatchActionLabel(snapshot: Pick<BatchSummarySnapshot, "status" | "background">): string {
  if (snapshot.background.confirmation) return "确认继续";
  return snapshot.status === "paused" ? "继续" : "暂停";
}

export function formatBatchStopLabel(snapshot: Pick<BatchSummarySnapshot, "status" | "stopReason">): string {
  if (snapshot.stopReason) return BATCH_STOP_REASON_LABELS[snapshot.stopReason];
  return snapshot.status === "stopped" ? "已停止" : "批量总结已完成";
}

export function validateBatchSummaryConfig(
  input: BatchSummaryConfigInput,
  fallbackPrompt: string = DEFAULT_PLAYER_AI_QUICK_PROMPT
): BatchSummaryConfig {
  const policy = input.existingSummaryPolicy;
  return {
    prompt: String(input.prompt ?? "").trim() || fallbackPrompt.trim() || DEFAULT_PLAYER_AI_QUICK_PROMPT,
    existingSummaryPolicy: policy === "regenerate" || policy === "overwrite" ? policy : "skip",
    skipNoSubtitle: Boolean(input.skipNoSubtitle)
  };
}

export function shouldSkipNoSubtitleInBatch(opts: {
  skipNoSubtitle: boolean;
  asrAutoFallback: unknown;
}): { skip: true; reason: BatchSkipReason } | { skip: false } {
  if (opts.skipNoSubtitle) {
    return { skip: true, reason: "no-subtitle-skipped" };
  }
  if (!shouldAutoTranscribeOnDemand(opts.asrAutoFallback)) {
    return { skip: true, reason: "asr-manual-only" };
  }
  return { skip: false };
}
