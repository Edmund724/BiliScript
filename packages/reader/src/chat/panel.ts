import {
  buildAiContextRef,
  doesConversationMatchCurrentContext,
  formatConversationTimestamp,
  generateConversationId
} from "@biliscript/core/ai/conversation";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import type { ReaderEvent, ReaderSnapshot } from "../host/contracts.js";
import type { ReaderClient } from "../host/session.js";
import { exportReaderNote } from "../notes/export-actions.js";
import { clearSessionNoteRecords, recordSessionNoteReply } from "../notes/session-note-state.js";
import { createReaderChatComposer } from "../reader/chat-tab-composer.js";
import {
  buildChatEditorHtml,
  buildChatHistoryHtml,
  buildChatMessagesHtml,
  buildChatSendHtml,
  chatElement
} from "../reader/chat-template.js";
import { ids } from "../shared/dom-ids.js";
import { confirmDialog, dismissConfirmDialog } from "../ui/confirm-dialog.js";
import {
  appendChatHistory,
  applyContextToMain,
  applyConversationIdentity,
  chatSessionState,
  detachConversationIdentity,
  resetChatSessionState,
  setSavedConversations
} from "./chat-state.js";
import { createChatStreamRenderer, type ChatAssistantTurn } from "./chat-stream-render.js";
import type { OrdinaryConversation } from "./conversation-types.js";
import { createConversationReplay } from "./replay.js";
import { readerTimestamps } from "./timestamps.js";

