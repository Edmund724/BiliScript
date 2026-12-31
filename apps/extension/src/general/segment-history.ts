import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import { getMessageSegmentId } from "@biliscript/core/ai/general-stream";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";

const segmentsByHistory = new WeakMap<readonly ChatSessionMessage[], {
  length: number;
  segments: Map<string, ChatSessionMessage[]>;
}>();

export function snapshotGeneralSegment(segmentId: string | undefined): ChatSessionMessage[] {
  if (!segmentId) return [];
  const history = chatSessionState.chatHistory;
  let index = segmentsByHistory.get(history);
  if (!index) {
    index = { length: 0, segments: new Map() };
    segmentsByHistory.set(history, index);
  }
  while (index.length < history.length) {
    const item = history[index.length++];
    if (!item) continue;
    const id = getMessageSegmentId(item);
    const segment = index.segments.get(id);
    if (segment) segment.push(item);
    else index.segments.set(id, [item]);
  }
  return index.segments.get(segmentId)?.slice() ?? [];
}
