import {
  isGeneralMainStreamId,
  type ChatSessionAssistantMessage
} from "@biliscript/core/ai/conversation-types";
import { parseConversationId } from "@biliscript/core/shared/brand";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { isChatPortMessage, isSteerResult, type ChatPortMessage } from "../chat/protocol.js";
import { createOffscreenChatHandler, type AttachOffscreenChatPortDeps } from "./offscreen-chat-port.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import type { OffscreenLifetime } from "./offscreen-lifecycle.js";
import type { OffscreenPortContext } from "../core/offscreen-port-protocol.js";
import type { PersistedConversationMessage } from "../subtitle/idb-leaf.js";
import type {
  GeneralClientMessage, GeneralCommit, GeneralDraft, GeneralServerMessage, GeneralTurnView
} from "../general/session-protocol.js";

type Port = chrome.runtime.Port;
type Start = Extract<GeneralClientMessage, { action: "start" }>;
type Terminal = Extract<ChatPortMessage, { type: "done" | "stopped" | "error" }>;

export interface GeneralSessionGate {
  readonly conversationId: NonNullable<ReturnType<typeof parseConversationId>>;
  readonly history: boolean;
  readonly url: string;
}

function isGeneralSessionGate(value: unknown): value is GeneralSessionGate {
  return (
    isRecord(value) &&
    typeof value.conversationId === "string" &&
    Boolean(parseConversationId(value.conversationId)) &&
    typeof value.history === "boolean" &&
    typeof value.url === "string"
  );
}

interface Turn {
  id: string;
  view: GeneralTurnView;
  events: ChatPortMessage[];
  sender: Port;
  steering?: Extract<ChatPortMessage, { type: "steer-request" }>;
  handler: ReturnType<typeof createOffscreenChatHandler>;
}

interface Session {
  ports: Map<Port, number>;
  windows: Set<number>;
  drafts: Map<string, GeneralDraft>;
  releaseDraft?: () => void;
  reserved?: { port: Port; id: string };
  turn?: Turn;
  approved: Set<string>;
  browser: boolean;
  deleted?: boolean;
  latest?: GeneralCommit;
}

function isSessionMessage(raw: unknown): raw is GeneralClientMessage {
  if (!isRecord(raw)) return false;
  if (raw.action === "bind") {
    return typeof raw.windowId === "number" && Number.isInteger(raw.windowId) && raw.windowId > 0 &&
      Boolean(parseConversationId(raw.sessionId));
  }
  if (raw.action === "browser") return typeof raw.enabled === "boolean";
  if (raw.action === "draft") {
    return typeof raw.segmentId === "string" && (raw.draft === null || (
      isRecord(raw.draft) && typeof raw.draft.text === "string" && Array.isArray(raw.draft.mentions) &&
      Array.isArray(raw.draft.images) && Array.isArray(raw.draft.attachments)
    ));
  }
  if (typeof raw.turnId !== "string" || !raw.turnId) return false;
  if (raw.action === "reserve") return typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt);
  if (raw.action === "release") return true;
  if (raw.action === "respond") {
    return isSteerResult(raw.message) || (isRecord(raw.message) &&
      (raw.message.action === "stop" || raw.message.action === "tool-approval-result" || raw.message.action === "cost-guard-confirm"));
  }
  return raw.action === "start" && isRecord(raw.view) && Array.isArray(raw.view.questions) &&
    isRecord(raw.record) && isRecord(raw.record.conversation) && Array.isArray(raw.record.conversation.messages) &&
    Array.isArray(raw.record.chatImages) && isRecord(raw.request) && raw.request.action === "chat" &&
    isRecord(raw.request.context) && raw.request.context.isVideoContext === false;
}

