import type { ComposerDraft } from "../chat/composer-draft.js";
import { videoSegmentId } from "@biliscript/core/ai/general-stream";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import {
  isGeneralMainStreamId,
  type ChatSessionAssistantMessage
} from "@biliscript/core/ai/conversation-types";
import { parseConversationId } from "@biliscript/core/shared/brand";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { isChatPortMessage, type ChatPortMessage } from "../chat/protocol.js";
import { createOffscreenChatHandler, type AttachOffscreenChatPortDeps } from "./offscreen-chat-port.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import type { OffscreenLifetime } from "./offscreen-lifecycle.js";
import type { OffscreenPortContext } from "../core/offscreen-port-protocol.js";
import type { PersistedConversationMessage } from "../subtitle/idb-leaf.js";
import { isTurnResponse } from "../general/session-protocol.js";
import type {
  ChatSessionRequest, ChatCommit, ChatSessionReply, ChatTurnView
} from "../general/session-protocol.js";

type Port = chrome.runtime.Port;
type Start = Extract<ChatSessionRequest, { action: "start" }>;
type Terminal = Extract<ChatPortMessage, { type: "done" | "stopped" | "error" }>;

export interface ChatSessionGate {
  readonly conversationId: NonNullable<ReturnType<typeof parseConversationId>> | null;
  readonly history: boolean;
  readonly url: string;
}

function isChatSessionGate(value: unknown): value is ChatSessionGate {
  return (
    isRecord(value) &&
    (value.conversationId === null || Boolean(parseConversationId(value.conversationId))) &&
    typeof value.history === "boolean" &&
    typeof value.url === "string"
  );
}

interface Turn {
  id: string;
  view: ChatTurnView;
  events: ChatPortMessage[];
  sender: Port;
  windowId: number;
  steering?: Extract<ChatPortMessage, { type: "steer-request" }>;
  handler: ReturnType<typeof createOffscreenChatHandler>;
}

interface View {
  windowId: number;
  segmentId: string;
}

interface Topic {
  reserved?: { port: Port; id: string };
  turn?: Turn;
  latest?: ChatCommit;
}

interface Session {
  ports: Map<Port, View>;
  windows: Map<number, { approved: Set<string>; browser: boolean }>;
  drafts: Map<string, ComposerDraft>;
  topics: Map<string, Topic>;
  releaseDraft?: () => void;
  deleted?: boolean;
}

function topicKey(view: View): string {
  return view.segmentId ? `segment:${view.segmentId}` : `draft:${view.windowId}`;
}

