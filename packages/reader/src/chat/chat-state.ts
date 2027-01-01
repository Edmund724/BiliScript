import type { AiContext, DanmakuDigest } from "@biliscript/core/ai/types";
import { buildContextKey } from "@biliscript/core/ai/conversation";
import type { ThinkingLevelValue } from "@biliscript/core/ai/thinking-levels";
import { hasChatCredential } from "@biliscript/core/shared/selected-provider";
import { clearTurnCapturedFrameCache } from "../notes/turn-frame-cache.js";
import { clearSessionToolApprovals } from "./tool-approval-state.js";
import type { ConversationId } from "@biliscript/core/shared/brand";
import {
  toConversationSummaryItem,
  type ChatSessionMessage,
  type ChatSessionSavedConversation,
  type ConversationSummaryAnchor,
  type ConversationSummaryInput,
  type ConversationSummaryItem
} from "./conversation-types.js";
import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";

export type {
  ChatSessionMessage,
  ChatSessionSavedConversation,
  ConversationSummaryItem
} from "./conversation-types.js";

export type ChatSessionContextSnapshot = AiContext;

export interface ChatSessionProvider {
  id: string;
  name?: string;
  protocol?: string;
  model?: string;
  models?: string[];
  baseUrl?: string;
  presetId?: string;
  enabled?: boolean;
  requiresKey?: boolean;
  hasSavedKey?: boolean;
}

export interface CurrentConversationMeta {
  id?: ConversationId;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  contextKey?: string;
  contextTitle?: string;
  contextUrl?: string;
  isVideoContext?: boolean;
  pinnedContext?: boolean;
  contextRef?: AiContext | null;
  resolvedContext?: AiContext | null;
  transcriptMode?: ChatTranscriptMode;
  summaryAnchor?: ConversationSummaryAnchor;
  danmakuDigest?: DanmakuDigest | null;
}

type ChatSessionGuardedState = {
  chatHistory: ChatSessionMessage[];
  savedConversations: ChatSessionSavedConversation[];
  currentConversationId: ConversationId | "";
  currentConversationMeta: CurrentConversationMeta | null;
};

export interface ChatSessionPreferences {
  aiSystemPrompt: string;
  defaultModel?: string;
  defaultAiModel?: string;
}

type ChatSessionOpenState = {
  videoContextRemoved: boolean;
  contextData: ChatSessionContextSnapshot | null;
  currentContextKey: string;
  providers: ChatSessionProvider[];
  liveContextData: ChatSessionContextSnapshot | null;
  liveContextKey: string;
  liveTabUrl: string;
  aiPrefs: ChatSessionPreferences;
  asrTranscribingActive: boolean;
  chatThinkingLevel: ThinkingLevelValue | null;
  webSearchEnabled: boolean;
  selectedModelValue: string;
};

export type ChatSessionState = Readonly<ChatSessionGuardedState> &
  Readonly<Omit<ChatSessionOpenState, "aiPrefs" | "contextData" | "liveContextData">> & {
    readonly aiPrefs: Readonly<ChatSessionPreferences>;
    readonly contextData: Readonly<ChatSessionContextSnapshot> | null;
    readonly liveContextData: Readonly<ChatSessionContextSnapshot> | null;
  };
type ChatSessionStateWritable = ChatSessionGuardedState & ChatSessionOpenState;

function createInitialChatSessionState(): ChatSessionStateWritable {
  return {
    videoContextRemoved: false,
    contextData: null,
    currentContextKey: "",
    providers: [],
    chatHistory: [],
    savedConversations: [],
    currentConversationId: "",
    currentConversationMeta: null,
    liveContextData: null,
    liveContextKey: "",
    liveTabUrl: "",
    aiPrefs: {
      aiSystemPrompt: ""
    },
    asrTranscribingActive: false,
    chatThinkingLevel: null,
    webSearchEnabled: true,
    selectedModelValue: ""
  };
}

const chatSessionStateMutable: ChatSessionStateWritable = createInitialChatSessionState();

export const chatSessionState: ChatSessionState = chatSessionStateMutable;

export const chatSessionStateForTests = chatSessionStateMutable;

export function setVideoContextRemoved(removed: boolean): void {
  chatSessionStateMutable.videoContextRemoved = removed;
}

export function defaultProviderMissingKey(): ChatSessionProvider | undefined {
  return chatSessionState.providers.find(provider =>
    provider.id === chatSessionState.aiPrefs.defaultModel && !hasChatCredential(provider)
  );
}

export interface ConversationIdentityInput {
  id?: ConversationId | "";
  meta?: CurrentConversationMeta | null;
  history?: ChatSessionMessage[];
}

