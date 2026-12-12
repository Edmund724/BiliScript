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
  type StreamChatFn,
  type SwKeepaliveHandle
} from "@biliscript/core/ai/ladder";
import type { CompactionPlan } from "@biliscript/core/ai/compaction";
import type { AiProvider, ConversationSummaryAnchor } from "@biliscript/core/ai/types";
import type { ProviderStreamTransport } from "@biliscript/core/settings/provider-http-shared";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { WebSearchRuntime } from "../search/search-runtime.js";
import { streamChat } from "./client.js";
import { chatCompletion } from "./completion.js";
import { resolveFollowupContext } from "./followup-context.js";
import { orchestrateMapReduce } from "./map-reduce.js";
import { loadL1IndexViaProxy, segmentCacheProxy } from "./segment-cache-proxy.js";
import { acquireSwKeepalive } from "./sw-keepalive.js";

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
  SwKeepaliveHandle,
  WebSearchRuntime
};

export function runConversationCompaction(input: {
  provider: AiProvider;
  plan: CompactionPlan;
  signal?: AbortSignal | null;
  complete?: typeof chatCompletion;
  fetchImpl?: ProviderStreamTransport;
  http?: HttpStreamPort;
}): Promise<ConversationSummaryAnchor | null> {
  return coreRunConversationCompaction({
    ...input,
    complete: input.complete ?? chatCompletion
  });
}

export function runLadderChat(
  args: RunLadderChatArgs,
  deps: RunLadderChatDeps
): Promise<RunLadderChatResult> {
  return coreRunLadderChat(args, {
    ...deps,
    streamChat: deps.streamChat ?? streamChat,
    orchestrateMapReduce: deps.orchestrateMapReduce ?? orchestrateMapReduce,
    resolveFollowupContext: deps.resolveFollowupContext ?? resolveFollowupContext,
    acquireSwKeepalive: deps.acquireSwKeepalive ?? acquireSwKeepalive,
    loadL1Index:
      deps.loadL1Index ??
      ((context) => {
        if (context?.l1Index && typeof context.l1Index === "object") {
          return Promise.resolve(context.l1Index);
        }
        return loadL1IndexViaProxy({ context });
      }),
    routeChatCompletion: deps.routeChatCompletion ?? chatCompletion,
    segmentCache: deps.segmentCache ?? segmentCacheProxy
  });
}
