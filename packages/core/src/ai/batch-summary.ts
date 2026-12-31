import type { BiliDirectoryPart, BiliDirectorySource } from "../bilibili/part-directory.js";
import {
  computeCurrentClipSignature,
  extractBvid,
  extractPageIndexFromUrl,
  extractVideoId
} from "../bilibili/video-id-shared.js";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "../settings/current-default-prompts.js";
import { shouldAutoTranscribeOnDemand } from "../settings/validators.js";
import { detectSiteFromUrl, type SiteId } from "../shared/site.js";

export type BatchSummaryStatus = "idle" | "running" | "paused" | "completed" | "stopped";

export type BatchItemStage =
  | "loading-context"
  | "transcribing"
  | "summarizing"
  | "saving"
  | "advancing";

export type BatchItemOutcome = "success" | "skipped" | "failed";

export type BatchExistingSummaryPolicy = "skip" | "regenerate" | "overwrite";

export type BatchSkipReason = "existing-summary" | "no-subtitle-skipped" | "asr-manual-only";

export type BatchStopReason =
  | "max-count"
  | "stop-bvid"
  | "no-next-video"
  | "advance-timeout"
  | "retry-complete"
  | "queue-complete"
  | "loop-detected"
  | "user-stopped";

export interface BatchSummaryConfig {
  readonly prompt: string;
  readonly maxCount: number | null;
  readonly stopBvid: string | null;
  readonly existingSummaryPolicy: BatchExistingSummaryPolicy;
  readonly skipNoSubtitle: boolean;
}

export interface BatchSummaryConfigInput {
  prompt?: unknown;
  maxCount?: unknown;
  stopBvid?: unknown;
  existingSummaryPolicy?: unknown;
  skipNoSubtitle?: unknown;
}

export interface BatchVideoDescriptor {
  readonly site?: SiteId;
  readonly bvid?: string;
  readonly aid?: string;
  readonly cid?: string;
  readonly pageIndex?: number;
  readonly signature?: string;
  readonly title?: string;
  readonly url?: string;
}

export interface BatchCurrentItem {
  readonly videoKey: string;
  readonly bvid: string;
  readonly pageIndex: number;
  readonly title: string;
  readonly url: string;
  readonly stage: BatchItemStage;
}

export interface BatchSummaryItem {
  readonly videoKey: string;
  readonly bvid: string;
  readonly pageIndex: number;
  readonly title: string;
  readonly url: string;
  readonly outcome: BatchItemOutcome;
  readonly reason?: string;
  readonly conversationId?: string;
}

export interface BatchSummarySnapshot {
  readonly background?: {
    readonly id: string;
    readonly total: number;
    readonly waiting: readonly string[];
    readonly confirmation?: string;
    readonly notice?: string;
  };
  readonly status: BatchSummaryStatus;
  readonly config: BatchSummaryConfig;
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

export interface BatchRetryPlan {
  readonly config: BatchSummaryConfig;
  readonly items: readonly BatchSummaryItem[];
  readonly indices: readonly number[];
}

export const BATCH_STOP_REASON_LABELS: Readonly<Record<BatchStopReason, string>> = Object.freeze({
  "max-count": "已达到次数上限",
  "stop-bvid": "已完成至截止视频",
  "no-next-video": "已到列表末尾（无下一集）",
  "advance-timeout": "切集超时未跳转",
  "retry-complete": "失败项重试结束",
  "queue-complete": "后台总结已完成",
  "loop-detected": "检测到列表循环，已自动停止",
  "user-stopped": "已手动停止"
});

export const BATCH_STAGE_LABELS: Readonly<Record<BatchItemStage, string>> = Object.freeze({
  "loading-context": "准备字幕",
  transcribing: "语音转写中",
  summarizing: "总结中",
  saving: "保存中",
  advancing: "切换下一集"
});

const RAW_BVID_RE = /^bv([0-9A-Za-z]{6,})$/i;
const INLINE_BVID_RE = /(?:^|[^0-9A-Za-z])(bv[0-9A-Za-z]{6,})(?:$|[^0-9A-Za-z])/i;
const MAX_BATCH_COUNT = 9999;

export function parseBatchStopBvid(
  raw: unknown
): { ok: true; bvid: string | null } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { ok: true, bvid: null };
  }
  const direct = text.match(RAW_BVID_RE);
  if (direct?.[1]) {
    return { ok: true, bvid: `BV${direct[1]}` };
  }
  const fromUrl = extractBvid(text);
  if (fromUrl) {
    return { ok: true, bvid: fromUrl };
  }
  const inline = text.match(INLINE_BVID_RE);
  if (inline?.[1]) {
    return { ok: true, bvid: `BV${inline[1].slice(2)}` };
  }
  return { ok: false, error: "截止 BV 号格式无效，请输入如 BV1xx411c7mD 或完整视频链接" };
}

