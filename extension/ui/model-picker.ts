import { getActiveReaderDocument } from "../shared/active-host.js";
import {
  dispatchCrossDocEvent,
  isElementNode,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
} from "../shared/cross-doc.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { escapeHtml } from "../shared/string-utils.js";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import {
  createOutsideClickDismissal,
  createSearchableOptionList,
  CUSTOM_SELECT_SEARCH_THRESHOLD,
  type OutsideClickDismissalController
} from "./custom-select.js";
import { READING_CHEVRON_DOWN_ICON } from "./reading-icons.js";
import type { ProviderRowElement, ProviderRowShowStatus } from "./provider-row.js";

const modelDropdownDismissal = createOutsideClickDismissal({
  wrapperSelector: ".ai-provider-model-wrapper",
  openDropdownSelector: ".ai-provider-model-dropdown:not([hidden])",
  triggerSelector: ".ai-provider-model-toggle",
  closeAll: () => closeAllModelDropdowns()
});

export interface ModelComboboxClasses {
  wrapperSelector: string;
  openDropdownSelector: string;
  triggerSelector: string;
  optionClass: string;
  searchItemClass: string;
  searchInputClass: string;
  emptyItemClass: string;
  messageClass: string;
  errorMessageClass?: string;
  loadingMessageClass?: string;
  countClass: string;
}

export type ModelComboboxMessageTone = "neutral" | "error" | "loading";

export interface ModelComboboxConfig {
  input: HTMLInputElement;
  toggle: HTMLButtonElement;
  dropdown: HTMLElement;
  classes: ModelComboboxClasses;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  emptyMessage?: string;
  dismissal?: OutsideClickDismissalController;
  bindToggleClick?: boolean;
  onSelect?: (modelId: string) => void;
  onInput?: () => void;
  onClose?: () => void;
  onArrowDownOpen?: () => void;
  formatOptionLabel?: (modelId: string) => string;
  focusInputOnSelect?: boolean;
  signal?: AbortSignal;
}

