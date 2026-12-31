import type { chatCompletion, ChatCompletionInput } from "./completion.js";
import { pendingSummary, runConversationCompaction } from "./compact-history.js";
import {
  isSummaryAnchorValidForMessages, matchesSummaryPrefix, TOOL_RESULT_FOLD_MIN_CHARS, type HistoryItem, type SummaryAnchorLike
} from "./compaction.js";
import {
  conversationBudget, conversationBudgetState, conversationScopeKey, measureRequest, tightenConversationBudget,
  type ConversationBudgetState
} from "./conversation-budget.js";
import { isOverflowError } from "./output-budget.js";
import type { ChatMessage, ConversationSummaryAnchor, ProviderRequest } from "./types.js";
import { makeAbortedError } from "../shared/error-helpers.js";

export interface ConversationSession {
  conversationId?: string;
  segmentId?: string;
  waitForBackground?: () => Promise<ConversationSummaryAnchor | null>;
  budgetState?: ConversationBudgetState;
  onSummaryAnchor?: (anchor: ConversationSummaryAnchor) => Promise<void>;
}

interface Turn extends ConversationSession {
  history: readonly HistoryItem[];
  summaryAnchor: SummaryAnchorLike | null | undefined;
  complete: typeof chatCompletion;
  build: (anchor: SummaryAnchorLike | null | undefined) => ChatMessage[];
  videoDuration: number | undefined;
  provider: ProviderRequest;
}

function trimToolResults(messages: ChatMessage[], lastUser: number, target: number) {
  let changed = false;
  const trimmed = messages.map((msg, index) => {
    if (msg.role !== "tool") return msg;
    const limit = index < lastUser ? TOOL_RESULT_FOLD_MIN_CHARS : Math.max(512, Math.floor(target / 8));
    if (msg.content.length <= limit) return msg;
    changed = true;
    const marker = "\n[工具结果过长，已省略中间部分]\n";
    const tail = Math.floor(limit / 4);
    return { ...msg, content: msg.content.slice(0, limit - tail - marker.length) + marker + msg.content.slice(-tail) };
  });
  return changed ? trimmed : messages;
}

export function createBudgetedTurn(turn: Turn) {
  const id = turn.conversationId ?? turn.provider.sessionId ?? "";
  const state = conversationBudgetState(turn.provider, id, turn.budgetState, turn.segmentId);
  const valid = turn.segmentId ? matchesSummaryPrefix : isSummaryAnchorValidForMessages;
  let anchor = valid(turn.history, turn.summaryAnchor) ? turn.summaryAnchor : null;
  const initial = turn.build(anchor);
  let prefix = initial;
  let checkHistory = false;

  const complete: typeof chatCompletion = async (req) => {
    const budget = conversationBudget(req.provider, state, req.maxTokens);
    const tail = req.messages.slice(initial.length);
    const project = (base: ChatMessage[]) => {
      const messages = base === initial ? req.messages : [...base, ...tail];
      if (!req.omitThinkingFields) return messages;
      return messages.map(item => {
        if (item.role !== "assistant" || !item.thinkingBlocks) return item;
        const copy = { ...item };
        delete copy.thinkingBlocks;
        return copy;
      });
    };
    const measure = (messages: ChatMessage[]) => measureRequest({ ...req, messages }, state, turn.videoDuration);
    const accept = async (next: ConversationSummaryAnchor, replacement: ChatMessage[]) => {
      if (req.signal?.aborted) throw makeAbortedError();
      anchor = next;
      prefix = replacement;
      await turn.onSummaryAnchor?.(next);
    };
    const pending = turn.segmentId ? null : await pendingSummary(id, turn.history, anchor).catch(() => null);
    if (pending) await accept(pending, turn.build(pending));
    let messages = project(prefix);
    let usage = measure(messages);
    state.fixedTokens = usage.fixedTokens;

    const reduce = async (force: boolean) => {
      const before = usage.tokens;
      if (turn.segmentId) {
        const key = conversationScopeKey(id, turn.segmentId);
        const candidate = await (turn.waitForBackground?.() ?? pendingSummary(key, turn.history, anchor)).catch(() => null);
        if (matchesSummaryPrefix(turn.history, candidate) && candidate.coveredMessageCount > (anchor?.coveredMessageCount ?? 0)) {
          const rebuilt = turn.build(candidate);
          const projected = project(rebuilt);
          const after = measure(projected);
          if (after.tokens < usage.tokens) {
            anchor = candidate;
            prefix = rebuilt;
            messages = projected;
            usage = after;
            if (usage.tokens < (force ? budget.background : budget.trigger)) return true;
          }
        }
      }
      const trimmed = trimToolResults(messages, prefix.length - 1, budget.target);
      if (trimmed !== messages) {
        messages = trimmed;
        usage = measure(messages);
        if (usage.tokens <= (force ? budget.target : budget.trigger)) return true;
      }
      const next = await runConversationCompaction({
        conversationId: id, provider: req.provider, history: turn.history, summaryAnchor: anchor,
        ...(turn.segmentId ? { segmentId: turn.segmentId } : {}),
        budgetState: state, mode: "background", complete: turn.complete,
        ...(req.signal !== undefined ? { signal: req.signal } : {}),
        ...(req.http ? { http: req.http } : {})
      }, { tokens: usage.tokens, force });
      if (!next) return usage.tokens < before;
      const candidate = turn.build(next);
      const reduced = trimToolResults(project(candidate), candidate.length - 1, budget.target);
      const after = measure(reduced);
      if (after.tokens < usage.tokens) {
        await accept(next, candidate);
        messages = reduced;
        usage = after;
      }
      return usage.tokens < before;
    };

    const submit = async () => {
      if (req.signal?.aborted) throw makeAbortedError();
      let replyChars = 0;
      let promptTokens = usage.tokens;
      const request: ChatCompletionInput = {
        ...req, messages,
        onContextUsage(total) {
          usage.record(total);
          promptTokens = total;
        },
        onEvent(event) {
          if (event.type === "token") replyChars += event.data.length;
          req.onEvent?.(event);
        }
      };
      if (budget.knownWindow && (req.maxTokens != null || req.provider.protocol === "anthropic")) {
        const remaining = Math.max(1024, budget.windowSize - usage.tokens - 256);
        request.maxTokens = Math.min(budget.output, remaining);
      }
      const result = await turn.complete(request);
      checkHistory = promptTokens + replyChars >= budget.background;
      return result;
    };
    if (usage.tokens >= budget.trigger) {
      try {
        await reduce(false);
      } catch {
        if (req.signal?.aborted) throw makeAbortedError();
        if (usage.tokens > budget.inputLimit) throw new Error("对话压缩失败，原始记录已保留，请重试或切换更大窗口的模型。");
      }
    }
    try {
      return await submit();
    } catch (err) {
      if (!isOverflowError(err) || req.signal?.aborted) throw err;
      tightenConversationBudget(state, budget.trigger, usage.tokens);
      try {
        if (await reduce(true)) return submit();
      } catch {
        if (req.signal?.aborted) throw makeAbortedError();
        throw new Error("对话压缩失败，原始记录已保留，请重试或切换更大窗口的模型。");
      }
      throw err;
    }
  };
  return { initial, complete, shouldCheckHistory: () => checkHistory };
}
