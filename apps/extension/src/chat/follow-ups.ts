import type {
  ChatFollowUpItem, ChatFollowUpMode, ChatFollowUps, ChatFollowUpState, SendTurnOptions, SendVerdict
} from "@biliscript/reader/chat/send-options";
import type { AiContext, ImagePart } from "@biliscript/core/ai/types";
import { detectInteractionAnchorPlan } from "@biliscript/core/ai/chat-hybrid-retrieval";
import { biliChatInputs } from "@biliscript/core/bilibili/chat-input";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { NativeVideoContextPayload } from "@biliscript/core/ai/youtube-native-video";
import type { resolveChatThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import type { BrowserTarget } from "../browser/protocol.js";
import type { ChatMcpSelection } from "./mcp-prefs.js";

export interface RequestSelection {
  providerId: string;
  model: string;
  thinkingLevel: ReturnType<typeof resolveChatThinkingLevel>;
  webSearchEnabled: boolean;
  browserEnabled?: boolean;
  pageSelection: string | undefined;
  mcpSelection: ChatMcpSelection | null;
  nativeVideo: NativeVideoContextPayload | null;
  videoContextRemoved: boolean;
  contextKey: string;
}

export interface PendingMessage extends ChatFollowUpItem {
  conversationId: string;
  segmentId: string;
  browserTarget?: Promise<BrowserTarget | undefined>;
  paused: boolean;
  prompt: string;
  options: SendTurnOptions;
  selection: RequestSelection;
  context: AiContext | null;
  cursor: number | undefined;
  images: ImagePart[];
  attachments: TextAttachmentPart[];
}

interface QueueHost {
  conversation: () => string;
  segment: () => string;
  mode: () => ChatFollowUpMode;
  busy: () => boolean;
  send: (batch: PendingMessage[]) => Promise<SendVerdict>;
  notice: (message: string) => void;
}

function canAppend(item: PendingMessage, target: RequestSelection): boolean {
  const { selection, options } = item;
  if (biliChatInputs(item.text).length) return false;
  if (item.context && item.context.isVideoContext !== false && detectInteractionAnchorPlan({
    userPrompt: item.prompt,
    ...(item.cursor !== undefined ? { playbackCursorSeconds: item.cursor } : {})
  })) return false;
  return !item.images.length && !item.attachments.length &&
    !options.slashSkill && !options.quote && !options.outgoingPrompt && !options.interactionAnchor &&
    selection.videoContextRemoved === target.videoContextRemoved &&
    selection.contextKey === target.contextKey && selection.providerId === target.providerId &&
    selection.model === target.model && selection.thinkingLevel === target.thinkingLevel &&
    selection.webSearchEnabled === target.webSearchEnabled &&
    selection.pageSelection === target.pageSelection && !selection.browserEnabled && !target.browserEnabled &&
    JSON.stringify(selection.mcpSelection) === JSON.stringify(target.mcpSelection) &&
    JSON.stringify(selection.nativeVideo) === JSON.stringify(target.nativeVideo);
}

export function createFollowUpQueue(host: QueueHost) {
  const pending: PendingMessage[] = [];
  const listeners = new Set<(state: ChatFollowUpState) => void>();
  let selected = host.conversation();
  let segment = host.segment();
  let serial = 0;
  let dispatching = false;

  function items() {
    return pending.filter(item => item.conversationId === selected && item.segmentId === segment);
  }

  function isCurrent() {
    return selected === host.conversation() && segment === host.segment();
  }

  function publish() {
    if (!isCurrent()) {
      for (const item of items()) item.paused = true;
      selected = host.conversation();
      segment = host.segment();
    }
    const visible = items();
    const state: ChatFollowUpState = {
      mode: host.mode(),
      paused: visible.some(item => item.paused),
      items: visible.map(({ id, text, editing, mode, detail }) =>
        ({ id, text, editing, mode, ...(detail ? { detail } : {}) }))
    };
    for (const listener of listeners) listener(state);
  }

  function pause(conversationId = selected, segmentId = segment) {
    for (const item of pending) {
      if (item.conversationId === conversationId && item.segmentId === segmentId) item.paused = true;
    }
    publish();
  }

  function ready() {
    if (!selected || !isCurrent()) return [];
    const visible = items();
    const barrier = visible.findIndex(item => item.editing);
    return (barrier < 0 ? visible : visible.slice(0, barrier)).filter(item => !item.paused);
  }

  function steers(target: RequestSelection) {
    const batch: PendingMessage[] = [];
    for (const item of ready()) {
      if (item.mode !== "steer") continue;
      if (!canAppend(item, target)) break;
      batch.push(item);
    }
    return batch;
  }

  function consume(batch: PendingMessage[]) {
    for (const item of batch) {
      const index = pending.indexOf(item);
      if (index >= 0) pending.splice(index, 1);
    }
    publish();
  }

  function restore(batch: PendingMessage[]) {
    const [first] = batch;
    if (!first) return;
    pending.unshift(...batch.filter(item => !pending.includes(item)));
    pause(first.conversationId, first.segmentId);
  }

  async function drain() {
    if (dispatching || host.busy()) return;
    const candidates = ready();
    const first = candidates.find(item => item.mode === "steer") ?? candidates[0];
    if (!first) return;
    const batch = first.mode === "steer" && canAppend(first, first.selection)
      ? steers(first.selection) : [first];
    dispatching = true;
    consume(batch);
    try {
      if (await host.send(batch) !== "accepted") restore(batch);
    } finally {
      dispatching = false;
    }
  }

  function change(id: string, mutate: (item: PendingMessage) => void) {
    const item = items().find(candidate => candidate.id === id);
    if (!item || !isCurrent()) return;
    mutate(item);
    publish();
    void drain();
  }

  const controls: ChatFollowUps = {
    subscribe(listener) {
      listeners.add(listener);
      publish();
      return () => listeners.delete(listener);
    },
    edit: id => change(id, item => { item.editing = true; }),
    cancelEdit: id => change(id, item => { item.editing = false; }),
    save: (id, text) => change(id, item => {
      if (!text.trim() && !item.options.slashSkill) {
        host.notice("待发送消息不能为空，请输入内容或删除该消息。");
        return;
      }
      const prepared = item.options.followUpEdit?.prepare(text);
      item.text = text;
      item.prompt = prepared?.text ?? text.trim();
      item.options = { ...item.options, ...prepared?.options };
      item.editing = false;
    }),
    remove: id => change(id, item => { pending.splice(pending.indexOf(item), 1); }),
    steer: id => change(id, item => {
      item.mode = "steer";
      item.paused = false;
    }),
    resume() {
      if (!isCurrent()) return;
      for (const item of items()) item.paused = false;
      publish();
      void drain();
    }
  };

  function enqueue(message: Omit<PendingMessage, "id" | "paused" | "editing" | "mode">, reverse: boolean) {
    const mode = (host.mode() === "queue") !== reverse ? "queue" : "steer";
    pending.push({ ...message, mode, id: String(++serial), paused: false, editing: false });
    publish();
  }

  function forgetSegment(id: string) {
    consume(pending.filter(item => item.segmentId === id));
  }

  return { controls, publish, enqueue, pause, drain, steers, consume, restore, forgetSegment };
}
