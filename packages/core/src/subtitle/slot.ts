import type { NoSubtitleReason, SubtitleBodyItem, SubtitleFetchState } from "../shared/video-dto.js";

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

export interface SubtitleSlotStateAdapter {
  setSelectedSubtitleId(id: string): void;
  setSelectedSubtitleUrl(url: string): void;
  setSelectedSubtitleLang(lang: string): void;
  setSubtitleTrackIsManual(isManual: boolean): void;
  setRawSubtitleBody(body: SubtitleBodyItem[]): void;
  setSubtitleBody(body: SubtitleBodyItem[]): void;
  setAiSubtitleBody(body: SubtitleBodyItem[]): void;
  setAsrPreviewSession(session: null): void;
  setSubtitleFetchState(state: SubtitleFetchState): void;
  setNoSubtitleReason(reason: NoSubtitleReason): void;
  setNoSubtitleDetail(detail: string): void;
  applySecondarySubtitle(input: { id: string; url: string; body: SubtitleBodyItem[] }): void;
  markSecondarySubtitleLoading(target: { id: string; url: string }): void;
  markSecondarySubtitleError(target?: { id: string; url: string }): void;
  clearSecondarySubtitle(): void;
}

export interface SubtitleSlotController {
  install(
    identity: SubtitleTrackIdentity,
    body: SubtitleBodyItem[],
    options?: InstallSubtitleOptions
  ): void;
  updateReadingTrack(body: SubtitleBodyItem[]): void;
  onClear(hook: () => void): () => void;
  clearToEmpty(reason?: NoSubtitleReason): void;
  installSecondary(identity: SecondarySubtitleTrackIdentity, body: SubtitleBodyItem[]): void;
  markSecondaryLoading(target: SecondarySubtitleTrackIdentity): void;
  markSecondaryError(target?: SecondarySubtitleTrackIdentity): void;
  clearSecondary(): void;
  clearAllForVideoSwitch(options?: ClearAllOptions): void;
}

export function createSubtitleSlotController(
  adapter: SubtitleSlotStateAdapter
): SubtitleSlotController {
  const clearHooks = new Set<() => void>();

  function onClear(hook: () => void): () => void {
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

  function install(
    identity: SubtitleTrackIdentity,
    body: SubtitleBodyItem[],
    options?: InstallSubtitleOptions
  ): void {
    adapter.setSelectedSubtitleId(identity.id);
    adapter.setSelectedSubtitleUrl(identity.url);
    adapter.setSelectedSubtitleLang(identity.lang);
    adapter.setSubtitleTrackIsManual(options?.isManual === true);
    adapter.setRawSubtitleBody(options?.rawBody ?? body);
    adapter.setSubtitleBody(body);
    adapter.setAiSubtitleBody(options?.aiBody ?? body);
    adapter.setAsrPreviewSession(null);
    adapter.setSubtitleFetchState("ready");
    adapter.setNoSubtitleReason(null);
    adapter.setNoSubtitleDetail("");
  }

  function updateReadingTrack(body: SubtitleBodyItem[]): void {
    adapter.setSubtitleBody(body);
  }

  function clearToEmpty(reason?: NoSubtitleReason): void {
    adapter.setSelectedSubtitleId("");
    adapter.setSelectedSubtitleUrl("");
    adapter.setSelectedSubtitleLang("");
    adapter.setSubtitleTrackIsManual(false);
    adapter.setRawSubtitleBody([]);
    adapter.setSubtitleBody([]);
    adapter.setAiSubtitleBody([]);
    adapter.setAsrPreviewSession(null);
    adapter.setSubtitleFetchState("empty");
    if (reason !== undefined) {
      adapter.setNoSubtitleReason(reason);
    }
    runClearHooks();
  }

  function installSecondary(
    identity: SecondarySubtitleTrackIdentity,
    body: SubtitleBodyItem[]
  ): void {
    adapter.applySecondarySubtitle({
      id: identity.id,
      url: identity.url,
      body
    });
  }

  function markSecondaryLoading(target: SecondarySubtitleTrackIdentity): void {
    adapter.markSecondarySubtitleLoading({
      id: target.id,
      url: target.url
    });
  }

  function markSecondaryError(target?: SecondarySubtitleTrackIdentity): void {
    adapter.markSecondarySubtitleError(
      target ? { id: target.id, url: target.url } : undefined
    );
  }

  function clearSecondary(): void {
    adapter.clearSecondarySubtitle();
  }

  function clearAllForVideoSwitch(options?: ClearAllOptions): void {
    adapter.setSelectedSubtitleId("");
    adapter.setSelectedSubtitleUrl("");
    adapter.setSelectedSubtitleLang("");
    adapter.setSubtitleTrackIsManual(false);
    adapter.setRawSubtitleBody([]);
    adapter.setSubtitleBody([]);
    adapter.setAiSubtitleBody([]);
    adapter.setAsrPreviewSession(null);
    clearSecondary();
    if (!options?.keepFetchState) {
      adapter.setSubtitleFetchState("idle");
    }
    adapter.setNoSubtitleReason(null);
    adapter.setNoSubtitleDetail("");
    runClearHooks();
  }

  return {
    install,
    updateReadingTrack,
    onClear,
    clearToEmpty,
    installSecondary,
    markSecondaryLoading,
    markSecondaryError,
    clearSecondary,
    clearAllForVideoSwitch
  };
}
