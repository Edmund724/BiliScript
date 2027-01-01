import {
  generalConversationTitle,
  isGeneralMainStreamId,
  normalizeConversations,
  retainLatestImage
} from "@biliscript/core/ai/conversation";
import { quotesEqual } from "@biliscript/core/ai/chat-protocol";
import { toConversationSummaryItem, type ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { textAttachmentsEqual } from "@biliscript/core/shared/text-attachments";
import { applyConversationIdentity, chatSessionState } from "@biliscript/reader/chat/chat-state";
import { bindQuizProgress } from "@biliscript/reader/ui/native-widget-render";
import type { ChatAssistantTurn, ChatMessageArea } from "@biliscript/reader/chat/chat-stream-render";
import { approveToolForSession } from "@biliscript/reader/chat/tool-approval-state";
import type { ChatRuntimePort, ChatRuntimeUi } from "../chat/chat-runtime.js";
import { isSteerResult, type ChatPortMessage } from "../chat/protocol.js";
import { imagesEqual } from "../chat/composer-draft.js";
import { applyConversationSyncSignal } from "../chat/conversation-store.js";
import {
  CONVERSATIONS_SYNC_SIGNAL_KEY, extractImagesForAtomicWrite, getTabClientId, patchSavedConversationSummaries
} from "../chat/conversation-storage.js";
import { isHostPermissionGateError } from "../core/host-permissions.js";
import {
  OffscreenPortClientError,
  openOffscreenPort,
  type OffscreenPortConnection
} from "../core/offscreen-port-client.js";
import { toWirePutChatImageInput } from "../subtitle/store-client.js";
import { getGeneralDraft, restoreGeneralDraft, watchGeneralDraft } from "./composer.js";
import {
  GENERAL_SESSION_PORT, type GeneralClientMessage, type GeneralCommit, type GeneralDraft,
  type GeneralServerMessage, type GeneralTurnRecord, type GeneralTurnView
} from "./session-protocol.js";

interface GeneralClientOptions {
  sessionId: ConversationId;
  windowId: number;
  segmentId: string;
  messages: HTMLElement;
  messageArea: ChatMessageArea;
  ui: ChatRuntimeUi;
  setStreaming: (active: boolean) => void;
  replay: () => void;
  onHistoryChange: () => void;
  isSegmentVisible?: (segmentId: string) => boolean;
  onBrowserChange: (enabled: boolean) => void;
}

async function prepareRecord(
  id: ConversationId, messages: ChatSessionMessage[], clearAnchor: boolean
): Promise<GeneralTurnRecord> {
  const meta = chatSessionState.currentConversationMeta;
  const now = Date.now();
  const [conversation] = normalizeConversations([{
    id,
    kind: "chat",
    title: isGeneralMainStreamId(id)
      ? "通用对话"
      : generalConversationTitle(messages.find(item => item.role === "user")?.content ?? ""),
    contextKey: "general",
    contextTitle: "",
    contextUrl: "",
    isVideoContext: false,
    contextRef: { isVideoContext: false },
    createdAt: meta?.createdAt ?? now,
    updatedAt: now,
    messages: retainLatestImage(messages),
    ...(!clearAnchor && meta?.summaryAnchor ? { summaryAnchor: meta.summaryAnchor } : {})
  }]);
  if (!conversation) throw new Error("无法准备通用对话记录，请重试");
  const { persisted, images } = extractImagesForAtomicWrite([conversation]);
  const record = persisted[0];
  if (!record) throw new Error("无法准备通用对话附件，请重试");
  if (clearAnchor) record.summaryAnchor = null;
  return { conversation: record, chatImages: await Promise.all(images.map(toWirePutChatImageInput)) };
}

function isSessionReply(value: unknown): value is GeneralServerMessage {
  return isRecord(value) && typeof value.type === "string" &&
    ["browser", "bound", "draft", "started", "event", "reserved", "committed", "closed"].includes(value.type);
}

function sameDraft(a: GeneralDraft, b: GeneralDraft): boolean {
  return a.text === b.text && quotesEqual(a.quote, b.quote) && textAttachmentsEqual(a.attachments, b.attachments) &&
    JSON.stringify(a.mentions) === JSON.stringify(b.mentions) &&
    imagesEqual(a.images, b.images);
}

export function createGeneralSession(options: GeneralClientOptions) {
  const { sessionId, windowId, messageArea, ui } = options;
  let port: OffscreenPortConnection | undefined;
  let binding: Promise<void> | undefined;
  let cancelBinding: (() => void) | undefined;
  let watch: (() => void) | undefined;
  const drafts = new Map<string, GeneralDraft>();
  const blank: GeneralDraft = { text: "", images: [], attachments: [], mentions: [] };
  let segmentId = options.segmentId;
  let restoring = false;
  let disposed = false;
  let remote: { turnId: string; turn: ChatAssistantTurn; view: GeneralTurnView } | undefined;
  let reservation: { turnId: string; resolve: (accepted: boolean) => void } | undefined;
  let local: {
    turnId: string;
    message?: (message: unknown) => void;
    disconnected?: () => void;
  } | undefined;

  function send(message: GeneralClientMessage): void {
    if (!port) throw new Error("通用对话连接已断开，请重新打开侧栏");
    port.postMessage(message);
  }

  function updateDraft(id: string, draft: GeneralDraft | null): void {
    if (draft) drafts.set(id, draft);
    else drafts.delete(id);
  }

  function writeDraft(id: string, draft: GeneralDraft): void {
    if (sameDraft(drafts.get(id) ?? blank, draft)) return;
    const next = sameDraft(draft, blank) ? null : draft;
    updateDraft(id, next);
    if (port && watch) send({ action: "draft", segmentId: id, draft: next });
  }

  function publish(): void {
    if (restoring || disposed || chatSessionState.currentConversationId !== sessionId) return;
    writeDraft(segmentId, getGeneralDraft());
  }

  function restore(): void {
    if (chatSessionState.currentConversationId !== sessionId) return;
    const draft = drafts.get(segmentId) ?? blank;
    if (sameDraft(getGeneralDraft(), draft)) return;
    restoring = true;
    try {
      restoreGeneralDraft(draft);
    } finally {
      restoring = false;
    }
  }

  function selectSegment(next: string): void {
    if (segmentId === next) return;
    if (watch) publish();
    segmentId = next;
    if (watch) restore();
  }

  function beginSegment(next: string): void {
    if (segmentId === next) return;
    writeDraft(segmentId, blank);
    segmentId = next;
    publish();
  }

  function forgetSegment(id: string): void {
    writeDraft(id, blank);
  }

  function stopRemote(): void {
    if (remote) send({ action: "respond", turnId: remote.turnId, message: { action: "stop" } });
  }

  function renderRemote(evt: ChatPortMessage): void {
    if (!remote) return;
    const { turn, turnId, view } = remote;
    switch (evt.type) {
      case "stream-reset": turn.reset(); break;
      case "token": turn.appendToken(evt.data); break;
      case "token-batch": turn.appendToken(evt.data.join("")); break;
      case "reasoning": turn.appendThinking(evt.data); break;
      case "notice":
        if (evt.code === "retry") turn.setStatusNotice?.(evt.data);
        else ui.messagesNotice.show(evt.data, 4000);
        break;
      case "tool-status": turn.applySearchStatus(evt); break;
      case "steer-accepted":
        for (const message of evt.messages) {
          const node = messageArea.appendUserMessage(message.content, { messageId: message.id, source: "live" });
          if (node) turn.node?.before(node);
        }
        break;
      case "tool-turn": turn.consumeSegmentThinking?.(); break;
      case "tool-approval-request":
        turn.showToolApproval?.(evt, decision => {
          if (remote?.turnId !== turnId) return;
          if (decision === "allow-session") approveToolForSession(sessionId, evt.approvalKey);
          send({ action: "respond", turnId, message: { action: "tool-approval-result", requestId: evt.requestId, decision } });
        });
        break;
      case "tool-approval-cancel": turn.cancelToolApproval?.(evt.requestId); break;
      case "done":
      case "stopped":
      case "error": {
        remote = undefined;
        const webSources = view.questions.at(-1)?.webSources;
        const sources = webSources ? { webSources } : {};
        if (evt.type === "error") turn.fail(evt.error);
        else {
          const raw = evt.type === "done" ? turn.finish(sources) : turn.stop(evt.reason, sources).raw;
          if (turn.node && /biliscript-quiz/i.test(raw)) {
            bindQuizProgress(turn.node, sessionId, turnId, { committed: Promise.resolve() });
          }
        }
        options.setStreaming(false);
        if (view.replaceFrom !== undefined && evt.type !== "done") options.replay();
        break;
      }
      case "cost-guard":
      case "compact-history-result":
      case "steer-request":
      case "community-fetch-request":
      case "community-fetch-cancel":
      case "note-tool-request":
      case "note-tool-cancel":
      case "player-control-request":
      case "player-control-cancel":
      case "video-frame-request":
      case "video-frame-cancel":
        break;
      default:
        evt satisfies never;
    }
  }

  function startRemote(turnId: string, view: GeneralTurnView, events: ChatPortMessage[]): void {
    const segmentId = view.questions.at(-1)?.segmentId;
    if (segmentId && options.isSegmentVisible && !options.isSegmentVisible(segmentId)) return;
    ui.removeCenteredState();
    ui.removeSuggestions();
    if (view.replaceFrom !== undefined) {
      const old = messageAreaNode(view.replaceFrom);
      if (old) messageArea.removeMessagesFrom?.(old);
    }
    for (const message of view.questions) {
      messageArea.appendUserMessage(message.content, { ...message, source: "live" });
    }
    const turn = messageArea.appendAssistantMessage({ source: "live" });
    remote = { turnId, turn, view };
    options.setStreaming(true);
    if (view.initialRaw) turn.appendToken(view.initialRaw);
    if (view.initialThinking) turn.appendThinking(view.initialThinking);
    for (const event of events) renderRemote(event);
  }

  function messageAreaNode(index: number): HTMLDivElement | null {
    return options.messages.querySelector<HTMLDivElement>(`.chat-msg-user[data-history-index="${index}"]`);
  }

  function notifySaved({ summary, prunedIds }: GeneralCommit): void {
    const item = toConversationSummaryItem(summary);
    if (!item || item.kind !== "chat") return;
    const sender = Boolean(local);
    if (sender) {
      patchSavedConversationSummaries(item, chatSessionState.savedConversations
        .filter(entry => prunedIds.includes(entry.id)).map(entry => entry.id));
      if (item.id === chatSessionState.currentConversationId) {
        applyConversationIdentity({ meta: { ...chatSessionState.currentConversationMeta, ...item, pinnedContext: true } });
      }
      options.onHistoryChange();
    }
    void chrome.storage.local.set({
      [CONVERSATIONS_SYNC_SIGNAL_KEY]: {
        op: "upsert", summary: item, prunedIds, seq: summary.updatedAt,
        originClientId: sender ? getTabClientId() : GENERAL_SESSION_PORT
      }
    }).catch(() => ui.messagesNotice.show("对话已保存，其他窗口请重新打开对话以刷新记录", 5000));
  }

  function release(turnId: string): void {
    if (port) send({ action: "release", turnId });
    if (local?.turnId === turnId) local = undefined;
  }

  function disconnect(): void {
    watch?.();
    watch = undefined;
    reservation?.resolve(false);
    reservation = undefined;
    remote?.turn.discard();
    if (remote) {
      remote = undefined;
      options.setStreaming(false);
    }
    const channel = port;
    port = undefined;
    binding = undefined;
    channel?.close();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("pagehide", dispose);
    cancelBinding?.();
    disconnect();
    local = undefined;
  }

  async function open(): Promise<void> {
    if (disposed) return;
    let channel: OffscreenPortConnection;
    try {
      channel = await openOffscreenPort({
        name: GENERAL_SESSION_PORT,
        policy: "stateful"
      });
    } catch (error) {
      if (disposed) return;
      if (error instanceof OffscreenPortClientError) throw error;
      if (isHostPermissionGateError(error)) {
        throw new Error("无法启动通用对话，请重新打开侧栏");
      }
      throw error;
    }
    if (disposed) {
      channel.close();
      return;
    }
    port = channel;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (port !== channel) return;
        disconnect();
        reject(new Error("通用对话连接超时，请重新打开侧栏"));
      }, 5000);
      cancelBinding = () => {
        window.clearTimeout(timer);
        resolve();
      };
      channel.onDisconnect(() => {
        window.clearTimeout(timer);
        if (port !== channel) return;
        const onDisconnect = local?.disconnected;
        disconnect();
        local = undefined;
        onDisconnect?.();
        reject(new Error("通用对话连接已中断，请重试"));
      });
      async function receive(reply: GeneralServerMessage): Promise<void> {
        if (port !== channel) return;
        switch (reply.type) {
          case "browser":
            options.onBrowserChange(reply.enabled);
            break;
          case "bound": {
            options.onBrowserChange(reply.browser);
            window.clearTimeout(timer);
            const latest = reply.latest;
            if (latest && latest.summary.updatedAt > (chatSessionState.currentConversationMeta?.updatedAt ?? 0)) {
              await applyConversationSyncSignal({ op: "upsert", ...latest }, { onCurrentUpdated: options.replay });
              if (port !== channel) return;
              options.onHistoryChange();
            }
            watch = watchGeneralDraft(publish);
            if (drafts.has(segmentId)) restore();
            else publish();
            cancelBinding = undefined;
            resolve();
            break;
          }
          case "draft":
            updateDraft(reply.segmentId, reply.draft);
            if (watch && reply.segmentId === segmentId) restore();
            break;
          case "reserved":
            if (reservation?.turnId !== reply.turnId) return;
            reservation.resolve(reply.accepted);
            reservation = undefined;
            break;
          case "started":
            if (chatSessionState.currentConversationId === sessionId) startRemote(reply.turnId, reply.view, reply.events);
            break;
          case "event":
            if (local?.turnId === reply.turnId) local.message?.(reply.event);
            else if (remote?.turnId === reply.turnId) renderRemote(reply.event);
            break;
          case "committed":
            notifySaved(reply.commit);
            break;
          case "closed":
            options.onBrowserChange(false);
            drafts.clear();
            restore();
            dispose();
            break;
          default:
            reply satisfies never;
        }
      }
      let delivery = Promise.resolve();
      channel.onMessage(reply => {
        if (!isSessionReply(reply)) return;
        delivery = delivery.then(() => receive(reply)).catch(error => {
          if (port !== channel) return;
          disconnect();
          reject(error);
        });
      });
      send({ action: "bind", sessionId, windowId });
    });
  }

  function bind(): Promise<void> {
    if (!binding) {
      binding = open().catch(error => {
        binding = undefined;
        if (!disposed) ui.inputNotice.show(getErrorMessage(error), 5000);
      });
    }
    return binding;
  }

  async function reserve(): Promise<string | undefined> {
    await bind();
    if (!port || disposed || remote || reservation) {
      if (remote || reservation) ui.inputNotice.show("该对话正在生成，请等待回复结束后重试", 4000);
      return;
    }
    const turnId = crypto.randomUUID();
    const accepted = await new Promise<boolean>(resolve => {
      reservation = { turnId, resolve };
      send({ action: "reserve", turnId, updatedAt: chatSessionState.currentConversationMeta?.updatedAt ?? 0 });
    });
    if (accepted) return turnId;
    ui.inputNotice.show("其他窗口正在更新该对话，请稍后重试或重新打开对话", 4000);
    return;
  }

  async function turnPort(
    turnId: string, view: GeneralTurnView, getFullHistory: () => ChatSessionMessage[], clearAnchor: boolean
  ): Promise<ChatRuntimePort> {
    const messages = isGeneralMainStreamId(sessionId) ? view.questions : getFullHistory();
    const record = await prepareRecord(sessionId, messages, clearAnchor);
    const handlers: NonNullable<typeof local> = { turnId };
    local = handlers;
    return {
      name: GENERAL_SESSION_PORT,
      postMessage(raw) {
        if (!isRecord(raw) || local !== handlers) return;
        if (raw.action === "chat") {
          send({ action: "start", turnId, view, record, request: { ...raw, action: "chat" } });
          publish();
        } else if (isSteerResult(raw)) {
          send({ action: "respond", turnId, message: raw });
        } else if (raw.action === "stop") {
          send({ action: "respond", turnId, message: { action: "stop" } });
        } else if (raw.action === "tool-approval-result" && typeof raw.requestId === "string" &&
          (raw.decision === "allow-session" || raw.decision === "allow" || raw.decision === "deny")) {
          send({ action: "respond", turnId, message: { action: "tool-approval-result", requestId: raw.requestId, decision: raw.decision } });
        } else if (raw.action === "cost-guard-confirm") {
          send({ action: "respond", turnId, message: { action: "cost-guard-confirm", ok: raw.ok === true } });
        }
      },
      disconnect: () => release(turnId),
      onMessage: { addListener(listener) { handlers.message = listener; } },
      onDisconnect: { addListener(listener) { handlers.disconnected = listener; } }
    };
  }

  window.addEventListener("pagehide", dispose);
  function setBrowser(enabled: boolean) {
    if (port) send({ action: "browser", enabled });
    else {
      options.onBrowserChange(false);
      ui.messagesNotice.show("对话连接已断开，请重新打开侧栏后再启用浏览器操作。", 4500);
    }
  }
  return {
    sessionId, windowId, setBrowser, bind, publish, selectSegment, beginSegment, forgetSegment,
    reserve, release, turnPort, stopRemote, isRemote: () => Boolean(remote), dispose
  };
}
