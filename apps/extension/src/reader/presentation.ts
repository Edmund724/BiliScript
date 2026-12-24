import { state } from "@biliscript/reader/state/page-state";
import { type Settings } from "@biliscript/core/settings/defaults";
import {
  activeById,
  getActiveReaderDocument,
  getOpenerDocument,
  isReaderDetached
} from "@biliscript/reader/shared/active-host";
import {
  normalizeReaderPalette,
  normalizeReaderFontSizeScale,
  normalizeChatLineHeight,
  normalizeChatParagraphSpacing,
  normalizeChatInputGlow,
  normalizeReduceTransparency,
  normalizeReaderContentWidth,
  normalizeReaderTableDisplay
} from "@biliscript/core/settings/validators";
import {
  applyPrePaintReaderTheme,
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../shared/host-theme.js";
export { applyPrePaintReaderTheme };
import { ids } from "@biliscript/reader/shared/dom-ids";
import { applyDetachedHostDocumentAttrs } from "./window/detached.js";
import {
  observeThemeMode,
  refreshThemeButton,
  syncReaderHeaderActionButtons
} from "@biliscript/reader/ui/theme-button";
import { syncNoteExportIconButton } from "@biliscript/reader/ui/note-export-visual";
import { hydrateMermaid } from "@biliscript/reader/ui/lazy-mermaid";
import { refreshMarkdownTableLayouts } from "@biliscript/reader/ui/markdown-table";
import { syncMountedWidgetThemes } from "../ui/lazy-widget.js";
import { isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { READER_APPLY_FIELDS } from "./presentation-fields.js";

export function hydrateReaderStateFromSettings(settings: Partial<Settings> = state.settings) {
  const palette = normalizeReaderPalette(settings?.readerPalette);
  const mode = resolveReaderThemeMode(settings);
  const resolved = resolveEffectiveTheme(mode, getOpenerDocument());
  observeThemeMode(mode, { resetCycle: mode !== state.reader.readingThemeMode });
  state.reader.setPalette(palette);
  state.reader.setThemeMode(mode);
  state.reader.setTheme(resolved);
  writeThemeSnapshot({ mode, palette, resolved });
}

export function syncReaderExternalTheme(): boolean {
  const mode = state.reader.readingThemeMode || "bilibili";
  if (mode !== "bilibili" && mode !== "system") {
    return false;
  }
  const next = resolveEffectiveTheme(mode, getOpenerDocument());
  if (next === state.reader.readingTheme) {
    return false;
  }
  state.reader.setTheme(next);
  writeThemeSnapshot({
    mode,
    palette: state.reader.readingPalette || "flyme",
    resolved: next
  });
  applyReadingViewPresentation();
  return true;
}

function setGlowDataset(el: HTMLElement | null | undefined, enabled: boolean): void {
  if (!el) return;
  if (enabled) {
    delete el.dataset.chatInputGlow;
  } else {
    el.dataset.chatInputGlow = "0";
  }
}

function setReduceTransparencyDataset(el: HTMLElement | null | undefined, enabled: boolean): void {
  if (!el) return;
  if (enabled) {
    el.dataset.biliscriptReduceTransparency = "1";
  } else {
    delete el.dataset.biliscriptReduceTransparency;
  }
}

function setTypographyVars(
  el: HTMLElement | null | undefined,
  fontScale: number,
  lineHeight: number,
  paraSpacing: number
): void {
  if (!el) return;
  el.style.setProperty("--biliscript-reader-font-scale", String(fontScale / 100));
  el.style.setProperty("--biliscript-chat-line-height", String(lineHeight / 100));
  el.style.setProperty("--biliscript-chat-paragraph-spacing", `${paraSpacing}px`);
}

export function applyChatInputGlow(view?: HTMLElement | null): void {
  const readingView = view ?? activeById(ids.readingView);
  if (!readingView) {
    return;
  }
  const enabled = normalizeChatInputGlow(state.settings?.chatInputGlow);
  setGlowDataset(readingView, enabled);
  if (isReaderDetached() || isNativeSidePanelHost()) {
    setGlowDataset(getActiveReaderDocument().documentElement, enabled);
  }
}

export function applyReaderContentWidth(view?: HTMLElement | null): void {
  const readingView = view ?? activeById(ids.readingView);
  if (!readingView) {
    return;
  }
  readingView.dataset.biliscriptContentWidth = normalizeReaderContentWidth(
    state.settings?.readerContentWidth
  );
}

export function applyReaderTableDisplay(view?: HTMLElement | null): void {
  const mode = normalizeReaderTableDisplay(state.settings?.readerTableDisplay);
  const activeDoc = getActiveReaderDocument();
  const readingView = view ?? activeById(ids.readingView);
  if (readingView) {
    readingView.dataset.biliscriptTableDisplay = mode;
  }
  activeDoc.documentElement.dataset.biliscriptTableDisplay = mode;
  refreshMarkdownTableLayouts(readingView ?? activeDoc);
}

export function applyReduceTransparency(view?: HTMLElement | null): void {
  const readingView = view ?? activeById(ids.readingView);
  if (!readingView) {
    return;
  }
  const enabled = normalizeReduceTransparency(state.settings?.reduceTransparency);
  setReduceTransparencyDataset(readingView, enabled);
  if (isReaderDetached() || isNativeSidePanelHost()) {
    setReduceTransparencyDataset(getActiveReaderDocument().documentElement, enabled);
  }
}

export function applyReadingViewTypography(view?: HTMLElement | null): void {
  const readingView = view ?? activeById(ids.readingView);
  if (!readingView) {
    return;
  }
  const fontScale = normalizeReaderFontSizeScale(state.settings?.readerFontSizeScale);
  const lineHeight = normalizeChatLineHeight(state.settings?.chatLineHeight);
  const paraSpacing = normalizeChatParagraphSpacing(state.settings?.chatParagraphSpacing);

  setTypographyVars(readingView, fontScale, lineHeight, paraSpacing);
  if (isReaderDetached() || isNativeSidePanelHost()) {
    setTypographyVars(getActiveReaderDocument().documentElement, fontScale, lineHeight, paraSpacing);
  }
}

export function mirrorPresentationToDocument(targetDoc: Document): void {
  const values: Record<string, string> = {};
  for (const field of READER_APPLY_FIELDS) {
    values[field.id] = field.readValue!(state.reader);
  }
  for (const field of READER_APPLY_FIELDS) {
    if (field.targets.html && field.datasetKeys.html && targetDoc.documentElement) {
      targetDoc.documentElement.dataset[field.datasetKeys.html] = values[field.id];
    }
    if (field.targets.body && field.datasetKeys.body && targetDoc.body) {
      targetDoc.body.dataset[field.datasetKeys.body] = values[field.id];
    }
  }
  if (targetDoc !== getOpenerDocument()) {
    applyDetachedHostDocumentAttrs(targetDoc);
    setGlowDataset(
      targetDoc.documentElement,
      normalizeChatInputGlow(state.settings?.chatInputGlow)
    );
    setReduceTransparencyDataset(
      targetDoc.documentElement,
      normalizeReduceTransparency(state.settings?.reduceTransparency)
    );
    setTypographyVars(
      targetDoc.documentElement,
      normalizeReaderFontSizeScale(state.settings?.readerFontSizeScale),
      normalizeChatLineHeight(state.settings?.chatLineHeight),
      normalizeChatParagraphSpacing(state.settings?.chatParagraphSpacing)
    );
  }
}

function syncDetachedThemeButton(): void {
  refreshThemeButton({ force: true });
}

export function applyReaderHeaderButtonsVisibility(): void {
  syncReaderHeaderActionButtons();
}

export function applyReadingViewPresentation() {
  const openerDoc = getOpenerDocument();
  const activeDoc = getActiveReaderDocument();
  const readingView = activeById(ids.readingView);
  const values: Record<string, string> = {};
  for (const field of READER_APPLY_FIELDS) {
    values[field.id] = field.readValue!(state.reader);
  }
  if (readingView) {
    for (const field of READER_APPLY_FIELDS) {
      if (field.targets.readingView && field.datasetKeys.readingView) {
        readingView.dataset[field.datasetKeys.readingView] = values[field.id];
      }
    }
  }
  for (const field of READER_APPLY_FIELDS) {
    if (field.targets.html && field.datasetKeys.html && openerDoc.documentElement) {
      openerDoc.documentElement.dataset[field.datasetKeys.html] = values[field.id];
    }
  }
  for (const field of READER_APPLY_FIELDS) {
    if (field.targets.body && field.datasetKeys.body && openerDoc.body) {
      openerDoc.body.dataset[field.datasetKeys.body] = values[field.id];
    }
  }
  if (activeDoc !== openerDoc) {
    mirrorPresentationToDocument(activeDoc);
  }
  applyReadingViewTypography(readingView);
  applyReaderContentWidth(readingView);
  applyReaderTableDisplay(readingView);
  applyChatInputGlow(readingView);
  applyReduceTransparency(readingView);
  refreshThemeButton();
  syncNoteExportIconButton(
    activeById(ids.readingOverviewExportBtn, "button"),
    state.settings?.noteExportTarget
  );
  if (activeDoc !== openerDoc) {
    syncDetachedThemeButton();
  }
  syncReaderHeaderActionButtons();
  if (readingView) {
    hydrateMermaid(readingView, { force: true });
    syncMountedWidgetThemes(readingView);
  }
}
