import {
  buildAsrPreviewClipKey,
  getActiveAsrPreviewSession as getActiveAsrPreviewSessionCore,
  getRenderableSubtitleItems as getRenderableSubtitleItemsCore,
  isReaderTranscribing as isReaderTranscribingCore
} from "@biliscript/core/settings/reader-transcribing";
import { state, type ReaderAsrPreviewSession, type State, type SubtitleBodyItem } from "@biliscript/reader/core/state";

export { buildAsrPreviewClipKey };

export function isReaderTranscribing(s: State = state): boolean {
  return isReaderTranscribingCore(s);
}

export function getActiveAsrPreviewSession(s: State = state): ReaderAsrPreviewSession | null {
  return getActiveAsrPreviewSessionCore<ReaderAsrPreviewSession>(s);
}

export function getRenderableSubtitleItems(s: State = state): readonly SubtitleBodyItem[] {
  return getRenderableSubtitleItemsCore(s);
}