export interface ModelCombobox {
  setOptions(models: readonly string[]): void;
  renderMessage(text: string, tone?: ModelComboboxMessageTone): void;
  open(): void;
  close(refocusToggle?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

const PROVIDER_ROW_COMBOBOX_CLASSES: ModelComboboxClasses = {
  wrapperSelector: ".ai-provider-model-wrapper",
  openDropdownSelector: ".ai-provider-model-dropdown:not([hidden])",
  triggerSelector: ".ai-provider-model-toggle",
  optionClass: "ai-provider-model-option",
  searchItemClass: "ai-provider-model-search-item",
  searchInputClass: "ai-provider-model-search-input",
  emptyItemClass: "ai-provider-model-message ai-provider-model-empty",
  messageClass: "ai-provider-model-message",
  errorMessageClass: "ai-provider-model-message ai-provider-model-error",
  loadingMessageClass: "ai-provider-model-option ai-provider-model-loading",
  countClass: "ai-provider-model-count"
};

export function createModelCombobox(config: ModelComboboxConfig): ModelCombobox {
  const { input, toggle, dropdown, classes } = config;
  const optionToken = classes.optionClass.trim().split(/\s+/)[0] || "model-picker-option";
  const optionSelector = `.${optionToken}`;

  const win = resolveNodeWindow(dropdown) as Window & { AbortController?: typeof AbortController };
  const AbortCtor = typeof win?.AbortController === "function" ? win.AbortController : AbortController;
  const abort = new AbortCtor();
  const { signal } = abort;
  let disposed = false;
  let availableModels: string[] = [];
  let optionLis: HTMLLIElement[] = [];
  let countLi: HTMLLIElement | null = null;

  let ownedDismissal: OutsideClickDismissalController | null = null;
  let dismissal: OutsideClickDismissalController;
  if (config.dismissal) {
    dismissal = config.dismissal;
  } else {
    ownedDismissal = createOutsideClickDismissal({
      wrapperSelector: classes.wrapperSelector,
      openDropdownSelector: classes.openDropdownSelector,
      triggerSelector: classes.triggerSelector,
      closeAll: () => close(false),
      closeOnEscape: () => close(true)
    });
    dismissal = ownedDismissal;
  }
  dismissal.observeDropdown(dropdown);

  const DROPDOWN_MAX_HEIGHT = 320;
  const DROPDOWN_EDGE_MARGIN = 14;
  const DROPDOWN_FLIP_THRESHOLD = 220;
  const DROPDOWN_MIN_HEIGHT = 80;
  const DROPDOWN_OFFSET = 6;
  const DROPDOWN_VIEWPORT_GUTTER = 8;

  let floatingListenersBound = false;
  let floatingDoc: Document | null = null;
  let floatingWin: Window | null = null;

  function detachFloatingListeners(): void {
    if (!floatingListenersBound) return;
    safeRemoveListener(floatingDoc, "scroll", onFloatingViewportChange, true);
    safeRemoveListener(floatingWin, "resize", onFloatingViewportChange);
    floatingDoc = null;
    floatingWin = null;
    floatingListenersBound = false;
  }

  function onFloatingViewportChange(): void {
    if (disposed || dropdown.hidden || !dropdown.isConnected) {
      detachFloatingListeners();
      return;
    }
    syncDropdownPlacement();
  }

  function attachFloatingListeners(): void {
    if (floatingListenersBound) return;
    const doc = resolveNodeDocument(dropdown);
    const currentWin = resolveNodeWindow(dropdown);
    doc.addEventListener("scroll", onFloatingViewportChange, { capture: true, passive: true });
    currentWin?.addEventListener("resize", onFloatingViewportChange, { passive: true });
    floatingDoc = doc;
    floatingWin = currentWin;
    floatingListenersBound = true;
  }

  function clearDropdownPlacement(): void {
    detachFloatingListeners();
    delete dropdown.dataset.placement;
    delete dropdown.dataset.floating;
    dropdown.style.removeProperty("top");
    dropdown.style.removeProperty("bottom");
    dropdown.style.removeProperty("left");
    dropdown.style.removeProperty("width");
    dropdown.style.removeProperty("max-height");
  }

  function promoteToTopLayer(): boolean {
    if (typeof dropdown.showPopover !== "function" || !dropdown.isConnected) {
      return false;
    }
    try {
      if (!dropdown.hasAttribute("popover")) {
        dropdown.setAttribute("popover", "manual");
      }
      dropdown.showPopover();
      dropdown.dataset.floating = "true";
      attachFloatingListeners();
      return true;
    } catch {
      delete dropdown.dataset.floating;
      return false;
    }
  }

  function demoteFromTopLayer(): void {
    if (typeof dropdown.hidePopover === "function") {
      try {
        dropdown.hidePopover();
      } catch {
      }
    }
  }

  function syncDropdownPlacement(): void {
    if (dropdown.hidden) return;
    const anchor = dropdown.closest<HTMLElement>(classes.wrapperSelector) ?? input.parentElement ?? input;
    const anchorRect = anchor.getBoundingClientRect();
    if (anchorRect.width === 0 && anchorRect.height === 0 && anchorRect.top === 0 && anchorRect.bottom === 0) {
      delete dropdown.dataset.placement;
      dropdown.style.removeProperty("max-height");
      return;
    }

    const doc = resolveNodeDocument(dropdown);
    const currentWin = resolveNodeWindow(dropdown);
    const viewportHeight = currentWin?.innerHeight || doc.documentElement?.clientHeight || 0;
    const viewportWidth = currentWin?.innerWidth || doc.documentElement?.clientWidth || 0;
    const isFloating = dropdown.dataset.floating === "true";

    let clipTop = 0;
    let clipBottom = viewportHeight;

    if (!isFloating) {
      let parent = anchor.parentElement;
      while (parent && parent !== doc.documentElement && parent !== doc.body) {
        const style = currentWin?.getComputedStyle?.(parent);
        const overflowY = style?.overflowY || style?.overflow || "";
        if (/^(auto|scroll|hidden|clip)$/.test(overflowY)) {
          const rect = parent.getBoundingClientRect();
          if (rect.height > 0) {
            clipTop = Math.max(clipTop, rect.top);
            clipBottom = clipBottom > 0 ? Math.min(clipBottom, rect.bottom) : rect.bottom;
          }
        }
        parent = parent.parentElement;
      }
    }

    if (clipBottom <= clipTop) {
      delete dropdown.dataset.placement;
      dropdown.style.removeProperty("max-height");
      return;
    }

    const spaceBelow = Math.max(0, clipBottom - anchorRect.bottom - DROPDOWN_EDGE_MARGIN);
    const spaceAbove = Math.max(0, anchorRect.top - clipTop - DROPDOWN_EDGE_MARGIN);
    const naturalHeight = Math.min(DROPDOWN_MAX_HEIGHT, Math.max(dropdown.scrollHeight, 0));

    const fitsBelow = naturalHeight > 0 && spaceBelow >= naturalHeight;
    const shouldFlipTop = !fitsBelow && spaceBelow < DROPDOWN_FLIP_THRESHOLD && spaceAbove > spaceBelow;
    const placement = shouldFlipTop ? "top" : "bottom";
    dropdown.dataset.placement = placement;

    if (isFloating) {
      const width = Math.max(0, Math.round(anchorRect.width));
      const maxLeft = viewportWidth > 0
        ? Math.max(DROPDOWN_VIEWPORT_GUTTER, viewportWidth - width - DROPDOWN_VIEWPORT_GUTTER)
        : Math.round(anchorRect.left);
      const left = Math.max(DROPDOWN_VIEWPORT_GUTTER, Math.min(Math.round(anchorRect.left), maxLeft));
      dropdown.style.left = `${left}px`;
      dropdown.style.width = `${width}px`;
      if (placement === "top") {
        dropdown.style.removeProperty("top");
        dropdown.style.bottom = `${Math.max(DROPDOWN_VIEWPORT_GUTTER, Math.round(viewportHeight - anchorRect.top + DROPDOWN_OFFSET))}px`;
      } else {
        dropdown.style.removeProperty("bottom");
        dropdown.style.top = `${Math.max(DROPDOWN_VIEWPORT_GUTTER, Math.round(anchorRect.bottom + DROPDOWN_OFFSET))}px`;
      }
    }

    const available = placement === "top" ? spaceAbove : spaceBelow;
    if (available > 0 && available < DROPDOWN_MAX_HEIGHT) {
      dropdown.style.maxHeight = `${Math.max(DROPDOWN_MIN_HEIGHT, Math.floor(available))}px`;
    } else {
      dropdown.style.removeProperty("max-height");
    }
  }

  function close(refocusToggle = false): void {
    const wasOpen = !dropdown.hidden;
    demoteFromTopLayer();
    dropdown.hidden = true;
    clearDropdownPlacement();
    toggle.setAttribute("aria-expanded", "false");
    dismissal.sync();
    searchableList.reset();
    if (wasOpen) {
      config.onClose?.();
    }
    if (refocusToggle) {
      toggle.focus({ preventScroll: true });
    }
  }

  function chooseOption(option: HTMLElement): void {
    const modelId = option.dataset.model;
    if (modelId) {
      input.value = modelId;
    }
    close(false);
    if (config.focusInputOnSelect) {
      input.focus({ preventScroll: true });
    }
    if (modelId) {
      config.onSelect?.(modelId);
    }
  }

  const searchableList = createSearchableOptionList({
    dropdown,
    searchItemClass: classes.searchItemClass,
    searchInputClass: classes.searchInputClass,
    placeholder: config.searchPlaceholder ?? "搜索模型...",
    ariaLabel: config.searchAriaLabel ?? "搜索模型",
    emptyItemClass: classes.emptyItemClass,
    getOptions: () => optionLis,
    isSearchEnabled: () => optionLis.length >= CUSTOM_SELECT_SEARCH_THRESHOLD,
    onSelect: chooseOption,
    onClose: (refocusTrigger) => close(refocusTrigger),
    onTab: () => close(false),
    enableHomeEnd: true,
    enableSpaceSelect: true,
    onFilter: (visibleCount, totalCount, kw) => {
      if (!countLi) return;
      countLi.textContent = kw
        ? `匹配 ${visibleCount} / ${totalCount} 个模型`
        : `已加载 ${totalCount} 个模型`;
    },
    signal
  });

  function renderOptions(): void {
    const doc = resolveNodeDocument(dropdown);
    dropdown.innerHTML = "";
    optionLis = [];
    countLi = null;

    if (availableModels.length === 0) {
      if (config.emptyMessage) {
        const emptyMsg = doc.createElement("li");
        emptyMsg.className = classes.messageClass;
        emptyMsg.setAttribute("role", "presentation");
        emptyMsg.textContent = config.emptyMessage;
        dropdown.appendChild(emptyMsg);
      }
      return;
    }

    const currentModel = input.value.trim();
    optionLis = availableModels.map((modelId) => {
      const li = doc.createElement("li");
      li.className = classes.optionClass;
      li.dataset.model = modelId;
      li.textContent = config.formatOptionLabel ? config.formatOptionLabel(modelId) : modelId;
      li.setAttribute("role", "option");
      li.tabIndex = -1;
      const selected = modelId === currentModel;
      li.dataset.selected = selected ? "true" : "false";
      li.setAttribute("aria-selected", selected ? "true" : "false");
      return li;
    });

    searchableList.reset();
    searchableList.syncHost(dropdown);

    countLi = doc.createElement("li");
    countLi.className = classes.countClass;
    countLi.setAttribute("role", "presentation");
    countLi.textContent = `已加载 ${availableModels.length} 个模型`;
    dropdown.appendChild(countLi);
  }

  function focusInitialItem(): void {
    if (searchableList.isSearchEnabled()) {
      searchableList.searchInput.focus({ preventScroll: true });
    } else if (optionLis.length > 0) {
      (optionLis.find((o) => o.dataset.selected === "true") ?? optionLis[0])?.focus({ preventScroll: true });
    }
  }

  function setOptions(models: readonly string[]): void {
    if (disposed) return;
    availableModels = [...models];
    if (!dropdown.hidden) {
      renderOptions();
      syncDropdownPlacement();
      if (searchableList.isSearchEnabled()) {
        searchableList.searchInput.focus({ preventScroll: true });
      }
    }
  }

  function renderMessage(text: string, tone: ModelComboboxMessageTone = "neutral"): void {
    if (disposed) return;
    const doc = resolveNodeDocument(dropdown);
    dropdown.innerHTML = "";
    optionLis = [];
    countLi = null;
    const li = doc.createElement("li");
    li.className =
      tone === "error"
        ? (classes.errorMessageClass ?? classes.messageClass)
        : tone === "loading"
          ? (classes.loadingMessageClass ?? classes.messageClass)
          : classes.messageClass;
    li.setAttribute("role", "presentation");
    li.textContent = text;
    dropdown.appendChild(li);
    dropdown.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    promoteToTopLayer();
    syncDropdownPlacement();
    dismissal.sync();
  }

  function open(): void {
    if (disposed) return;
    renderOptions();
    dropdown.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    promoteToTopLayer();
    syncDropdownPlacement();
    dismissal.sync();
    focusInitialItem();
  }

  function isOpen(): boolean {
    return !dropdown.hidden;
  }

  const onInputEvent = (): void => {
    if (!dropdown.hidden) {
      close(false);
    }
    config.onInput?.();
  };
  input.addEventListener("input", onInputEvent);

  const onInputKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "ArrowDown" && dropdown.hidden) {
      e.preventDefault();
      if (config.onArrowDownOpen) {
        config.onArrowDownOpen();
      } else {
        open();
      }
    }
  };
  input.addEventListener("keydown", onInputKeyDown);

