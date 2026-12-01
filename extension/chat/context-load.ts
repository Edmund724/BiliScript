import { buildContextKey } from "../ai/conversation.js";
import {
  applyContextSnapshot,
  applyLiveContextSnapshot,
  applyLiveContextToMain,
  chatSessionState,
  clearMainContext,
  noteLiveTabUrl,
  resetLiveContext
} from "./chat-state.js";
import type { ChatSessionContextSnapshot } from "./chat-state.js";
import type { ContextFetch, ContextFetchOutcome } from "../core/context-assembly.js";
import type { LoadContextStateOptions, StreamInterruptOptions } from "./conversation-store.js";

export const NO_TAB_MESSAGE = "找不到当前标签页。";
export const CONTEXT_READ_FAILED_MESSAGE = "当前页面上下文读取失败。";

export function isPinnedContextStrict(
  currentConversationMeta: { pinnedContext?: unknown } | null | undefined
): boolean {
  return currentConversationMeta?.pinnedContext === true;
}

export interface CreateContextLoadDeps {
  fetchContext: ContextFetch;
  renderHistoryList: () => void;
  renderInitialState: () => void;
  renderSuggestions: () => void;
  showStateMessage: (html: string) => void;
  onContextChanged: (opts: { preserveInput: boolean }) => void;
  restoreLatest: (opts?: StreamInterruptOptions) => Promise<boolean>;
  isStreaming: () => boolean;
  hasPendingUserPrompt: () => boolean;
  isLiveActive?: () => boolean;
}

export interface ContextLoad {
  loadContextState: (opts?: LoadContextStateOptions) => Promise<boolean>;
}

function readErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return undefined;
}

function isUnchangedPayload(payload: unknown): payload is { unchanged: true } {
  return typeof payload === "object" && payload !== null && "unchanged" in payload && payload.unchanged === true;
}

export function createContextLoad(deps: CreateContextLoadDeps): ContextLoad {
  async function loadContextState({ forceRefresh = false, silent = false, preserveInput = false }: LoadContextStateOptions = {}): Promise<boolean> {
    const hasPinnedConversation = isPinnedContextStrict(chatSessionState.currentConversationMeta);
    const isLiveActive = Boolean(deps.isLiveActive?.());
    const outcome = await deps
      .fetchContext({ forceRefresh, ifSignature: String(chatSessionState.liveContextData?.signature || "") })
      .catch((error: unknown): ContextFetchOutcome => ({ kind: "error", error: readErrorMessage(error) }));

    if (outcome.kind === "no-tab") {
      resetLiveContext();
      if (!hasPinnedConversation) {
        clearMainContext();
      }
      if (!silent && !hasPinnedConversation && !isLiveActive) {
        deps.showStateMessage(NO_TAB_MESSAGE);
      }
      return false;
    }

    noteLiveTabUrl(outcome.tabUrl || "");

    if (outcome.kind !== "payload" || !outcome.payload) {
      const rawError = outcome.kind === "error" ? outcome.error : undefined;
      const message = typeof rawError === "string" && rawError ? rawError : CONTEXT_READ_FAILED_MESSAGE;
      applyLiveContextSnapshot(null);
      if (!hasPinnedConversation) {
        clearMainContext();
      }
      if (!silent && !hasPinnedConversation && !isLiveActive) {
        deps.showStateMessage(message);
      }
      return false;
    }

    const rawPayload = outcome.payload;
    if (isUnchangedPayload(rawPayload)) {
      return true;
    }

    const payload: ChatSessionContextSnapshot = rawPayload;
    applyLiveContextSnapshot(payload);

    if (hasPinnedConversation && !isLiveActive) {
      deps.renderHistoryList();
      return true;
    }

    if (deps.isStreaming() || deps.hasPendingUserPrompt()) {
      deps.renderHistoryList();
      return true;
    }

    if (isLiveActive) {
      const oldKey = chatSessionState.currentContextKey;
      const nextKey = buildContextKey(payload);
      const isVideoSwitch = Boolean(oldKey && nextKey && nextKey !== oldKey);

      if (isVideoSwitch) {
        await commitContextPayload(payload, preserveInput);
        return true;
      }

      applyLiveContextToMain();
      deps.renderHistoryList();
      return true;
    }

    await commitContextPayload(payload, preserveInput);
    return true;
  }

  async function commitContextPayload(payload: ChatSessionContextSnapshot | null, preserveInput: boolean): Promise<void> {
    const contextChanged = applyContextSnapshot(payload);

    if (contextChanged) {
      deps.onContextChanged({ preserveInput });
    } else {
      deps.renderSuggestions();
    }
    deps.renderHistoryList();
    if (contextChanged) {
      await (preserveInput ? deps.restoreLatest({ preserveStream: true }) : deps.restoreLatest());
      deps.renderInitialState();
    }
  }

  return { loadContextState };
}
