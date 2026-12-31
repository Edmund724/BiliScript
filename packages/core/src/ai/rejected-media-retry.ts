import { isAbortNamedError, isAbortedMarkerError } from "../shared/error-helpers.js";
import { isHostPermissionGateError } from "../shared/host-permission-errors.js";
import { createLruCache } from "../shared/lru-cache.js";
import { fnv1a32 } from "../shared/text-primitives.js";
import { classifyBudgetError } from "./output-budget.js";
import type { ChatMessage, ChatMessagePart, ImagePart, UserChatMessage } from "./types.js";
import { isAgenticMediaProcessingUnsupportedError } from "./youtube-native-video.js";

export const REJECTED_MEDIA_PLACEHOLDER = "[该视频帧/图片因上游模型不支持或超限已跳过，原时间点/描述见上下文]";

export const REJECTED_MEDIA_RETRY_NOTICE = "部分视频帧或图片被上游拒绝或超限，已跳过并重试";

const REJECTED_MEDIA_CACHE_MAX_ENTRIES = 512;
const ACCEPTED_MEDIA_CACHE_MAX_ENTRIES = 512;
const MEDIA_COUNT_LIMIT_CACHE_MAX_ENTRIES = 256;
const MIN_LEARNED_MEDIA_LIMIT = 1;
const MAX_LEARNED_MEDIA_LIMIT = 1000;

export interface RejectedMediaScope {
  providerId?: unknown;
  protocol?: unknown;
  baseUrl?: unknown;
  model?: unknown;
}

export type RejectedMediaErrorKind = "none" | "media-rejected" | "media-limit";

export interface AppliedMediaGuards {
  messages: ChatMessage[];
  strippedCount: number;
  strippedFingerprints: string[];
  trimmedCount: number;
  remainingFingerprints: string[];
  hasMedia: boolean;
}

export interface StripMediaResult {
  messages: ChatMessage[];
  stripped: boolean;
  fingerprint: string | null;
  remainingFingerprints: string[];
}

export interface TrimMediaResult {
  messages: ChatMessage[];
  trimmedCount: number;
  remainingFingerprints: string[];
}

export interface RejectedMediaRetryOptions<T> {
  scope: RejectedMediaScope;
  messages: ChatMessage[];
  hasEmittedOutput?: () => boolean;
  run: (messages: ChatMessage[]) => Promise<T>;
  onNotice?: (notice: string) => void;
}

interface ImageSlot {
  messageIndex: number;
  source: "images" | "parts";
  itemIndex: number;
  fingerprint: string;
}

const rejectedMediaCache = createLruCache<string, true>(REJECTED_MEDIA_CACHE_MAX_ENTRIES);
const acceptedMediaCache = createLruCache<string, true>(ACCEPTED_MEDIA_CACHE_MAX_ENTRIES);
const learnedMediaCountLimit = createLruCache<string, number>(MEDIA_COUNT_LIMIT_CACHE_MAX_ENTRIES);

const HTTP_STATUS_RE = /^HTTP\s+(\d{3})\b/i;

const AUTH_OR_QUOTA_ERROR_RE =
  /(unauthorized|invalid_api_key|api key|authentication|forbidden|insufficient_quota|quota|billing|balance|payment required|rate limit)/i;

const MEDIA_PARAM_ERROR_RE = /\bmedia_(?:resolution|processing)\b/i;

const MEDIA_KEYWORD_RE =
  /(?:\b(?:images?|image_url|input_image|img|pictures?|photos?|media|frames?|inline_data|inlinedata|vision|multimodal|base64)\b|图片|图像|视频帧|媒体|多模态|视觉)/i;

const MEDIA_LIMIT_RE =
  /(?:\b(?:too many|exceed\w*|limit\w*|maximum|max|size|too large|payload|entity too large|at most|no more than|up to|over\s+\d+)\b|数量|上限|超过|超出|过大|体积|最多|不超过)/i;

