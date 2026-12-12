import {
  streamChat as coreStreamChat,
  THINKING_DOWNGRADE_EMPTY_BODY_NOTICE,
  TRUNCATED_NOTICE,
  type StreamChatInput
} from "@biliscript/core/ai/client";
import { chatCompletion } from "./completion.js";
import { runToolLoop } from "./tool-loop.js";

export { THINKING_DOWNGRADE_EMPTY_BODY_NOTICE, TRUNCATED_NOTICE };
export type { StreamChatInput };

export function streamChat(input: StreamChatInput): Promise<{ done: true } | undefined> {
  return coreStreamChat({
    ...input,
    chatCompletionFn: input.chatCompletionFn ?? chatCompletion,
    runToolLoopFn: input.runToolLoopFn ?? runToolLoop
  });
}
