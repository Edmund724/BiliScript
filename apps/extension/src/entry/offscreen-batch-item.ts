import {
  shouldSkipNoSubtitleInBatch,
  type BackgroundBatchPart, type BatchItemStage, type BatchSummaryConfig, type BatchSummaryItem
} from "@biliscript/core/ai/batch-summary";
import type { ChatEventSink } from "@biliscript/core/ai/chat-protocol";
import {
  buildAiContextRef, buildContextKey, buildConversationTitle, hasCompletedSummaryTurn, normalizeConversations
} from "@biliscript/core/ai/conversation";
import {
  isReplaceableSummary, type ChatSessionAssistantMessage, type ChatSessionMessage, type SummaryReplacementCandidate
} from "@biliscript/core/ai/conversation-types";
import type { AiContext, AiProvider, SubtitleBodyItem } from "@biliscript/core/ai/types";
import { fetchBiliDanmakuResult } from "@biliscript/core/bilibili/danmaku";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { fetchHotCommentsResultJson } from "@biliscript/core/bilibili/hot-comments";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import { fetchBiliTargetUnit, type ResolvedBiliTargetUnit } from "@biliscript/core/bilibili/video-api";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { computeContextStateSignature, createReaderContextPayload } from "@biliscript/core/settings/context-payload";
import type { Settings } from "@biliscript/core/settings/defaults";
import { resolveChatThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import { classifyFailure, failureLabel } from "@biliscript/core/shared/fallback-policy";
import { parseDescriptionChapters } from "@biliscript/core/subtitle/chapters";
import { bgFetchJson, fetchDanmakuSegmentBytes } from "../bilibili/bg-transport.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { resolveAuthorizedAiProvider, TurnSession, type AttachOffscreenChatPortDeps } from "./offscreen-chat-port.js";
import { readLinkedSubtitles, transcriptionFailure, type LinkedVideoTranscriber } from "./offscreen-linked-video.js";

interface BackgroundItemInput {
  retry?: boolean;
  part: BackgroundBatchPart;
  config: BatchSummaryConfig;
  providerId: string;
  model: string;
  conversationId: string;
  signal: AbortSignal;
  stage(stage: BatchItemStage): Promise<void>;
  approve(message: string): Promise<boolean>;
  transcribe: LinkedVideoTranscriber;
  chat: AttachOffscreenChatPortDeps;
}

async function summaryHistory(
  parts: readonly BackgroundBatchPart[], signal: AbortSignal, collectReplacements: boolean
) {
  signal.throwIfAborted();
  const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "list-conversation-metas" });
  if (!response?.ok || !("conversationMetas" in response)) throw new Error("读取总结历史失败，请重试。");
  const keys = new Map(parts.map(part => [buildContextKey(part), part.bvid + ":" + part.cid]));
  const completed = new Map<string, string>();
  const replacements: SummaryReplacementCandidate[] = [];
  for (const meta of response.conversationMetas) {
    const key = keys.get(meta.contextKey);
    if (!key || meta.kind !== "chat" || !meta.isVideoContext || meta.messageCount < 2 ||
        (!collectReplacements && completed.has(key))) continue;
    signal.throwIfAborted();
    const result = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-conversation", id: meta.id });
    if (!result?.ok || !("conversation" in result)) throw new Error("读取已有总结失败，请重试。");
    const raw = result.conversation;
    if (!raw || raw.contextKey !== meta.contextKey || raw.updatedAt !== meta.updatedAt) continue;
    const item = normalizeConversations([raw])[0];
    if (!item || item.kind !== "chat") continue;
    if (!completed.has(key) && hasCompletedSummaryTurn(item.messages)) completed.set(key, item.id);
    if (collectReplacements && isReplaceableSummary({ kind: item.kind, messages: raw.messages ?? [] })) {
      replacements.push({ id: meta.id, updatedAt: meta.updatedAt });
    }
  }
  signal.throwIfAborted();
  return { completed, replacements };
}

export async function findBatchSummaries(parts: readonly BackgroundBatchPart[], signal: AbortSignal) {
  return (await summaryHistory(parts, signal, false)).completed;
}