const MEDIA_REJECT_RE =
  /(?:\b(?:unsupported|not support\w*|doesn'?t support|does not support|invalid|corrupt\w*|malformed|cannot (?:be )?(?:decode|read|process|parse|load|open)|unable to (?:decode|read|process|parse|load|open)|could not (?:decode|read|process|parse|load|open)|failed to (?:decode|read|process|parse|load|open)|bad|unrecognized|not valid|format|mime|resolution|dimensions?|too small|too large|exceed\w*|rejected|not allowed)\b|不支持|无效|无法(?:解析|解码|读取|处理)|损坏|格式|分辨率|尺寸|拒绝|超限|过大)/i;

const MEDIA_COUNT_LIMIT_PATTERNS: readonly RegExp[] = [
  /\b(?:at most|maximum(?: of)?|max(?:imum)?|up to|no more than|limit(?:ed)? to|exceed(?:s|ed)?(?: the)?(?: max(?:imum)?)?)\s+(\d+)\s+(?:images?|imgs?|pictures?|photos?|frames?|attachments?|media)\b/i,
  /\b(?:too many|max(?:imum)? number of)\s+(?:images?|imgs?|pictures?|photos?|frames?|media)\b.{0,24}?\b(?:max(?:imum)?|limit|at most|no more than|allowed|is|of)\s*[:=]?\s*(\d+)\b/i,
  /\b(?:images?|imgs?|pictures?|photos?|media)\b.{0,30}?\b(?:limit|maximum|max)\s*(?:of|is|:|=)?\s*(\d+)\b/i,
  /(?:最多|至多|上限|不超过|超过)(?:支持|允许|上传|发送|携带|包含|传|为|是)?\s*(\d+)\s*(?:张|幅|个)?(?:图片|图像|帧|媒体)/,
  /(?:图片|图像|帧|媒体)(?:数量)?(?:上限|最多|不超过|超过)\s*(?:为|是|:|：)?\s*(\d+)/
];

function normalizeBaseUrl(value: unknown): string {
  return String(value ?? "").trim().replace(/\/+$/, "");
}

function resolveProviderKey(scope: RejectedMediaScope): string {
  const providerId = String(scope.providerId ?? "").trim();
  if (providerId) {
    return providerId;
  }
  return `${String(scope.protocol ?? "")}|${normalizeBaseUrl(scope.baseUrl)}`;
}

function modelScopeKey(scope: RejectedMediaScope): string {
  return `${resolveProviderKey(scope)}::${String(scope.model ?? "")}`;
}

export function rejectedMediaCacheKey(scope: RejectedMediaScope, fingerprint: string): string {
  return `${modelScopeKey(scope)}::${fingerprint}`;
}

export function computeMediaFingerprint(image: ImagePart): string {
  const mime = String(image.mime ?? "");
  const data = String(image.data ?? "");
  const h1 = fnv1a32(`${mime}\0${data}`).toString(36);
  const h2 = fnv1a32(`${data.length}\0${data.slice(0, 64)}\0${data.slice(-64)}\0${mime}`).toString(36);
  return `${h1}-${h2}`;
}

export function isMediaRejected(scope: RejectedMediaScope, fingerprint: string): boolean {
  return rejectedMediaCache.get(rejectedMediaCacheKey(scope, fingerprint)) === true;
}

export function isMediaAccepted(scope: RejectedMediaScope, fingerprint: string): boolean {
  return acceptedMediaCache.get(rejectedMediaCacheKey(scope, fingerprint)) === true;
}

export function getLearnedMediaCountLimit(scope: RejectedMediaScope): number | undefined {
  return learnedMediaCountLimit.get(modelScopeKey(scope));
}

export function noteRejectedMedia(scope: RejectedMediaScope, fingerprints: readonly string[]): void {
  for (const fingerprint of fingerprints) {
    if (!fingerprint) continue;
    rejectedMediaCache.set(rejectedMediaCacheKey(scope, fingerprint), true);
  }
}

export function noteAcceptedMedia(scope: RejectedMediaScope, fingerprints: readonly string[]): void {
  for (const fingerprint of fingerprints) {
    if (!fingerprint) continue;
    acceptedMediaCache.set(rejectedMediaCacheKey(scope, fingerprint), true);
  }
}

export function noteLearnedMediaCountLimit(scope: RejectedMediaScope, limit: number): void {
  const numeric = Math.floor(Number(limit));
  if (!Number.isFinite(numeric) || numeric < MIN_LEARNED_MEDIA_LIMIT || numeric > MAX_LEARNED_MEDIA_LIMIT) {
    return;
  }
  learnedMediaCountLimit.set(modelScopeKey(scope), numeric);
}

export function resetRejectedMediaCacheForTests(): void {
  rejectedMediaCache.clear();
  acceptedMediaCache.clear();
  learnedMediaCountLimit.clear();
}

function readErrorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message ?? "");
  }
  return String(error ?? "");
}

