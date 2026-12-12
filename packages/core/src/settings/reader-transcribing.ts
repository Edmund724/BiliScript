import { getSubtitleStatusPhase } from "../shared/subtitle-status-bus.js";
import type { SubtitleBodyItem } from "../shared/video-dto.js";

export interface ReaderAsrPreviewSessionLike {
  clipKey: string;
  runId: number;
  segmentedPreviewItems: readonly SubtitleBodyItem[];
}

export interface ReaderTranscribingClipLike<
  TSession extends ReaderAsrPreviewSessionLike = ReaderAsrPreviewSessionLike
> {
  site?: string;
  bvid?: string;
  cid?: string;
  fetchRunId?: number;
  subtitleBody?: readonly SubtitleBodyItem[] | null;
  asrPreviewSession?: TSession | null;
}

export interface ReaderTranscribingStateLike<
  TSession extends ReaderAsrPreviewSessionLike = ReaderAsrPreviewSessionLike
> {
  clip: ReaderTranscribingClipLike<TSession>;
}

export function isReaderTranscribing(
  s: ReaderTranscribingStateLike,
  phase: string = getSubtitleStatusPhase()
): boolean {
  return phase === "asr-transcribing" && !((s.clip.subtitleBody?.length ?? 0) > 0);
}

export function buildAsrPreviewClipKey(clip: { site?: string; bvid?: string; cid?: string }): string {
  return `${clip.site || "bilibili"}|${clip.bvid || ""}|${clip.cid || ""}`;
}

export function getActiveAsrPreviewSession<
  TSession extends ReaderAsrPreviewSessionLike = ReaderAsrPreviewSessionLike
>(
  s: ReaderTranscribingStateLike<TSession>,
  phase: string = getSubtitleStatusPhase()
): TSession | null {
  if (!isReaderTranscribing(s, phase)) {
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

export function getRenderableSubtitleItems(
  s: ReaderTranscribingStateLike,
  phase: string = getSubtitleStatusPhase()
): readonly SubtitleBodyItem[] {
  const preview = getActiveAsrPreviewSession(s, phase);
  if (preview) {
    return preview.segmentedPreviewItems;
  }
  return Array.isArray(s.clip.subtitleBody) ? s.clip.subtitleBody : [];
}
