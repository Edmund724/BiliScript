import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import {
  ASR_SUBTITLE_TRACK_ID,
  createAsrPseudoTrack,
  findTrackByRef,
  getAvailableTargetLangOptions,
  getLangFamily,
  isAsrSubtitleTrack,
  resolveAsrTrackLan,
  resolveTargetLang,
  upsertAsrPseudoTrack
} from "@biliscript/core/subtitle/selection";
import { clipState, state } from "../core/state.js";
import type { ReaderEvent, ReaderSubtitles } from "../host/contracts.js";
import { isElementNode } from "../shared/cross-doc.js";
import { requirePanelElement } from "../shared/panel-element.js";
import { getReadySecondarySubtitle } from "../subtitle/alignment.js";
import { buildSubtitleDownload } from "../subtitle/download.js";
import { getReadingSubtitleItems } from "../subtitle/items.js";
import {
  buildReadingSubtitleItemHtml,
  cancelReadingSubtitleAppend,
  ensureReadingSubtitleRenderedUpTo,
  setReadingSubtitleBatchHook,
  startReadingSubtitleAppendTask,
  SUBTITLE_FIRST_BATCH
} from "./batched-render.js";
import type { ReadingPanelContext } from "./mount.js";
import { openReaderQuote } from "./quote-share-modal.js";
import { ids } from "./state.js";
import { clearSubtitleItemIndex, findSubtitleItem, indexSubtitleItems } from "./subtitle-item-dom.js";
import { createSubtitleSearch } from "./subtitle-search.js";
import { buildSubtitleSearchHtml } from "./subtitle-tab-ui.js";

