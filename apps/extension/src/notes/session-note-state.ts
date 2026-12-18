import { buildContextKey } from "@biliscript/core/ai/conversation";
import { computeCurrentClipSignature } from "../bilibili/video-id-shared.js";
import { state } from "@biliscript/reader/state/page-state";
import {
  parseClipSignature,
  parseContextKey,
  resolveClipNoteCandidate,
  type ClipSignature,
  type ContextKey,
  type SessionNoteCandidate
} from "@biliscript/reader/notes/session-note-state";

export {
  clearSessionNoteRecords,
  findLatestSessionNoteForClip,
  isClipSignature,
  isContextKey,
  parseClipSignature,
  parseContextKey,
  recordSessionNoteReply,
  type ClipSignature,
  type ContextKey,
  type SessionNoteCandidate,
  type SessionVideoNoteInput,
  type SessionVideoNoteRecord
} from "@biliscript/reader/notes/session-note-state";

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
  return resolveClipNoteCandidate(captureLiveClipSignature(), resolveCurrentClipContextKey());
}