export function normalizeBatchExistingSummaryPolicy(
  value: unknown
): BatchExistingSummaryPolicy {
  return value === "regenerate" || value === "overwrite" ? value : "skip";
}

export function parseBatchMaxCount(
  raw: unknown
): { ok: true; maxCount: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, maxCount: null };
  }
  if (typeof raw === "string" && raw.trim() === "") {
    return { ok: true, maxCount: null };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > MAX_BATCH_COUNT) {
    return { ok: false, error: `次数上限需为 1–${MAX_BATCH_COUNT} 的整数` };
  }
  return { ok: true, maxCount: num };
}

export function validateBatchSummaryConfig(
  input: BatchSummaryConfigInput,
  fallbackPrompt: string = DEFAULT_PLAYER_AI_QUICK_PROMPT
): { ok: true; config: BatchSummaryConfig } | { ok: false; error: string } {
  const maxCountResult = parseBatchMaxCount(input.maxCount);
  if (!maxCountResult.ok) {
    return maxCountResult;
  }
  const stopBvidResult = parseBatchStopBvid(input.stopBvid);
  if (!stopBvidResult.ok) {
    return stopBvidResult;
  }
  const fallback = String(fallbackPrompt || "").trim() || DEFAULT_PLAYER_AI_QUICK_PROMPT;
  const prompt = String(input.prompt ?? "").trim() || fallback;
  return {
    ok: true,
    config: {
      prompt,
      maxCount: maxCountResult.maxCount,
      stopBvid: stopBvidResult.bvid,
      existingSummaryPolicy: normalizeBatchExistingSummaryPolicy(input.existingSummaryPolicy),
      skipNoSubtitle: Boolean(input.skipNoSubtitle)
    }
  };
}

function resolveBatchVideoSite(video: Pick<BatchVideoDescriptor, "site" | "url">): SiteId {
  return video.site === "youtube" || (!video.site && detectSiteFromUrl(video.url) === "youtube")
    ? "youtube"
    : "bilibili";
}

function resolveBatchVideoId(video: { bvid?: string; url?: string }): string {
  return String(video.bvid || "").trim() || extractVideoId(String(video.url || ""));
}

function resolveBatchPageIndex(pageIndex: unknown, url?: string): number {
  if (typeof pageIndex === "number" && Number.isInteger(pageIndex) && pageIndex >= 1) {
    return pageIndex;
  }
  return url ? extractPageIndexFromUrl(url) : 1;
}

export function buildBatchVideoKey(video: BatchVideoDescriptor): string {
  const site = resolveBatchVideoSite(video);
  const bvid = resolveBatchVideoId(video);
  const pageIndex = resolveBatchPageIndex(video.pageIndex);
  if (bvid) {
    return site === "youtube" ? `youtube:${bvid}` : `bilibili:${bvid}:p${pageIndex}`;
  }
  const cid = String(video.cid || "").trim();
  const aid = String(video.aid || "").trim();
  if (aid && cid) {
    return `${site}:av${aid}:c${cid}`;
  }
  const signature = String(video.signature || "").trim();
  if (signature) {
    return `${site}:sig:${signature}`;
  }
  const url = String(video.url || "").trim();
  return url ? `${site}:url:${url}` : `${site}:unknown`;
}

function normalizeValidVideoKey(key: unknown): string {
  const text = String(key ?? "").trim();
  if (!text || text === "unknown" || text.endsWith(":unknown")) {
    return "";
  }
  return text;
}

