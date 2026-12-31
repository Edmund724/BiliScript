import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { ChatTurnKind } from "../../chat/chat-runtime.js";
import type { LiveChatController } from "../../live/live-chat-controller.js";
import type { FullscreenLiveOverlay } from "../../live/fullscreen-live-overlay.js";
import type { SidePanelMigrationChatDraft } from "../../shared/side-panel-protocol.js";
import type { ReaderChatModelPanel } from "./model-panel.js";

export type ChatThinkingControls = Pick<ReaderChatModelPanel, "getThinkingView" | "setThinkingLevel">;

export interface ReaderChatTabDomain {
  getChatThinkingControls(): Promise<ChatThinkingControls>;
  ensureChatTabActivated(opts?: { consumeIntent?: boolean }): Promise<void>;
  resumeBatchRetry(plan: import("@biliscript/core/ai/batch-summary").BatchRetryPlan): void;
  applyMigrationState(patch: {
    activeConversationId?: string;
    chatDraft?: SidePanelMigrationChatDraft;
  }): Promise<void>;
  openNoteDraftDrawer(): Promise<void>;
  refreshNoteDraftIndicator(): Promise<void>;
  stopChatSpeech(): void;
  deactivateChatTabOverlays(): void;
  closeChatSession(): void;
  runQuickActionPrompt(prompt: string, opts?: { turnKind?: ChatTurnKind }): Promise<boolean>;
  runVideoNotePrompt(): Promise<boolean>;
  startNewChatConversation(): Promise<void>;
  openChatHistoryPopover(): Promise<void>;
  startChatScreenshot(): Promise<void>;
  stopLiveCompanion(): void;
  startLiveCompanion(): Promise<boolean>;
  getLiveController(): LiveChatController | null;
  ensureFullscreenOverlay(): FullscreenLiveOverlay;
  getFullscreenLiveOverlay(): FullscreenLiveOverlay | null;
}

const loader = createLazyLoader<ReaderChatTabDomain>(() => import("./tab.js"));

export function ensureReaderChatTab(): Promise<ReaderChatTabDomain> {
  return loader.load();
}

export function isReaderChatTabLoaded(): boolean {
  return loader.isLoaded();
}
