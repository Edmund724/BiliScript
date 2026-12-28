import {
  clearL0Bm25Cache,
  MAX_TURN_IMAGES,
  runConversationCompaction as coreRunConversationCompaction,
  runLadderChat as coreRunLadderChat,
  type BudgetPlan,
  type ChatContext,
  type ChatEventSink,
  type ChatMsg,
  type ChatProvider,
  type ChatTranscriptMode,
  type ChatTurnKind,
  type OrchestrateMapReduceFn,
  type ResolveFollowupContextFn,
  type RunLadderChatArgs,
  type RunLadderChatDeps,
  type RunLadderChatResult,
  type StreamChatArgs,
  type StreamChatFn
} from "@biliscript/core/ai/ladder";
import type { WebSearchRuntime } from "../search/search-runtime.js";
import { streamChat } from "./client.js";
import { chatCompletion } from "./completion.js";
import { createTurnCompletion, type TurnDiagnostics } from "./rate-limit-fallback.js";
import { resolveFollowupContext } from "./followup-context.js";
import { orchestrateMapReduce } from "./map-reduce.js";
import { loadL1IndexViaProxy, segmentCacheProxy } from "./segment-cache-proxy.js";

export { clearL0Bm25Cache, MAX_TURN_IMAGES };

export type {
  BudgetPlan,
  ChatContext,
  ChatEventSink,
  ChatMsg,
  ChatProvider,
  ChatTranscriptMode,
  ChatTurnKind,
  OrchestrateMapReduceFn,
  ResolveFollowupContextFn,
  RunLadderChatArgs,
  RunLadderChatDeps,
  RunLadderChatResult,
  StreamChatArgs,
  StreamChatFn,
  WebSearchRuntime
};

export function runConversationCompaction(input: Parameters<typeof coreRunConversationCompaction>[0]) {
  return coreRunConversationCompaction({
    ...input,
    complete: input.complete ?? chatCompletion
  });
}

export function runLadderChat(
  args: RunLadderChatArgs,
  deps: RunLadderChatDeps & TurnDiagnostics
): Promise<RunLadderChatResult> {
  const complete = createTurnCompletion(args.provider, text => args.port.postMessage({ type: "notice", data: text }), deps.onActivity, deps.onRetry, deps.onProvider);
  return coreRunLadderChat(args, {
    ...deps,
    streamChat: deps.streamChat ?? (input => streamChat({ ...input, chatCompletionFn: complete })),
    orchestrateMapReduce: deps.orchestrateMapReduce ?? (input => orchestrateMapReduce({ ...input, chatCompletion: complete })),
    resolveFollowupContext: deps.resolveFollowupContext ?? resolveFollowupContext,
    loadL1Index:
      deps.loadL1Index ??
      ((context) => {
        if (context?.l1Index && typeof context.l1Index === "object") {
          return Promise.resolve(context.l1Index);
        }
        return loadL1IndexViaProxy({ context });
      }),
    routeChatCompletion: deps.routeChatCompletion ?? complete,
    segmentCache: deps.segmentCache ?? segmentCacheProxy
  });
}
