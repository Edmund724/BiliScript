import { state } from "@biliscript/reader/state/page-state";
import { requireActiveById } from "@biliscript/reader/shared/cross-doc";
import {
  getActiveAsrPreviewSession,
  getRenderableSubtitleItems
} from "@biliscript/reader/state/transcribing";
import { applyReadingViewPresentation } from "./presentation.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { showPanelToast } from "@biliscript/reader/ui/panel-toast";
import { closeReaderSettingsMode, projectReaderSettingsMode } from "./settings-mode.js";
import { projectSubtitleList } from "./subtitle/transcribe-banner.js";
import { syncReaderUndoCapsuleLayout } from "./undo-controller.js";

export { getActiveAsrPreviewSession, getRenderableSubtitleItems };

export interface ReaderViewProjection {
  readonly id: string;
  project(): void;
}

interface ReadingMetaParts {
  authorLine: string;
  partLine: string;
}

function buildReadingMetaParts(): ReadingMetaParts {
  const authorLine = state.clip.author
    ? `${state.clip.site === "youtube" ? "作者" : "UP主"}：${state.clip.author}`
    : "";
  let partLine = "";
  if (Number(state.clip.pageCount) > 1) {
    const page = `P${Number(state.clip.pageIndex) > 0 ? Number(state.clip.pageIndex) : 1}`;
    const pageTitle = String(state.clip.pageTitle || "").trim();
    partLine = pageTitle ? `${page}：${pageTitle}` : page;
  }
  return { authorLine, partLine };
}

function projectReadingMetaLine(): void {
  const metaNode = requireActiveById(ids.readingMeta);
  if (!metaNode) {
    return;
  }
  const { authorLine, partLine } = buildReadingMetaParts();
  if (!authorLine && !partLine) {
    metaNode.textContent = "";
    metaNode.hidden = true;
    return;
  }
  const doc = metaNode.ownerDocument;
  const fragment = doc.createDocumentFragment();
  if (authorLine) {
    const authorEl = doc.createElement("span");
    authorEl.className = "biliscript-reading-meta-author";
    authorEl.textContent = authorLine;
    fragment.appendChild(authorEl);
  }
  if (authorLine && partLine) {
    fragment.appendChild(doc.createTextNode("\n"));
  }
  if (partLine) {
    const partEl = doc.createElement("span");
    partEl.className = "biliscript-reading-meta-part";
    partEl.textContent = partLine;
    fragment.appendChild(partEl);
  }
  metaNode.replaceChildren(fragment);
  metaNode.hidden = false;
}

export function renderReaderPanels() {
  projectReaderSettingsMode();
  syncReaderUndoCapsuleLayout();
  if (!state.reader.readingSettingsExpanded) return;
  void import("../ui/settings-panel.js").then(
    mod => {
      if (state.reader.readingSettingsExpanded) void mod.renderReaderSettingsPanel();
    },
    () => {
      if (!state.reader.readingSettingsExpanded) return;
      closeReaderSettingsMode();
      showPanelToast("设置面板加载失败，请重新打开设置。");
    }
  );
}

const BASE_PROJECTIONS: readonly ReaderViewProjection[] = [
  { id: "meta-line", project: projectReadingMetaLine },
  { id: "subtitle-list", project: () => projectSubtitleList() },
  { id: "reader-panels", project: renderReaderPanels },
  { id: "presentation", project: applyReadingViewPresentation },
  { id: "undo-capsule", project: syncReaderUndoCapsuleLayout }
];

export function createViewRender(options: {
  sessionProjections: readonly ReaderViewProjection[];
}): { projections: readonly ReaderViewProjection[]; render(): void } {
  const projections: ReaderViewProjection[] = [...BASE_PROJECTIONS, ...options.sessionProjections];
  function render(): void {
    for (const { project } of projections) {
      project();
    }
    state.reader.setActiveSubtitleIndex(-1);
    state.reader.setActiveChapterIndex(-1);
  }
  return { projections, render };
}
