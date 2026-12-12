import { clipState } from "../core/state.js";
import type { NoSubtitleReason, SubtitleBodyItem } from "../core/state.js";

export interface SubtitleTrackIdentity {
  id: string;
  url: string;
  lang: string;
}

export interface SecondarySubtitleTrackIdentity {
  id: string;
  url: string;
}

export interface ClearAllOptions {
  keepFetchState?: boolean;
}

export interface InstallSubtitleOptions {
  rawBody?: SubtitleBodyItem[];
  aiBody?: SubtitleBodyItem[];
  isManual?: boolean;
}

export function install(
  identity: SubtitleTrackIdentity,
  body: SubtitleBodyItem[],
  options?: InstallSubtitleOptions
): void {
  clipState.setSelectedSubtitleId(identity.id);
  clipState.setSelectedSubtitleUrl(identity.url);
  clipState.setSelectedSubtitleLang(identity.lang);
  clipState.setSubtitleTrackIsManual(options?.isManual === true);
  clipState.setRawSubtitleBody(options?.rawBody ?? body);
  clipState.setSubtitleBody(body);
  clipState.setAiSubtitleBody(options?.aiBody ?? body);
  clipState.setAsrPreviewSession(null);
  clipState.setSubtitleFetchState("ready");
  clipState.setNoSubtitleReason(null);
  clipState.setNoSubtitleDetail("");
}

export function updateReadingTrack(body: SubtitleBodyItem[]): void {
  clipState.setSubtitleBody(body);
}

const clearHooks = new Set<() => void>();

export function onSlotClear(hook: () => void): () => void {
  clearHooks.add(hook);
  return () => {
    clearHooks.delete(hook);
  };
}

function runClearHooks(): void {
  for (const hook of clearHooks) {
    hook();
  }
}

export function clearToEmpty(reason?: NoSubtitleReason): void {
  clipState.setSelectedSubtitleId("");
  clipState.setSelectedSubtitleUrl("");
  clipState.setSelectedSubtitleLang("");
  clipState.setSubtitleTrackIsManual(false);
  clipState.setRawSubtitleBody([]);
  clipState.setSubtitleBody([]);
  clipState.setAiSubtitleBody([]);
  clipState.setAsrPreviewSession(null);
  clipState.setSubtitleFetchState("empty");
  if (reason !== undefined) {
    clipState.setNoSubtitleReason(reason);
  }
  runClearHooks();
}

export function installSecondary(identity: SecondarySubtitleTrackIdentity, body: SubtitleBodyItem[]): void {
  clipState.applySecondarySubtitle({
    id: identity.id,
    url: identity.url,
    body
  });
}

export function markSecondaryLoading(target: SecondarySubtitleTrackIdentity): void {
  clipState.markSecondarySubtitleLoading({
    id: target.id,
    url: target.url
  });
}

export function markSecondaryError(target?: SecondarySubtitleTrackIdentity): void {
  clipState.markSecondarySubtitleError(
    target ? { id: target.id, url: target.url } : undefined
  );
}

export function clearSecondary(): void {
  clipState.clearSecondarySubtitle();
}

export function clearAllForVideoSwitch(options?: ClearAllOptions): void {
  clipState.setSelectedSubtitleId("");
  clipState.setSelectedSubtitleUrl("");
  clipState.setSelectedSubtitleLang("");
  clipState.setSubtitleTrackIsManual(false);
  clipState.setRawSubtitleBody([]);
  clipState.setSubtitleBody([]);
  clipState.setAiSubtitleBody([]);
  clipState.setAsrPreviewSession(null);
  clearSecondary();
  if (!options?.keepFetchState) {
    clipState.setSubtitleFetchState("idle");
  }
  clipState.setNoSubtitleReason(null);
  clipState.setNoSubtitleDetail("");
  runClearHooks();
}

export const slot = {
  install,
  updateReadingTrack,
  clearToEmpty,
  installSecondary,
  markSecondaryLoading,
  markSecondaryError,
  clearSecondary,
  clearAllForVideoSwitch,
  onClear: onSlotClear
};
