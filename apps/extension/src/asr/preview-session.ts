import type { AudioChunkPlanInput } from "@biliscript/core/asr/chunker";
import {
  createHeadlessAsrPreviewSessionController,
  type AsrPreviewSessionController
} from "@biliscript/core/asr/preview-session";
import { clipState, state } from "@biliscript/reader/state/page-state";

export type { AsrPreviewSessionController };

export interface AsrPreviewSessionControllerOptions {
  runId: number;
  clipKey: string;
  plan?: AudioChunkPlanInput | null;
  sourceLabel: string;
  configuredLanguage?: string;
  signal: AbortSignal;
  isActive: () => boolean;
  onUpdate: () => void;
}

export const DEFAULT_ASR_PREVIEW_THROTTLE_MS = 180;

export interface ThrottledPreviewNotifierOptions {
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface ThrottledPreviewNotifier {
  schedule(): void;
  flush(): void;
  cancel(): void;
}

export function createThrottledPreviewNotifier(
  notify: () => void,
  options: ThrottledPreviewNotifierOptions = {}
): ThrottledPreviewNotifier {
  const intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_ASR_PREVIEW_THROTTLE_MS);
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));

  let lastEmittedAt = Number.NEGATIVE_INFINITY;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let hasPending = false;

  const clearPendingTimer = (): void => {
    if (pendingTimer !== null) {
      clearTimer(pendingTimer);
      pendingTimer = null;
    }
  };

  const emitNow = (): void => {
    hasPending = false;
    lastEmittedAt = now();
    notify();
  };

  return {
    schedule(): void {
      if (intervalMs <= 0) {
        emitNow();
        return;
      }
      const elapsed = now() - lastEmittedAt;
      if (pendingTimer === null && elapsed >= intervalMs) {
        emitNow();
        return;
      }
      hasPending = true;
      if (pendingTimer === null) {
        const delay = Math.max(0, intervalMs - elapsed);
        pendingTimer = setTimer(() => {
          pendingTimer = null;
          if (!hasPending) {
            return;
          }
          emitNow();
        }, delay);
      }
    },
    flush(): void {
      clearPendingTimer();
      if (hasPending) {
        emitNow();
      }
    },
    cancel(): void {
      clearPendingTimer();
      hasPending = false;
    }
  };
}

export function createAsrPreviewSessionController(
  options: AsrPreviewSessionControllerOptions
): AsrPreviewSessionController {
  const { runId, clipKey, sourceLabel, configuredLanguage, signal, isActive, onUpdate } = options;

  return createHeadlessAsrPreviewSessionController({
    runId,
    clipKey,
    ...(options.plan !== undefined ? { plan: options.plan } : {}),
    sourceLabel,
    ...(configuredLanguage !== undefined ? { configuredLanguage } : {}),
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