function isSessionMessage(raw: unknown): raw is ChatSessionRequest {
  if (!isRecord(raw) || (raw.segmentId !== undefined && typeof raw.segmentId !== "string")) return false;
  if (raw.action === "select") return typeof raw.segmentId === "string";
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
  if (raw.action === "respond") return isTurnResponse(raw.message);
  return raw.action === "start" && isRecord(raw.view) && Array.isArray(raw.view.questions) &&
    isRecord(raw.record) && isRecord(raw.record.conversation) && Array.isArray(raw.record.conversation.messages) &&
    Array.isArray(raw.record.chatImages) && isRecord(raw.request) && raw.request.action === "chat" &&
    isRecord(raw.request.context);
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
): Promise<ChatCommit | undefined> {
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
  let mode = start.request.transcriptMode;
  for (const event of events) {
    mode = event.transcriptMode ?? mode;
    if (event.type === "token") text += event.data;
    if (event.type === "reasoning") thinking += event.data;
    if (event.type === "token" || event.type === "reasoning") hasOutput ||= Boolean(event.data);
    if (event.type === "steer-accepted") {
      for (const item of event.messages) {
        messages.push({ role: "user", ...item, ...(conversation.contextKey ? { contextKey: conversation.contextKey } : {}), ...(activeSegmentId ? { segmentId: activeSegmentId } : {}) });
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
  if (terminal.type === "done" && terminal.questions?.length) answer.questions = terminal.questions;
  if (start.request.turnKind && start.request.turnKind !== "user") answer.turnKind = start.request.turnKind;
  mode = terminal.transcriptMode ?? mode;
  if (mode) conversation.transcriptMode = mode;
  const digest = compactDanmakuDigest(start.request.context?.danmakuDigest);
  if (digest && (start.request.context?.summaryIncludeDanmaku || start.request.turnKind === "video-note")) conversation.danmakuDigest = digest;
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

export function createChatSessionHost(lifetime: OffscreenLifetime, deps: AttachOffscreenChatPortDeps) {
  const sessions = new Map<string, Session>();
  const portPosts = new Map<Port, (event: ChatSessionReply) => boolean>();

  function post(port: Port, event: ChatSessionReply): void {
    portPosts.get(port)?.(event);
  }

  function broadcast(session: Session, key: string, event: ChatSessionReply, except?: Port): void {
    for (const [port, view] of session.ports) {
      if (port === except || topicKey(view) !== key) continue;
      if (event.type === "event" && event.event.type === "tool-approval-request" &&
        session.topics.get(key)?.turn?.windowId !== view.windowId) continue;
      post(port, event);
    }
  }

  function detach(session: Session, port: Port): void {
    session.ports.delete(port);
    for (const topic of session.topics.values()) {
      if (topic.reserved?.port === port) delete topic.reserved;
      if (topic.turn?.sender === port) endSteering(topic.turn);
    }
  }

  const channel = new BroadcastChannel("biliscript-general-close");
  channel.onmessage = ({ data }) => {
    if (!isRecord(data)) return;
    const deleted = data.deleted === true;
    if (!deleted && typeof data.windowId !== "number") return;
    for (const [key, session] of sessions) {
      if (data.sessionId && key !== data.sessionId) continue;
      if (!deleted && !isGeneralMainStreamId(key) && [...session.ports.values()].some(v => v.windowId === data.windowId)) continue;
      if (deleted) {
        session.deleted = true;
        session.windows.clear();
      } else if (typeof data.windowId !== "number" || !session.windows.delete(data.windowId)) continue;
      for (const [port, view] of session.ports) {
        if (!deleted && view.windowId !== data.windowId) continue;
        detach(session, port);
        post(port, { type: "closed" });
      }
      if (session.windows.size) {
        for (const topic of session.topics.values()) {
          if (topic.turn && topic.turn.windowId === data.windowId &&
            ![...session.ports.values()].some(view => session.topics.get(topicKey(view)) === topic)) {
            void topic.turn.handler.receive({ action: "stop" });
          }
        }
        continue;
      }
      session.releaseDraft?.();
      session.drafts.clear();
      sessions.delete(key);
      for (const topic of session.topics.values()) void topic.turn?.handler.receive({ action: "stop" });
    }
  };

  function setDraft(session: Session, segmentId: string, draft: ComposerDraft | null): void {
    if (draft) session.drafts.set(segmentId, draft);
    else session.drafts.delete(segmentId);
    if (!session.drafts.size) {
      session.releaseDraft?.();
      delete session.releaseDraft;
    } else if (!session.releaseDraft) {
      void lifetime.withTask(() => new Promise<void>(resolve => { session.releaseDraft = resolve; }));
    }
  }

  async function generate(session: Session, topic: Topic, key: string, sender: Port, windowId: number, start: Start): Promise<void> {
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
        const event = raw.type === "tool-turn"
          ? { ...raw, messages: raw.messages.map(message => ({ ...message, id: crypto.randomUUID() })) }
          : raw;
        updateProgress(turn, event);
        broadcast(session, key, { type: "event", turnId: turn.id, event });
      }
    }, deps);
    const turn: Turn = { handler, sender, windowId, id: start.turnId, view: start.view, events: [] };
    topic.turn = turn;
    broadcast(session, key, { type: "started", turnId: turn.id, view: turn.view, events: [] }, sender);
    try {
      await handler.receive(start.request);
      if (session.deleted) return;
      const commit = await commitTurn(start, turn.events, terminal, startedAt);
      if (commit && !session.deleted) {
        topic.latest = commit;
        const notifier = session.ports.has(sender) ? sender : session.ports.keys().next().value;
        if (notifier) post(notifier, { type: "committed", turnId: turn.id, commit });
      }
    } catch (error) {
      terminal = { type: "error", error: getErrorMessage(error) || "对话处理失败，请重试" };
    } finally {
      delete topic.turn;
      broadcast(session, key, { type: "event", turnId: turn.id, event: terminal });
    }
  }

  function endSteering(turn: Turn): void {
    if (!turn.steering) return;
    const { requestId } = turn.steering;
    delete turn.steering;
    void turn.handler.receive({ action: "steer-result", requestId, prompts: [] });
  }

  function attach(ctx: OffscreenPortContext<unknown>): void {
    if (!isChatSessionGate(ctx.gate)) {
      ctx.close();
      return;
    }
    const { port, gate } = ctx;
    portPosts.set(port, event => ctx.post(event));
    let session: Session | undefined;
    let id: string;
    ctx.onCleanup(() => {
      portPosts.delete(port);
      if (session) detach(session, port);
    });
    function replay(session: Session, view: View, binding: boolean) {
      const key = topicKey(view);
      const { turn, latest } = session.topics.get(key) ?? {};
      const draft = session.drafts.get(key);
      if (draft || !binding) post(port, { type: "draft", segmentId: view.segmentId, draft: draft ?? null });
      if (binding) post(port, { type: "bound", browser: session.windows.get(view.windowId)?.browser ?? false, latest: latest ?? null });
      if (!turn) return;
      const events = turn.windowId === view.windowId
        ? turn.events : turn.events.filter(event => event.type !== "tool-approval-request");
      post(port, { type: "started", turnId: turn.id, view: turn.view, events });
    }
    const onMessage = (raw: unknown) => {
      if (!isSessionMessage(raw)) return;
      if (raw.action === "bind") {
        if (session || (gate.conversationId ? raw.sessionId !== gate.conversationId : isGeneralMainStreamId(raw.sessionId))) return;
        id = raw.sessionId;
        session = sessions.get(id) ?? { ports: new Map(), windows: new Map(), drafts: new Map(), topics: new Map() };
        sessions.set(id, session);
        const view = {
          windowId: raw.windowId,
          segmentId: gate.conversationId === null ? videoSegmentId(id) : raw.segmentId ?? ""
        };
        const scope = session.windows.get(view.windowId);
        if (!scope) session.windows.set(view.windowId, { approved: new Set(), browser: false });
        else if ((gate.history || gate.conversationId === null) &&
          ![...session.ports.values()].some(other => other.windowId === view.windowId) &&
          session.topics.get(topicKey(view))?.turn?.windowId !== view.windowId) {
          scope.browser = false;
        }
        session.ports.set(port, view);
        replay(session, view, true);
        return;
      }
      const view = session?.ports.get(port);
      if (!session || !view) return;
      if (gate.conversationId === null && "segmentId" in raw && raw.segmentId !== view.segmentId) return;
      const scope = session.windows.get(view.windowId);
      if (!scope) return;
      if (raw.action === "select") {
        view.segmentId = raw.segmentId;
        replay(session, view, false);
        return;
      }
      if (raw.action === "browser") {
        scope.browser = raw.enabled;
        for (const [peer, other] of session.ports) {
          if (other.windowId !== view.windowId) continue;
          const turn = session.topics.get(topicKey(other))?.turn;
          if (!scope.browser && turn?.sender === peer) void turn.handler.receive({ action: "browser-disable" });
          post(peer, { type: "browser", enabled: scope.browser });
        }
        return;
      }
      if (raw.action === "draft") {
        const key = topicKey({ ...view, segmentId: raw.segmentId });
        setDraft(session, key, raw.draft);
        broadcast(session, key, { type: "draft", segmentId: raw.segmentId, draft: raw.draft }, port);
        return;
      }
      const { turnId } = raw;
      if (raw.action === "reserve") {
        const target = { ...view, segmentId: raw.segmentId ?? view.segmentId };
        const key = topicKey(target);
        const topic = session.topics.get(key) ?? {};
        const accepted = !topic.reserved && !topic.turn && raw.updatedAt >= (topic.latest?.summary.updatedAt ?? 0);
        if (accepted) {
          view.segmentId = target.segmentId;
          topic.reserved = { port, id: turnId };
          session.topics.set(key, topic);
        }
        post(port, { type: "reserved", turnId, accepted });
        return;
      }
      const key = topicKey(view);
      const topic = session.topics.get(key);
      if (!topic) return;
      if (raw.action === "respond") {
        const turn = topic.turn;
        if (!turn || turn.id !== turnId) return;
        const response = raw.message;
        if (port !== turn.sender && response.action !== "stop" &&
          !(response.action === "tool-approval-result" && turn.windowId === view.windowId)) return;
        if (response.action === "steer-result") {
          const request = turn.steering;
          if (port !== turn.sender || !request || request.requestId !== response.requestId) return;
          if (Date.now() >= request.expiresAt) return endSteering(turn);
          delete turn.steering;
        }
        if (response.action === "tool-approval-result") {
          const pending = turn.events.find(item => item.type === "tool-approval-request" && item.requestId === response.requestId);
          if (pending?.type !== "tool-approval-request") return;
          if (response.decision === "allow-session") scope.approved.add(pending.approvalKey);
          const event = { type: "tool-approval-cancel" as const, requestId: response.requestId };
          updateProgress(turn, event);
          broadcast(session, key, { type: "event", turnId, event }, port);
        }
        void turn.handler.receive(response);
        return;
      }
      if (topic.reserved?.port !== port || topic.reserved.id !== turnId) return;
      delete topic.reserved;
      if (raw.action !== "start" || raw.request.conversationId !== id || raw.record.conversation.id !== id) return;
      if (gate.conversationId === null ? !raw.record.conversation.isVideoContext : raw.request.context?.isVideoContext !== false) return;
      if (!scope.browser) delete raw.request.browserScope;
      raw.request.sessionApprovedTools = [...new Set([...(raw.request.sessionApprovedTools ?? []), ...scope.approved])];
      const target = session;
      void lifetime.withTask(() => generate(target, topic, key, port, view.windowId, raw), { keepalive: true });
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