function readErrorStatus(error: unknown, explicitStatus?: number | null): number | null {
  if (typeof explicitStatus === "number" && Number.isFinite(explicitStatus)) {
    return explicitStatus;
  }
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") {
    return error.status;
  }
  const match = HTTP_STATUS_RE.exec(readErrorText(error));
  if (!match) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractMediaCountLimit(detailOrError: unknown): number | null {
  const text = readErrorText(detailOrError);
  if (!text) {
    return null;
  }
  for (const pattern of MEDIA_COUNT_LIMIT_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isInteger(value) && value >= MIN_LEARNED_MEDIA_LIMIT && value <= MAX_LEARNED_MEDIA_LIMIT) {
      return value;
    }
  }
  return null;
}

export function classifyRejectedMediaError(
  error: unknown,
  explicitStatus?: number | null
): RejectedMediaErrorKind {
  const status = readErrorStatus(error, explicitStatus);
  if (status !== 400 && status !== 413 && status !== 422) {
    return "none";
  }
  const text = readErrorText(error);
  if (isAgenticMediaProcessingUnsupportedError(text) || MEDIA_PARAM_ERROR_RE.test(text)) {
    return "none";
  }
  if (AUTH_OR_QUOTA_ERROR_RE.test(text)) {
    return "none";
  }
  if (classifyBudgetError(text) === "output-budget-too-large") {
    return "none";
  }
  if (extractMediaCountLimit(text) !== null) {
    return "media-limit";
  }
  if (status === 413) {
    return "media-limit";
  }
  if (!text) {
    return "none";
  }
  if (MEDIA_KEYWORD_RE.test(text) && MEDIA_LIMIT_RE.test(text)) {
    return "media-limit";
  }
  if (MEDIA_KEYWORD_RE.test(text) && MEDIA_REJECT_RE.test(text)) {
    return "media-rejected";
  }
  return "none";
}

function collectImageSlots(messages: readonly ChatMessage[]): ImageSlot[] {
  const slots: ImageSlot[] = [];
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!message || message.role !== "user") {
      continue;
    }
    if (Array.isArray(message.images)) {
      for (let itemIndex = 0; itemIndex < message.images.length; itemIndex += 1) {
        const image = message.images[itemIndex];
        if (!image) continue;
        slots.push({
          messageIndex,
          source: "images",
          itemIndex,
          fingerprint: computeMediaFingerprint(image)
        });
      }
    }
    if (Array.isArray(message.parts)) {
      for (let itemIndex = 0; itemIndex < message.parts.length; itemIndex += 1) {
        const part = message.parts[itemIndex];
        if (!part || !("inlineData" in part)) continue;
        slots.push({
          messageIndex,
          source: "parts",
          itemIndex,
          fingerprint: computeMediaFingerprint({
            mime: part.inlineData.mimeType,
            data: part.inlineData.data
          })
        });
      }
    }
  }
  return slots;
}

export function countMessageImages(messages: readonly ChatMessage[]): number {
  return collectImageSlots(messages).length;
}

function appendPlaceholder(content: string): string {
  return content ? `${content}\n${REJECTED_MEDIA_PLACEHOLDER}` : REJECTED_MEDIA_PLACEHOLDER;
}