export function mountSubtitlePanel(root: HTMLElement, context: ReadingPanelContext) {
  const { client, snapshot, session, clipKey, report } = context;
  const { signal } = session;
  root.innerHTML = `
    ${buildSubtitleSearchHtml(client.capabilities.supportsShortcuts)}
    <div class="biliscript-reader-actions">
      <select aria-label="字幕轨" hidden></select>
      <button type="button" data-reader-action="translation">双语字幕</button>
      <select aria-label="双语目标语言" data-reader-action="translation-target" hidden></select>
      <button type="button" data-reader-action="asr">语音转写</button>
      <button type="button" data-reader-action="export-subtitles">导出字幕</button>
    </div>
    <div role="status" aria-live="polite"></div>
    <div id="${ids.readingSubtitleList}" class="biliscript-reading-subtitle"></div>
    <div class="biliscript-reader-actions" data-reader-selection hidden>
      <button type="button" data-reader-action="seek">${context.jumpLabel}</button>
      ${context.options.copyTimestamp ? '<button type="button" data-reader-action="copy-timestamp">复制时间链接</button>' : ""}
      <button type="button" data-reader-action="highlight">高亮</button>
      <button type="button" data-reader-action="quote">分享金句</button>
    </div>`;
  const list = requirePanelElement(root, `#${ids.readingSubtitleList}`);
  const input = requirePanelElement<HTMLInputElement>(root, "input");
  const status = requirePanelElement(root, '[role="status"]');
  const actions = requirePanelElement(root, "[data-reader-selection]");
  const selector = requirePanelElement<HTMLSelectElement>(root, 'select[aria-label="字幕轨"]');
  const targetSelector = requirePanelElement<HTMLSelectElement>(root, 'select[aria-label="双语目标语言"]');
  const control = (action: string) => requirePanelElement<HTMLButtonElement>(root, `[data-reader-action="${action}"]`);
  const { supportsAsr, supportsExport, supportsSeek, supportsNotes } = context.options;
  control("export-subtitles").hidden = control("quote").hidden = supportsExport === false;
  control("seek").hidden = supportsSeek === false;
  control("highlight").hidden = supportsNotes === false || context.options.supportsHighlights === false;
  const hasActions = Boolean(actions.querySelector("button:not([hidden])"));
  const search = createSubtitleSearch({
    getSubtitleList: () => list,
    getSearchInput: () => input,
    noteManualReaderInteraction() {},
    flushReadingSubtitleToIndex: ensureReadingSubtitleRenderedUpTo
  });
  session.track(search);
  input.addEventListener("input", () => search.refresh(), { signal });
  root.querySelector(`#${ids.readingSearchClearBtn}`)?.addEventListener("click", search.clear, { signal });
  root.querySelector(`#${ids.readingSearchPrevBtn}`)?.addEventListener("click", () => search.move(-1), { signal });
  root.querySelector(`#${ids.readingSearchNextBtn}`)?.addEventListener("click", () => search.move(1), { signal });

  let selected = -1;
  let secondary = snapshot.secondary;
  let hasChosenBilingual = false;
  let previewDetectedLan = "";
  let appliedSegmentationStrategy: KnownSettings["subtitleSegmentationStrategy"] | undefined;
  let resegmentRequestSeq = 0;

  function resolveSourceLan(): string {
    const matchedTrack = findTrackByRef(clipState.subtitles, { id: clipState.selectedSubtitleId });
    const isAsr =
      isAsrSubtitleTrack(matchedTrack) ||
      isAsrSubtitleTrack({ id: clipState.selectedSubtitleId, lan: clipState.selectedSubtitleLang });
    if (isAsr || (!matchedTrack && !getLangFamily(clipState.selectedSubtitleLang))) {
      const resolvedTrackLan = resolveAsrTrackLan({
        configuredLanguage: clipState.selectedSubtitleLang,
        trackLan: matchedTrack?.lan || previewDetectedLan,
        items: clipState.subtitleBody
      });
      return getLangFamily(resolvedTrackLan) ? resolvedTrackLan : "";
    }
    return String(matchedTrack?.lan || clipState.selectedSubtitleLang || "");
  }

  function syncTargetLangSelector(): void {
    const sourceLan = resolveSourceLan();
    const options = getAvailableTargetLangOptions(sourceLan);
    const effectiveTarget = resolveTargetLang(sourceLan, state.settings.readerBilingualTargetLang);
    const unchanged =
      targetSelector.options.length === options.length &&
      options.every((opt, index) => {
        const existing = targetSelector.options[index];
        return existing !== undefined && existing.value === opt.value && existing.textContent === opt.label;
      });
    if (!unchanged) {
      targetSelector.replaceChildren(
        ...options.map((opt) => {
          const option = root.ownerDocument.createElement("option");
          option.value = opt.value;
          option.textContent = opt.label;
          return option;
        })
      );
    }
    targetSelector.value = effectiveTarget;
    targetSelector.hidden = clipState.subtitleBody.length === 0;
    targetSelector.disabled = tasks.has("asr") || tasks.has("translation") || selector.disabled;
  }
  function applySecondary(track: ReaderSubtitles): void {
    secondary = track;
    clipState.applySecondarySubtitle({ id: track.trackId ?? "", url: "", body: track.body });
    state.patchSettings({ bilingualSubtitles: true });
  }
  if (secondary) applySecondary(secondary);

  function syncHighlights(): void {
    for (const mark of snapshot.highlights) {
      if (mark.source === "subtitle" && mark.subtitleIndex !== undefined) {
        findSubtitleItem(list, mark.subtitleIndex)?.classList.add("is-note-highlighted");
      }
    }
    control("highlight").setAttribute("aria-pressed", String(isHighlighted()));
  }
  function isHighlighted(): boolean {
    return snapshot.highlights.some(mark => mark.source === "subtitle" && mark.subtitleIndex === selected);
  }
  let pendingIndex = -1;
  function selectSubtitle(index: number): void {
    list.querySelector(".is-active")?.classList.remove("is-active");
    selected = index;
    actions.hidden = !hasActions;
    syncHighlights();
  }
  function scrollToSelection(): void {
    if (pendingIndex < 0) return;
    const button = findSubtitleItem(list, pendingIndex);
    if (!button) return;
    pendingIndex = -1;
    button.classList.add("is-active");
    button.scrollIntoView({ block: "center" });
  }
  setReadingSubtitleBatchHook((from, to) => {
    scrollToSelection();
    search.handleRangeAppended(from, to);
    syncHighlights();
  });
  session.track(() => {
    cancelReadingSubtitleAppend();
    setReadingSubtitleBatchHook(null);
    clearSubtitleItemIndex(list);
  });
  const tasks = new Map(snapshot.activeTasks
    .filter(task => task.kind === "asr" || task.kind === "translation")
    .map(task => [task.kind, task.requestId]));
  status.textContent = snapshot.activeTasks.find(task => tasks.has(task.kind))?.progress ?? "";

  function syncToolbar(): void {
    const empty = clipState.subtitleBody.length === 0;
    const canStartAsr = snapshot.asrEligible === undefined || (snapshot.asrEligible && empty);
    control("asr").hidden = supportsAsr === false || (!canStartAsr && !tasks.has("asr"));
    control("translation").setAttribute("aria-pressed", String(Boolean(secondary && state.settings.bilingualSubtitles)));
    control("translation").disabled = !tasks.has("translation") && (empty || tasks.has("asr") || selector.disabled);
    control("asr").disabled = !tasks.has("asr") && (tasks.has("translation") || selector.disabled);
    control("translation").textContent = tasks.has("translation") ? "停止翻译" : "双语字幕";
    control("asr").textContent = tasks.has("asr") ? "停止转写" : "语音转写";
    control("export-subtitles").disabled = empty;
    syncTargetLangSelector();
  }

  function emptySubtitleMessage(): string {
    const { noSubtitleReason, subtitleFetchState } = snapshot.clip;
    if (noSubtitleReason === "bili-login-required") return "该视频的字幕需要登录，请在 B 站登录后查看。";
    if (noSubtitleReason === "upower-exclusive") return "该视频为充电专属，请在 B 站确认观看权限。";
    if (subtitleFetchState === "error") return "字幕加载失败，请稍后重新打开视频。";
    return "当前视频无字幕。";
  }

  function render(): void {
    cancelReadingSubtitleAppend();
    clearSubtitleItemIndex(list);
    const items = getReadingSubtitleItems();
    const withHours = shouldShowHoursInNote(clipState, clipState.subtitleBody);
    list.innerHTML = items.slice(0, SUBTITLE_FIRST_BATCH).map(item => buildReadingSubtitleItemHtml(item, withHours)).join("");
    if (!items.length) list.textContent = emptySubtitleMessage();
    indexSubtitleItems(list);
    if (items.length > SUBTITLE_FIRST_BATCH) {
      startReadingSubtitleAppendTask({ listEl: list, cursor: SUBTITLE_FIRST_BATCH, items, withHours });
    }
    findSubtitleItem(list, selected)?.classList.add("is-active");
    search.refresh({ preserveIndex: true, scroll: false });
    syncHighlights();
    syncToolbar();
  }
  render();
  function clearSecondary(): void {
    secondary = undefined;
    clipState.clearSecondarySubtitle();
  }
  function replaceTrack(track: ReaderSubtitles): void {
    resegmentRequestSeq += 1;
    previewDetectedLan = "";
    selected = pendingIndex = -1;
    actions.hidden = true;
    clearSecondary();
    const nextTrackId = track.trackId ?? "";
    const rawLang = track.language ?? "";
    const isAsr = isAsrSubtitleTrack({ id: nextTrackId, lan: rawLang });
    const resolvedTrackLan = isAsr
      ? resolveAsrTrackLan({ configuredLanguage: rawLang, items: track.body })
      : rawLang;
    const nextLang = isAsr ? (getLangFamily(resolvedTrackLan) || rawLang) : rawLang;
    snapshot.clip.subtitleBody = track.body;
    snapshot.clip.selectedSubtitleId = nextTrackId;
    snapshot.clip.selectedSubtitleLang = nextLang;
    clipState.setSubtitleBody(track.body);
    clipState.setSelectedSubtitleId(nextTrackId);
    clipState.setSelectedSubtitleLang(nextLang);
    if (isAsr) {
      const updatedTracks = upsertAsrPseudoTrack(
        clipState.subtitles,
        createAsrPseudoTrack("语音转写", resolvedTrackLan)
      );
      snapshot.clip.subtitleOptions = updatedTracks;
      clipState.setSubtitles(updatedTracks);
    }
  }

  async function reloadCurrentTrackForSegmentation(): Promise<void> {
    const trackId = clipState.selectedSubtitleId;
    if (!trackId || tasks.size) {
      return;
    }
    const requestSeq = ++resegmentRequestSeq;
    try {
      const track = await client.host.loadSubtitles(clipKey, trackId);
      if (session.disposed || requestSeq !== resegmentRequestSeq || tasks.size || clipState.selectedSubtitleId !== trackId) {
        return;
      }
      selected = pendingIndex = -1;
      actions.hidden = true;
      snapshot.clip.subtitleBody = track.body;
      clipState.setSubtitleBody(track.body);
      render();
    } catch (error) {
      if (session.disposed || requestSeq !== resegmentRequestSeq) {
        return;
      }
      report(error);
    }
  }
  for (const track of clipState.subtitles) {
    const option = root.ownerDocument.createElement("option");
    option.value = track.id;
    option.textContent = track.lanDoc || track.lan;
    option.selected = track.id === clipState.selectedSubtitleId;
    selector.append(option);
  }
  selector.hidden = selector.options.length < 2;
  selector.addEventListener("change", async () => {
    if (tasks.size) {
      selector.value = clipState.selectedSubtitleId;
      status.textContent = "请先停止转写或翻译再切换字幕轨。";
      return;
    }
    selector.disabled = true;
    syncToolbar();
    try {
      const track = await client.host.loadSubtitles(clipKey, selector.value);
      if (session.disposed) return;
      replaceTrack({ ...track, trackId: selector.value });
      render();
    } catch (error) {
      if (session.disposed) return;
      selector.value = clipState.selectedSubtitleId;
      report(error);
    } finally {
      if (!session.disposed) {
        selector.disabled = false;
        syncToolbar();
      }
    }
  }, { signal });
  targetSelector.addEventListener("change", () => {
    if (tasks.size) {
      syncTargetLangSelector();
      return;
    }
    const nextTarget = resolveTargetLang(resolveSourceLan(), targetSelector.value);
    state.patchSettings({ readerBilingualTargetLang: nextTarget });
    void client.host.saveSettings({ readerBilingualTargetLang: nextTarget }).catch(report);
    if (secondary && secondary.language !== nextTarget) {
      const wasShowing = state.settings.bilingualSubtitles;
      clearSecondary();
      render();
      if (wasShowing) {
        void toggleTask("translation").catch(report);
      }
      return;
    }
    syncToolbar();
  }, { signal });

  async function toggleHighlight(): Promise<void> {
    const item = clipState.subtitleBody[selected];
    if (!item) return;
    const index = selected;
    const next = isHighlighted()
      ? snapshot.highlights.filter(mark => mark.source !== "subtitle" || mark.subtitleIndex !== index)
      : [...snapshot.highlights, {
          source: "subtitle" as const,
          id: crypto.randomUUID(),
          subtitleIndex: index,
          from: item.from,
          text: item.content,
          createdAt: Date.now()
        }];
    const button = control("highlight");
    button.disabled = true;
    try {
      await client.host.saveHighlights(clipKey, next);
      if (session.disposed) return;
      snapshot.highlights = next;
      findSubtitleItem(list, index)?.classList.remove("is-note-highlighted");
      syncHighlights();
    } finally {
      if (!session.disposed) button.disabled = false;
    }
  }

  async function exportSubtitles(): Promise<void> {
    await context.settingsReady;
    if (session.disposed) return;
    const ready = tasks.has("translation") ? null : getReadySecondarySubtitle();
    const { file, notice } = buildSubtitleDownload(
      clipState, state.settings, clipState.subtitleBody,
      ready && secondary?.language ? { ...ready, language: secondary.language } : ready,
      state.settings.downloadFormat
    );
    if (notice) status.textContent = notice;
    if (!file) return;
    const result = await client.host.exportArtifact({ clipKey, kind: "subtitles", mode: "share", ...file });
    if (!result.ok && !result.cancelled) report(result.error);
  }

  async function toggleTask(kind: "asr" | "translation"): Promise<void> {
    const active = tasks.get(kind);
    if (active) {
      await client.host.cancelTask({ clipKey, requestId: active });
      return;
    }
    if (kind === "translation") {
      hasChosenBilingual = true;
      if (secondary) {
        state.patchSettings({ bilingualSubtitles: !state.settings.bilingualSubtitles });
        render();
        return;
      }
    }
    const requestId = crypto.randomUUID();
    tasks.set(kind, requestId);
    status.textContent = kind === "asr" ? "正在转写…" : "正在翻译…";
    syncToolbar();
    const targetLanguage = resolveTargetLang(resolveSourceLan(), state.settings.readerBilingualTargetLang);
    try {
      await client.host.startTask(kind === "asr"
        ? { kind, clipKey, requestId }
        : { kind, clipKey, requestId, targetLanguage, trackId: clipState.selectedSubtitleId });
    } catch (error) {
      if (session.disposed || tasks.get(kind) !== requestId) return;
      tasks.delete(kind);
      status.textContent = "";
      if (kind === "translation") clearSecondary();
      render();
      report(error);
    }
  }

  root.addEventListener("click", (event) => {
    if (!isElementNode(event.target)) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.index !== undefined) {
      pendingIndex = -1;
      selectSubtitle(Number(button.dataset.index));
      button.classList.add("is-active");
      return;
    }
    const item = clipState.subtitleBody[selected];
    const kind = button.dataset.readerAction;
    if (kind === "seek" && item) void context.seek(item.from);
    if (kind === "copy-timestamp" && item) void context.options.copyTimestamp?.(item.from).catch(report);
    if (kind === "quote" && item) openReaderQuote(item.content, client, clipKey, button);
    if (kind === "highlight") void toggleHighlight().catch(report);
    if (kind === "export-subtitles") void exportSubtitles().catch(report);
    if (kind === "asr" || kind === "translation") void toggleTask(kind).catch(report);
  }, { signal });
  return {
    reveal(seconds: number): boolean {
      const index = clipState.subtitleBody.findIndex(item => item.to > seconds);
      if (index < 0) return false;
      selectSubtitle(index);
      pendingIndex = index;
      ensureReadingSubtitleRenderedUpTo(index);
      scrollToSelection();
      return true;
    },
    hasChosenBilingual: () => hasChosenBilingual || Boolean(secondary) || tasks.has("translation"),
    applySettings(settings: Partial<KnownSettings>, initial = false) {
      let needsRender = Boolean(
        settings.bilingualDisplayOrder ||
        settings.bilingualSubtitles !== undefined ||
        settings.readerBilingualTargetLang !== undefined
      );
      if (settings.subtitleSegmentationStrategy !== undefined) {
        const nextStrategy = settings.subtitleSegmentationStrategy;
        if (initial) {
          appliedSegmentationStrategy = nextStrategy;
        } else if (nextStrategy !== appliedSegmentationStrategy) {
          appliedSegmentationStrategy = nextStrategy;
          if (!tasks.size && clipState.selectedSubtitleId && clipState.subtitleBody.length > 0) {
            void reloadCurrentTrackForSegmentation();
          }
        }
      }
      if (needsRender) render();
    },
    handle(event: ReaderEvent) {
      if (!("requestId" in event)) return;
      const kind = tasks.get("translation") === event.requestId ? "translation" : "asr";
      if (tasks.get(kind) !== event.requestId) return;
      if (event.type === "progress") {
        status.textContent = event.message;
        if (kind === "asr" && event.preview?.islands?.length) {
          const previewItems = event.preview.islands.flatMap((island) => island.items);
          const inferredLan = resolveAsrTrackLan({
            trackLan: previewDetectedLan,
            items: previewItems
          });
          if (getLangFamily(inferredLan) && inferredLan !== previewDetectedLan) {
            previewDetectedLan = inferredLan;
            syncToolbar();
          }
        }
        return;
      }
      if (event.type === "translation-delta") {
        const body = secondary?.body.slice() ?? [];
        event.items.forEach((item, i) => { body[event.startIndex + i] = item; });
        applySecondary({ body });
      } else {
        tasks.delete(kind);
        status.textContent = "";
        if (event.type === "translation-ready") applySecondary(event.subtitles);
        else if (kind === "translation") clearSecondary();
        if (event.type === "asr-ready") {
          replaceTrack({
            ...event.subtitles,
            trackId: event.subtitles.trackId ?? ASR_SUBTITLE_TRACK_ID
          });
        }
        if (event.type === "failed") report(event.error);
      }
      render();
    }
  };
}