function updateProgress(turn: Turn, event: ChatPortMessage): void {
  if (event.type === "stream-reset") {
    turn.events = turn.events.filter(item => item.type === "steer-accepted");
    delete turn.steering;
  }
  const events = turn.events;
  if (event.type === "tool-approval-cancel") {
    turn.events = events.filter(item => item.type !== "tool-approval-request" || item.requestId !== event.requestId);
    return;
  }
  if (event.type === "token" || event.type === "token-batch") {
    const previous = events.at(-1);
    const text = event.type === "token" ? event.data : event.data.join("");
    if (previous?.type === "token") previous.data += text;
    else events.push({ type: "token", data: text });
    return;
  }
  if (event.type === "reasoning") {
    const previous = events.at(-1);
    if (previous?.type === "reasoning") {
      previous.data += event.data;
      return;
    }
  }
  events.push(event);
}

async function commitTurn(
  start: Start, events: ChatPortMessage[], terminal: Terminal, startedAt: number
): Promise<GeneralCommit | undefined> {
  if (terminal.type === "error") return;
  const { conversation, chatImages } = start.record;
  const isMainStream = isGeneralMainStreamId(conversation.id);
  const activeSegmentId =
    start.view.questions.find(item => typeof item.segmentId === "string" && item.segmentId)?.segmentId ??
    (typeof start.request.activeSegmentId === "string" ? start.request.activeSegmentId : undefined);
  const questions = conversation.messages ?? [];
  const messages: PersistedConversationMessage[] = isMainStream
    ? questions.map(question => ({
        ...question,
        ...(activeSegmentId && !question.segmentId ? { segmentId: activeSegmentId } : {}),
        createdAt: question.createdAt ?? startedAt
      }))
    : questions;
  let text = start.view.initialRaw;
  let thinking = start.view.initialThinking;
  let hasOutput = false;
  for (const event of events) {
    if (event.type === "token") text += event.data;
    if (event.type === "reasoning") thinking += event.data;
    if (event.type === "token" || event.type === "reasoning") hasOutput ||= Boolean(event.data);
    if (event.type === "steer-accepted") {
      for (const item of event.messages) {
        messages.push({ role: "user", ...item, contextKey: "general", ...(activeSegmentId ? { segmentId: activeSegmentId } : {}) });
      }
      continue;
    }
    if (event.type !== "tool-turn") continue;
    for (const item of event.messages) {
      if (item.role !== "assistant" && item.role !== "tool") continue;
      const stamped = {
        ...item,
        ...(activeSegmentId ? { segmentId: activeSegmentId } : {}),
        createdAt: Date.now()
      };
      if (stamped.role === "assistant" && stamped.tool_calls?.length) {
        const msg = { ...stamped, ...(thinking && !stamped.thinking ? { thinking } : {}) };
        messages.push(msg);
        thinking = "";
      } else {
        messages.push(stamped);
      }
    }
  }
  if (terminal.type === "stopped" && start.view.replaceFrom !== undefined && !hasOutput) return;
  const now = Date.now();
  const answer: ChatSessionAssistantMessage = {
    id: start.turnId,
    role: "assistant",
    content: text,
    processElapsedMs: Math.max(0, now - startedAt),
    ...(activeSegmentId ? { segmentId: activeSegmentId } : {}),
    createdAt: now,
    ...(thinking ? { thinking } : {}),
    ...(terminal.type === "stopped" ? { stopped: true } : {})
  };
  messages.push(answer);
  const result = await sendRuntimeMessagePromise({
    type: "subtitle-cache",
    op: "upsert-conversation-atomic",
    conversation: { ...conversation, messages: isMainStream ? [] : messages, updatedAt: now },
    chatImages,
    ...(isMainStream
      ? {
          appendTurn: {
            messages,
            ...(start.view.replaceMessageId ? { replaceMessageId: start.view.replaceMessageId } : {})
          }
        }
      : {})
  });
  if (!result?.ok || !("summary" in result)) throw new Error("无法保存对话，请检查本地存储空间");
  return { summary: result.summary, prunedIds: result.prunedIds };
}