async function buildBatchContext(
  unit: ResolvedBiliTargetUnit, subtitleBody: SubtitleBodyItem[], settings: Settings,
  transport: JsonTransport, signal: AbortSignal
) {
  const { storageBvid: bvid, cid, aid, duration, meta, pageCount, pageIndex, pageTitle } = unit;
  const url = buildCanonicalVideoUrl(bvid, pageIndex, "bilibili");
  const payload = createReaderContextPayload({
    clip: {
      ...meta, site: "bilibili", bvid, cid, aid, pageCount, pageIndex, pageTitle, videoDuration: duration,
      subtitleBody, subtitleFetchState: "ready", chapters: parseDescriptionChapters(meta.description, { pageIndex, pageCount })
    },
    settings, url
  });
  const author = meta.authorMid ? { authorMid: meta.authorMid } : {};
  const [comments, danmaku] = await Promise.all([
    payload.summaryIncludeComments
      ? fetchHotCommentsResultJson(transport, aid, 20, { ...author, includeHighLikedReplies: true }) : undefined,
    payload.summaryIncludeDanmaku
      ? fetchBiliDanmakuResult({ cid, durationSeconds: duration, ...author, signal }, { fetchSegmentBytes: fetchDanmakuSegmentBytes })
      : undefined
  ]);
  const context = {
    ...payload, url, videoDescription: meta.description, isVideoContext: true,
    signature: computeContextStateSignature(payload),
    aiSystemPrompt: settings.aiSystemPrompt, suggestQuestions: settings.autoGenerateQuestions,
    ...(comments ? { hotComments: comments.comments, hotCommentsStatus: comments.status,
      hotCommentsError: comments.error ?? "", hotCommentsDisabled: comments.disabled === true } : {}),
    ...(danmaku ? { danmakuDigest: danmaku.digest, danmakuStatus: danmaku.status, danmakuError: danmaku.error ?? "" } : {})
  } satisfies AiContext;
  return context;
}

async function generateAnswer(
  input: BackgroundItemInput, provider: AiProvider, settings: Settings, context: AiContext
) {
  const { signal, chat, conversationId, config } = input;
  const run = await chat.loadLadder().catch(() => { throw new Error("加载总结模块失败，请重新打开扩展。"); });
  signal.throwIfAborted();
  await input.stage("summarizing");
  signal.throwIfAborted();
  const turn = new TurnSession(chat.streamIdleTimeoutMs).begin();
  const prompt = config.prompt;
  const messages: ChatSessionMessage[] = [{ role: "user", content: prompt, contextKey: buildContextKey(context) }];
  const answer: ChatSessionAssistantMessage = { role: "assistant", content: "", turnKind: "player-ai" };
  let failure = "";
  let done = false;
  const port: ChatEventSink = {
    postMessage(event) {
      switch (event.type) {
        case "token": answer.content += event.data; break;
        case "token-batch": answer.content += event.data.join(""); break;
        case "reasoning": answer.thinking = (answer.thinking ?? "") + event.data; break;
        case "stream-reset":
          answer.content = "";
          delete answer.thinking;
          messages.length = 1;
          break;
        case "tool-turn":
          for (const msg of event.messages) {
            if (msg.role === "assistant" || msg.role === "tool") messages.push(msg);
          }
          break;
        case "notice":
          if (event.code === "truncated") failure = "模型输出被截断，请调整输出上限后重试。";
          break;
        case "error": failure = modelFailure(event.error); break;
        case "stopped": failure = "已取消总结。"; break;
        case "done":
          done = true;
          if (event.questions?.length) answer.questions = event.questions;
          break;
        case "community-fetch-cancel": case "community-fetch-request": case "compact-history-result":
        case "cost-guard": case "note-tool-cancel": case "note-tool-request":
        case "player-control-cancel": case "player-control-request": case "steer-request": case "steer-accepted":
        case "tool-approval-cancel": case "tool-approval-request": case "tool-status":
        case "video-frame-cancel": case "video-frame-request":
          break;
        default: event satisfies never;
      }
    }
  };
  turn.armIdleTimeout(port);
  try {
    const result = await run({
      msg: { context, prompt, turnKind: "player-ai", conversationId, thinkingLevel: resolveChatThinkingLevel(settings.chatThinkingLevel) },
      provider, signal: AbortSignal.any([signal, turn.signal]), port
    }, {
      askCostGuard: (_, message) => input.approve(message),
      onActivity: () => turn.armIdleTimeout(port),
      pauseIdleTimeout: () => turn.pauseIdleTimeout()
    }).catch(error => {
      signal.throwIfAborted();
      throw new Error(failure || modelFailure(error));
    });
    signal.throwIfAborted();
    if (failure || !done || !answer.content.trim()) throw new Error(failure || "模型未返回完整总结，请重试。");
    messages.push(answer);
    return { messages, ...result };
  } finally {
    turn.finish();
  }
}

function modelFailure(error: unknown) {
  return `模型${failureLabel(classifyFailure(error))}，请检查平台配置和用量后重试。`;
}

