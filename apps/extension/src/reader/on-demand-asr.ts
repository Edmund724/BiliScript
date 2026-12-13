import { canTriggerOnDemandAsrReason } from "@biliscript/core/settings/asr-failure-notice";
import type { AsrAutoFallbackMode, Settings } from "@biliscript/core/settings/defaults";
import {
  normalizeAsrAutoFallback,
  shouldAutoTranscribeOnDemand
} from "@biliscript/core/settings/validators";
import { isStaleRunError } from "@biliscript/core/shared/error-helpers";
import { isReaderTranscribing } from "@biliscript/reader/core/reader-transcribing";
import { state, type NoSubtitleReason } from "@biliscript/reader/core/state";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import type { AsrFallbackOutcome } from "../asr/fallback.js";
import { getSettings } from "../core/runtime.js";
import { ensureSummarizeChain } from "../subtitle/lazy.js";

export type EnsureOnDemandAsrResult =
  | { ok: true; status: "already-ready" | "transcribed" }
  | {
      ok: false;
      status: "manual-only" | "ineligible" | "skipped" | "empty" | "error" | "stale";
      reason: NoSubtitleReason;
    };

export interface EnsureOnDemandAsrDeps {
  readSettings?: () => Promise<Partial<Settings>>;
  runOnDemandAsr?: (options: { runId?: number; signal?: AbortSignal }) => Promise<AsrFallbackOutcome>;
  isTranscribing?: () => boolean;
}

export interface EnsureOnDemandAsrOptions {
  runId?: number;
  isStillActive?: () => boolean;
  signal?: AbortSignal;
  deps?: EnsureOnDemandAsrDeps;
}

export type RunWithOnDemandAsrResult<T> =
  | { ok: true; value: T; asr: Extract<EnsureOnDemandAsrResult, { ok: true }> }
  | { ok: false; asr: Extract<EnsureOnDemandAsrResult, { ok: false }> };

function hasReadySubtitles(): boolean {
  return Array.isArray(state.clip.subtitleBody) && state.clip.subtitleBody.length > 0;
}

export async function ensureOnDemandAsrSubtitle(
  options: EnsureOnDemandAsrOptions = {}
): Promise<EnsureOnDemandAsrResult> {
  const isInactive = (): boolean =>
    Boolean(options.signal?.aborted) || Boolean(options.isStillActive && !options.isStillActive());
  if (isInactive()) {
    return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
  }
  if (hasReadySubtitles()) {
    return { ok: true, status: "already-ready" };
  }
  if (!getSiteCapabilities(state.clip.site).supportsAsr) {
    return { ok: false, status: "ineligible", reason: state.clip.noSubtitleReason };
  }

  const expectedRunId = options.runId ?? state.clip.fetchRunId;
  const checkTranscribing = options.deps?.isTranscribing ?? isReaderTranscribing;
  const transcribingAlready = checkTranscribing();

  if (!transcribingAlready) {
    if (
      state.clip.subtitleFetchState !== "empty" ||
      !canTriggerOnDemandAsrReason(state.clip.noSubtitleReason)
    ) {
      return { ok: false, status: "ineligible", reason: state.clip.noSubtitleReason };
    }
    const readSettings =
      options.deps?.readSettings ?? (() => getSettings().catch(() => state.settings));
    const settings = await readSettings();
    if (isInactive() || expectedRunId !== state.clip.fetchRunId) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    const mode: AsrAutoFallbackMode = normalizeAsrAutoFallback(settings.asrAutoFallback);
    if (state.settings.asrAutoFallback !== mode) {
      state.patchSettings({ asrAutoFallback: mode });
    }
    if (!shouldAutoTranscribeOnDemand(mode)) {
      return {
        ok: false,
        status: "manual-only",
        reason: state.clip.noSubtitleReason ?? "asr-disabled"
      };
    }
  }

  try {
    const runOnDemandAsr =
      options.deps?.runOnDemandAsr ?? (await ensureSummarizeChain()).runOnDemandAsr;
    if (isInactive() || expectedRunId !== state.clip.fetchRunId) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    if (!runOnDemandAsr) {
      return { ok: false, status: "ineligible", reason: state.clip.noSubtitleReason };
    }
    const outcome = await runOnDemandAsr({
      runId: expectedRunId,
      ...(options.signal ? { signal: options.signal } : {})
    });
    if (isInactive() || expectedRunId !== state.clip.fetchRunId) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    if (outcome === "done" && hasReadySubtitles()) {
      return { ok: true, status: "transcribed" };
    }
    if (outcome === "skip") {
      return { ok: false, status: "skipped", reason: state.clip.noSubtitleReason };
    }
    if (outcome === "empty") {
      return { ok: false, status: "empty", reason: state.clip.noSubtitleReason };
    }
    return { ok: false, status: "error", reason: state.clip.noSubtitleReason };
  } catch (error) {
    if (isStaleRunError(error) || isInactive()) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    return { ok: false, status: "error", reason: state.clip.noSubtitleReason };
  }
}

export async function runWithOnDemandAsr<T>(
  action: () => Promise<T> | T,
  options: EnsureOnDemandAsrOptions = {}
): Promise<RunWithOnDemandAsrResult<T>> {
  const asr = await ensureOnDemandAsrSubtitle(options);
  if (!asr.ok) {
    return { ok: false, asr };
  }
  if (options.isStillActive && !options.isStillActive()) {
    return {
      ok: false,
      asr: { ok: false, status: "stale", reason: state.clip.noSubtitleReason }
    };
  }
  return { ok: true, value: await action(), asr };
}
