import {
  buildAiContextRef,
  doesConversationMatchCurrentContext,
  formatConversationTimestamp,
  generateConversationId
} from "@biliscript/core/ai/conversation";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { AI_THINKING_LEVEL_VALUES, normalizeThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import { clipState, state } from "../core/state.js";
import type { ReaderEvent } from "../host/contracts.js";
import type { ReadingPanelContext } from "../reader/mount.js";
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

export interface ChatDraft {
  snapshotId: ConversationId | "";
  conversationId: ConversationId | "";
  text: string;
}

export function mountChatPanel(
  root: HTMLElement,
  context: ReadingPanelContext,
  appendNote: ((markdown: string) => Promise<{ ok: boolean; error?: string }>) | undefined,
  draft: ChatDraft | undefined
) {
  const { client, clipKey, snapshot, session } = context;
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
            <button type="button" class="chat-note-draft-btn" data-reader-action="chat-history" aria-label="历史记录">历史</button>
            <button type="button" class="chat-note-draft-btn" data-reader-action="chat-new">新对话</button>
            <select aria-label="思考强度" disabled></select>
            <button type="button" class="chat-note-draft-btn" aria-label="联网搜索" disabled>联网</button>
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
  const thinking = chatElement<HTMLSelectElement>(root, '[aria-label="思考强度"]');
  const search = chatElement<HTMLButtonElement>(root, '[aria-label="联网搜索"]');
  for (const level of AI_THINKING_LEVEL_VALUES) {
    const label = level === "default" ? "默认" : level === "off" ? "关" : level;
    thinking.add(new Option(`思考 · ${label}`, level));
  }
  const status = chatElement(root, ".reader-conversation-status");
  input.dataset.readerAction = "chat-input";
  input.setAttribute("aria-label", "对话输入");
  sendBtn.dataset.readerAction = "chat-send";

  let active: { requestId: string; conversationId: ConversationId; turn: ChatAssistantTurn } | undefined;
  let preparingAsr = false;
  let prepareSeq = 0;
  let loading: "snapshot" | "history" | undefined;
  let saving = false;
  let updating = false;
  let confirming = false;
  let historyVersion = 0;
  let hydratingRequest: string | undefined;
  const target = context.options.initialConversationId;
  const selectedId = target && (!draft || draft.conversationId === target) ? target : snapshot.conversationId;
  const resumed = snapshot.activeTasks.find(task =>
    task.kind === "chat" && (!selectedId || !task.conversationId || task.conversationId === selectedId)
  );
  const queued: ReaderEvent[] = [];
  let snapshotId: ConversationId | "" = snapshot.conversationId ?? resumed?.conversationId ?? "";
  const keepLocalSelection = !resumed && draft?.text && draft.snapshotId === snapshotId;
  const initialId = keepLocalSelection ? draft.conversationId : selectedId ?? snapshotId;
  function getDraft(): ChatDraft {
    const conversationId = loading === "snapshot" ? initialId : chatSessionState.currentConversationId;
    return { snapshotId, conversationId, text: input.value };
  }

  function notice(message: string): void {
    if (!session.disposed) status.textContent = message;
  }

  function applySettings() {
    thinking.value = state.settings.aiThinkingLevel;
    search.setAttribute("aria-pressed", String(state.settings.webSearchEnabled));
    thinking.disabled = search.disabled = updating;
  }

  async function changeSettings(patch: Partial<KnownSettings>) {
    updating = true;
    thinking.disabled = search.disabled = true;
    sync();
    try {
      await host.saveSettings(patch);
      if (!session.disposed) state.patchSettings(patch);
    } catch (error) {
      notice(readErrorMessage(error, "无法保存对话设置，请重试。"));
    } finally {
      updating = false;
      if (!session.disposed) {
        applySettings();
        sync();
      }
    }
  }

  thinking.addEventListener("change", () => void changeSettings({
    aiThinkingLevel: normalizeThinkingLevel(thinking.value)
  }), { signal });
  search.addEventListener("click", () => void changeSettings({
    webSearchEnabled: !state.settings.webSearchEnabled
  }), { signal });

  const renderer = createChatStreamRenderer({
    messages,
    getTimestampNavDeps: () =>
      readerTimestamps(client, clipKey, snapshot, session, notice, {
        tooltipContainer: messages,
        requireChatDanmakuEnabled: true
      }),
    onNotice: notice,
    ...(appendNote ? { onAppendToNote: (_: number, raw: string) => appendNote(raw) } : {}),
    ...(context.options.supportsExport === false ? {} : {
      onSaveNote: (_: number, raw: string) => exportReaderNote(host, clipKey, snapshot, raw, "download", signal)
    })
  });
  if (typeof ResizeObserver !== "undefined") {
    const resize = new ResizeObserver(() => renderer.scrollToBottom(false, { instant: true }));
    resize.observe(messages);
    session.track(() => resize.disconnect());
  }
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
      isTurnActive: () => Boolean(active || preparingAsr),
      stopActiveStream: () => void stop()
    }
  });

  function sync(): void {
    showHistory.disabled = startNew.disabled = Boolean(active || preparingAsr || loading || saving);
    input.readOnly = Boolean(loading);
    composer.setStreamingUiState(Boolean(active || preparingAsr));
    if (loading || saving || (updating && !active && !preparingAsr)) sendBtn.disabled = true;
  }

  function begin(requestId: string, conversationId: ConversationId): ChatAssistantTurn {
    active = { requestId, conversationId, turn: area.appendAssistantMessage({ runId: requestId }) };
    sync();
    return active.turn;
  }

  async function sendTurn(text: string): Promise<"accepted" | "ignored"> {
    const content = text.trim();
    if (session.disposed || !content || active || preparingAsr || loading || saving || updating) return "ignored";
    if (
      clipState.subtitleBody.length === 0 &&
      snapshot.asrEligible === true &&
      context.options.supportsAsr !== false
    ) {
      const seq = ++prepareSeq;
      preparingAsr = true;
      sync();
      const result = await context.ensureSubtitlesForAiAction({
        onProgress: (message) => {
          if (!session.disposed && seq === prepareSeq) {
            notice(message || "正在进行语音转写，完成后自动发送…");
          }
        },
        isCancelled: () => seq !== prepareSeq
      });
      if (session.disposed || seq !== prepareSeq) return "ignored";
      preparingAsr = false;
      if (!result.ok) {
        sync();
        if (result.error) notice(result.error);
        return "ignored";
      }
    }
    const conversationId = chatSessionState.currentConversationId || generateConversationId();
    const requestId = crypto.randomUUID();
    applyConversationIdentity({ id: conversationId });
    area.appendUserMessage(content, { historyIndex: chatSessionState.chatHistory.length });
    appendChatHistory({ role: "user", content });
    input.value = "";
    composer.autosizeInput();
    notice("");
    begin(requestId, conversationId);
    await submit(requestId, conversationId, false);
    return "accepted";
  }

  async function submit(requestId: string, conversationId: ConversationId, costConfirmed: boolean) {
    try {
      await host.startTask({
        kind: "chat", clipKey, requestId, conversationId, costConfirmed,
        messages: chatSessionState.chatHistory.slice()
      });
    } catch (error) {
      handle({ type: "failed", clipKey, requestId, error: readErrorMessage(error, "发送失败，请重试") });
    }
  }

  async function stop(): Promise<void> {
    if (preparingAsr && !session.disposed) {
      prepareSeq += 1;
      preparingAsr = false;
      notice("");
      sync();
      try {
        await context.cancelActiveAsr();
      } catch (error) {
        if (!session.disposed) notice(`停止失败，请重试。${readErrorMessage(error, "")}`);
      }
      return;
    }
    const task = active;
    if (!task || session.disposed) return;
    composer.setStreamingUiState(true, { stopping: true });
    try {
      await host.cancelTask({ clipKey, requestId: task.requestId });
      if (!client.capabilities.persistsChatTurns) handle({ type: "cancelled", clipKey, requestId: task.requestId });
    } catch (error) {
      if (active !== task || session.disposed) return;
      sync();
      notice(`停止失败，请重试。${readErrorMessage(error, "")}`);
    }
  }

  async function persist(id: ConversationId): Promise<void> {
    const meta = chatSessionState.currentConversationMeta;
    const includeVideoDanmaku =
      (chatSessionState.contextData?.summaryIncludeDanmaku ?? state.settings?.summaryIncludeDanmaku) === true;
    const danmakuDigest = compactDanmakuDigest(
      meta?.danmakuDigest ??
        (includeVideoDanmaku
          ? (chatSessionState.contextData?.danmakuDigest ?? clip.danmakuDigest)
          : null)
    );
    const now = Date.now();
    const conversation: OrdinaryConversation = {
      id, kind: "chat",
      contextKey: clipKey, contextTitle: clip.title || "", contextUrl: clip.url || "",
      isVideoContext: true, contextRef: buildAiContextRef(clip),
      title: meta?.title || chatSessionState.chatHistory[0]?.content.slice(0, 48) || "新对话",
      createdAt: meta?.createdAt ?? now, updatedAt: now, messages: chatSessionState.chatHistory.slice(),
      ...(meta?.summaryAnchor ? { summaryAnchor: meta.summaryAnchor } : {}),
      ...(meta?.transcriptMode ? { transcriptMode: meta.transcriptMode } : {}),
      ...(danmakuDigest ? { danmakuDigest } : {})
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

  async function syncPersistedConversationMeta(id: ConversationId): Promise<void> {
    try {
      const conversation = await host.loadConversation(id);
      if (session.disposed || chatSessionState.currentConversationId !== id) return;
      if (!conversation || conversation.kind !== "chat" || conversation.id !== id) return;
      const danmakuDigest = compactDanmakuDigest(conversation.danmakuDigest);
      const prevMeta = chatSessionState.currentConversationMeta;
      const nextMeta = {
        ...prevMeta,
        id: conversation.id,
        title: conversation.title,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        contextKey: conversation.contextKey,
        contextTitle: conversation.contextTitle,
        contextUrl: conversation.contextUrl,
        isVideoContext: conversation.isVideoContext !== false,
        contextRef: conversation.contextRef ?? prevMeta?.contextRef ?? null,
        ...(conversation.transcriptMode ? { transcriptMode: conversation.transcriptMode } : {}),
        ...(conversation.summaryAnchor ? { summaryAnchor: conversation.summaryAnchor } : {}),
        ...(danmakuDigest ? { danmakuDigest } : {})
      };
      if (!danmakuDigest) {
        delete nextMeta.danmakuDigest;
      }
      applyConversationIdentity({ meta: nextMeta });
      if (danmakuDigest && !clipState.danmakuDigest) {
        clipState.setDanmakuDigest(danmakuDigest);
        clipState.setDanmakuStatus("present");
      }
    } catch {}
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
        if (update.error.startsWith("费用确认：")) {
          const task = active;
          confirming = true;
          void confirmDialog({ message: update.error, confirmText: "确认本次生成" }).then(ok => {
            confirming = false;
            if (session.disposed || active !== task) return;
            if (!ok) {
              handle({ type: "failed", requestId: task.requestId, clipKey, error: "已取消本次生成。" });
              return;
            }
            turn.reset();
            task.requestId = crypto.randomUUID();
            void submit(task.requestId, conversationId, true);
          });
          return;
        }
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
        snapshotId = conversationId;
        const stopped = update.type !== "done";
        const historyIndex = chatSessionState.chatHistory.length;
        const content = turn.finish({ historyIndex, stopped });
        const thinking = turn.getThinking?.();
        appendChatHistory({ role: "assistant", content, ...(stopped ? { stopped } : {}), ...(thinking ? { thinking } : {}) });
        if (!stopped) recordSessionNoteReply({ contextKey: clipKey, markdown: content, capturedFrames: [], isVideoNote: false });
        if (client.capabilities.persistsChatTurns) {
          sync();
          void syncPersistedConversationMeta(conversationId);
        } else {
          void persist(conversationId);
        }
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

  async function load(id: ConversationId, source: "snapshot" | "history"): Promise<void> {
    if (session.disposed || loading || saving || active) return;
    loading = source;
    const resume = source === "snapshot" && Boolean(resumed);
    hydratingRequest = resume ? resumed?.requestId : undefined;
    sync();
    const switching = source === "history" && id !== chatSessionState.currentConversationId;
    if (!history.hidden) closeHistory();
    try {
      const conversation = await host.loadConversation(id);
      if (session.disposed) return;
      if (conversation?.kind === "chat" && conversation.id === id) {
        notice("");
        if (resume && conversation.messages.at(-1)?.role === "assistant") {
          hydratingRequest = undefined;
          queued.length = 0;
        }
        if (switching) input.value = "";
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
      loading = undefined;
      if (!session.disposed) {
        if (hydratingRequest && resumed) {
          hydratingRequest = undefined;
          applyConversationIdentity({ id });
          const turn = begin(resumed.requestId, id);
          notice(resumed.progress ?? "");
          if (resumed.partialThinking) turn.appendThinking(resumed.partialThinking);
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
          if (version === historyVersion) void load(item.id, "history");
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
  if (draft?.conversationId === initialId) {
    input.value = draft.text;
    composer.autosizeInput();
  }
  if (initialId) void load(initialId, "snapshot");
  return { handle, applySettings, getDraft };
}
