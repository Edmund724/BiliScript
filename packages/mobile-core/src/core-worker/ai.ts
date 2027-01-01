import { runOverviewAnalysis } from "@biliscript/core/ai/analysis-orchestrate";
import { isIncompleteOverview } from "@biliscript/core/ai/analysis-validate";
import { describeProvider, diagnostic, diagnosticHttp, taskFailure, taskRetry } from "./diagnostics";
import type { ChatPortMessage, ChatSearchSource, ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import { buildClipOverviewIdentity } from "@biliscript/core/ai/l1-chapter-index";
import { runConversationCompaction, runLadderChat } from "@biliscript/core/ai/ladder";
import { isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import { formatDanmakuCoverageNotice } from "@biliscript/core/shared/community-notice";
import type { AiContext, DanmakuDigest, ResolvedAiProvider } from "@biliscript/core/ai/types";
import { formatBiliChatPrompt } from "@biliscript/core/bilibili/chat-input";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { resolveOverviewDeepThinkingLevel } from "@biliscript/core/ai/overview-thinking";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import { OVERVIEW_THINKING_LEVEL, normalizeThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import {
  compactDanmakuDigest,
  isReusableDanmakuDigest
} from "@biliscript/core/shared/danmaku-digest";
import { resolveOverviewConfigFromSettings } from "@biliscript/core/shared/overview-sections";
import { isRecord } from "@biliscript/core/shared/record";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import type { ReaderStreamChatEvent, ReaderTask, ReaderTaskEvent } from "./host-contracts";
import { clipLocks, danmakuCache } from "./storage";
import { createAiCache } from "./ai-cache";
import { communityTools, webSearch, type SearchConfig } from "./ai-tools";
import {
  createBiliChatTools,
  type BiliChatToolsAuthPort,
  type BiliChatToolsHttpPort
} from "./bili-chat-tools";
import {
  isGeneralMainStreamId,
  type ChatSessionMessage
} from "@biliscript/core/ai/conversation-types";
import {
  findLatestSegmentId,
  restoreGeneralSegments
} from "@biliscript/core/ai/general-stream";
import {
  createGeneralHistoryTools,
  createPersonalMemoryTool,
  precheckGeneralHistory,
  precheckIndexedGeneralHistory
} from "@biliscript/core/ai/general-recall";
import type { ToolStatusPayload } from "@biliscript/core/ai/tool-loop";
import { normalizePersonalMemories } from "@biliscript/core/settings/personal-memory";
import { readPersonalMemories, savePersonalMemories } from "./settings";
import {
  generalHistory, generalSource, hasGeneralIndex, hasGeneralStore, prepareGeneralMessages, prepareGeneralTurn,
  readGeneralSegment, updateGeneralIndex
} from "./general-history";
import { createHistory, GENERAL_CHAT_CONTEXT_KEY } from "./history";
import { readGenerated } from "./public-reader";
import { partSearchTools } from "./part-search";
import { subtitleIndexStore } from "./subtitle-index";
import { formatDisplayedOverview } from "./video-questions";

declare function __aiEvent(json: string): void;
declare function __aiWaitForSummary(): Promise<void>;
declare function __aiTakeSteers(): Promise<string>;
declare function __aiTranscribe(request: string): Promise<string>;
declare function __aiVideoTranscript(request: string): Promise<string>;

type GenerationTask = Extract<ReaderTask, { kind: "overview" | "chat" }>;

export interface GenerationConfig {
  settings: Partial<KnownSettings>;
  provider: ResolvedAiProvider;
  searchProviders: SearchConfig[];
}

let active: AbortController | undefined;

export function abortGeneration() {
  active?.abort();
}

type ChatTask = Extract<ReaderTask, { kind: "chat" }>;

export async function compactConversation(
  this: { http: HttpStreamPort },
  task: Pick<ChatTask, "clipKey" | "conversationId" | "budgetState" | "activeSegmentId">,
  config: GenerationConfig,
  mode: "manual" | "background"
) {
  const main = isGeneralMainStreamId(task.conversationId);
  const row = main && hasGeneralStore()
    ? readGeneralSegment(task.activeSegmentId ?? null)
    : await createHistory().loadConversation(task.clipKey, task.conversationId);
  if (!row) return null;
  const messages = main ? restoreGeneralSegments(row.messages) : row.messages;
  const segmentId = main ? task.activeSegmentId ?? findLatestSegmentId(messages) : undefined;
  if (main && !segmentId) return null;
  const { history, summaryAnchor } = segmentId
    ? generalHistory(messages, segmentId, row.summaryAnchor)
    : { history: messages, summaryAnchor: row.summaryAnchor };
  return runConversationCompaction({
    provider: config.provider,
    history,
    ...(segmentId ? { segmentId } : {}),
    ...(summaryAnchor ? { summaryAnchor } : {}),
    conversationId: task.conversationId,
    ...(task.budgetState ? { budgetState: task.budgetState } : {}),
    http: this.http,
    mode
  });
}

function chatEvent(message: ChatPortMessage): ReaderStreamChatEvent | undefined {
  switch (message.type) {
    case "token-batch":
      return { type: "token", data: message.data.join("") };
    case "token":
    case "reasoning":
    case "notice":
    case "stream-reset":
    case "done":
      return message;
    case "tool-status": {
      const toolName =
        message.tool === "custom_tool"
          ? (message.toolName || "custom_tool")
          : (message.tool ?? "web_search");
      const query = message.query ?? "";
      if (message.status === "searching") {
        return {
          type: "tool-call",
          ...(message.callId ? { id: message.callId } : {}),
          name: toolName,
          args: { query },
          status: "searching"
        };
      }
      const sources: ChatSearchSource[] =
        "sources" in message && Array.isArray(message.sources) ? message.sources : [];
      const resultCount =
        "resultCount" in message && typeof message.resultCount === "number" ? message.resultCount : undefined;
      return {
        type: "tool-result",
        ...(message.callId ? { id: message.callId } : {}),
        name: toolName,
        query,
        status: message.status,
        ...(resultCount !== undefined ? { resultCount } : {}),
        sources
      };
    }
    case "tool-turn":
      return { type: "tool-turn", messages: message.messages };
    case "stopped":
      diagnostic("ignore");
      throw new Error(message.reason);
    case "error":
      throw new Error(message.error);
    default:
      return;
  }
}

export async function generate(
  this: {
    http: HttpStreamPort & Pick<BiliChatToolsHttpPort, "resolveShortLink">;
    auth?: BiliChatToolsAuthPort;
  },
  task: GenerationTask,
  clip: AiContext,
  config: GenerationConfig,
  onTranscriptMode?: (mode: ChatTranscriptMode) => void,
  onDanmakuDigest?: (digestJson: string) => void,
  onSummaryAnchor?: (anchorJson: string) => Promise<void>
) {
  if (active) throw new Error("当前生成任务尚未结束，请等待或停止后重试。");
  const { clipKey, requestId } = task;
  const { provider, searchProviders } = config;
  diagnostic("stage", "model");
  describeProvider(provider);
  const settings = { ...DEFAULT_SETTINGS, ...config.settings };
  const overview = resolveOverviewConfigFromSettings(settings);
  const deepOverview =
    task.kind === "overview" &&
    (task.deep === true || settings.overviewSummaryMode === "deep");
  const cache = createAiCache(clipKey, overview, deepOverview ? "_deep" : "");
  const lease = clipLocks.acquireActiveClipLock(clipKey);
  active = new AbortController();
  const { signal } = active;
  const tools = communityTools(this.http, clip, signal);
  async function loadOrFetchDanmaku(forceRefresh: boolean) {
    if (!forceRefresh) {
      const cached = await danmakuCache.load(clipKey).catch(() => null);
      if (cached) {
        return { digest: cached, status: "present" as const };
      }
    }
    const fetched = await tools.fetchDanmakuSummary();
    if (fetched.status === "present" && fetched.digest) {
      const compact = compactDanmakuDigest(fetched.digest);
      if (compact) {
        await danmakuCache.save(clipKey, compact).catch(() => {});
        return { digest: compact, status: "present" as const };
      }
    }
    return fetched;
  }
  const secrets = [provider.apiKey, ...searchProviders.map(item => item.apiKey)];
  function redact(text: string) {
    for (const key of secrets) {
      if (key) text = text.replaceAll(key, "••••");
    }
    return text;
  }
  function emit(event: ReaderTaskEvent) {
    signal.throwIfAborted();
    __aiEvent(JSON.stringify(event));
  }
  async function confirmCost(message: string) {
    if (settings.enableCostGuard && task.costConfirmed !== true) {
      diagnostic("ignore");
      throw new Error(`费用确认：${message}。请确认本次生成费用，或缩小字幕范围后重试。`);
    }
    return true;
  }
  try {
    if (task.kind === "overview") {
      const [comments, danmaku] = await Promise.all([
        overview.includeComments ? tools.fetchHotComments() : undefined,
        overview.includeDanmaku ? loadOrFetchDanmaku(task.forceRefresh === true) : undefined
      ]);
      signal.throwIfAborted();
      const coverage = formatDanmakuCoverageNotice(danmaku?.digest);
      if (coverage) emit({ clipKey, requestId, type: "progress", message: coverage });
      const analysis = await runOverviewAnalysis({
        context: {
          ...clip,
          suggestQuestions: settings.autoGenerateQuestions,
          summarizeAllChapters: true,
          hotComments: comments?.comments ?? [],
          danmakuDigest: danmaku?.digest ?? null
        },
        provider,
        signal,
        sections: task.sections ?? overview.sections,
        deep: deepOverview,
        forceRefresh: task.forceRefresh === true,
        thinkingLevel: deepOverview
          ? resolveOverviewDeepThinkingLevel({ chatThinkingLevel: settings.chatThinkingLevel, provider })
          : OVERVIEW_THINKING_LEVEL
      }, {
        http: diagnosticHttp(this.http),
        onRetry: taskRetry,
        cache,
        askCostGuard: confirmCost,
        onProgress: message => emit({ clipKey, requestId, type: "progress", message: redact(message) }),
        onSummaryDelta: (text, reset, detail) => emit({
          clipKey, requestId, type: "overview-delta", text, ...detail, ...(reset ? { reset } : {})
        })
      });
      if (danmaku?.digest) onDanmakuDigest?.(JSON.stringify(danmaku.digest));
      if (isIncompleteOverview(analysis)) diagnostic("partial");
      emit({ clipKey, requestId, type: "overview-ready", analysis });
      return;
    }

    const { conversationId, messages } = task;
    const user = messages.at(-1);
    const hasImages = Array.isArray(user?.role === "user" ? user.images : undefined) && (user?.role === "user" ? (user.images?.length ?? 0) > 0 : false);
    const hasAttachments = Array.isArray(user?.role === "user" ? user.attachments : undefined) && (user?.role === "user" ? (user.attachments?.length ?? 0) > 0 : false);
    if (user?.role !== "user" || (!user.content.trim() && !hasImages && !hasAttachments)) {
      throw new Error("请输入提问内容后重试。");
    }
    const isGeneral = clip.isVideoContext === false || clipKey === GENERAL_CHAT_CONTEXT_KEY;
    const effectiveThinkingLevel = normalizeThinkingLevel(
      task.thinkingLevel?.trim() || settings.chatThinkingLevel
    );
    const reportTurnDanmakuDigest = (digest: DanmakuDigest | null | undefined): void => {
      const compact = compactDanmakuDigest(digest);
      if (compact && onDanmakuDigest) {
        onDanmakuDigest(JSON.stringify(compact));
      }
    };
    async function loadChatDanmaku() {
      const existing = compactDanmakuDigest(clip.danmakuDigest);
      if (isReusableDanmakuDigest(existing)) return existing;
      const fetched = await loadOrFetchDanmaku(false).catch(() => null);
      return fetched?.status === "present" ? compactDanmakuDigest(fetched.digest) : null;
    }
    const includeComments = !isGeneral && settings.summaryIncludeComments === true;
    const includeDanmaku = !isGeneral && settings.summaryIncludeDanmaku === true;
    const [comments, chatDanmakuDigest] = await Promise.all([
      includeComments ? tools.fetchHotComments() : undefined,
      includeDanmaku ? loadChatDanmaku() : null
    ]);
    signal.throwIfAborted();
    if (chatDanmakuDigest) reportTurnDanmakuDigest(chatDanmakuDigest);
    let searchNotice: string | undefined;
    const search = webSearch(this.http, signal, settings, provider, searchProviders, data => { searchNotice = data; });
    const sendEvent = (event: ReaderStreamChatEvent) =>
      emit({ clipKey, requestId, type: "chat", conversationId, event });
    const { tools: biliTools, readUserLinks } = createBiliChatTools({
      http: this.http,
      ...(this.auth ? { auth: this.auth } : {}),
      transcript: async (video, mode) => {
        const { unit, url, clipKey } = video;
        const clip = {
          bvid: unit.storageBvid, cid: unit.cid, aid: unit.aid, url, pageIndex: unit.pageIndex,
          title: unit.meta.title || unit.storageBvid, description: unit.meta.description, videoDuration: unit.duration,
          author: unit.meta.author, coverUrl: unit.meta.coverUrl
        };
        if (mode === "transcribe") sendEvent({ type: "notice", data: `正在转写「${clip.title}」P${clip.pageIndex}…` });
        if (typeof __aiVideoTranscript === "function") {
          const result: unknown = JSON.parse(await __aiVideoTranscript(JSON.stringify({ clipKey, clip, mode })));
          if (!isRecord(result)) return null;
          if (typeof result.error === "string") throw new Error(result.error);
          const body = normalizeSubtitleItems(result.body);
          return body.length ? { body, language: typeof result.language === "string" ? result.language : "auto" } : null;
        }
        if (mode === "transcribe") {
          const error = await __aiTranscribe(JSON.stringify({ clipKey, clip }));
          if (error) throw new Error(error);
        }
        return readGenerated(video);
      },
      signal
    });
    const input = user.userInput ?? (user.quote || user.slashSkill ? "" : user.content);
    const linkedMaterials = await readUserLinks(input, clip.subtitleBody?.length ? clipKey : undefined);
    const prompt = user.content.trim() || "请分析附加内容。";
    const coverage = formatDanmakuCoverageNotice(chatDanmakuDigest);
    if (coverage) sendEvent({ type: "notice", data: coverage });
    const main = isGeneral && isGeneralMainStreamId(conversationId);
    const source = main && hasGeneralIndex() ? generalSource : undefined;
    if (source && !hasGeneralStore()) await updateGeneralIndex().catch(() => false);
    const turn = main && task.incremental ? prepareGeneralTurn(task, Date.now()) : undefined;
    const general = turn ?? (main ? prepareGeneralMessages(messages, Date.now(), task.activeSegmentId) : undefined);
    const activeSegmentId = general?.segmentId;
    const allPrior: ChatSessionMessage[] = (general?.messages ?? messages).slice(0, -1);
    const previous = allPrior.length && !source ? await createHistory().loadConversation(clipKey, conversationId) : turn?.previous;
    const { history, summaryAnchor } = activeSegmentId
      ? generalHistory(allPrior, activeSegmentId, previous?.summaryAnchor)
      : { history: allPrior, summaryAnchor: previous?.summaryAnchor };
    const scope = {
      ...(activeSegmentId ? { activeSegmentId } : {}),
      ...(summaryAnchor ? { coveredMessageCount: summaryAnchor.coveredMessageCount } : {}),
      userText: input
    };
    const generalRecallNote = isGeneral
      ? (source ? await precheckIndexedGeneralHistory(source, scope) : precheckGeneralHistory(allPrior, scope)).promptBlock
      : "";

    const chatContext: AiContext = isGeneral
      ? {
          isVideoContext: false,
          subtitleBody: [],
          hotComments: [],
          aiSystemPrompt: settings.aiSystemPrompt,
          personalMemories: normalizePersonalMemories(settings.personalMemories),
          ...(generalRecallNote ? { generalRecallNote } : {})
        }
      : {
          ...clip,
          suggestQuestions: settings.autoGenerateQuestions,
          displayedOverview: formatDisplayedOverview(task.displayedOverview),
          summaryIncludeComments: includeComments,
          hotComments: comments?.comments ?? [],
          hotCommentsStatus: comments?.status ?? "empty",
          hotCommentsDisabled: comments?.disabled === true,
          hotCommentsError: comments?.error ?? "",
          summaryIncludeDanmaku: includeDanmaku,
          danmakuDigest: chatDanmakuDigest,
          danmakuStatus: chatDanmakuDigest ? "present" : "empty",
          aiSystemPrompt: settings.aiSystemPrompt
        };
    const generalExtraTools = isGeneral
      ? [
          ...biliTools,
          ...createGeneralHistoryTools<ToolStatusPayload>(source ? { source } : { getMessages: () => allPrior }),
          createPersonalMemoryTool<ToolStatusPayload>({
            getMemories: readPersonalMemories,
            saveMemories: savePersonalMemories
          })
        ]
      : [
          ...biliTools,
          ...partSearchTools(this.http, this.auth?.signUrl, clip.bvid, signal)
        ];
    await runLadderChat({
      msg: {
        context: { ...chatContext, supportsHtmlWidgets: false },
        prompt: formatBiliChatPrompt(prompt, linkedMaterials),
        images: user.images,
        attachments: user.attachments,
        history,
        conversationId,
        ...(task.budgetState ? { budgetState: task.budgetState } : {}),
        ...(activeSegmentId ? { activeSegmentId } : {}),
        ...(isSummaryAnchorValidForMessages(history, summaryAnchor) ? { summaryAnchor } : {}),
        ...(task.transcriptMode ? { transcriptMode: task.transcriptMode } : {}),
        thinkingLevel: effectiveThinkingLevel
      },
      provider,
      signal,
      ...(isGeneral
        ? {}
        : {
            fetchHotComments: tools.fetchHotComments,
            fetchDanmakuSummary: async () => {
              const result = await loadOrFetchDanmaku(false);
              const compact = result.status === "present" ? compactDanmakuDigest(result.digest) : null;
              reportTurnDanmakuDigest(compact);
              return result;
            }
          }),
      takeSteers: async () => {
        const messages: Array<{ role: "user"; id: string; content: string }> = JSON.parse(await __aiTakeSteers());
        if (messages.length) sendEvent({ type: "tool-turn", messages });
        return messages.map(message => message.content);
      },
      extraTools: generalExtraTools,
      ...(search ? { webSearch: search } : {}),
      port: {
        postMessage(message) {
          if (message.type === "notice" && message.code === "truncated") diagnostic("partial");
          const event = chatEvent(message);
          if (!event) return;
          if (event.type === "notice") {
            if (searchNotice) Object.assign(event, { data: searchNotice, code: "LOCAL_NETWORK" });
            else event.data = redact(event.data);
            searchNotice = undefined;
          }
          sendEvent(event);
        }
      }
    }, {
      http: diagnosticHttp(this.http),
      onRetry: taskRetry,
      askCostGuard: (_, message) => confirmCost(message),
      indexStore: isGeneral ? undefined : subtitleIndexStore(clipKey, clip.selectedSubtitleId),
      ...(onSummaryAnchor ? { onSummaryAnchor: anchor => onSummaryAnchor(JSON.stringify(anchor)) } : {}),
      ...(activeSegmentId && typeof __aiWaitForSummary === "function" ? {
        waitForBackground: async () => {
          await __aiWaitForSummary();
          return generalHistory(allPrior, activeSegmentId).summaryAnchor ?? null;
        }
      } : {}),
      ...(onTranscriptMode ? { onTranscriptMode } : {}),
      loadL1Index: context => cache.loadL1(buildClipOverviewIdentity(context).l1Key)
    });
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    taskFailure(error);
    throw new Error(redact(error instanceof Error ? error.message : String(error)));
  } finally {
    active = undefined;
    lease.release();
  }
}
