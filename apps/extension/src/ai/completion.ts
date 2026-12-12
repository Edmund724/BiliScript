import {
  chatCompletion as coreChatCompletion,
  EMPTY_STREAM_ERROR_MESSAGE,
  httpStreamPortToProviderTransport,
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
import type { ProviderStreamTransport } from "@biliscript/core/settings/provider-http-shared";

export {
  EMPTY_STREAM_ERROR_MESSAGE,
  httpStreamPortToProviderTransport,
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

const defaultBrowserFetch: ProviderStreamTransport = (input, init) => globalThis.fetch(input, init);

export function chatCompletion(input: ChatCompletionInput): Promise<ChatCompletionResult> {
  if (input.fetchImpl !== undefined || input.http !== undefined) {
    return coreChatCompletion(input);
  }
  return coreChatCompletion({
    ...input,
    fetchImpl: defaultBrowserFetch
  });
}
