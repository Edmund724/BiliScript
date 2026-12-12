import {
  parseConversationId,
  parseVideoKey,
  type ConversationId,
  type VideoKey
} from "../../apps/extension/src/shared/brand.js";

export function mustConversationId(raw: string): ConversationId {
  const id = parseConversationId(raw);
  if (!id) {
    throw new Error(`Invalid test ConversationId: ${raw}`);
  }
  return id;
}

export function mustVideoKey(raw: string): VideoKey {
  const key = parseVideoKey(raw);
  if (!key) {
    throw new Error(`Invalid test VideoKey: ${raw}`);
  }
  return key;
}
