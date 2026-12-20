import { normalizeAiThinkingLevel } from "@biliscript/core/settings/validators";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  normalizeChatThinkingLevel,
  resolveChatThinkingLevel,
  type ThinkingLevelValue
} from "@biliscript/core/settings/thinking-levels";
import type { OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import type { ThinkingLevelInput } from "@biliscript/core/ai/thinking-levels";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { normalizeSettingField } from "../../core/settings-store.js";
import { ensureSearchChainHostPermissions } from "../../search/search-host-permissions.js";
import type { GetSettingsResponse } from "../../shared/messaging-protocol.js";
import {
  getActiveReaderWindow,
  getOpenerDocument,
  onActiveHostChange,
} from "@biliscript/reader/shared/active-host";
import { pinOpenerRealmWrappers, registerDetachedDocumentCleanup } from "../window/detached.js";
import {
  isHtmlElement,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  scheduleMigratingFrame,
  setInnerHtmlPreservingOpenerRealm,
  type MigratingFrameHandle,
} from "@biliscript/reader/shared/cross-doc";
import { trySetPointerCapture } from "@biliscript/reader/shared/dom-utils";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { setSplitLabel } from "@biliscript/reader/ui/split-label";
import {
  SELECTED_PROVIDER_KEY,
  MODEL_OPTION_SEPARATOR,
  buildModelChoices,
  hasChatCredential,
  isEnabledAiProvider,
  resolveModelChoice,
  buildModelOptionValue,
  displayModelName,
  formatProviderModelLabel,
  normalizeProviderModels,
  parseModelOptionValue
} from "@biliscript/core/shared/selected-provider";
import {
  applyProviderPrefs,
  chatSessionState,
  defaultProviderMissingKey,
  setAiThinkingLevel,
  setSelectedModelValue,
  setWebSearchEnabled as setWebSearchEnabledState,
  type ChatSessionProvider
} from "@biliscript/reader/chat/chat-state";
import {
  thinkingLevelValueLabel,
  chatThinkingViewOf,
  type ThinkingPickerEntry,
  type ThinkingView
} from "@biliscript/reader/chat/thinking-picker";

export { SELECTED_PROVIDER_KEY, MODEL_OPTION_SEPARATOR, buildModelOptionValue, parseModelOptionValue };

export type ChatSetupTarget = {
  errorClass: OverviewSetupErrorClass;
  providerId: string;
};

const SNAP_THRESHOLD = 0.1;
const ULTRA_BURST_MS = 420;
const MODEL_CHIP_MAX_WIDTH = 420;
const MODEL_CHIP_MIN_WIDTH = 92;
const MODEL_PANEL_MIN_WIDTH = 240;
const MODEL_PANEL_MAX_WIDTH = 320;

let chipMeasureCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;

function getChipMeasureCanvas(): OffscreenCanvas | HTMLCanvasElement {
  if (!chipMeasureCanvas) {
    if (typeof OffscreenCanvas !== "undefined") {
      try {
        chipMeasureCanvas = new OffscreenCanvas(1, 1);
      } catch {
        chipMeasureCanvas = null;
      }
    }
    if (!chipMeasureCanvas) {
      chipMeasureCanvas = getOpenerDocument().createElement("canvas");
    }
  }
  return chipMeasureCanvas;
}

function prefersReducedMotion(target?: Element | null): boolean {
  return prefersActiveReducedMotion(target);
}

function measureTextWidth(text: string, style?: CSSStyleDeclaration | null): number {
  const ctx = getChipMeasureCanvas().getContext("2d");
  if (!ctx) {
    return text.length * 8;
  }
  const fontStyle = style?.fontStyle || "normal";
  const fontVariant = style?.fontVariant || "normal";
  const fontWeight = style?.fontWeight || "400";
  const fontSize = style?.fontSize || "13px";
  const fontFamily = style?.fontFamily || "sans-serif";
  ctx.font = `${fontStyle} ${fontVariant} ${fontWeight} ${fontSize} ${fontFamily}`;
  return ctx.measureText(text).width;
}

interface ProviderGroup {
  provider: ChatSessionProvider;
  providerId: string;
  label: string;
  models: string[];
}

function resolveOptionValue(
  saved: string,
  groups: ProviderGroup[],
  optionValues: Set<string>
): string {
  if (!saved) return "";
  if (optionValues.has(saved)) return saved;
  const group = groups.find((g) => g.providerId === saved);
  const firstModel = group?.models[0];
  if (group && firstModel !== undefined) {
    return buildModelOptionValue(group.providerId, firstModel);
  }
  return "";
}

export interface CreateReaderChatModelPanelDeps {
  chip: HTMLButtonElement;
  chipModel: HTMLElement;
  chipLevel: HTMLElement;
  panelList: HTMLElement;
  panel: HTMLElement;
  thinkingToggle: HTMLElement;
  thinkingRow: HTMLElement;
  thinkingRowValue: HTMLElement;
  thinkingHint?: HTMLElement | null;
  webSearchPill?: HTMLElement | null;
  storage?: StorageArea;
  hidePanel: () => void;
  openSettings: () => void;
  pickLevel?: (level: ThinkingLevelInput) => void;
  onSelect?: (value: string) => void;
}

export interface ReaderChatModelPanel {
  applyPreferenceChanges: (changes: Record<string, chrome.storage.StorageChange>) => void;
  reload: (opts?: { preferredProviderId?: string }) => Promise<void>;
  getThinkingView: () => ThinkingView | null;
  setThinkingLevel: (level: ThinkingLevelInput) => Promise<string | undefined>;
  setWebSearchEnabled: (enabled: boolean) => Promise<void>;
  getSelectedValue: () => string;
  isFollowingDefault: () => boolean;
  selectValue: (value: string) => void;
  hasSelectableModels: () => boolean;
  resolveSetupTarget: () => ChatSetupTarget;
  renderChip: () => void;
  renderPanel: () => void;
  renderThinkingPicker: (view: ThinkingView) => void;
}

export function createReaderChatModelPanel(deps: CreateReaderChatModelPanelDeps): ReaderChatModelPanel {
  const {
    chip,
    chipModel,
    chipLevel,
    panelList,
    panel,
    thinkingToggle,
    thinkingRow,
    thinkingRowValue,
    thinkingHint = null,
    webSearchPill = null
  } = deps;

  const storage =
    deps.storage ||
    (typeof chrome !== "undefined" && chrome?.storage?.local ? chrome.storage.local : undefined);

  let storedSelectedProviderId = "";
  let selectedValue = "";
  let followingDefault = false;
  let explicitlyCleared = false;
  let legacyDefaultNormalized = false;
  let lastCatalogKey: string | null = null;

  let chipLevelLabel: string | null = null;
  let globalLevel: ThinkingLevelValue = chatSessionState.aiThinkingLevel;
  let chatLevel: ThinkingLevelValue | null = null;
  let savedChatLevel: ThinkingLevelValue | null = null;
  let writeSequence = 0;
  let pendingWrites = 0;
  let committedSequence = 0;
  let committedView: ThinkingView | null = null;
  let renderedStructureKey = "";
  let currentTierEntries: ThinkingPickerEntry[] = [];
  let currentActiveIndex = -1;
  let lastThumbPct: number | null = null;
  let isDraggingThumb = false;
  let thumbTransitionCleanup: (() => void) | null = null;
  let wasAtMax = false;
  let isBursting = false;
  let burstTimer: ReturnType<typeof setTimeout> | null = null;
  let renderedWebSearchEnabled: boolean | null = null;
  let widthRafHandle: MigratingFrameHandle | null = null;

  function getProviderGroups(): ProviderGroup[] {
    return buildModelChoices(chatSessionState.providers, "chat");
  }

  function hasSelectableModels(): boolean {
    return getProviderGroups().length > 0;
  }

  function resolveMissingModelProviderId(): string {
    const providers = chatSessionState.providers;
    if (!providers.length) {
      return "";
    }
    const storedSelected = parseModelOptionValue(storedSelectedProviderId).providerId;
    const preferredId = String(chatSessionState.aiPrefs.defaultModel || "").trim();
    for (const candidate of [preferredId, storedSelected]) {
      if (candidate && providers.some((provider) => String(provider.id || "") === candidate)) {
        return candidate;
      }
    }
    return String(providers[0]?.id || "").trim();
  }

  function resolveSetupTarget(): ChatSetupTarget {
    const missing = !selectedValue && defaultProviderMissingKey();
    if (missing) return { errorClass: "missing-key", providerId: missing.id };
    if (chatSessionState.providers.length > 0 && !hasSelectableModels()) {
      const providerId = resolveMissingModelProviderId();
      const provider = chatSessionState.providers.find(item => item.id === providerId);
      return { errorClass: provider && !hasChatCredential(provider) ? "missing-key" : "no-model", providerId };
    }
    return { errorClass: "no-provider", providerId: "" };
  }

  function setSelectedProvider(value: string): void {
    storedSelectedProviderId = String(value || "").trim();
    if (storage) {
      void storage.set({ [SELECTED_PROVIDER_KEY]: storedSelectedProviderId }).catch(() => {});
    }
  }

  function syncSelectedValueState(nextValue: string): void {
    selectedValue = nextValue;
    setSelectedModelValue(nextValue);
    if (chip) {
      if (nextValue) {
        chip.dataset.selectedValue = nextValue;
      } else {
        delete chip.dataset.selectedValue;
      }
    }
  }

  function getSelectedValue(): string {
    return selectedValue;
  }

  function isFollowingDefault(): boolean {
    return followingDefault;
  }

  function buildOptionValues(groups: ProviderGroup[]): Set<string> {
    return new Set(
      groups.flatMap((group) => group.models.map((model) => buildModelOptionValue(group.providerId, model)))
    );
  }

  function resolveDefaultOptionValue(groups: ProviderGroup[]): string {
    if (defaultProviderMissingKey()) return "";
    const selected = resolveModelChoice(groups, {
      providerId: chatSessionState.aiPrefs.defaultModel,
      model: chatSessionState.aiPrefs.defaultAiModel
    });
    return selected ? buildModelOptionValue(selected.providerId, selected.model) : "";
  }

  function syncCatalogFromState({
    preferredProviderId = "",
    normalizeStoredDefault = false,
    force = false
  }: { preferredProviderId?: string; normalizeStoredDefault?: boolean; force?: boolean } = {}): ProviderGroup[] {
    const groups = getProviderGroups();
    const catalogKey =
      chatSessionState.providers.length === 0
        ? "EMPTY_PROVIDERS"
        : groups.length === 0
          ? "NO_MODELS"
          : `${String(chatSessionState.aiPrefs.defaultModel || "").trim()}\u0005${String(chatSessionState.aiPrefs.defaultAiModel || "").trim()}\u0005${groups.map((g) => `${g.providerId}\u0002${g.label}\u0002${g.models.join("\u0003")}`).join("\u0004")}`;

    if (!force && catalogKey === lastCatalogKey) return groups;
    lastCatalogKey = catalogKey;

    if (!groups[0]?.models.length) {
      syncSelectedValueState("");
      followingDefault = false;
      explicitlyCleared = false;
      return groups;
    }
    if (explicitlyCleared && !preferredProviderId) {
      syncSelectedValueState("");
      followingDefault = false;
      return groups;
    }

    const optionValues = buildOptionValues(groups);
    const defaultOptionValue = resolveDefaultOptionValue(groups);
    const trimmedPreferred = String(preferredProviderId || "").trim();
    let resolvedStored = resolveOptionValue(storedSelectedProviderId, groups, optionValues);
    if (normalizeStoredDefault && !legacyDefaultNormalized && !trimmedPreferred) {
      legacyDefaultNormalized = true;
      if (resolvedStored && resolvedStored === defaultOptionValue) {
        setSelectedProvider("");
        resolvedStored = "";
      }
    }

    const explicit =
      resolveOptionValue(trimmedPreferred, groups, optionValues) ||
      resolvedStored;
    syncSelectedValueState(explicit || defaultOptionValue);
    followingDefault = !explicit;
    explicitlyCleared = false;
    return groups;
  }

  function measureChipContentWidth(): number {
    const model = String(chipModel?.textContent || "").trim() || "未配置平台";
    const level = String(chipLevel?.textContent || "").trim();
    const chipWin = chip ? resolveNodeWindow(chip) : getActiveReaderWindow();
    const computedStyle =
      chip && typeof chipWin?.getComputedStyle === "function"
        ? chipWin.getComputedStyle(chip)
        : null;
    const measuredTextWidth =
      measureTextWidth(model, computedStyle) +
      (level ? measureTextWidth(level, computedStyle) : 0);
    const extraBuffer = chipMeasureCanvas?.getContext("2d") ? 48 : 44;
    return Math.ceil(measuredTextWidth + extraBuffer);
  }

  function getModelChipMaxWidth(): number {
    const inputBar = chip?.closest<HTMLElement>(".chat-input-bar");
    const barWidth = inputBar ? inputBar.clientWidth : 0;
    if (barWidth > 0) {
      return Math.max(MODEL_CHIP_MIN_WIDTH, Math.floor(barWidth * 0.6));
    }
    return MODEL_CHIP_MAX_WIDTH;
  }

  function updateChipWidth(): void {
    if (!chip) {
      return;
    }
    const desiredWidth = measureChipContentWidth();
    const maxWidth = getModelChipMaxWidth();
    const nextWidth = Math.max(MODEL_CHIP_MIN_WIDTH, Math.min(desiredWidth, maxWidth));
    chip.style.width = `${nextWidth}px`;
  }

  function scheduleChipWidthUpdate(preferredWin?: Window | null): void {
    if (widthRafHandle) {
      return;
    }
    let fired = false;
    const handle = scheduleMigratingFrame(
      () => {
        fired = true;
        widthRafHandle = null;
        updateChipWidth();
      },
      { targetNode: chip, ...(preferredWin !== undefined ? { preferredWin } : {}) }
    );
    if (!fired) {
      widthRafHandle = handle;
    }
  }

  function measureModelPanelWidth(): number {
    const visibleWidth = chip ? chip.getBoundingClientRect().width : 0;
    const source = visibleWidth > 0 ? visibleWidth : measureChipContentWidth();
    return Math.max(MODEL_PANEL_MIN_WIDTH, Math.min(Math.ceil(source), MODEL_PANEL_MAX_WIDTH));
  }

  function syncUltraBurst(nextAtMax: boolean): void {
    if (nextAtMax && !wasAtMax && !prefersReducedMotion(thinkingRow ?? chip)) {
      isBursting = true;
      if (burstTimer !== null) {
        clearTimeout(burstTimer);
      }
      burstTimer = setTimeout(() => {
        burstTimer = null;
        isBursting = false;
        thinkingToggle.querySelector(".chat-thinking-track")?.classList.remove("is-ultra-burst");
      }, ULTRA_BURST_MS);
    } else if (!nextAtMax || prefersReducedMotion()) {
      if (burstTimer !== null) {
        clearTimeout(burstTimer);
        burstTimer = null;
      }
      isBursting = false;
    }
    wasAtMax = nextAtMax;
  }

  function renderChip(): void {
    const groups = syncCatalogFromState();
    chip.disabled = false;
    if (!groups.length || !selectedValue) {
      const { errorClass, providerId } = resolveSetupTarget();
      const provider = chatSessionState.providers.find(item => item.id === providerId);
      chipModel.textContent = errorClass === "missing-key" ? `${provider?.name || providerId}·未配置密钥`
        : errorClass === "no-model" ? "未配置模型" : "未配置平台";
      chipLevel.textContent = "";
      updateChipWidth();
      return;
    }
    const parsed = parseModelOptionValue(selectedValue);
    const matchedGroup = groups.find((group) =>
      group.providerId === parsed.providerId && group.models.includes(parsed.model)
    );
    if (!matchedGroup) {
      chipModel.textContent = "未配置平台";
      chipLevel.textContent = chipLevelLabel ?? thinkingLevelValueLabel(chatSessionState.aiThinkingLevel);
      updateChipWidth();
      return;
    }
    setSplitLabel(chipModel, formatProviderModelLabel(matchedGroup.label, parsed.model), displayModelName(parsed.model));
    chipLevel.textContent = chipLevelLabel ?? thinkingLevelValueLabel(chatSessionState.aiThinkingLevel);
    updateChipWidth();
  }

  function syncSelectedModel(): void {
    panelList.querySelectorAll<HTMLButtonElement>(".chat-model-option").forEach((btn) => {
      const selected =
        btn.dataset.followDefault === "true"
          ? followingDefault
          : !followingDefault && btn.dataset.value === selectedValue;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-current", selected ? "true" : "false");
      if (selected) {
        if (!btn.querySelector(".chat-model-check")) {
          btn.insertAdjacentHTML("beforeend", '<span class="chat-model-check" aria-hidden="true">✓</span>');
        }
      } else {
        btn.querySelector(".chat-model-check")?.remove();
      }
    });
  }

  function focusModelOption(btn: HTMLButtonElement): void {
    btn.scrollIntoView?.({ block: "nearest" });
    btn.focus({ preventScroll: true });
  }

  function refreshThinkingUi(): void {
    const selected = parseModelOptionValue(selectedValue);
    const provider = chatSessionState.providers.find((item) => item.id === selected.providerId);
    const view = chatThinkingViewOf({
      presetId: String(provider?.presetId || ""),
      baseUrl: String(provider?.baseUrl || ""),
      model: selected.model || String(provider?.model || ""),
      level: globalLevel,
      chatThinkingLevel: chatLevel,
      stream: true
    });
    renderThinkingPicker(view);
  }

  function commitSelection(value: string, follow: boolean, persisted: string, cleared: boolean): void {
    legacyDefaultNormalized = true;
    explicitlyCleared = cleared;
    followingDefault = follow;
    setSelectedProvider(persisted);
    syncSelectedValueState(value);
    syncSelectedModel();
    refreshThinkingUi();
    deps.onSelect?.(selectedValue);
  }

  function applySelectedValue(nextValue: string): void {
    const normalizedValue = String(nextValue || "");
    const { providerId } = parseModelOptionValue(normalizedValue);
    commitSelection(normalizedValue, false, providerId ? normalizedValue : "", !providerId);
  }

  function applyFollowDefault(): void {
    const groups = getProviderGroups();
    if (!groups.length) return;
    commitSelection(resolveDefaultOptionValue(groups), true, "", false);
  }

  function buildOptionButtonHtml(label: string, value: string, selected: boolean, followAttr = ""): string {
    return (
      `<button type="button" class="chat-model-option${selected ? " is-selected" : ""}"` +
      `${followAttr} data-value="${escapeHtml(value)}" aria-current="${selected ? "true" : "false"}">` +
      `<span class="chat-model-option-name">${escapeHtml(label)}</span>` +
      (selected ? '<span class="chat-model-check" aria-hidden="true">✓</span>' : "") +
      "</button>"
    );
  }

  function renderPanel(): void {
    const groups = syncCatalogFromState();
    panel.style.width = `${measureModelPanelWidth()}px`;
    panelList.hidden = false;
    if (!groups.length) {
      const { errorClass } = resolveSetupTarget();
      const emptyLabel = errorClass === "missing-key" ? "当前平台未配置密钥" : errorClass === "no-model" ? "当前平台未配置可用模型" : "未配置平台";
      const emptyHtml =
        `<div class="chat-model-empty"><span>${emptyLabel}</span>` +
        '<button type="button" class="chat-model-empty-settings">前往设置</button></div>';
      const wrappedEmpty = setInnerHtmlPreservingOpenerRealm(panelList, emptyHtml);
      pinOpenerRealmWrappers(wrappedEmpty);
      thinkingRow.hidden = true;
      const settingsBtn = panelList.querySelector<HTMLButtonElement>(".chat-model-empty-settings");
      settingsBtn?.addEventListener("click", (event) => {
        event.stopPropagation();
        deps.hidePanel();
        deps.openSettings();
      });
      settingsBtn?.focus({ preventScroll: true });
      return;
    }
    thinkingRow.hidden = !selectedValue;
    const current = selectedValue;
    const defaultParsed = parseModelOptionValue(resolveDefaultOptionValue(groups));
    const defaultGroup = groups.find(
      (item) => item.providerId === defaultParsed.providerId && item.models.includes(defaultParsed.model)
    );
    const missing = defaultProviderMissingKey();
    const defaultLabel = missing ? `${missing.name || missing.id}（未配置密钥）`
      : defaultGroup ? formatProviderModelLabel(defaultGroup.label, defaultParsed.model) : "";
    const parts: string[] = [
      buildOptionButtonHtml(
        `跟随默认模型${defaultLabel ? ` · ${defaultLabel}` : ""}`,
        "",
        followingDefault,
        ' data-follow-default="true"'
      )
    ];
    for (const group of groups) {
      parts.push(`<div class="chat-model-group">${escapeHtml(group.label)}</div>`);
      for (const model of group.models) {
        const value = buildModelOptionValue(group.providerId, model);
        parts.push(buildOptionButtonHtml(displayModelName(model), value, !followingDefault && value === current));
      }
    }
    const wrappedOptions = setInnerHtmlPreservingOpenerRealm(panelList, parts.join(""));
    pinOpenerRealmWrappers(wrappedOptions);
    panelList.querySelectorAll<HTMLButtonElement>(".chat-model-option").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.followDefault === "true") {
          if (!followingDefault) {
            applyFollowDefault();
          }
          btn.focus({ preventScroll: true });
          return;
        }
        const value = btn.getAttribute("data-value") || "";
        if (value && (followingDefault || value !== selectedValue)) {
          applySelectedValue(value);
        }
        btn.focus({ preventScroll: true });
      });
    });
    const selected = panelList.querySelector<HTMLButtonElement>(".chat-model-option.is-selected");
    if (selected) {
      focusModelOption(selected);
    }
  }

  panelList.addEventListener("keydown", (event) => {
    const options = Array.from(panelList.querySelectorAll<HTMLButtonElement>(".chat-model-option"));
    if (options.length === 0) {
      return;
    }
    const docActive = resolveNodeDocument(panelList).activeElement;
    const active = isHtmlElement(docActive)
      ? docActive.closest<HTMLButtonElement>(".chat-model-option")
      : null;
    const activeIndex = active ? options.indexOf(active) : -1;
    const selectedIndex = options.findIndex((btn) => btn.classList.contains("is-selected"));
    const currentIndex = activeIndex >= 0 ? activeIndex : Math.max(0, selectedIndex);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = Math.min(options.length - 1, currentIndex + 1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = Math.max(0, currentIndex - 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    } else if ((event.key === "Enter" || event.key === " ") && activeIndex >= 0) {
      event.preventDefault();
      options[activeIndex]?.click();
      return;
    }
    if (nextIndex === null) {
      return;
    }
    const nextOption = options[nextIndex];
    if (!nextOption) {
      return;
    }
    event.preventDefault();
    focusModelOption(nextOption);
  });

  function commitButton(btn: HTMLElement | null | undefined): void {
    if (!btn) {
      return;
    }
    if (btn.dataset.writes === "true") {
      const level = btn.dataset.level || "off";
      if (deps.pickLevel) {
        deps.pickLevel(level);
      } else {
        void setThinkingLevel(level);
      }
    }
  }

  function updateChatLevel(level: ThinkingLevelValue | null): void {
    chatLevel = level;
    setAiThinkingLevel(resolveChatThinkingLevel(globalLevel, chatLevel));
    refreshThinkingUi();
  }

  async function setThinkingLevel(level: ThinkingLevelInput): Promise<string | undefined> {
    const next = normalizeChatThinkingLevel(level);
    const seq = ++writeSequence;
    pendingWrites += 1;
    updateChatLevel(next);
    try {
      const response = await sendRuntimeMessage({ type: "save-settings", settings: { chatThinkingLevel: next } });
      if (!response.ok) throw new Error(response.error);
      if (seq > committedSequence) {
        committedSequence = seq;
        savedChatLevel = next;
      }
      return undefined;
    } catch (error) {
      if (seq !== writeSequence) return;
      updateChatLevel(savedChatLevel);
      const message = `聊天思考强度保存失败，${getErrorMessage(error, "请重新选择。")}`;
      if (thinkingHint) {
        thinkingHint.textContent = message;
        thinkingHint.hidden = false;
      }
      return message;
    } finally {
      pendingWrites -= 1;
    }
  }

  function spinWebSearchPill(enabled: boolean): void {
    if (!webSearchPill) return;
    webSearchPill.classList.remove("is-spinning-on", "is-spinning-off");
    webSearchPill.classList.add(enabled ? "is-spinning-on" : "is-spinning-off");
  }

  function renderWebSearchEnabled(): void {
    if (!webSearchPill) return;
    const enabled = chatSessionState.webSearchEnabled;
    const changed = renderedWebSearchEnabled !== null && renderedWebSearchEnabled !== enabled;
    renderedWebSearchEnabled = enabled;
    webSearchPill.classList.toggle("is-active", enabled);
    webSearchPill.setAttribute("aria-pressed", enabled ? "true" : "false");
    if (changed) spinWebSearchPill(enabled);
  }

  if (webSearchPill) {
    webSearchPill.addEventListener("click", () => {
      void setWebSearchEnabled(!chatSessionState.webSearchEnabled);
    });
    webSearchPill.addEventListener("animationend", (event) => {
      if (event.animationName.startsWith("biliscript-web-search-meridian")) {
        webSearchPill.classList.remove("is-spinning-on", "is-spinning-off");
      }
    });
  }

  async function setWebSearchEnabled(enabled: boolean): Promise<void> {
    setWebSearchEnabledState(Boolean(enabled));
    renderWebSearchEnabled();
    await sendRuntimeMessage({ type: "save-settings", settings: { webSearchEnabled: chatSessionState.webSearchEnabled } }).catch(() => null);
    if (chatSessionState.webSearchEnabled) {
      void ensureSearchChainHostPermissions().catch(() => null);
    }
  }

  function applyPreferenceChanges(changes: Record<string, chrome.storage.StorageChange>): void {
    if (changes.aiSystemPrompt) {
      const aiSystemPrompt = normalizeSettingField("aiSystemPrompt", changes.aiSystemPrompt.newValue).trim();
      applyProviderPrefs({
        providers: chatSessionState.providers,
        aiPrefs: { ...chatSessionState.aiPrefs, aiSystemPrompt },
        aiThinkingLevel: chatSessionState.aiThinkingLevel,
        webSearchEnabled: chatSessionState.webSearchEnabled
      });
    }
    if (changes.aiThinkingLevel || changes.chatThinkingLevel) {
      if (changes.aiThinkingLevel) globalLevel = normalizeAiThinkingLevel(changes.aiThinkingLevel.newValue);
      if (changes.chatThinkingLevel && !pendingWrites) {
        savedChatLevel = normalizeChatThinkingLevel(changes.chatThinkingLevel.newValue);
        chatLevel = savedChatLevel;
      }
      updateChatLevel(chatLevel);
    }
    if (changes.webSearchEnabled) {
      setWebSearchEnabledState(normalizeSettingField("webSearchEnabled", changes.webSearchEnabled.newValue));
      renderWebSearchEnabled();
    }
  }

  async function loadStoredPrefs(): Promise<Record<string, unknown>> {
    if (!storage) {
      return {};
    }
    try {
      return (await storage.get([SELECTED_PROVIDER_KEY])) || {};
    } catch {
      return {};
    }
  }

  async function reload({ preferredProviderId = "" }: { preferredProviderId?: string } = {}): Promise<void> {
    const [providersResp, settingsResp, storedPrefs] = await Promise.all([
      sendRuntimeMessage({ type: "ai-providers-list" }),
      sendRuntimeMessage({ type: "get-settings" }).catch(
        (): GetSettingsResponse => ({ ok: false, error: "" })
      ),
      loadStoredPrefs()
    ]);
    storedSelectedProviderId = String(storedPrefs[SELECTED_PROVIDER_KEY] || "").trim();
    const providers = providersResp?.ok && Array.isArray(providersResp.providers) ? providersResp.providers : [];
    const settings = settingsResp?.ok ? settingsResp.settings : null;
    globalLevel = normalizeAiThinkingLevel(settings?.aiThinkingLevel);
    if (!pendingWrites) {
      savedChatLevel = normalizeChatThinkingLevel(settings?.chatThinkingLevel);
      chatLevel = savedChatLevel;
    }
    applyProviderPrefs({
      providers: providers
        .filter(isEnabledAiProvider)
        .map((p) => ({
          id: String(p.id || ""),
          ...(typeof p.name === "string" ? { name: p.name } : {}),
          ...(typeof p.protocol === "string" ? { protocol: p.protocol } : {}),
          ...(p.model !== undefined ? { model: p.model } : {}),
          models: normalizeProviderModels(p),
          ...(typeof p.baseUrl === "string" ? { baseUrl: p.baseUrl } : {}),
          ...(typeof p.presetId === "string" ? { presetId: p.presetId } : {}),
          ...(p.hasSavedKey !== undefined ? { hasSavedKey: p.hasSavedKey } : {}),
          ...(p.requiresKey !== undefined ? { requiresKey: p.requiresKey } : {}),
          ...(p.enabled !== undefined ? { enabled: p.enabled } : {})
        })),
      aiPrefs: {
        aiSystemPrompt: String(settings?.aiSystemPrompt || "").trim(),
        defaultModel: String(settings?.defaultModel || "").trim(),
        defaultAiModel: String(settings?.defaultAiModel || "").trim()
      },
      aiThinkingLevel: resolveChatThinkingLevel(globalLevel, chatLevel),
      webSearchEnabled: settings?.webSearchEnabled !== false
    });
    explicitlyCleared = false;
    syncCatalogFromState({ preferredProviderId, normalizeStoredDefault: true, force: true });
    renderWebSearchEnabled();
    refreshThinkingUi();
  }

  function renderThinkingPicker(view: ThinkingView): void {
    syncCatalogFromState();
    committedView = view;
    const entries = view.entries;
    chipLevelLabel = view.label;
    thinkingRowValue.textContent = view.label;
    thinkingRow.hidden = !selectedValue;

    if (entries.length === 0) {
      syncUltraBurst(false);
      renderedStructureKey = "";
      currentTierEntries = [];
      currentActiveIndex = -1;
      thinkingToggle.innerHTML = "";
    } else {
      const inheritEntry = entries.find((entry) => entry.level === "inherit");
      const defaultEntry = entries.find((entry) => entry.level === "default") ?? null;
      const tierEntries: ThinkingPickerEntry[] = entries.filter((entry) => entry.level !== "default" && entry.level !== "inherit");
      const structureKey = entries.map((entry) => `${entry.level}:${entry.label}`).join("|");
      currentTierEntries = tierEntries;
      currentActiveIndex = tierEntries.findIndex((entry) => entry.effective);

      if (structureKey !== renderedStructureKey || thinkingToggle.children.length === 0) {
        renderedStructureKey = structureKey;
        const parts: string[] = [];

        if (inheritEntry) {
          parts.push(
            `<button type="button" class="chat-thinking-btn chat-thinking-inherit" data-level="inherit">` +
              `<span class="chat-thinking-btn-label">${escapeHtml(inheritEntry.label)}</span></button>`
          );
        }
        if (defaultEntry) {
          parts.push(
            `<button type="button" class="chat-thinking-btn chat-thinking-reset"` +
              ` data-level="${escapeHtml(defaultEntry.level)}"` +
              ` title="默认（由平台决定）" aria-label="默认（由平台决定）">` +
              `<span class="chat-thinking-btn-label" hidden>${escapeHtml(defaultEntry.label)}</span>` +
              renderUiIcon("reset") +
              `</button>`
          );
        }

        if (tierEntries.length === 1) {
          const entry = tierEntries[0];
          if (entry) {
            parts.push(
              `<div class="chat-thinking-single">` +
                `<span class="chat-thinking-single-label">支持档位</span>` +
                `<button type="button" class="chat-thinking-btn chat-thinking-single-pill"` +
                ` data-level="${escapeHtml(entry.level)}">` +
                `<span class="chat-thinking-btn-label">${escapeHtml(entry.label)}</span>` +
                `</button>` +
                `</div>`
            );
          }
        } else if (tierEntries.length >= 2) {
          const n = tierEntries.length;
          const ticksHtml = tierEntries
            .map((entry, idx) => {
              const stopPct = (idx / (n - 1)) * 100;
              return (
                `<button type="button" class="chat-thinking-btn chat-thinking-tick" tabindex="-1" aria-hidden="true"` +
                ` style="left:${stopPct}%" data-index="${idx}"` +
                ` data-level="${escapeHtml(entry.level)}"` +
                ` title="${escapeHtml(entry.label)}">` +
                `<span class="chat-thinking-btn-label" hidden>${escapeHtml(entry.label)}</span>` +
                `</button>`
              );
            })
            .join("");

          parts.push(
            `<div class="chat-thinking-track" tabindex="0" role="slider" aria-label="思考强度"` +
              ` aria-valuemin="0" aria-valuemax="${n - 1}">` +
              `<div class="chat-thinking-range">` +
              `<div class="chat-thinking-rail"></div>` +
              `<div class="chat-thinking-fill">` +
              `<div class="chat-thinking-ultra-gradient"></div>` +
              `<div class="chat-thinking-energy"></div>` +
              `</div>` +
              ticksHtml +
              `<div class="chat-thinking-thumb"></div>` +
              `</div>` +
              `</div>`
          );
        }

        const wrappedThinking = setInnerHtmlPreservingOpenerRealm(thinkingToggle, parts.join(""));
        pinOpenerRealmWrappers(wrappedThinking);
        bindThinkingControls();
      }

      const allBtns = Array.from(thinkingToggle.querySelectorAll<HTMLButtonElement>(".chat-thinking-btn"));
      entries.forEach((entry, idx) => {
        const btn = allBtns[idx];
        if (!btn) {
          return;
        }
        btn.classList.toggle("is-active", entry.effective);
        btn.dataset.effective = entry.effective ? "true" : "false";
        btn.dataset.writes = entry.writesPreference ? "true" : "false";
        btn.setAttribute("aria-current", entry.effective ? "true" : "false");
        if (entry.level === "inherit") {
          btn.setAttribute("aria-pressed", String(view.inheritsGlobal === true));
        }
        if (btn.classList.contains("chat-thinking-reset")) {
          btn.disabled = !entry.writesPreference;
          btn.setAttribute("aria-disabled", entry.writesPreference ? "false" : "true");
        }
      });

      if (tierEntries.length >= 2) {
        const n = tierEntries.length;
        const activeIndex = currentActiveIndex;
        const hasThumb = activeIndex >= 0;
        const pct = hasThumb ? (activeIndex / (n - 1)) * 100 : 0;
        const fillWidth = hasThumb && activeIndex > 0 ? `calc(${pct}% + 12px)` : "0px";
        const hasSparkle = hasThumb && activeIndex > 0;
        const atMax = n >= 3 && hasThumb && activeIndex >= n - 1;
        syncUltraBurst(atMax);

        const track = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-track");
        const range = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-range");
        const fill = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-fill");
        const thumb = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-thumb");
        if (track && fill && thumb) {
          track.classList.toggle("is-sparkle", hasSparkle);
          track.classList.toggle("is-max", atMax);
          track.classList.toggle("is-ultra-burst", isBursting);
          track.setAttribute("aria-valuenow", String(hasThumb ? activeIndex : 0));
          track.setAttribute("aria-valuetext", view.label);
          fill.style.width = fillWidth;
          thumb.hidden = !hasThumb;
          updateThumbPosition(thumb, range, pct, hasThumb);
        }
      } else {
        syncUltraBurst(false);
        lastThumbPct = null;
      }
    }

    renderChip();
    if (thinkingHint) {
      thinkingHint.textContent = view.hint ?? "";
      thinkingHint.hidden = view.hint === null;
    }
  }

  function updateThumbPosition(
    thumb: HTMLElement,
    range: HTMLElement | null,
    pct: number,
    hasThumb: boolean
  ): void {
    if (!hasThumb) {
      thumb.style.left = `${pct}%`;
      thumb.style.transform = "";
      thumb.style.transition = "";
      lastThumbPct = null;
      return;
    }

    if (lastThumbPct === null || isDraggingThumb || prefersReducedMotion()) {
      thumb.style.left = `${pct}%`;
      thumb.style.transform = "";
      thumb.style.transition = "";
      lastThumbPct = pct;
      return;
    }

    if (lastThumbPct === pct) {
      thumb.style.left = `${pct}%`;
      return;
    }

    const rangeWidth = range ? range.getBoundingClientRect().width : 0;
    if (rangeWidth <= 0) {
      thumb.style.left = `${pct}%`;
      thumb.style.transform = "";
      thumb.style.transition = "";
      lastThumbPct = pct;
      return;
    }

    let currentTx = 0;
    const thumbWin = resolveNodeWindow(thumb);
    if (typeof thumbWin !== "undefined" && typeof thumbWin.getComputedStyle === "function") {
      const computed = thumbWin.getComputedStyle(thumb).transform;
      const tf = (computed && computed !== "none") ? computed : thumb.style.transform;
      if (tf && tf !== "none") {
        const matrixMatch = /matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([^,\)]+)/.exec(tf);
        if (matrixMatch?.[1] !== undefined) {
          currentTx = parseFloat(matrixMatch[1]) || 0;
        } else {
          const txMatch = /translateX\(\s*([-\d.]+)px\)/.exec(tf);
          if (txMatch?.[1] !== undefined) {
            currentTx = parseFloat(txMatch[1]) || 0;
          }
        }
      }
    }

    const prevTargetX = (lastThumbPct / 100) * rangeWidth;
    const currentVisualX = prevTargetX + currentTx;
    const newTargetX = (pct / 100) * rangeWidth;
    const deltaX = currentVisualX - newTargetX;

    thumb.style.left = `${pct}%`;

    if (Math.abs(deltaX) < 0.5) {
      thumb.style.transform = "";
      thumb.style.transition = "";
      lastThumbPct = pct;
      return;
    }

    thumb.style.transition = "none";
    thumb.style.transform = `translateX(${deltaX}px)`;
    void thumb.offsetWidth;

    thumb.style.transition = "transform 0.18s var(--biliscript-reader-ease-spring, cubic-bezier(0.32, 0.72, 0, 1))";
    thumb.style.transform = "translateX(0)";

    if (thumbTransitionCleanup) {
      thumbTransitionCleanup();
      thumbTransitionCleanup = null;
    }
    const onTransitionEnd = (e?: Event): void => {
      if (e && e.target !== thumb) return;
      thumb.removeEventListener("transitionend", onTransitionEnd);
      thumbTransitionCleanup = null;
      thumb.style.transition = "";
      thumb.style.transform = "";
    };
    thumbTransitionCleanup = () => {
      thumb.removeEventListener("transitionend", onTransitionEnd);
    };
    thumb.addEventListener("transitionend", onTransitionEnd, { once: true });

    lastThumbPct = pct;
  }

  function bindThinkingControls(): void {
    let suppressNextClick = false;
    thinkingToggle.querySelectorAll<HTMLButtonElement>(".chat-thinking-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        commitButton(btn);
      });
    });

    const trackNode = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-track");
    const rangeNode = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-range");
    const fillNode = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-fill");
    const thumbNode = thinkingToggle.querySelector<HTMLElement>(".chat-thinking-thumb");
    const tickButtons = Array.from(thinkingToggle.querySelectorAll<HTMLButtonElement>(".chat-thinking-tick"));
    if (!trackNode || !rangeNode || !fillNode || !thumbNode || tickButtons.length < 2) {
      return;
    }
    const track: HTMLElement = trackNode;
    const range: HTMLElement = rangeNode;
    const fill: HTMLElement = fillNode;
    const thumb: HTMLElement = thumbNode;

    let dragging = false;
    let previewNearest = 0;
    let cachedRangeRect: DOMRect | null = null;
    let dragObserver: ResizeObserver | null = null;

    const refreshRangeRect = (): void => {
      cachedRangeRect = range.getBoundingClientRect();
    };

    const onDragWindowResize = (): void => {
      if (dragging) {
        refreshRangeRect();
      }
    };

    function previewAt(pos: number): number {
      const n = currentTierEntries.length;
      const clamped = Math.max(0, Math.min(n - 1, pos));
      const nearest = Math.round(clamped);
      const snapped = Math.abs(clamped - nearest) <= SNAP_THRESHOLD ? nearest : clamped;
      const pct = (snapped / (n - 1)) * 100;
      thumb.hidden = false;
      thumb.style.transition = "none";
      thumb.style.transform = "";
      thumb.style.left = `${pct}%`;
      lastThumbPct = pct;
      fill.style.width = snapped <= 0 ? "0px" : `calc(${pct}% + 12px)`;
      const hasSparkle = snapped > 0;
      const atMax = n >= 3 && nearest >= n - 1 && snapped >= n - 1 - SNAP_THRESHOLD;
      track.classList.toggle("is-sparkle", hasSparkle);
      track.classList.toggle("is-max", atMax);
      syncUltraBurst(atMax);
      track.classList.toggle("is-ultra-burst", isBursting);
      thinkingRowValue.textContent = currentTierEntries[nearest]?.label ?? "";
      return nearest;
    }

    function posFromClientX(clientX: number): number | null {
      const rect = dragging ? (cachedRangeRect ?? range.getBoundingClientRect()) : range.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return null;
      }
      const n = currentTierEntries.length;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * (n - 1);
    }

    let dragResizeWin: Window | null = null;
    let stopDragHostWatch: (() => void) | null = null;

    track.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== undefined) {
        return;
      }
      dragging = true;
      isDraggingThumb = true;
      track.classList.add("is-dragging");
      refreshRangeRect();
      dragResizeWin = resolveNodeWindow(track);
      dragResizeWin?.addEventListener("resize", onDragWindowResize);
      const Obs =
        (dragResizeWin as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver ??
        (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
      if (Obs) {
        dragObserver = new Obs(() => {
          if (dragging) {
            refreshRangeRect();
          }
        });
        dragObserver.observe(range);
      }
      stopDragHostWatch?.();
      stopDragHostWatch = onActiveHostChange(() => {
        finishDrag(false);
      });
      const pos = posFromClientX(e.clientX);
      if (pos === null) {
        finishDrag(false);
        return;
      }
      trySetPointerCapture(track, e.pointerId);
      previewNearest = previewAt(pos);
    });

    track.addEventListener("pointermove", (e: PointerEvent) => {
      if (!dragging) {
        return;
      }
      const pos = posFromClientX(e.clientX);
      if (pos === null) {
        return;
      }
      previewNearest = previewAt(pos);
    });

    function finishDrag(commit: boolean): void {
      if (!dragging) {
        return;
      }
      dragging = false;
      isDraggingThumb = false;
      stopDragHostWatch?.();
      stopDragHostWatch = null;
      safeRemoveListener(dragResizeWin, "resize", onDragWindowResize);
      dragResizeWin = null;
      if (dragObserver) {
        try {
          dragObserver.disconnect();
        } catch {
        }
        dragObserver = null;
      }
      cachedRangeRect = null;
      track.classList.remove("is-dragging");
      if (!commit) {
        if (committedView) {
          renderThinkingPicker(committedView);
        }
        return;
      }
      suppressNextClick = true;
      setTimeout(() => {
        suppressNextClick = false;
      }, 0);
      commitButton(tickButtons[previewNearest]);
    }

    track.addEventListener("pointerup", () => finishDrag(true));
    track.addEventListener("pointercancel", () => finishDrag(false));

    track.addEventListener("keydown", (e: KeyboardEvent) => {
      const n = currentTierEntries.length;
      let nextIdx: number | null = null;
      if (e.key === "ArrowRight" || e.key === "ArrowUp") {
        nextIdx = currentActiveIndex < 0 ? 0 : Math.min(n - 1, currentActiveIndex + 1);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
        nextIdx = currentActiveIndex < 0 ? 0 : Math.max(0, currentActiveIndex - 1);
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = n - 1;
      }
      if (nextIdx === null) {
        return;
      }
      e.preventDefault();
      commitButton(tickButtons[nextIdx]);
    });
  }

  const onChipResize = () => {
    if (chip?.isConnected) {
      scheduleChipWidthUpdate();
    }
  };
  let boundResizeWin: Window | null = chip ? resolveNodeWindow(chip) : getActiveReaderWindow();
  boundResizeWin?.addEventListener("resize", onChipResize);
  registerDetachedDocumentCleanup((targetDoc) => {
    const targetWin = targetDoc.defaultView;
    if (boundResizeWin && targetWin && boundResizeWin === targetWin) {
      safeRemoveListener(boundResizeWin, "resize", onChipResize);
      boundResizeWin = null;
    }
  });
  onActiveHostChange((ctx) => {
    safeRemoveListener(boundResizeWin, "resize", onChipResize);
    boundResizeWin = ctx.win;
    boundResizeWin?.addEventListener("resize", onChipResize);
    if (chip?.isConnected) {
      scheduleChipWidthUpdate(ctx.win);
    }
  });

  return {
    reload,
    applyPreferenceChanges,
    getThinkingView: () => selectedValue ? committedView : null,
    setThinkingLevel,
    setWebSearchEnabled,
    getSelectedValue,
    isFollowingDefault,
    selectValue: applySelectedValue,
    hasSelectableModels,
    resolveSetupTarget,
    renderChip,
    renderPanel,
    renderThinkingPicker
  };
}