export function applyConversationIdentity({ id, meta, history }: ConversationIdentityInput): void {
  const prevId = chatSessionStateMutable.currentConversationId;
  if (id !== undefined) {
    if (!id || (id !== prevId && history !== undefined)) setVideoContextRemoved(false);
    if (id !== prevId && (prevId !== "" || id === "")) {
      clearTurnCapturedFrameCache();
      clearSessionToolApprovals();
    }
    chatSessionStateMutable.currentConversationId = id;
  }
  if (meta !== undefined) {
    chatSessionStateMutable.currentConversationMeta = meta;
  }
  if (history !== undefined) {
    chatSessionStateMutable.chatHistory = history;
  }
}

export function detachConversationIdentity(): void {
  clearTurnCapturedFrameCache();
  clearSessionToolApprovals();
  applyConversationIdentity({ id: "", meta: null, history: [] });
}

export function clearConversationIdentity(): void {
  clearTurnCapturedFrameCache();
  clearSessionToolApprovals();
  applyConversationIdentity({ id: "", meta: null });
}

export function ensureConversationId(id: ConversationId): void {
  if (chatSessionStateMutable.currentConversationId) {
    return;
  }
  chatSessionStateMutable.currentConversationId = id;
}

export function appendChatHistory(...messages: ChatSessionMessage[]): void {
  chatSessionStateMutable.chatHistory.push(...messages);
}

export function setSavedConversations(next: readonly ConversationSummaryInput[]): void {
  chatSessionStateMutable.savedConversations = next
    .map((item) => toConversationSummaryItem(item))
    .filter((item): item is ConversationSummaryItem => item !== null);
}

export function setAsrTranscribingActive(active: boolean): void {
  chatSessionStateMutable.asrTranscribingActive = active;
}

export function rebuildCurrentContextKeyFromContext(): void {
  chatSessionStateMutable.currentContextKey = buildContextKey(chatSessionStateMutable.contextData);
}

export function applyLiveContextToMain(): void {
  if (chatSessionStateMutable.liveContextData) {
    applyContextToMain(
      { ...chatSessionStateMutable.liveContextData },
      chatSessionStateMutable.liveContextKey
    );
  }
}

export function applyContextToMain(next: AiContext | null, preferredKey?: string): void {
  chatSessionStateMutable.contextData = next;
  chatSessionStateMutable.currentContextKey = preferredKey || buildContextKey(next);
}

export function applyContextSnapshot(payload: unknown): boolean {
  const next = payload && typeof payload === "object" ? (payload as AiContext) : null;
  const nextKey = buildContextKey(next);
  const contextChanged = Boolean(
    chatSessionStateMutable.currentContextKey && nextKey && nextKey !== chatSessionStateMutable.currentContextKey
  );
  if (contextChanged) {
    clearTurnCapturedFrameCache();
    clearSessionToolApprovals();
  }
  chatSessionStateMutable.contextData = next;
  chatSessionStateMutable.currentContextKey = nextKey;
  return contextChanged;
}

export function pinCurrentContextKey(key: string): void {
  chatSessionStateMutable.currentContextKey = key;
}

export function clearMainContext(): void {
  clearTurnCapturedFrameCache();
  clearSessionToolApprovals();
  chatSessionStateMutable.contextData = null;
  chatSessionStateMutable.currentContextKey = "";
}

export interface ChatSessionPrefsSnapshot {
  providers: ChatSessionProvider[];
  aiPrefs: ChatSessionPreferences;
  chatThinkingLevel: ThinkingLevelValue | null;
  webSearchEnabled: boolean;
}

export function applyProviderPrefs(snapshot: ChatSessionPrefsSnapshot): void {
  chatSessionStateMutable.providers = snapshot.providers;
  chatSessionStateMutable.aiPrefs = snapshot.aiPrefs;
  chatSessionStateMutable.chatThinkingLevel = snapshot.chatThinkingLevel;
  chatSessionStateMutable.webSearchEnabled = snapshot.webSearchEnabled;
}

export function setChatThinkingLevel(level: ThinkingLevelValue | null): void {
  chatSessionStateMutable.chatThinkingLevel = level;
}

export function setWebSearchEnabled(enabled: boolean): void {
  chatSessionStateMutable.webSearchEnabled = enabled;
}

export function setSelectedModelValue(value: string): void {
  chatSessionStateMutable.selectedModelValue = value;
}

export function noteLiveTabUrl(url: string): void {
  chatSessionStateMutable.liveTabUrl = url;
}

export function applyLiveContextSnapshot(payload: ChatSessionContextSnapshot | null): void {
  chatSessionStateMutable.liveContextData = payload;
  chatSessionStateMutable.liveContextKey = buildContextKey(payload);
}

export function resetLiveContext(): void {
  applyLiveContextSnapshot(null);
  chatSessionStateMutable.liveTabUrl = "";
}

export function resetChatSessionState(): void {
  clearTurnCapturedFrameCache();
  clearSessionToolApprovals();
  Object.assign(chatSessionStateMutable, createInitialChatSessionState());
}

export { resetChatSessionState as resetChatSessionStateForTests };
