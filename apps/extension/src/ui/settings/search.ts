import {
  highlightSettingsSearchText,
  resolveSettingsSearchEntries,
  searchSettingsEntries,
  splitSettingsSearchTokens,
  type ResolvedSettingsSearchEntry,
  type SettingsSearchCapability
} from "@biliscript/core/settings/search";
import { resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import type { SettingsCapabilities, SettingsElements } from "./elements.js";

export interface SettingsSearchController {
  reset: () => void;
  focus: () => void;
  dispose: () => void;
}

export interface SettingsSearchControllerOptions {
  elements: SettingsElements;
  resolveCapabilities: () => SettingsCapabilities;
  resolveAvailableIds: () => ReadonlySet<string>;
  onSelect: (entry: ResolvedSettingsSearchEntry) => void;
  onExit: () => void;
}

function searchCapabilities(
  caps: SettingsCapabilities
): Partial<Record<SettingsSearchCapability, boolean>> {
  return {
    live: caps.liveAvailable,
    asr: caps.asrAvailable,
    ocr: caps.ocrAvailable,
    agent: caps.agentAvailable,
    sidePanel: caps.sidePanelAvailable,
    playerAiQuickAction: caps.playerQuickAiAvailable,
    watchLaterRemove: caps.watchLaterRemoveAvailable,
    extraPlaybackRates: caps.siteCaps.supportsExtraPlaybackRates,
    enhancedSubtitles: caps.siteCaps.supportsPlayerInterpretOverlay,
    tts: caps.ttsAvailable
  };
}

export function createSettingsSearchController(
  options: SettingsSearchControllerOptions
): SettingsSearchController {
  const { elements } = options;
  const { settingsSearchInput: input, settingsSearchResults: results, settingsSearchEmpty: empty } = elements;
  let hits: ReturnType<typeof searchSettingsEntries> = [];
  let activeIndex = -1;

  function appendHighlighted(parent: HTMLElement, text: string, query: string): void {
    const doc = resolveNodeDocument(parent);
    for (const segment of highlightSettingsSearchText(text, query)) {
      if (segment.highlighted) {
        const mark = doc.createElement("mark");
        mark.textContent = segment.text;
        parent.append(mark);
      } else {
        parent.append(doc.createTextNode(segment.text));
      }
    }
  }

  function syncActiveResult(): void {
    const buttons = Array.from(results.querySelectorAll<HTMLButtonElement>("[data-search-result-index]"));
    for (const button of buttons) {
      const index = Number(button.dataset.searchResultIndex);
      const active = index === activeIndex;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const activeButton = buttons.find((button) => Number(button.dataset.searchResultIndex) === activeIndex);
    if (activeButton) {
      input.setAttribute("aria-activedescendant", activeButton.id);
      activeButton.scrollIntoView?.({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function renderResults(query: string): void {
    const doc = resolveNodeDocument(results);
    results.replaceChildren();
    const tokens = splitSettingsSearchTokens(query);
    if (tokens.length === 0) {
      hits = [];
      activeIndex = -1;
      results.hidden = true;
      empty.hidden = true;
      empty.textContent = "";
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    const availableIds = options.resolveAvailableIds();
    const entries = resolveSettingsSearchEntries(
      "extension",
      searchCapabilities(options.resolveCapabilities())
    ).filter((entry) => availableIds.has(entry.item.id));
    hits = searchSettingsEntries(entries, query);
    if (hits.length === 0) {
      activeIndex = -1;
      results.hidden = true;
      empty.hidden = false;
      empty.textContent = `没有找到与“${query.trim()}”相关的设置。试试缩短关键词。`;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    empty.hidden = true;
    results.hidden = false;
    input.setAttribute("aria-expanded", "true");
    activeIndex = 0;
    hits.forEach((hit, index) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.id = `${results.id}-result-${index}`;
      button.className = "biliscript-settings-search-result";
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", "false");
      button.tabIndex = -1;
      button.dataset.searchResultIndex = String(index);
      button.dataset.searchResultId = hit.entry.item.id;

      const title = doc.createElement("span");
      title.className = "biliscript-settings-search-result-title";
      appendHighlighted(title, hit.entry.title, query);

      const path = doc.createElement("span");
      path.className = "biliscript-settings-search-result-path";
      appendHighlighted(path, hit.entry.path.join(" › "), query);

      button.append(title, path);
      button.addEventListener("click", () => {
        options.onSelect(hit.entry);
      });
      results.append(button);
    });
    syncActiveResult();
  }

  function updateQuery(): void {
    renderResults(input.value);
  }

  function reset(): void {
    input.value = "";
    hits = [];
    activeIndex = -1;
    results.replaceChildren();
    results.hidden = true;
    empty.hidden = true;
    empty.textContent = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function focus(): void {
    input.focus({ preventScroll: true });
  }

  function moveActive(delta: number): void {
    if (hits.length === 0) return;
    const next = activeIndex < 0 ? 0 : (activeIndex + delta + hits.length) % hits.length;
    activeIndex = next;
    syncActiveResult();
  }

  function selectActive(): void {
    if (hits.length === 0) return;
    const index = activeIndex >= 0 && activeIndex < hits.length ? activeIndex : 0;
    const hit = hits[index];
    if (hit) options.onSelect(hit.entry);
  }

  const onInput = (): void => updateQuery();
  const onInputKeydown = (event: KeyboardEvent): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      selectActive();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      options.onExit();
    }
  };
  const onCancel = (): void => options.onExit();
  const onSearchViewKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    options.onExit();
  };
  const onResultsKeydown = (event: KeyboardEvent): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      options.onExit();
    }
  };

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onInputKeydown);
  elements.settingsSearchCancelBtn.addEventListener("click", onCancel);
  results.addEventListener("keydown", onResultsKeydown);
  elements.settingsSearchView.addEventListener("keydown", onSearchViewKeydown);

  return {
    reset,
    focus,
    dispose(): void {
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onInputKeydown);
      elements.settingsSearchCancelBtn.removeEventListener("click", onCancel);
      results.removeEventListener("keydown", onResultsKeydown);
      elements.settingsSearchView.removeEventListener("keydown", onSearchViewKeydown);
    }
  };
}
