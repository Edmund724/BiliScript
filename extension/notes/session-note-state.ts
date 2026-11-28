import { buildContextKey } from "../ai/conversation.js";
import { computeCurrentClipSignature } from "../bilibili/video-id-shared.js";
import { chatSessionState } from "../chat/chat-state.js";
import { state } from "../core/state.js";
import type { Brand } from "../shared/brand.js";
import { stripThinkBlocks } from "../ui/markdown.js";
import {
  getCapturedFramesForMessage,
  type NoteKeyframeCandidate
} from "./turn-frame-cache.js";

export type ClipSignature = Brand<string, "ClipSignature">;
export type ContextKey = Brand<string, "ContextKey">;

export function isClipSignature(value: unknown): value is ClipSignature {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function isContextKey(value: unknown): value is ContextKey {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function parseClipSignature(value: string | null | undefined): ClipSignature | null {
  const trimmed = String(value || "").trim();
  return isClipSignature(trimmed) ? trimmed : null;
}

export function parseContextKey(value: string | null | undefined): ContextKey | null {
  const trimmed = String(value || "").trim();
  return isContextKey(trimmed) ? trimmed : null;
}

export interface SessionVideoNoteRecord {
  clipSignature: ClipSignature | "";
  contextKey: ContextKey | "";
  markdown: string;
  capturedFrames: NoteKeyframeCandidate[];
  isVideoNote: boolean;
}

export interface SessionVideoNoteInput {
  clipSignature?: string;
  contextKey?: string;
  markdown: string;
  capturedFrames: NoteKeyframeCandidate[];
  isVideoNote: boolean;
}

export interface SessionNoteCandidate {
  markdown: string;
  capturedFrames: NoteKeyframeCandidate[];
}

interface SessionNoteBucket {
  bySignature: Map<ClipSignature, SessionVideoNoteRecord>;
  byContextKey: Map<ContextKey, SessionVideoNoteRecord>;
}

function createBucket(): SessionNoteBucket {
  return {
    bySignature: new Map<ClipSignature, SessionVideoNoteRecord>(),
    byContextKey: new Map<ContextKey, SessionVideoNoteRecord>()
  };
}

const latestVideoNotes = createBucket();
const latestReplies = createBucket();

function cloneRecord(record: SessionVideoNoteRecord): SessionVideoNoteRecord {
  return {
    clipSignature: record.clipSignature,
    contextKey: record.contextKey,
    markdown: record.markdown,
    capturedFrames: record.capturedFrames.map((frame) => ({ ...frame })),
    isVideoNote: record.isVideoNote
  };
}

function storeInBucket(
  bucket: SessionNoteBucket,
  clipSignature: ClipSignature | null,
  contextKey: ContextKey | null,
  record: SessionVideoNoteRecord
): void {
  if (clipSignature) {
    const previous = bucket.bySignature.get(clipSignature);
    if (previous && previous.contextKey && previous.contextKey !== record.contextKey) {
      if (bucket.byContextKey.get(previous.contextKey) === previous) {
        bucket.byContextKey.delete(previous.contextKey);
      }
    }
    bucket.bySignature.set(clipSignature, record);
  }
  if (contextKey) {
    bucket.byContextKey.set(contextKey, record);
  }
}

function lookupInBucket(
  bucket: SessionNoteBucket,
  clipSignature: ClipSignature | null,
  contextKey: ContextKey | null
): SessionVideoNoteRecord | null {
  if (clipSignature) {
    const bySig = bucket.bySignature.get(clipSignature);
    if (bySig) {
      return cloneRecord(bySig);
    }
  }
  if (contextKey) {
    const byCtx = bucket.byContextKey.get(contextKey);
    if (byCtx) {
      return cloneRecord(byCtx);
    }
  }
  return null;
}

export function recordSessionNoteReply(record: SessionVideoNoteInput): void {
  const clipSignature = parseClipSignature(record.clipSignature);
  const contextKey = parseContextKey(record.contextKey);
  const markdown = String(record.markdown || "").trim();
  if (!markdown || (!clipSignature && !contextKey)) {
    return;
  }
  const normalized = cloneRecord({
    clipSignature: clipSignature ?? "",
    contextKey: contextKey ?? "",
    markdown,
    capturedFrames: Array.isArray(record.capturedFrames) ? record.capturedFrames : [],
    isVideoNote: Boolean(record.isVideoNote)
  });
  storeInBucket(latestReplies, clipSignature, contextKey, normalized);
  if (normalized.isVideoNote) {
    storeInBucket(latestVideoNotes, clipSignature, contextKey, normalized);
  }
}

export function findLatestSessionNoteForClip(match: {
  clipSignature?: string;
  contextKey?: string;
}): SessionVideoNoteRecord | null {
  const clipSignature = parseClipSignature(match.clipSignature);
  const contextKey = parseContextKey(match.contextKey);
  if (!clipSignature && !contextKey) {
    return null;
  }
  return (
    lookupInBucket(latestVideoNotes, clipSignature, contextKey) ??
    lookupInBucket(latestReplies, clipSignature, contextKey)
  );
}

export function captureLiveClipSignature(): ClipSignature | "" {
  const stateSig = String(state.clip.currentClipSignature || "").trim();
  const urlSig = String(computeCurrentClipSignature() || "").trim();
  if (!stateSig && !urlSig) {
    return "";
  }
  return parseClipSignature(`${stateSig}||${urlSig}`) ?? "";
}

export function resolveCurrentClipContextKey(): ContextKey | "" {
  const clip = state.clip;
  const bvid = String(clip.bvid || "").trim();
  if (!bvid) {
    return "";
  }
  return (
    parseContextKey(
      buildContextKey({
        site: clip.site,
        bvid,
        cid: clip.cid,
        aid: clip.aid,
        url: clip.currentUrl || (typeof location !== "undefined" ? location.href : "")
      })
    ) ?? ""
  );
}

export function resolveActiveClipNoteCandidate(): SessionNoteCandidate | null {
  const clipSignature = captureLiveClipSignature();
  const contextKey = resolveCurrentClipContextKey();
  const recorded = findLatestSessionNoteForClip({ clipSignature, contextKey });
  if (recorded) {
    return {
      markdown: recorded.markdown,
      capturedFrames: recorded.capturedFrames
    };
  }

  const sessionKey = parseContextKey(
    chatSessionState.currentConversationMeta?.contextKey || chatSessionState.currentContextKey || ""
  );
  if (contextKey && sessionKey && sessionKey !== contextKey) {
    return null;
  }

  const history = Array.isArray(chatSessionState.chatHistory) ? chatSessionState.chatHistory : [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (!message || message.role !== "assistant" || message.stopped) {
      continue;
    }
    const content = typeof message.content === "string" ? message.content : "";
    if (!stripThinkBlocks(content).trim()) {
      continue;
    }
    return {
      markdown: content,
      capturedFrames: getCapturedFramesForMessage(message)
    };
  }
  return null;
}

export function clearSessionNoteRecords(): void {
  latestVideoNotes.bySignature.clear();
  latestVideoNotes.byContextKey.clear();
  latestReplies.bySignature.clear();
  latestReplies.byContextKey.clear();
}
