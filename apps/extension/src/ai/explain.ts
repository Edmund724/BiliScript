import {
  buildExplainContext,
  buildExplainMessages,
  buildExplainSystemPrompt,
  explainSelection as coreExplainSelection,
  type ExplainSelectionInput,
  type ExplainWebSearch
} from "@biliscript/core/ai/explain";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { createTurnCompletion } from "./rate-limit-fallback.js";
import { runToolLoop } from "./tool-loop.js";

export { buildExplainContext, buildExplainMessages, buildExplainSystemPrompt };
export type { ExplainSelectionInput, ExplainWebSearch };

export function explainSelection(input: ExplainSelectionInput): Promise<string> {
  return coreExplainSelection({
    ...input,
    http: input.http ?? backgroundProviderHttp,
    chatCompletionFn: input.chatCompletionFn ?? createTurnCompletion(input.provider, input.onNotice),
    runToolLoopFn: input.runToolLoopFn ?? runToolLoop
  });
}
