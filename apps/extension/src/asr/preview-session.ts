import type { AudioChunkPlanInput } from "@biliscript/core/asr/chunker";
import {
  createHeadlessAsrPreviewSessionController,
  type AsrPreviewSessionController
} from "@biliscript/core/asr/preview-session";
import { clipState, state } from "@biliscript/reader/core/state";

export type { AsrPreviewSessionController };

export interface AsrPreviewSessionControllerOptions {
  runId: number;
  clipKey: string;
  plan?: AudioChunkPlanInput | null;
  sourceLabel: string;
  signal: AbortSignal;
  isActive: () => boolean;
  onUpdate: () => void;
}

export function createAsrPreviewSessionController(
  options: AsrPreviewSessionControllerOptions
): AsrPreviewSessionController {
  const { runId, clipKey, sourceLabel, signal, isActive, onUpdate } = options;

  return createHeadlessAsrPreviewSessionController({
    runId,
    clipKey,
    ...(options.plan !== undefined ? { plan: options.plan } : {}),
    sourceLabel,
    signal,
    getSegmentationStrategy: () => state.settings?.subtitleSegmentationStrategy,
    isGuardPassing: () => {
      if (signal.aborted || !isActive()) {
        return false;
      }
      if (state.clip.fetchRunId !== runId) {
        return false;
      }
      const current = state.clip.asrPreviewSession;
      return Boolean(current && current.runId === runId && current.clipKey === clipKey);
    },
    onCommitSnapshot: (snapshot) => {
      clipState.setAsrPreviewSession(snapshot);
      onUpdate();
    },
    onClearSnapshot: () => {
      const current = state.clip.asrPreviewSession;
      if (current && current.runId === runId && current.clipKey === clipKey) {
        clipState.setAsrPreviewSession(null);
        onUpdate();
      }
    }
  });
}
