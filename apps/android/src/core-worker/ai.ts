import { runOverviewAnalysis } from "@biliscript/core/ai/analysis-orchestrate";
import type { ChatPortMessage, ChatSearchSource, ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import { buildClipOverviewIdentity } from "@biliscript/core/ai/l1-chapter-index";
import { runLadderChat } from "@biliscript/core/ai/ladder";
import type { AiContext, ChatMessage, DanmakuDigest, ResolvedAiProvider, StreamChatEvent } from "@biliscript/core/ai/types";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import {
  compactDanmakuDigest,
  createDanmakuDigestCache
} from "@biliscript/core/shared/danmaku-digest";
import { resolveOverviewConfigFromSettings } from "@biliscript/core/shared/overview-sections";
import type { ReaderTask, ReaderTaskEvent } from "@biliscript/reader/host/contracts";
import { createAiCache } from "./ai-cache";
import { communityTools, webSearch, type SearchConfig } from "./ai-tools";

declare function __aiEvent(json: string): void;

type GenerationTask = Extract<ReaderTask, { kind: "overview" | "chat" }> & {
  transcriptMode?: ChatTranscriptMode;
  thinkingLevel?: string;
};

type AndroidStreamChatEvent =
  | StreamChatEvent
  | {
      type: "tool-call";
      id?: string;
      name: string;
      args: { query: string };
      status?: string;
    }
  | {
      type: "tool-result";
      id?: string;
      name: string;
      query: string;
      status: "done" | "failed" | "cancelled";
      resultCount?: number;
      sources: ChatSearchSource[];
    }
  | {
      type: "tool-turn";
      messages: ChatMessage[];
    };

type AndroidReaderTaskEvent =
  | Exclude<ReaderTaskEvent, { type: "chat" }>
  | {
      clipKey: string;
      requestId: string;
      type: "chat";
      conversationId: ConversationId;
      event: AndroidStreamChatEvent;
    };

export interface GenerationConfig {
  settings: Partial<KnownSettings>;
  provider: ResolvedAiProvider;
  searchProviders: SearchConfig[];
}

let active: AbortController | undefined;

export function abortGeneration() {
  active?.abort();
}

function chatEvent(message: ChatPortMessage): AndroidStreamChatEvent | undefined {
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
      const toolName = message.tool === "custom_tool" ? message.toolName : (message.tool ?? "web_search");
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
      throw new Error(message.reason);
    case "error":
      throw new Error(message.error);
    default:
      return;
  }
}

export async function generate(
  this: { http: HttpStreamPort; storage: StoragePort },
  task: GenerationTask,
  clip: AiContext,
  config: GenerationConfig,
  onTranscriptMode?: (mode: ChatTranscriptMode) => void,
  onDanmakuDigest?: (digestJson: string) => void
) {
  if (active) throw new Error("当前生成任务尚未结束，请等待或停止后重试。");
  const { clipKey, requestId } = task;
  const { provider, searchProviders } = config;
  const settings = { ...DEFAULT_SETTINGS, ...config.settings };
  const overview = resolveOverviewConfigFromSettings(settings);
  const cache = createAiCache(this.storage, clipKey, overview);
  const lease = this.storage.acquireActiveClipLock(clipKey);
  const danmakuCache = createDanmakuDigestCache(this.storage);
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
  function emit(event: AndroidReaderTaskEvent) {
    signal.throwIfAborted();
    __aiEvent(JSON.stringify(event));
  }
  async function confirmCost(message: string) {
    if (settings.enableCostGuard && task.costConfirmed !== true) {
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
      const analysis = await runOverviewAnalysis({
        context: {
          ...clip,
          hotComments: comments?.comments ?? [],
          danmakuDigest: danmaku?.digest ?? null
        },
        provider,
        signal,
        sections: task.sections ?? overview.sections,
        forceRefresh: task.forceRefresh === true,
        thinkingLevel: settings.aiThinkingLevel
      }, {
        http: this.http,
        cache,
        askCostGuard: confirmCost,
        onProgress: message => emit({ clipKey, requestId, type: "progress", message: redact(message) }),
        onSummaryDelta: text => emit({ clipKey, requestId, type: "overview-delta", text })
      });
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
    const effectiveThinkingLevel = task.thinkingLevel || settings.aiThinkingLevel;
    const reportTurnDanmakuDigest = (digest: DanmakuDigest | null | undefined): void => {
      const compact = compactDanmakuDigest(digest);
      if (compact && onDanmakuDigest) {
        onDanmakuDigest(JSON.stringify(compact));
      }
    };
    let chatDanmakuDigest: DanmakuDigest | null = null;
    if (settings.summaryIncludeDanmaku) {
      const existing = compactDanmakuDigest(clip.danmakuDigest);
      if (existing) {
        chatDanmakuDigest = existing;
      } else {
        const fetched = await loadOrFetchDanmaku(false).catch(() => null);
        chatDanmakuDigest = fetched?.status === "present" ? compactDanmakuDigest(fetched.digest) : null;
      }
      reportTurnDanmakuDigest(chatDanmakuDigest);
    }
    let searchNotice: string | undefined;
    const search = webSearch(this.http, signal, settings, provider, searchProviders, data => { searchNotice = data; });
    await runLadderChat({
      msg: {
        context: {
          ...clip,
          summaryIncludeDanmaku: settings.summaryIncludeDanmaku === true,
          danmakuDigest: chatDanmakuDigest,
          danmakuStatus: chatDanmakuDigest ? "present" : "empty",
          aiSystemPrompt: settings.aiSystemPrompt
        },
        prompt: user.content.trim() || "请分析附加内容。",
        images: user.images,
        attachments: user.attachments,
        history: messages.slice(0, -1),
        ...(task.transcriptMode ? { transcriptMode: task.transcriptMode } : {}),
        thinkingLevel: effectiveThinkingLevel
      },
      provider,
      signal,
      fetchHotComments: tools.fetchHotComments,
      fetchDanmakuSummary: async () => {
        const result = await loadOrFetchDanmaku(false);
        const compact = result.status === "present" ? compactDanmakuDigest(result.digest) : null;
        reportTurnDanmakuDigest(compact);
        return result;
      },
      ...(search ? { webSearch: search } : {}),
      port: {
        postMessage(message) {
          const event = chatEvent(message);
          if (!event) return;
          if (event.type === "notice") {
            if (searchNotice) Object.assign(event, { data: searchNotice, code: "LOCAL_NETWORK" });
            else event.data = redact(event.data);
            searchNotice = undefined;
          }
          emit({ clipKey, requestId, type: "chat", conversationId, event });
        }
      }
    }, {
      http: this.http,
      askCostGuard: (_, message) => confirmCost(message),
      ...(onTranscriptMode ? { onTranscriptMode } : {}),
      loadL1Index: context => cache.loadL1(buildClipOverviewIdentity(context).l1Key)
    });
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(redact(error instanceof Error ? error.message : String(error)));
  } finally {
    active = undefined;
    lease.release();
  }
}