export function createGeneralSessionHost(lifetime: OffscreenLifetime, deps: AttachOffscreenChatPortDeps) {
  const sessions = new Map<string, Session>();
  const portPosts = new Map<Port, (event: GeneralServerMessage) => boolean>();

  function post(port: Port, event: GeneralServerMessage): void {
    portPosts.get(port)?.(event);
  }

  function broadcast(session: Session, event: GeneralServerMessage, except?: Port): void {
    for (const port of session.ports.keys()) {
      if (port !== except) post(port, event);
    }
  }

  const channel = new BroadcastChannel("biliscript-general-close");
  channel.onmessage = ({ data }) => {
    if (!isRecord(data)) return;
    const deleted = data.deleted === true;
    if (!deleted && typeof data.windowId !== "number") return;
    for (const [key, session] of sessions) {
      const baseId = key.includes(":") ? key.slice(0, key.indexOf(":")) : key;
      if (data.sessionId && baseId !== data.sessionId) continue;
      if (deleted) {
        session.deleted = true;
        session.windows.clear();
      } else if (typeof data.windowId !== "number" || !session.windows.delete(data.windowId)) continue;
      for (const [port, windowId] of session.ports) {
        if (!deleted && windowId !== data.windowId) continue;
        session.ports.delete(port);
        if (session.reserved?.port === port) delete session.reserved;
        post(port, { type: "closed" });
      }
      if (session.windows.size) continue;
      session.releaseDraft?.();
      session.drafts.clear();
      sessions.delete(key);
      void session.turn?.handler.receive({ action: "stop" });
    }
  };

  function setDraft(session: Session, segmentId: string, draft: GeneralDraft | null): void {
    if (draft) session.drafts.set(segmentId, draft);
    else session.drafts.delete(segmentId);
    if (!session.drafts.size) {
      session.releaseDraft?.();
      delete session.releaseDraft;
    } else if (!session.releaseDraft) {
      void lifetime.withTask(() => new Promise<void>(resolve => { session.releaseDraft = resolve; }));
    }
  }

  async function generate(session: Session, sender: Port, start: Start): Promise<void> {
    const startedAt = Date.now();
    let terminal: Terminal = { type: "error", error: "对话生成已中断，请重试" };
    const handler = createOffscreenChatHandler({
      postMessage(raw) {
        if (!isChatPortMessage(raw)) return;
        if (raw.type === "done" || raw.type === "stopped" || raw.type === "error") {
          terminal = raw;
          return;
        }
        if (raw.type === "steer-request") {
          turn.steering = raw;
          if (!portPosts.get(sender)?.({ type: "event", turnId: turn.id, event: raw })) endSteering(turn);
          return;
        }
        const event = raw.type === "tool-turn" && isGeneralMainStreamId(start.request.conversationId)
          ? { ...raw, messages: raw.messages.map(message => ({ ...message, id: crypto.randomUUID() })) }
          : raw;
        updateProgress(turn, event);
        broadcast(session, { type: "event", turnId: turn.id, event });
      }
    }, deps);
    const turn: Turn = { handler, sender, id: start.turnId, view: start.view, events: [] };
    session.turn = turn;
    broadcast(session, { type: "started", turnId: turn.id, view: turn.view, events: [] }, sender);
    try {
      await handler.receive({
        ...start.request,
        sessionApprovedTools: [...new Set([...(start.request.sessionApprovedTools ?? []), ...session.approved])]
      });
      if (session.deleted) return;
      const commit = await commitTurn(start, turn.events, terminal, startedAt);
      if (commit && !session.deleted) {
        session.latest = commit;
        const notifier = session.ports.has(sender) ? sender : session.ports.keys().next().value;
        if (notifier) post(notifier, { type: "committed", commit });
      }
    } catch (error) {
      terminal = { type: "error", error: getErrorMessage(error) || "对话处理失败，请重试" };
    } finally {
      delete session.turn;
      broadcast(session, { type: "event", turnId: turn.id, event: terminal });
    }
  }

  function endSteering(turn: Turn): void {
    if (!turn.steering) return;
    const { requestId } = turn.steering;
    delete turn.steering;
    void turn.handler.receive({ action: "steer-result", requestId, prompts: [] });
  }

  function attach(ctx: OffscreenPortContext<unknown>): void {
    if (!isGeneralSessionGate(ctx.gate)) {
      ctx.close();
      return;
    }
    const { port, gate } = ctx;
    const id = gate.conversationId;
    portPosts.set(port, (event) => ctx.post(event));
    let session: Session | undefined;
    ctx.onCleanup(() => {
      portPosts.delete(port);
      session?.ports.delete(port);
      if (session?.turn?.sender === port) endSteering(session.turn);
      if (session?.reserved?.port === port) delete session.reserved;
    });
    const onMessage = (raw: unknown) => {
      if (!isSessionMessage(raw)) return;
      if (raw.action === "bind") {
        if (session || raw.sessionId !== id) return;
        const sessionKey = isGeneralMainStreamId(id) ? `${id}:${raw.windowId}` : id;
        session = sessions.get(sessionKey) ?? {
          ports: new Map(), windows: new Set(), drafts: new Map(), approved: new Set(), browser: false
        };
        if (gate.history && !session.ports.size && !session.turn) session.browser = false;
        sessions.set(sessionKey, session);
        session.windows.add(raw.windowId);
        session.ports.set(port, raw.windowId);
        for (const [segmentId, draft] of session.drafts) post(port, { type: "draft", segmentId, draft });
        post(port, { type: "bound", browser: session.browser, latest: session.latest ?? null });
        const turn = session.turn;
        if (turn) post(port, { type: "started", turnId: turn.id, view: turn.view, events: turn.events });
        return;
      }
      if (!session?.ports.has(port)) return;
      if (raw.action === "browser") {
        session.browser = raw.enabled;
        if (!session.browser) void session.turn?.handler.receive({ action: "browser-disable" });
        broadcast(session, { type: "browser", enabled: session.browser });
        return;
      }
      if (raw.action === "draft") {
        setDraft(session, raw.segmentId, raw.draft);
        broadcast(session, { type: "draft", segmentId: raw.segmentId, draft: raw.draft }, port);
        return;
      }
      const { turnId } = raw;
      if (raw.action === "reserve") {
        const accepted = !session.reserved && !session.turn && raw.updatedAt >= (session.latest?.summary.updatedAt ?? 0);
        if (accepted) session.reserved = { port, id: turnId };
        post(port, { type: "reserved", turnId, accepted });
        return;
      }
      if (raw.action === "respond") {
        const turn = session.turn;
        if (!turn || turn.id !== turnId) return;
        const response = raw.message;
        if (response.action === "steer-result") {
          const request = turn.steering;
          if (port !== turn.sender || !request || request.requestId !== response.requestId) return;
          if (Date.now() >= request.expiresAt) return endSteering(turn);
          delete turn.steering;
        }
        if (response.action === "tool-approval-result") {
          const pending = turn.events.find(item => item.type === "tool-approval-request" && item.requestId === response.requestId);
          if (pending?.type !== "tool-approval-request") return;
          if (response.decision === "allow-session") session.approved.add(pending.approvalKey);
          const event = { type: "tool-approval-cancel" as const, requestId: response.requestId };
          updateProgress(turn, event);
          broadcast(session, { type: "event", turnId, event }, port);
        }
        void turn.handler.receive(response);
        return;
      }
      if (session.reserved?.port !== port || session.reserved.id !== turnId) return;
      delete session.reserved;
      if (raw.action !== "start" || raw.request.conversationId !== id || raw.record.conversation.id !== id) return;
      if (!session.browser) delete raw.request.browserScope;
      const target = session;
      void lifetime.withTask(() => generate(target, port, raw), { keepalive: true });
    };
    port.onMessage.addListener(onMessage);
    ctx.onCleanup(() => {
      try {
        port.onMessage.removeListener(onMessage);
      } catch {
      }
    });
  }

  return { attach };
}