  const onToggleClick = (e: MouseEvent): void => {
    e.stopPropagation();
    if (isOpen()) {
      close(false);
    } else {
      open();
    }
  };
  if (config.bindToggleClick !== false) {
    toggle.addEventListener("click", onToggleClick);
  }

  const onDropdownClick = (e: MouseEvent): void => {
    const option = isElementNode(e.target) ? e.target.closest<HTMLElement>(optionSelector) : null;
    if (!option || !option.dataset.model) return;
    e.stopPropagation();
    chooseOption(option);
  };
  dropdown.addEventListener("click", onDropdownClick);

  const onExternalAbort = (): void => dispose();
  if (config.signal) {
    if (config.signal.aborted) {
      dispose();
    } else {
      config.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    safeRemoveListener(config.signal, "abort", onExternalAbort);
    safeRemoveListener(input, "input", onInputEvent);
    safeRemoveListener(input, "keydown", onInputKeyDown);
    if (config.bindToggleClick !== false) {
      safeRemoveListener(toggle, "click", onToggleClick);
    }
    safeRemoveListener(dropdown, "click", onDropdownClick);
    abort.abort();
    close(false);
    ownedDismissal?.dispose();
  }

  return {
    setOptions,
    renderMessage,
    open,
    close,
    isOpen,
    dispose
  };
}

export interface ModelPickerFieldOptions {
  inputClass: string;
  placeholder: string;
  value: string;
  inputId?: string;
}

export function buildModelPickerField({ inputClass, placeholder, value, inputId }: ModelPickerFieldOptions): string {
  return `
    <div class="ai-provider-model-wrapper">
      <input class="${inputClass}" type="text"${inputId ? ` id="${inputId}"` : ""} placeholder="${placeholder}" value="${escapeHtml(value)}" />
      <button type="button" class="ai-provider-model-toggle" title="从 baseUrl 拉取可用模型" aria-label="从 baseUrl 拉取可用模型" aria-haspopup="listbox" aria-expanded="false">
        ${READING_CHEVRON_DOWN_ICON}
      </button>
      <ul class="ai-provider-model-dropdown" hidden></ul>
    </div>`;
}

export interface ModelPickerFetchContext {
  baseUrl: string;
  apiKey: string;
  providerId: string;
}

export type ModelPickerFetchResult =
  | { ok: true; models: string[] }
  | { ok: false; error?: string };

export interface WireModelPickerOptions {
  inputClass: string;
  baseUrlClass: string;
  apiKeyClass: string;
  statusClass: string;
  showStatus: ProviderRowShowStatus;
  fetchModels: (ctx: ModelPickerFetchContext) => Promise<ModelPickerFetchResult | null>;
  isKeyRequired?: () => boolean;
  hasSavedKey?: () => boolean;
  formatOptionLabel?: (modelId: string) => string;
}

export function wireModelPicker(
  row: ProviderRowElement,
  {
    inputClass,
    baseUrlClass,
    apiKeyClass,
    statusClass,
    showStatus,
    fetchModels,
    isKeyRequired,
    hasSavedKey,
    formatOptionLabel
  }: WireModelPickerOptions
): void {
  const modelInput = row.querySelector<HTMLInputElement>(`.${inputClass}`);
  const toggle = row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle");
  const dropdown = row.querySelector<HTMLElement>(".ai-provider-model-dropdown");
  if (!modelInput || !toggle || !dropdown) {
    return;
  }

  let fetchGeneration = 0;
  let fetchInFlight = false;
  const cancelInFlight = (): void => {
    fetchGeneration += 1;
    fetchInFlight = false;
  };

  const combobox = createModelCombobox({
    input: modelInput,
    toggle,
    dropdown,
    classes: PROVIDER_ROW_COMBOBOX_CLASSES,
    dismissal: modelDropdownDismissal,
    bindToggleClick: false,
    onSelect: () => {
      dispatchCrossDocEvent(modelInput, "input", { bubbles: true });
    },
    onInput: cancelInFlight,
    onClose: cancelInFlight,
    onArrowDownOpen: () => toggle.click(),
    ...(formatOptionLabel ? { formatOptionLabel } : {})
  });

  toggle.addEventListener("click", async (e) => {
    e.stopPropagation();
    const statusNode = row.querySelector<HTMLElement>(`.${statusClass}`);
    const baseUrl = (row.querySelector<HTMLInputElement>(`.${baseUrlClass}`)?.value ?? "").trim();
    const apiKey = (row.querySelector<HTMLInputElement>(`.${apiKeyClass}`)?.value ?? "").trim();

    if (!baseUrl) {
      showStatus(statusNode, "请先填写 baseUrl", true);
      return;
    }

    if (combobox.isOpen()) {
      cancelInFlight();
      closeAllModelDropdowns();
      return;
    }
    if (fetchInFlight) {
      return;
    }
    closeAllModelDropdowns();

    if (statusNode) {
      statusNode.textContent = "";
      statusNode.hidden = true;
    }

    const keyRequired = isKeyRequired ? isKeyRequired() : false;
    const savedKey = hasSavedKey ? hasSavedKey() : false;
    if (keyRequired && !apiKey && !savedKey) {
      combobox.renderMessage("请先填写 API Key", "error");
      return;
    }
    combobox.renderMessage("正在拉取模型列表...", "loading");

    const generation = ++fetchGeneration;
    fetchInFlight = true;
    const isStale = (): boolean => {
      try {
        return !toggle.isConnected || !dropdown.isConnected || generation !== fetchGeneration || !combobox.isOpen();
      } catch {
        return true;
      }
    };

    try {
      const permission = await requestProviderOriginsViaBackground([baseUrl]);
      if (isStale()) return;
      if (!permission.ok) {
        combobox.renderMessage(permission.error || "未取得该平台域名权限，无法拉取模型列表", "error");
        return;
      }
      const resp = await fetchModels({
        baseUrl,
        apiKey,
        providerId: row.dataset.providerId || ""
      });
      if (isStale()) return;

      if (resp?.ok) {
        if (resp.models.length > 0) {
          combobox.setOptions(resp.models);
        } else {
          combobox.renderMessage("未找到可用模型");
        }
      } else {
        combobox.renderMessage(resp?.error || "拉取失败", "error");
      }
    } catch (error) {
      if (isStale()) return;
      const message = readErrorMessage(error, "");
      try {
        combobox.renderMessage(
          message && message.includes("port closed") ? "连接中断，请重试" : (message || "拉取失败"),
          "error"
        );
      } catch {
      }
    } finally {
      if (generation === fetchGeneration) {
        fetchInFlight = false;
      }
    }
  });
}

export function closeAllModelDropdowns(): void {
  const doc = getActiveReaderDocument();
  doc.querySelectorAll<HTMLElement>(".ai-provider-model-dropdown").forEach((dropdown) => {
    if (typeof dropdown.hidePopover === "function") {
      try {
        dropdown.hidePopover();
      } catch {
      }
    }
    dropdown.hidden = true;
    delete dropdown.dataset.placement;
    delete dropdown.dataset.floating;
    dropdown.style.removeProperty("top");
    dropdown.style.removeProperty("bottom");
    dropdown.style.removeProperty("left");
    dropdown.style.removeProperty("width");
    dropdown.style.removeProperty("max-height");
  });
  doc.querySelectorAll<HTMLElement>(".ai-provider-model-toggle").forEach((toggle) => {
    toggle.setAttribute("aria-expanded", "false");
  });
  modelDropdownDismissal.sync();
}