export async function runBackgroundItem(
  input: BackgroundItemInput
): Promise<Pick<BatchSummaryItem, "outcome" | "reason" | "conversationId">> {
  const { part, config, providerId, model, conversationId, signal } = input;
  signal.throwIfAborted();
  if (part.blocked) return { outcome: "skipped", reason: "视频受限" };
  const overwrite = config.existingSummaryPolicy === "overwrite";
  const history = config.existingSummaryPolicy === "regenerate" ? null : await summaryHistory([part], signal, overwrite);
  const existing = history?.completed.get(part.bvid + ":" + part.cid);
  if (existing && !overwrite) return { outcome: "skipped", reason: "已有总结已跳过", conversationId: existing };
  const transport: JsonTransport = (url, options) => bgFetchJson(url, {
    ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal
  });
  const parsed = parseBiliTargetInput(part.bvid);
  if (!parsed.ok || (parsed.target.kind !== "ugc" && parsed.target.kind !== "cheese")) {
    throw new Error("批量总结仅支持普通投稿和课程，请重新选择视频。");
  }
  const { target } = parsed;
  const unit = await fetchBiliTargetUnit(transport, target, target.kind === "ugc" ? { pageIndex: part.pageIndex } : {})
    .catch(() => {
      signal.throwIfAborted();
      throw new Error("读取视频信息失败，请检查播放权限后重试。");
    });
  signal.throwIfAborted();
  const matchesPage = target.kind === "cheese"
    ? unit.page?.cid === part.cid
    : unit.realBvid === part.bvid && (unit.page !== null || part.pageIndex === 1);
  if (!matchesPage || unit.contentKind !== target.kind || unit.storageBvid !== part.bvid ||
      unit.cid !== part.cid || unit.pageIndex !== part.pageIndex) {
    throw new Error("视频目录已变更，请重新选择视频。");
  }
  if (unit.isPreview || unit.meta.upowerBlocked) return { outcome: "skipped", reason: "视频受限" };
  const response = await sendRuntimeMessagePromise({ type: "get-settings" });
  if (!response.ok) throw new Error("无法读取总结设置，请重新打开扩展。");
  const settings = response.settings;
  const track = await readLinkedSubtitles(unit, transport, signal, {
    async getPageRecord(bvid, cid) {
      const page = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-page", bvid, cid });
      if (!page?.ok || !("page" in page)) throw new Error("读取字幕缓存失败。");
      return page.page;
    },
    async putRawTrack(input) {
      const saved = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "put-raw", ...input });
      if (!saved?.ok || !("evictedIds" in saved)) throw new Error("保存字幕缓存失败。");
      return { ok: true, evictedIds: saved.evictedIds };
    }
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error("读取字幕失败，请检查网络和视频访问权限后重试。");
  });
  signal.throwIfAborted();
  if (!track) {
    const skip = shouldSkipNoSubtitleInBatch({ skipNoSubtitle: config.skipNoSubtitle, asrAutoFallback: settings.asrAutoFallback });
    if (skip.skip) return { outcome: "skipped", reason: skip.reason === "asr-manual-only" ? "手动转写策略，已跳过" : "无字幕已跳过" };
  }
  const resolved = await resolveAuthorizedAiProvider({ providerId, model, sessionId: conversationId });
  signal.throwIfAborted();
  if (!resolved.ok) throw new Error("模型平台不可用，请检查平台配置和域名授权。");
  let body = track?.items;
  if (!body) {
    await input.stage("transcribing");
    signal.throwIfAborted();
    body = await input.transcribe({ unit, signal, transport, onNotice() {}, batchRetry: input.retry === true }).catch(error => {
      signal.throwIfAborted();
      throw new Error(transcriptionFailure(error));
    });
  }
  signal.throwIfAborted();
  if (!body.length) throw new Error("未取得可用字幕。");
  const context = await buildBatchContext(unit, body, settings, transport, signal).catch(() => {
    signal.throwIfAborted();
    throw new Error("读取视频上下文失败，请重试。");
  });
  const answer = await generateAnswer(input, resolved.provider, settings, context);
  await input.stage("saving");
  signal.throwIfAborted();
  const now = Date.now();
  const saved = await sendRuntimeMessagePromise({
    type: "subtitle-cache", op: "upsert-conversation-atomic", backgroundBatch: true, maxCount: settings.chatHistoryMaxCount,
    conversation: {
      id: conversationId, kind: "chat", title: buildConversationTitle(context),
      contextKey: buildContextKey(context), contextTitle: context.title, contextUrl: context.url,
      contextRef: buildAiContextRef(context), isVideoContext: true, createdAt: now, updatedAt: now,
      ...answer, ...(context.danmakuDigest ? { danmakuDigest: context.danmakuDigest } : {})
    },
    ...(overwrite && history ? { replaceSummaries: history.replacements } : {})
  });
  if (!saved.ok || !saved.handled) throw new Error("总结未保存，请检查本机空间和历史条数上限。");
  return { outcome: "success", conversationId };
}