function isMeaningfulClipSignature(sig: string): boolean {
  const text = sig.trim();
  return Boolean(text) && !text.startsWith("|") && !text.endsWith("||") && text !== "youtube||yt";
}

export function hasIdentifiableBatchVideo(video: BatchVideoDescriptor): boolean {
  if (resolveBatchVideoId(video)) {
    return true;
  }
  if (String(video.aid || "").trim() && String(video.cid || "").trim()) {
    return true;
  }
  const sig =
    String(video.signature || "").trim() ||
    (video.url ? computeCurrentClipSignature(String(video.url)) : "");
  return isMeaningfulClipSignature(sig);
}

export function doesBatchItemMatchVideo(
  item: Pick<BatchSummaryItem, "videoKey" | "bvid" | "pageIndex" | "url">,
  video: BatchVideoDescriptor
): boolean {
  const itemSite: SiteId =
    item.videoKey.startsWith("youtube:") || detectSiteFromUrl(item.url) === "youtube"
      ? "youtube"
      : "bilibili";
  const videoSite = resolveBatchVideoSite(video);
  if (itemSite !== videoSite) {
    return false;
  }

  const itemKey = normalizeValidVideoKey(
    item.videoKey ||
      buildBatchVideoKey({
        site: itemSite,
        bvid: item.bvid,
        pageIndex: item.pageIndex,
        url: item.url
      })
  );
  const currentKey = normalizeValidVideoKey(buildBatchVideoKey(video));
  if (itemKey && currentKey && itemKey === currentKey) {
    return true;
  }

  const itemId = resolveBatchVideoId(item);
  const currentId = resolveBatchVideoId(video);
  if (itemId && currentId) {
    if (itemId !== currentId) {
      return false;
    }
    if (itemSite === "youtube") {
      return true;
    }
    const itemPage = resolveBatchPageIndex(item.pageIndex);
    const currentPage = resolveBatchPageIndex(video.pageIndex, String(video.url || ""));
    return itemPage === currentPage;
  }

  const itemSig = item.url ? computeCurrentClipSignature(item.url) : "";
  const currentSig =
    String(video.signature || "").trim() ||
    (video.url ? computeCurrentClipSignature(String(video.url)) : "");
  if (isMeaningfulClipSignature(itemSig) && isMeaningfulClipSignature(currentSig)) {
    return itemSig === currentSig;
  }

  return false;
}

