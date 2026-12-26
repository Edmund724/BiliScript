import { canCompactHistory, isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import { applyConversationIdentity, chatSessionState } from "@biliscript/reader/chat/chat-state";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import type { OffscreenCompactHistoryMessage } from "../shared/messaging-protocol.js";
import type { ChatRuntimePort, CreateChatRuntimeDeps } from "./chat-runtime.js";
import { isChatPortMessage, type ChatCompactHistoryResultEvent } from "./protocol.js";

type Snapshot = Omit<OffscreenCompactHistoryMessage, "action" | "mode">;

export function applyCompactionResult(result: ChatCompactHistoryResultEvent): void {
  if (!result.ok || !result.summaryAnchor) return;
  const meta = chatSessionState.currentConversationMeta;
  if (!meta || meta.id !== result.conversationId || chatSessionState.currentConversationId !== meta.id) return;
  const anchor = result.summaryAnchor;
  if (anchor.coveredMessageCount <= (meta.summaryAnchor?.coveredMessageCount ?? 0) ||
      !isSummaryAnchorValidForMessages(chatSessionState.chatHistory, anchor)) return;
  applyConversationIdentity({ meta: { ...meta, summaryAnchor: { ...anchor } } });
}

export function createHistoryCompaction(deps: CreateChatRuntimeDeps, isTurnActive: () => boolean) {
  const manual = new Set<string>();
  const background = new Set<string>();

  function canCompactConversation(): boolean {
    const id = chatSessionState.currentConversationId;
    return !!id && !isTurnActive() && !manual.has(id) &&
      canCompactHistory(chatSessionState.chatHistory, chatSessionState.currentConversationMeta?.summaryAnchor);
  }

  async function request(snapshot: Snapshot, mode: OffscreenCompactHistoryMessage["mode"]): Promise<void> {
    const { conversationId, history, summaryAnchor } = snapshot;
    if (!conversationId || !canCompactHistory(history, summaryAnchor)) return;
    const pending = mode === "manual" ? manual : background;
    if (pending.has(conversationId)) return;
    pending.add(conversationId);
    const notice = deps.ui.inputNotice;
    const tag = "compact-" + conversationId;
    if (mode === "manual") notice.show("正在压缩对话…", 0, { spinner: true, tag });
    let port: ChatRuntimePort | undefined;
    let finished = false;
    const finish = (result?: ChatCompactHistoryResultEvent) => {
      if (finished) return;
      finished = true;
      pending.delete(conversationId);
      if (result) applyCompactionResult(result);
      if (mode === "manual" && notice.getActiveTag?.() === tag) {
        if (chatSessionState.currentConversationId !== conversationId || deps.isSessionClosed?.()) notice.clear(tag);
        else if (!result?.ok) notice.show("对话压缩失败，原始记录已保留，请重试", 5000);
        else if (!result.summaryAnchor) notice.show("当前对话无需压缩", 3000);
        else notice.show("对话已压缩，原始记录已保留", 3000, { tone: "success" });
      }
      port?.disconnect();
    };
    try {
      port = await deps.connectPort();
      port.onMessage.addListener(msg => {
        if (isChatPortMessage(msg) && msg.type === "compact-history-result" && msg.conversationId === conversationId) {
          finish(msg);
        }
      });
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        finish();
      });
      port.postMessage({
        ...snapshot, action: "compact-history", mode,
        history: history.map(message => {
          if (message.role !== "user" || !message.images?.length) return message;
          return { ...message, images: message.images.map(({ mime }) => ({ mime, data: "" })) };
        })
      } satisfies OffscreenCompactHistoryMessage);
    } catch {
      finish();
    }
  }

  function compactConversation(): void {
    const id = chatSessionState.currentConversationId;
    if (!id || !canCompactConversation()) return;
    const providerId = deps.getProviderId();
    const model = deps.getSelectedModel();
    if (!providerId || !model) {
      deps.ui.inputNotice.show("请先选择对话模型，再压缩对话。", 4000);
      return;
    }
    const summaryAnchor = chatSessionState.currentConversationMeta?.summaryAnchor;
    void request({
      conversationId: id, providerId, model,
      history: [...chatSessionState.chatHistory],
      ...(summaryAnchor ? { summaryAnchor } : {})
    }, "manual");
  }

  return { canCompactConversation, compactConversation, schedule: (snapshot: Snapshot) => request(snapshot, "background") };
}
