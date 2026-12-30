import {
  chatCompletion as coreChatCompletion,
  EMPTY_STREAM_ERROR_MESSAGE,
  isAnthropicThinkingSignatureError,
  isThinkingUnsupportedForScope,
  resetUnsupportedThinkingForTests,
  runWithEmptyBodyRecovery,
  THINKING_DOWNGRADE_EMPTY_BODY_NOTICE,
  THINKING_PARAM_UNSUPPORTED_NOTICE,
  thinkingScopeKey,
  validateProviderBasics,
  type ChatCompletionInput,
  type ChatCompletionResult,
  type ChatCompletionStreamResult,
  type ChatCompletionToolResult,
  type EmptyBodyRecoveryAttemptOptions,
  type EmptyBodyRecoveryResult,
  type EmptyBodyRecoveryTrigger,
  type RunWithEmptyBodyRecoveryInput
} from "@biliscript/core/ai/completion";
import { browserHttp } from "../shared/browser-http-stream.js";
import { readMagpieModelThinkingLevels } from "./magpie-thinking-levels.js";

export {
  EMPTY_STREAM_ERROR_MESSAGE,
  isAnthropicThinkingSignatureError,
  isThinkingUnsupportedForScope,
  resetUnsupportedThinkingForTests,
  runWithEmptyBodyRecovery,
  THINKING_DOWNGRADE_EMPTY_BODY_NOTICE,
  THINKING_PARAM_UNSUPPORTED_NOTICE,
  thinkingScopeKey,
  validateProviderBasics
};

export type {
  ChatCompletionInput,
  ChatCompletionResult,
  ChatCompletionStreamResult,
  ChatCompletionToolResult,
  EmptyBodyRecoveryAttemptOptions,
  EmptyBodyRecoveryResult,
  EmptyBodyRecoveryTrigger,
  RunWithEmptyBodyRecoveryInput
};

export async function chatCompletion(input: ChatCompletionInput): Promise<ChatCompletionResult> {
  const declaredThinkingLevels =
    input.declaredThinkingLevels !== undefined
      ? input.declaredThinkingLevels
      : input.provider.presetId === "magpie"
        ? await readMagpieModelThinkingLevels(input.provider.baseUrl, input.provider.model)
        : undefined;
  return coreChatCompletion({
    ...input,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {}),
    http: input.http ?? browserHttp
  });
}
