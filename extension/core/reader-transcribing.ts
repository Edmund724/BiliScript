import { getSubtitleStatusPhase } from "../shared/subtitle-status-bus.js";
import { state, type ReaderAsrPreviewSession, type State, type SubtitleBodyItem } from "./state.js";

export function isReaderTranscribing(s: State = state): boolean {
  return getSubtitleStatusPhase() === "asr-transcribing" && !(s.clip.subtitleBody?.length > 0);
}

export function buildAsrPreviewClipKey(clip: { site?: string; bvid?: string; cid?: string }): string {
  return `${clip.site || "bilibili"}|${clip.bvid || ""}|${clip.cid || ""}`;
}

export function getActiveAsrPreviewSession(s: State = state): ReaderAsrPreviewSession | null {
  if (!isReaderTranscribing(s)) {
    return null;
  }
  const session = s.clip.asrPreviewSession;
  if (!session) {
    return null;
  }
  if (session.clipKey !== buildAsrPreviewClipKey(s.clip)) {
    return null;
  }
  if (session.runId !== s.clip.fetchRunId) {
    return null;
  }
  return session;
}

export function getRenderableSubtitleItems(s: State = state): readonly SubtitleBodyItem[] {
  const preview = getActiveAsrPreviewSession(s);
  if (preview) {
    return preview.segmentedPreviewItems;
  }
  return Array.isArray(s.clip.subtitleBody) ? s.clip.subtitleBody : [];
}