export function doesVideoMatchStopBvid(
  stopBvid: string | null,
  video: { bvid?: string; url?: string }
): boolean {
  if (!stopBvid) {
    return false;
  }
  const currentBvid = String(video.bvid || "").trim() || extractBvid(String(video.url || ""));
  if (!currentBvid) {
    return false;
  }
  return currentBvid === stopBvid;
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

export interface BatchSummaryStateMachine {
  getSnapshot(): BatchSummarySnapshot;
  pendingRetry(): BatchRetryPlan | null;
  hasVisited(videoKey: string): boolean;
  previewLoadingVideo(video: BatchVideoDescriptor): BatchCurrentItem;
  beginVideo(video: BatchVideoDescriptor, stage?: BatchItemStage): BatchCurrentItem;
  setStage(stage: BatchItemStage): void;
  recordOutcome(input: {
    outcome: BatchItemOutcome;
    reason?: string;
    conversationId?: string;
    video?: BatchVideoDescriptor;
  }): BatchSummaryItem;
  shouldStopAfterLastItem(): BatchStopReason | null;
  pause(): boolean;
  resume(): boolean;
  finish(reason: BatchStopReason): BatchSummarySnapshot;
}

export function getBatchConsumedCount(
  counts: Pick<BatchSummarySnapshot, "successCount" | "failedCount">
): number {
  return counts.successCount + counts.failedCount;
}

export function createBatchSummaryStateMachine(
  config: BatchSummaryConfig,
  retry?: Pick<BatchRetryPlan, "items" | "indices">
): BatchSummaryStateMachine {
  let status: BatchSummaryStatus = "running";
  let currentItem: BatchCurrentItem | null = null;
  let stopReason: BatchStopReason | null = null;
  const items: BatchSummaryItem[] = retry ? [...retry.items] : [];
  let retried = 0;
  const visitedKeys = new Set<string>();
  let successCount = items.filter(item => item.outcome === "success").length;
  let skippedCount = items.filter(item => item.outcome === "skipped").length;
  let failedCount = items.length - successCount - skippedCount;

  function toCurrentItem(video: BatchVideoDescriptor, stage: BatchItemStage): BatchCurrentItem {
    const videoKey = buildBatchVideoKey(video);
    const bvid = String(video.bvid || "").trim() || extractVideoId(String(video.url || ""));
    const pageIndex =
      typeof video.pageIndex === "number" && Number.isInteger(video.pageIndex) && video.pageIndex >= 1
        ? video.pageIndex
        : 1;
    const title = String(video.title || "").trim() || bvid || videoKey;
    const url = String(video.url || "").trim();
    return { videoKey, bvid, pageIndex, title, url, stage };
  }

  function getSnapshot(): BatchSummarySnapshot {
    return {
      status,
      config,
      currentItem,
      items: items.slice(),
      processedCount: items.length,
      successCount,
      skippedCount,
      failedCount,
      stopReason,
      ...(retry ? { retryRemaining: retry.indices.length - retried } : {})
    };
  }

  function hasVisited(videoKey: string): boolean {
    return visitedKeys.has(videoKey);
  }

  function pendingRetry(): BatchRetryPlan | null {
    if (!retry || retried >= retry.indices.length) return null;
    return { config, items: items.slice(), indices: retry.indices.slice(retried) };
  }

  function previewLoadingVideo(video: BatchVideoDescriptor): BatchCurrentItem {
    const next = toCurrentItem(video, "loading-context");
    currentItem = next;
    return next;
  }

  function beginVideo(
    video: BatchVideoDescriptor,
    stage: BatchItemStage = "loading-context"
  ): BatchCurrentItem {
    const next = toCurrentItem(video, stage);
    visitedKeys.add(next.videoKey);
    currentItem = next;
    return next;
  }

  function setStage(stage: BatchItemStage): void {
    if (!currentItem) {
      return;
    }
    currentItem = { ...currentItem, stage };
  }

  function recordOutcome(input: {
    outcome: BatchItemOutcome;
    reason?: string;
    conversationId?: string;
    video?: BatchVideoDescriptor;
  }): BatchSummaryItem {
    const index = retry?.indices[retried];
    const base = index !== undefined ? items[index] : input.video ? toCurrentItem(input.video, "summarizing") : currentItem;
    const item: BatchSummaryItem = {
      videoKey: base?.videoKey ?? "unknown",
      bvid: base?.bvid ?? "",
      pageIndex: base?.pageIndex ?? 1,
      title: base?.title ?? "未命名视频",
      url: base?.url ?? "",
      outcome: input.outcome,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {})
    };
    visitedKeys.add(item.videoKey);
    if (index !== undefined) {
      items[index] = item;
      failedCount--;
      retried++;
    } else {
      items.push(item);
    }
    if (input.outcome === "success") {
      successCount += 1;
    } else if (input.outcome === "skipped") {
      skippedCount += 1;
    } else {
      failedCount += 1;
    }
    return item;
  }

  function shouldStopAfterLastItem(): BatchStopReason | null {
    const last = items.at(-1);
    if (last && doesVideoMatchStopBvid(config.stopBvid, last)) {
      return "stop-bvid";
    }
    if (
      config.maxCount !== null &&
      getBatchConsumedCount({ successCount, failedCount }) >= config.maxCount
    ) {
      return "max-count";
    }
    return null;
  }

  function pause(): boolean {
    if (status !== "running") {
      return false;
    }
    status = "paused";
    return true;
  }

  function resume(): boolean {
    if (status !== "paused") {
      return false;
    }
    status = "running";
    return true;
  }

  function finish(reason: BatchStopReason): BatchSummarySnapshot {
    stopReason = reason;
    status = reason === "user-stopped" ? "stopped" : "completed";
    currentItem = null;
    return getSnapshot();
  }

  return {
    getSnapshot,
    pendingRetry,
    hasVisited,
    previewLoadingVideo,
    beginVideo,
    setStage,
    recordOutcome,
    shouldStopAfterLastItem,
    pause,
    resume,
    finish
  };
}
