import {
  buildExplainContext,
  buildExplainMessages,
  buildExplainSystemPrompt,
  explainSelection as coreExplainSelection,
  type ExplainSelectionInput,
  type ExplainWebSearch
} from "@biliscript/core/ai/explain";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { chatCompletion } from "./completion.js";
import { runToolLoop } from "./tool-loop.js";

export { buildExplainContext, buildExplainMessages, buildExplainSystemPrompt };
export type { ExplainSelectionInput, ExplainWebSearch };

export function explainSelection(input: ExplainSelectionInput): Promise<string> {
  return coreExplainSelection({
    ...input,
    http: input.http ?? backgroundProviderHttp,
    chatCompletionFn: input.chatCompletionFn ?? chatCompletion,
    runToolLoopFn: input.runToolLoopFn ?? runToolLoop
  });
}
