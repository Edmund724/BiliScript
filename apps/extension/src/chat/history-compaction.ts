import { canCompactHistory, isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import { isGeneralMainStreamId } from "@biliscript/core/ai/conversation-types";
import { findLatestSegmentId, generalSegmentAnchor } from "@biliscript/core/ai/general-stream";
import { generalPanel } from "../general/panel-link.js";
import { snapshotGeneralSegment } from "../general/segment-history.js";
import { applyConversationIdentity, chatSessionState } from "@biliscript/reader/chat/chat-state";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import type { OffscreenCompactHistoryMessage } from "../shared/messaging-protocol.js";
import type { ChatRuntimePort, CreateChatRuntimeDeps } from "./chat-runtime.js";
import { isChatPortMessage, type ChatCompactHistoryResultEvent } from "./protocol.js";

type Snapshot = Omit<OffscreenCompactHistoryMessage, "action" | "mode">;

export function applyCompactionResult(result: ChatCompactHistoryResultEvent): void {
  if (!result.ok || !result.summaryAnchor || isGeneralMainStreamId(result.conversationId)) return;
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

  function pendingKey(id: string, segmentId?: string): string {
    return segmentId ? JSON.stringify([id, segmentId]) : id;
  }

  function manualSnapshot() {
    const id = chatSessionState.currentConversationId;
    if (!id || isTurnActive() || deps.generalStreamView?.pending) return;
    const general = isGeneralMainStreamId(id);
    const segmentId = general ? generalPanel()?.activeSegmentId || findLatestSegmentId(chatSessionState.chatHistory) : undefined;
    if (manual.has(pendingKey(id, segmentId))) return;
    const history = general ? snapshotGeneralSegment(segmentId) : chatSessionState.chatHistory;
    const summaryAnchor = general ? undefined : chatSessionState.currentConversationMeta?.summaryAnchor;
    if (!canCompactHistory(history, summaryAnchor)) return;
    return {
      conversationId: id, history,
      ...(segmentId ? { segmentId } : {}),
      ...(summaryAnchor ? { summaryAnchor } : {})
    };
  }

  function canCompactConversation(): boolean | Promise<boolean> {
    const snapshot = manualSnapshot();
    if (!snapshot?.segmentId) return !!snapshot;
    const { segmentId, history } = snapshot;
    return resolveActiveSubtitleStore().getGeneralSegmentAnchor(segmentId).then(anchor =>
      manualSnapshot()?.segmentId === segmentId &&
      canCompactHistory(history, generalSegmentAnchor(history, segmentId, anchor))
    ).catch(() => false);
  }

  async function request(snapshot: Snapshot, mode: OffscreenCompactHistoryMessage["mode"]): Promise<void> {
    const { conversationId, history, summaryAnchor } = snapshot;
    if (!conversationId || !canCompactHistory(history, summaryAnchor)) return;
    const pending = mode === "manual" ? manual : background;
    const key = pendingKey(conversationId, snapshot.segmentId);
    if (pending.has(key)) return;
    pending.add(key);
    const notice = deps.ui.inputNotice;
    const tag = "compact-" + conversationId;
    if (mode === "manual") notice.show("正在压缩对话…", 0, { spinner: true, tag });
    let port: ChatRuntimePort | undefined;
    let finished = false;
    const finish = (result?: ChatCompactHistoryResultEvent) => {
      if (finished) return;
      finished = true;
      pending.delete(key);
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
    const snapshot = manualSnapshot();
    if (!snapshot) return;
    const providerId = deps.getProviderId();
    const model = deps.getSelectedModel();
    if (!providerId || !model) {
      deps.ui.inputNotice.show("请先选择对话模型，再压缩对话。", 4000);
      return;
    }
    void request({ ...snapshot, providerId, model, history: [...snapshot.history] }, "manual");
  }

  return { canCompactConversation, compactConversation, schedule: (snapshot: Snapshot) => request(snapshot, "background") };
}
