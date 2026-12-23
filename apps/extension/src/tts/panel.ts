import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { TTS_PRESETS, type TtsProvider, type TtsSettings } from "@biliscript/core/shared/tts";
import { state } from "@biliscript/reader/state/page-state";
import {
  initCustomSelect, rebuildCustomSelectOptions, setCustomSelectState
} from "@biliscript/reader/ui/custom-select";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { createProviderRow, type ProviderRowPreset } from "@biliscript/reader/ui/provider-row";
import { createDefaultSpeechEngine, type ChatSpeechVoice } from "../chat/chat-speech.js";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { openTtsEditor, type TtsEditorHandle } from "./editor.js";
import { previewCloud, ttsSettingsRequest } from "./playback.js";
import { TTS_SAMPLE, ttsOrigins, type TtsState } from "./protocol.js";

export function mountTtsPanel(host: HTMLElement, openVolume: () => Promise<void>) {
  const doc = host.ownerDocument;
  const engine = createDefaultSpeechEngine();
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  const platformGroup = make("section", "biliscript-set-group");
  const platformHeader = make("div", "biliscript-set-header-row");
  const platformHeading = make("div", "biliscript-set-h", "朗读平台");
  const addButton = make("button", "add-property-btn", "+ 添加平台");
  addButton.id = "ttsAddProviderBtn";
  addButton.type = "button";
  addButton.dataset.settingKey = "tts.addProvider";
  platformHeader.append(platformHeading, addButton);
  const platformCard = make("div", "biliscript-set-card biliscript-provider-group");
  const providersList = make("div", "ai-providers-list");
  providersList.id = "ttsProvidersList";
  providersList.dataset.searchIgnore = "true";
  const providersEmpty = make("p", "ai-providers-empty", "添加朗读平台后，可在概览、字幕和对话中使用云端音色朗读。");
  providersEmpty.id = "ttsProvidersEmpty";
  platformCard.append(providersList, providersEmpty);
  platformGroup.append(platformHeader, platformCard);

  const settingsGroup = make("section", "biliscript-set-group");
  const settingsHeading = make("div", "biliscript-set-h", "朗读设置");
  const settingsCard = make("div", "biliscript-set-card");

  function makeSelectRow(id: string, labelText: string, settingKey: string) {
    const row = make("div", "biliscript-set-row");
    row.dataset.settingKey = settingKey;
    const label = make("label", "biliscript-set-label", labelText);
    label.htmlFor = id;
    const select = make("select", "biliscript-set-select");
    select.id = id;
    row.append(label, select);
    settingsCard.append(row);
    initCustomSelect(select);
    return { row, select };
  }

  const platformRow = makeSelectRow("ttsPlatform", "默认朗读平台", "tts.platform");
  const platformHint = make("p", "biliscript-set-hint");
  platformHint.id = "ttsPlatformHint";
  settingsCard.append(platformHint);
  const voiceRow = makeSelectRow("ttsVoice", "系统音色", "tts.voice");
  const rateRow = makeSelectRow("ttsRate", "语速", "tts.rate");

  const volumeRow = make("button", "biliscript-set-row biliscript-entry-row");
  volumeRow.id = "ttsVolume";
  volumeRow.type = "button";
  volumeRow.dataset.searchIgnore = "true";
  const volumeLabel = make("span", "biliscript-set-label", "朗读音量");
  const volumeSummary = make("span", "biliscript-entry-summary");
  const volumeSummaryText = make("span", "biliscript-entry-summary-text", "100%");
  volumeSummaryText.id = "ttsVolumeSummary";
  volumeSummary.innerHTML = renderUiIcon("chevronRight", { className: "biliscript-entry-chevron", size: 16 });
  volumeSummary.prepend(volumeSummaryText);
  volumeRow.append(volumeLabel, volumeSummary);
  settingsCard.append(volumeRow);

  const actionRow = make("div", "biliscript-set-action-row");
  const status = make("p", "biliscript-set-status");
  status.id = "ttsStatus";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.hidden = true;
  const previewButton = make("button", "provider-editor-test", "试听");
  previewButton.id = "ttsPreview";
  previewButton.type = "button";
  previewButton.dataset.settingKey = "tts.preview";
  actionRow.append(status, previewButton);
  settingsGroup.append(settingsHeading, settingsCard, actionRow);
  host.replaceChildren(platformGroup, settingsGroup);

  let current: TtsState | undefined;
  let voices: ChatSpeechVoice[] = [];
  let playback: AbortController | undefined;
  let editor: TtsEditorHandle | undefined;
  let disposed = false;
  let locked = false;

  function setPanelStatus(message: string, isError = false): void {
    status.textContent = message;
    status.hidden = message.length === 0;
    if (isError) status.dataset.error = "true";
    else delete status.dataset.error;
  }

  function showError(error: unknown): void {
    setPanelStatus(readErrorMessage(error, "语音设置操作失败，请重试。"), true);
  }

  function syncVolumeSummary(): void {
    const volume = state.settings?.speechVoiceVolume ?? 100;
    volumeSummaryText.textContent = `${Math.round(volume)}%`;
  }

  function fillSelect(
    select: HTMLSelectElement,
    options: ReadonlyArray<readonly [string, string]>,
    value: string
  ): void {
    select.replaceChildren(...options.map(([key, label]) => {
      const option = doc.createElement("option");
      option.value = key;
      option.textContent = label;
      return option;
    }));
    select.value = value;
    initCustomSelect(select);
    rebuildCustomSelectOptions(select);
  }

  function syncPlatformOptions(settings: TtsSettings): void {
    fillSelect(platformRow.select, [
      ["", "系统语音"],
      ...settings.providers.map((provider): [string, string] => [provider.id, provider.name || provider.id])
    ], settings.activeId);
  }

  function syncPlatformHint(settings: TtsSettings): void {
    const active = settings.providers.find(provider => provider.id === settings.activeId);
    const activePreset = active ? TTS_PRESETS.find(preset => preset.kind === active.kind) : undefined;
    platformHint.textContent = active
      ? `${activePreset ? activePreset.quota + "。" : ""}试听和朗读会将文字发送到该平台。`
      : "系统语音由浏览器提供。使用在线音色时，浏览器会将朗读文字发送给语音服务。";
  }

  function syncVoiceOptions(settings: TtsSettings): void {
    const options = new Map<string, string>([["", "自动选择"]]);
    for (const item of voices) {
      if (item.voiceName) options.set(item.voiceName, item.voiceName + (item.remote ? "（在线）" : ""));
    }
    if (settings.voice && !options.has(settings.voice)) {
      options.set(settings.voice, settings.voice + "（当前不可用）");
    }
    fillSelect(voiceRow.select, [...options], settings.voice);
  }

  function syncRateOptions(settings: TtsSettings): void {
    const rates = Array.from({ length: 16 }, (_, index) => (index + 5) / 10);
    if (!rates.includes(settings.rate)) {
      rates.push(settings.rate);
      rates.sort((a, b) => a - b);
    }
    fillSelect(rateRow.select, rates.map(value => [String(value), value + "×"]), String(settings.rate));
  }

  function syncSettingsControls(settings: TtsSettings): void {
    syncPlatformOptions(settings);
    syncPlatformHint(settings);
    voiceRow.row.hidden = Boolean(settings.activeId);
    syncVoiceOptions(settings);
    syncRateOptions(settings);
    syncVolumeSummary();
  }

  const rowController = createProviderRow({
    rowClass: "tts-provider-row",
    editClass: "provider-row-edit",
    removeClass: "provider-row-remove",
    idPrefix: "tts_",
    resolvePreset: (_presets, presetId): ProviderRowPreset | null => {
      const preset = TTS_PRESETS.find(item => item.kind === presetId);
      return preset ? {
        id: preset.kind,
        name: preset.name,
        baseUrl: preset.baseUrl,
        model: preset.model
      } : null;
    },
    displayName: (item, preset) => item.name || preset?.name || "未命名平台",
    displayModel: (item, preset) => {
      const parts = [
        preset?.name,
        item.type === "openai" ? item.model : undefined,
        item.voiceId
      ];
      return parts.filter((part): part is string => Boolean(part)).join(" · ");
    },
    resolveBadge: (_preset, _hasSavedKey, item) => (
      current?.settings.activeId && item?.id === current.settings.activeId ? "使用中" : ""
    ),
    onRowEdit: (row) => {
      const provider = current?.settings.providers.find(item => item.id === row.dataset.providerId);
      if (provider) openEditor(provider);
    },
    onRowDelete: async ({ id }) => {
      if (disposed || locked || !current) return { ok: false, error: "当前设置尚未就绪，请稍后重试。" };
      stopPreview();
      setPanelStatus("");
      setLocked(true);
      try {
        const next = await ttsSettingsRequest({ action: "delete", id });
        if (disposed) return { ok: false, error: "设置面板已关闭。" };
        applyState(next, { renderRows: false });
        setPanelStatus("平台已删除");
        return { ok: true };
      } catch (error) {
        return { ok: false, error: readErrorMessage(error, "删除平台失败") };
      } finally {
        if (!disposed) setLocked(false);
      }
    }
  });
  rowController.setErrorHandler(message => {
    if (!disposed) setPanelStatus(message, true);
  });

  function renderProviderRows(next: TtsState): void {
    const saved = new Set(next.saved);
    rowController.render(providersList, providersEmpty, next.settings.providers.map(provider => ({
      id: provider.id,
      presetId: provider.kind,
      name: provider.name || provider.id,
      baseUrl: provider.baseUrl,
      model: provider.model,
      type: provider.kind,
      voiceId: provider.voice,
      hasSavedKey: saved.has(provider.id)
    })), { activeId: next.settings.activeId });
  }

  function applyState(next: TtsState, options: { renderRows?: boolean } = {}): void {
    current = next;
    syncSettingsControls(next.settings);
    if (options.renderRows !== false) renderProviderRows(next);
  }

  function setControlBusy(button: HTMLButtonElement, busy: boolean): void {
    button.disabled = busy;
    if (busy) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
  }

  function setSelectBusy(select: HTMLSelectElement, busy: boolean): void {
    setCustomSelectState(select, { disabled: busy, busy });
  }

  function setLocked(value: boolean): void {
    locked = value;
    setSelectBusy(platformRow.select, value);
    setSelectBusy(voiceRow.select, value);
    setSelectBusy(rateRow.select, value);
    setControlBusy(addButton, value);
    setControlBusy(previewButton, value);
    volumeRow.disabled = value;
    providersList.inert = value;
  }

  function stopPreview(): void {
    if (!playback) return;
    const controller = playback;
    playback = undefined;
    controller.abort();
    engine.stop();
    previewButton.textContent = "试听";
  }

  function openEditor(editing?: TtsProvider): void {
    if (disposed || locked || !current) return;
    stopPreview();
    setPanelStatus("");
    const snapshot = current;
    editor?.dispose();
    editor = openTtsEditor({
      current: snapshot,
      ...(editing ? { editing } : {}),
      onChanged: (next, message) => {
        if (disposed) return;
        stopPreview();
        applyState(next);
        setPanelStatus(message);
      }
    });
  }

  async function applySettings(patch: { activeId?: string; rate?: number; voice?: string }): Promise<void> {
    if (disposed || locked || !current) return;
    stopPreview();
    setPanelStatus("");
    const snapshot = current;
    setLocked(true);
    try {
      const next = await ttsSettingsRequest({ action: "settings", ...patch });
      if (disposed) return;
      applyState(next);
      setPanelStatus("朗读设置已保存");
    } catch (error) {
      if (disposed) return;
      syncSettingsControls(snapshot.settings);
      showError(error);
    } finally {
      if (!disposed) setLocked(false);
    }
  }

  async function load(): Promise<void> {
    if (disposed || locked) return;
    setLocked(true);
    try {
      const next = await ttsSettingsRequest({ action: "read" });
      if (disposed) return;
      applyState(next);
    } catch (error) {
      if (disposed) return;
      showError(error);
    } finally {
      if (!disposed) setLocked(false);
    }
  }

  async function listen(): Promise<void> {
    if (disposed || locked || !current) return;
    if (playback) {
      stopPreview();
      return;
    }
    const snapshot = current;
    const active = snapshot.settings.providers.find(provider => provider.id === snapshot.settings.activeId);
    const controller = new AbortController();
    playback = controller;
    previewButton.textContent = "停止";
    setPanelStatus("");
    try {
      const gain = (state.settings?.speechVoiceVolume ?? 100) / 100;
      if (active) {
        const permission = await requestProviderOriginsViaBackground(ttsOrigins(active));
        if (!permission.ok) throw new Error(permission.error || "请授权语音平台域名后重试。");
        if (controller.signal.aborted) return;
        await previewCloud({ provider: active, apiKey: "" }, snapshot.settings.rate, {
          volume: gain,
          signal: controller.signal,
          onStart: () => {}
        });
      } else {
        await new Promise<void>((resolve, reject) => {
          controller.signal.addEventListener("abort", () => {
            engine.stop();
            resolve();
          }, { once: true });
          const options = {
            voiceName: snapshot.settings.voice,
            rate: snapshot.settings.rate,
            volume: gain,
            onEvent(event: { type: string }) {
              if (event.type === "error") reject(new Error("当前系统音色不可用，请换个音色后重试。"));
              if (["end", "interrupted", "cancelled"].includes(event.type)) resolve();
            }
          };
          void Promise.resolve(engine.speak(TTS_SAMPLE, options)).catch(reject);
        });
      }
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
        showError(error);
      }
    } finally {
      if (playback === controller) {
        playback = undefined;
        previewButton.textContent = "试听";
      }
    }
  }

  function refresh(): void {
    if (disposed) return;
    syncVolumeSummary();
    if (!current && !locked) void load();
  }

  platformRow.select.addEventListener("change", () => {
    void applySettings({ activeId: platformRow.select.value });
  });
  voiceRow.select.addEventListener("change", () => {
    void applySettings({ voice: voiceRow.select.value });
  });
  rateRow.select.addEventListener("change", () => {
    void applySettings({ rate: Number(rateRow.select.value) });
  });
  addButton.addEventListener("click", () => openEditor());
  volumeRow.addEventListener("click", () => {
    void openVolume();
  });
  previewButton.addEventListener("click", () => {
    void listen();
  });

  void engine.getVoices().then(items => {
    if (disposed) return;
    voices = items;
    if (current) syncVoiceOptions(current.settings);
  }).catch(() => {});

  void load();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopPreview();
      editor?.dispose();
      editor = undefined;
      engine.dispose?.();
      platformGroup.remove();
      settingsGroup.remove();
    },
    refresh
  };
}