function applySlotRemovals(messages: readonly ChatMessage[], removals: readonly ImageSlot[]): ChatMessage[] {
  if (removals.length === 0) {
    return messages.slice();
  }
  const removedImagesByMsg = new Map<number, Set<number>>();
  const removedPartsByMsg = new Map<number, Set<number>>();
  for (const slot of removals) {
    const target = slot.source === "images" ? removedImagesByMsg : removedPartsByMsg;
    let indices = target.get(slot.messageIndex);
    if (!indices) {
      indices = new Set<number>();
      target.set(slot.messageIndex, indices);
    }
    indices.add(slot.itemIndex);
  }

  return messages.map((message, index) => {
    if (message.role !== "user") {
      return message;
    }
    const imageRemovals = removedImagesByMsg.get(index);
    const partRemovals = removedPartsByMsg.get(index);
    if (!imageRemovals && !partRemovals) {
      return message;
    }
    const next: UserChatMessage = {
      ...message,
      content: appendPlaceholder(message.content)
    };
    if (imageRemovals && Array.isArray(message.images)) {
      const keptImages = message.images.filter((_, itemIndex) => !imageRemovals.has(itemIndex));
      if (keptImages.length > 0) {
        next.images = keptImages;
      } else {
        delete next.images;
      }
    }
    if (partRemovals && Array.isArray(message.parts)) {
      const nextParts: ChatMessagePart[] = message.parts.map((part, itemIndex) =>
        partRemovals.has(itemIndex) ? { text: REJECTED_MEDIA_PLACEHOLDER } : part
      );
      next.parts = nextParts;
    }
    return next;
  });
}

export function applyRejectedMediaGuards(
  scope: RejectedMediaScope,
  messages: readonly ChatMessage[]
): AppliedMediaGuards {
  const slots = collectImageSlots(messages);
  if (slots.length === 0) {
    return {
      messages: messages.slice(),
      strippedCount: 0,
      strippedFingerprints: [],
      trimmedCount: 0,
      remainingFingerprints: [],
      hasMedia: false
    };
  }

  const removals: ImageSlot[] = [];
  const strippedFingerprints: string[] = [];
  const surviving: ImageSlot[] = [];
  for (const slot of slots) {
    if (isMediaRejected(scope, slot.fingerprint)) {
      removals.push(slot);
      strippedFingerprints.push(slot.fingerprint);
    } else {
      surviving.push(slot);
    }
  }

  let trimmedCount = 0;
  const limit = getLearnedMediaCountLimit(scope);
  if (limit !== undefined && surviving.length > limit) {
    trimmedCount = surviving.length - limit;
    const trimmedSlots = surviving.splice(0, trimmedCount);
    removals.push(...trimmedSlots);
  }

  const nextMessages = removals.length > 0 ? applySlotRemovals(messages, removals) : messages.slice();
  return {
    messages: nextMessages,
    strippedCount: strippedFingerprints.length,
    strippedFingerprints,
    trimmedCount,
    remainingFingerprints: surviving.map((slot) => slot.fingerprint),
    hasMedia: surviving.length > 0
  };
}

export function stripLatestUnacceptedImage(
  scope: RejectedMediaScope,
  messages: readonly ChatMessage[]
): StripMediaResult {
  const slots = collectImageSlots(messages);
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const slot = slots[i];
    if (!slot || isMediaAccepted(scope, slot.fingerprint)) {
      continue;
    }
    const remainingFingerprints = slots
      .filter((_, index) => index !== i)
      .map((item) => item.fingerprint);
    return {
      messages: applySlotRemovals(messages, [slot]),
      stripped: true,
      fingerprint: slot.fingerprint,
      remainingFingerprints
    };
  }
  return {
    messages: messages.slice(),
    stripped: false,
    fingerprint: null,
    remainingFingerprints: slots.map((slot) => slot.fingerprint)
  };
}