export function mountChatPanel(
  root: HTMLElement,
  client: ReaderClient,
  clipKey: string,
  snapshot: ReaderSnapshot,
  session: DisposableContext
): { handle(event: ReaderEvent): void } {
  const { signal } = session;
  const { host } = client;
  const { clip } = snapshot;
  resetChatSessionState();
  applyContextToMain(clip, clipKey);
  root.innerHTML = `
    <div id="${ids.readingChatRoot}" class="biliscript-reading-chat reader-conversation">
      ${buildChatHistoryHtml(false)}
      ${buildChatMessagesHtml()}
      <div class="reader-conversation-status" role="status"></div>
      <footer class="chat-footer">
        <div class="chat-input-card">
          ${buildChatEditorHtml("聊聊这个视频")}
          <div id="${ids.readingChatInputBar}" class="chat-input-bar">
            <button type="button" class="chat-note-draft-btn" data-reader-action="chat-history">历史记录</button>
            <button type="button" class="chat-note-draft-btn" data-reader-action="chat-new">新对话</button>
            ${buildChatSendHtml(false, false)}
          </div>
        </div>
      </footer>
    </div>`;
  const messages = chatElement(root, ".chat-messages");
  const input = chatElement<HTMLTextAreaElement>(root, ".chat-input-editor textarea");
  const sendBtn = chatElement<HTMLButtonElement>(root, ".chat-send-btn");
  const history = chatElement(root, ".chat-history-popover");
  const list = chatElement(root, ".chat-history-list");
  const back = chatElement<HTMLButtonElement>(root, `#${ids.readingChatHistoryBackBtn}`);
  const showHistory = chatElement<HTMLButtonElement>(root, "[data-reader-action='chat-history']");
  const startNew = chatElement<HTMLButtonElement>(root, "[data-reader-action='chat-new']");
  const status = chatElement(root, ".reader-conversation-status");
  input.dataset.readerAction = "chat-input";
  input.setAttribute("aria-label", "对话输入");
  sendBtn.dataset.readerAction = "chat-send";

  let active: { requestId: string; conversationId: ConversationId; turn: ChatAssistantTurn } | undefined;
  let loading = false;
  let saving = false;
  let confirming = false;
  let historyVersion = 0;
  let hydratingRequest: string | undefined;
  const resumed = snapshot.activeTasks.find(task =>
    task.kind === "chat" && (!snapshot.conversationId || !task.conversationId || task.conversationId === snapshot.conversationId)
  );
  const queued: ReaderEvent[] = [];

  function notice(message: string): void {
    if (!session.disposed) status.textContent = message;
  }

  const renderer = createChatStreamRenderer({
    messages,
    getTimestampNavDeps: () => readerTimestamps(client, clipKey, snapshot, session, notice),
    onNotice: notice,
    onSaveNote: (_, raw) => exportReaderNote(host, clipKey, snapshot, raw, "download", signal)
  });
  const area = renderer.messageArea;
  const replay = createConversationReplay({
    renderer,
    updateLayout: () => composer.autosizeInput(),
    clearSuggestions: () => messages.querySelector(".chat-suggestions")?.remove()
  });
  const composer = createReaderChatComposer({
    input,
    sendBtn,
    signal,
    supportsShortcuts: client.capabilities.supportsShortcuts,
    onNotice: notice,
    chatRuntime: {
      sendTurn,
      isTurnActive: () => Boolean(active),
      stopActiveStream: () => void stop()
    }
  });

  function sync(): void {
    showHistory.disabled = startNew.disabled = Boolean(active) || loading || saving;
    input.readOnly = loading;
    composer.setStreamingUiState(Boolean(active));
    if (loading || saving) sendBtn.disabled = true;
  }

  function begin(requestId: string, conversationId: ConversationId): ChatAssistantTurn {
    active = { requestId, conversationId, turn: area.appendAssistantMessage({ runId: requestId }) };
    sync();
    return active.turn;
  }

  async function sendTurn(text: string): Promise<"accepted" | "ignored"> {
    const content = text.trim();
    if (session.disposed || !content || active || loading || saving) return "ignored";
    const conversationId = chatSessionState.currentConversationId || generateConversationId();
    const requestId = crypto.randomUUID();
    applyConversationIdentity({ id: conversationId });
    area.appendUserMessage(content, { historyIndex: chatSessionState.chatHistory.length });
    appendChatHistory({ role: "user", content });
    input.value = "";
    composer.autosizeInput();
    notice("");
    begin(requestId, conversationId);
    try {
      await host.startTask({
        kind: "chat", clipKey, requestId, conversationId,
        messages: chatSessionState.chatHistory.slice()
      });
    } catch (error) {
      handle({ type: "failed", clipKey, requestId, error: readErrorMessage(error, "发送失败，请重试") });
    }
    return "accepted";
  }

  async function stop(): Promise<void> {
    const task = active;
    if (!task || session.disposed) return;
    composer.setStreamingUiState(true, { stopping: true });
    try {
      await host.cancelTask({ clipKey, requestId: task.requestId });
      handle({ type: "cancelled", clipKey, requestId: task.requestId });
    } catch (error) {
      if (active !== task || session.disposed) return;
      sync();
      notice(`停止失败，请重试。${readErrorMessage(error, "")}`);
    }
  }

  async function persist(id: ConversationId): Promise<void> {
    const meta = chatSessionState.currentConversationMeta;
    const now = Date.now();
    const conversation: OrdinaryConversation = {
      id, kind: "chat",
      contextKey: clipKey, contextTitle: clip.title || "", contextUrl: clip.url || "",
      isVideoContext: true, contextRef: buildAiContextRef(clip),
      title: meta?.title || chatSessionState.chatHistory[0]?.content.slice(0, 48) || "新对话",
      createdAt: meta?.createdAt ?? now, updatedAt: now, messages: chatSessionState.chatHistory.slice(),
      ...(meta?.summaryAnchor ? { summaryAnchor: meta.summaryAnchor } : {}),
      ...(meta?.transcriptMode ? { transcriptMode: meta.transcriptMode } : {})
    };
    applyConversationIdentity({ meta: conversation });
    saving = true;
    sync();
    try {
      await host.saveConversation(conversation);
    } catch (error) {
      notice(`对话保存失败。${readErrorMessage(error, "请检查存储空间")}`);
    } finally {
      saving = false;
      if (!session.disposed) sync();
    }
  }

  function handle(event: ReaderEvent): void {
    if (session.disposed || event.clipKey !== clipKey || !("requestId" in event)) return;
    if (event.type !== "chat" && event.type !== "progress" && event.type !== "failed" && event.type !== "cancelled") return;
    if (hydratingRequest === event.requestId) {
      queued.push(event);
      return;
    }
    if (!active || active.requestId !== event.requestId) return;
    const { conversationId, turn } = active;
    if (event.type === "chat" && event.conversationId !== conversationId) return;
    const update = event.type === "chat" ? event.event : event;
    switch (update.type) {
      case "progress": return notice(update.message);
      case "notice": return notice(update.data);
      case "tool-call": return notice(`正在调用 ${update.name}`);
      case "video-navigation": return notice(update.label);
      case "stream-reset": return turn.reset();
      case "reasoning": return turn.appendThinking(update.data);
      case "token":
        notice("");
        return turn.appendToken(update.data);
      case "error":
      case "failed": {
        const history = chatSessionState.chatHistory;
        const prompt = history.at(-1);
        if (prompt?.role === "user") {
          applyConversationIdentity({ history: history.slice(0, -1) });
          if (!input.value) input.value = prompt.content;
          composer.autosizeInput();
        }
        active = undefined;
        notice("");
        turn.fail(update.error);
        sync();
        return;
      }
      case "cancelled":
      case "stopped":
      case "done": {
        active = undefined;
        notice("");
        const stopped = update.type !== "done";
        const historyIndex = chatSessionState.chatHistory.length;
        const content = turn.finish({ historyIndex, stopped });
        const thinking = turn.getThinking?.();
        appendChatHistory({ role: "assistant", content, ...(stopped ? { stopped } : {}), ...(thinking ? { thinking } : {}) });
        if (!stopped) recordSessionNoteReply({ contextKey: clipKey, markdown: content, capturedFrames: [], isVideoNote: false });
        void persist(conversationId);
        return;
      }
      default: {
        const exhaustive: never = update;
        return exhaustive;
      }
    }
  }

  function closeHistory(): void {
    historyVersion++;
    history.hidden = true;
    showHistory.focus();
  }

  async function load(id: ConversationId, resume = false): Promise<void> {
    if (session.disposed || loading || saving || active) return;
    loading = true;
    hydratingRequest = resume ? resumed?.requestId : undefined;
    sync();
    if (!history.hidden) closeHistory();
    try {
      const conversation = await host.loadConversation(id);
      if (session.disposed) return;
      if (conversation?.kind === "chat" && conversation.id === id) {
        notice("");
        applyConversationIdentity({ id, meta: conversation, history: conversation.messages.slice() });
        replay.render();
        await replay.inFlight;
      } else if (!resume) {
        notice("对话不存在，请重新打开历史记录");
      }
    } catch (error) {
      hydratingRequest = undefined;
      queued.length = 0;
      notice(`加载对话失败，请重试。${readErrorMessage(error, "")}`);
    } finally {
      loading = false;
      if (!session.disposed) {
        if (hydratingRequest && resumed) {
          hydratingRequest = undefined;
          applyConversationIdentity({ id });
          const turn = begin(resumed.requestId, id);
          if (resumed.partialText) turn.appendToken(resumed.partialText);
          queued.splice(0).forEach(handle);
        } else sync();
      }
    }
  }

  function reset(): void {
    replay.invalidate();
    area.clear();
    detachConversationIdentity();
    notice("");
    input.value = "";
    composer.autosizeInput();
  }

  async function listHistory(): Promise<void> {
    if (session.disposed) return;
    const version = ++historyVersion;
    history.hidden = false;
    back.focus();
    list.textContent = "正在加载…";
    try {
      const items = await host.listConversations();
      if (session.disposed || version !== historyVersion) return;
      setSavedConversations(items.filter(item =>
        item.kind === "chat" && (item.contextKey === clipKey || doesConversationMatchCurrentContext(item, clip))
      ));
      list.textContent = chatSessionState.savedConversations.length ? "" : "当前视频暂无对话";
      for (const item of chatSessionState.savedConversations) {
        const row = root.ownerDocument.createElement("div");
        row.className = "chat-history-item";
        const open = root.ownerDocument.createElement("button");
        open.type = "button";
        open.className = "chat-history-open";
        open.textContent = `${item.title} · ${formatConversationTimestamp(item.updatedAt)}`;
        open.addEventListener("click", () => {
          if (version === historyVersion) void load(item.id);
        });
        const remove = root.ownerDocument.createElement("button");
        remove.type = "button";
        remove.className = "chat-history-clear-btn";
        remove.textContent = "删除";
        remove.addEventListener("click", async () => {
          if (session.disposed || confirming || version !== historyVersion) return;
          confirming = true;
          const confirmed = await confirmDialog({
            message: `确定删除对话“${item.title}”吗？`, confirmText: "删除", danger: true
          });
          confirming = false;
          if (!confirmed || session.disposed) return;
          try {
            await host.deleteConversation(item.id);
            if (session.disposed) return;
            if (chatSessionState.currentConversationId === item.id) reset();
            if (version === historyVersion) await listHistory();
          } catch (error) {
            if (!session.disposed) list.textContent = `删除失败，请重试。${readErrorMessage(error, "")}`;
          }
        });
        row.append(open, remove);
        list.append(row);
      }
    } catch (error) {
      if (!session.disposed && version === historyVersion) list.textContent = `加载历史记录失败。${readErrorMessage(error, "")}`;
    }
  }

  showHistory.addEventListener("click", () => void listHistory(), { signal });
  back.addEventListener("click", closeHistory, { signal });
  startNew.addEventListener("click", reset, { signal });
  composer.bind();
  session.track(() => {
    if (confirming) dismissConfirmDialog();
    replay.invalidate();
    composer.cancelAnimations();
    area.clear();
    clearSessionNoteRecords();
    resetChatSessionState();
  });
  const id = snapshot.conversationId ?? resumed?.conversationId;
  if (id) void load(id, Boolean(resumed));
  return { handle };
}