export function trimImagesToLimit(
  messages: readonly ChatMessage[],
  maxImages: number
): TrimMediaResult {
  const slots = collectImageSlots(messages);
  const limit = Math.max(0, Math.floor(maxImages));
  if (slots.length <= limit) {
    return {
      messages: messages.slice(),
      trimmedCount: 0,
      remainingFingerprints: slots.map((slot) => slot.fingerprint)
    };
  }
  const removeCount = slots.length - limit;
  const removals = slots.slice(0, removeCount);
  const remaining = slots.slice(removeCount);
  return {
    messages: applySlotRemovals(messages, removals),
    trimmedCount: removeCount,
    remainingFingerprints: remaining.map((slot) => slot.fingerprint)
  };
}

function isTerminalError(error: unknown): boolean {
  return isAbortedMarkerError(error) || isAbortNamedError(error) || isHostPermissionGateError(error);
}

export async function withRejectedMediaRetry<T>({
  scope,
  messages,
  hasEmittedOutput,
  run,
  onNotice
}: RejectedMediaRetryOptions<T>): Promise<T> {
  const guarded = applyRejectedMediaGuards(scope, messages);
  try {
    const result = await run(guarded.messages);
    if (guarded.remainingFingerprints.length > 0) {
      noteAcceptedMedia(scope, guarded.remainingFingerprints);
    }
    return result;
  } catch (initialError) {
    if (!guarded.hasMedia || hasEmittedOutput?.() || isTerminalError(initialError)) {
      throw initialError;
    }
    const initialKind = classifyRejectedMediaError(initialError);
    if (initialKind === "none") {
      throw initialError;
    }
    const initialLimit = extractMediaCountLimit(initialError);
    if (initialLimit !== null) {
      noteLearnedMediaCountLimit(scope, initialLimit);
    }

    const canTrimDirectly =
      initialKind === "media-limit" &&
      initialLimit !== null &&
      guarded.remainingFingerprints.length > initialLimit;
    let shouldTryLimitTrim = initialKind === "media-limit";
    let emittedNotice = false;

    if (!canTrimDirectly) {
      const retry1 = stripLatestUnacceptedImage(scope, guarded.messages);
      if (retry1.stripped) {
        onNotice?.(REJECTED_MEDIA_RETRY_NOTICE);
        emittedNotice = true;
        try {
          const result = await run(retry1.messages);
          if (initialKind === "media-rejected" && retry1.fingerprint) {
            noteRejectedMedia(scope, [retry1.fingerprint]);
          }
          if (retry1.remainingFingerprints.length > 0) {
            noteAcceptedMedia(scope, retry1.remainingFingerprints);
          }
          return result;
        } catch (retry1Error) {
          if (isTerminalError(retry1Error) || hasEmittedOutput?.()) {
            throw isTerminalError(retry1Error) ? retry1Error : initialError;
          }
          const retry1Kind = classifyRejectedMediaError(retry1Error);
          if (retry1Kind === "none") {
            throw initialError;
          }
          const retry1Limit = extractMediaCountLimit(retry1Error);
          if (retry1Limit !== null) {
            noteLearnedMediaCountLimit(scope, retry1Limit);
          }
          if (retry1Kind !== "media-limit") {
            throw initialError;
          }
          shouldTryLimitTrim = true;
        }
      }
    }

    if (!shouldTryLimitTrim) {
      throw initialError;
    }

    const targetLimit = getLearnedMediaCountLimit(scope) ?? 1;
    const trimmed = trimImagesToLimit(guarded.messages, targetLimit);
    if (trimmed.trimmedCount === 0) {
      throw initialError;
    }
    if (!emittedNotice) {
      onNotice?.(REJECTED_MEDIA_RETRY_NOTICE);
    }
    try {
      const result = await run(trimmed.messages);
      if (trimmed.remainingFingerprints.length > 0) {
        noteAcceptedMedia(scope, trimmed.remainingFingerprints);
      }
      return result;
    } catch (retry2Error) {
      if (isTerminalError(retry2Error)) {
        throw retry2Error;
      }
      throw initialError;
    }
  }
}
