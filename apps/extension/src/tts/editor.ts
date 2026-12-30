import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  isLoopbackTtsUrl, TTS_PRESETS, ttsVoiceLabel, validateTtsProvider,
  type TtsKind, type TtsPreset, type TtsProvider, type TtsVoice
} from "@biliscript/core/shared/tts";
import { state } from "@biliscript/reader/state/page-state";
import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { confirmDialog, isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";
import {
  initCustomSelect, rebuildCustomSelectOptions, setCustomSelectState
} from "@biliscript/reader/ui/custom-select";
import { mountPanelModalShell, type PanelModalShell } from "@biliscript/reader/ui/focus-scope";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { bindSubpageScrollState } from "@biliscript/reader/ui/subpage-scroll-state";
import { hasReaderSettingsDropdownOpen } from "@biliscript/reader/views/settings-dropdown-open";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { fetchTtsVoices, previewCloud, ttsSettingsRequest } from "./playback.js";
import { ttsOrigins, type TtsDraft, type TtsState } from "./protocol.js";

export interface TtsEditorOptions {
  current: TtsState;
  editing?: TtsProvider;
  onChanged: (state: TtsState, message: string) => void;
}

export interface TtsEditorHandle {
  dispose(): void;
}

function presetKey(preset: TtsPreset): string {
  return preset.id ?? preset.kind;
}

function presetByKey(key: string): TtsPreset {
  const preset = TTS_PRESETS.find(item => presetKey(item) === key);
  if (!preset) throw new Error("未知朗读平台预设");
  return preset;
}

function initialPresetKey(editing?: TtsProvider): string {
  if (!editing) return TTS_PRESETS[0] ? presetKey(TTS_PRESETS[0]) : "mimo";
  if (editing.kind === "openai" && isLoopbackTtsUrl(editing.baseUrl)) {
    const local = TTS_PRESETS.find(item => item.kind === "openai" && item.desktopOnly);
    if (local) return presetKey(local);
  }
  return editing.kind;
}

function voicePairs(preset: TtsPreset, selected: string): Array<[string, string]> {
  const voices = [...preset.voices];
  if (selected && !voices.includes(selected)) voices.unshift(selected);
  if (!voices.length && preset.voice) voices.push(preset.voice);
  return voices.map(value => [value, ttsVoiceLabel(preset, value)]);
}

export function openTtsEditor(options: TtsEditorOptions): TtsEditorHandle {
  const editing = options.editing;
  const title = editing ? "编辑朗读平台" : "添加朗读平台";
  let selectedPresetKey = initialPresetKey(editing);
  let presetKind: TtsKind = presetByKey(selectedPresetKey).kind;
  const providerId = editing?.id ?? crypto.randomUUID();
  let disposed = false;
  let busyAction: "save" | "delete" | null = null;
  let previewController: AbortController | undefined;
  let voicesController: AbortController | undefined;
  let fetchedMossVoices: TtsVoice[] = [];

  const modal: PanelModalShell = mountPanelModalShell({
    hostClassName: "provider-editor-host",
    html: `
      <div class="provider-editor-mask" data-tts-editor-action="close"></div>
      <section class="provider-editor-dialog" role="dialog" aria-modal="true" aria-label="${title}" tabindex="-1">
        <header class="provider-editor-head">
          <span class="provider-editor-title">${title}</span>
          <button type="button" class="provider-editor-close" data-tts-editor-action="close" aria-label="关闭" title="关闭">${renderUiIcon("close")}</button>
        </header>
        <form class="provider-editor-form" novalidate>
          <div class="provider-editor-body">
            <div class="provider-editor-field" data-tts-field="preset"${editing ? " hidden" : ""}>
              <label class="provider-editor-label" for="ttsEditorPreset">平台预设</label>
              <select id="ttsEditorPreset" class="provider-editor-preset"></select>
            </div>
            <div class="provider-editor-field">
              <label class="provider-editor-label" for="ttsEditorName">名称</label>
              <input id="ttsEditorName" class="provider-editor-name" type="text" autocomplete="off" placeholder="用于区分多个朗读平台" />
            </div>
            <div class="provider-editor-field" data-tts-field="endpoint">
              <label id="ttsEditorEndpointLabel" class="provider-editor-label" for="ttsEditorEndpoint">接口地址</label>
              <input id="ttsEditorEndpoint" class="provider-editor-endpoint" type="text" autocomplete="off" spellcheck="false" />
            </div>
            <div class="provider-editor-field" data-tts-field="model">
              <label class="provider-editor-label" for="ttsEditorModel">模型</label>
              <input id="ttsEditorModel" class="provider-editor-model" type="text" autocomplete="off" spellcheck="false" />
            </div>
            <div class="provider-editor-field" data-tts-field="voice">
              <div class="provider-editor-label-row">
                <label id="ttsEditorVoiceLabel" class="provider-editor-label" for="ttsEditorVoice">音色</label>
                <button type="button" id="ttsEditorFetchVoices" class="provider-editor-helper-link" data-tts-editor-action="fetch-voices" hidden>拉取音色</button>
              </div>
              <select id="ttsEditorVoice" class="provider-editor-voice"></select>
            </div>
            <div class="provider-editor-field" data-tts-field="customVoice">
              <label id="ttsEditorCustomVoiceLabel" class="provider-editor-label" for="ttsEditorCustomVoice">音色</label>
              <input id="ttsEditorCustomVoice" class="provider-editor-custom-voice" type="text" autocomplete="off" spellcheck="false" />
            </div>
            <div class="provider-editor-field" data-tts-field="instructions">
              <label class="provider-editor-label" for="ttsEditorInstructions">音色描述（可选）</label>
              <input id="ttsEditorInstructions" class="provider-editor-instructions" type="text" autocomplete="off" spellcheck="false" placeholder="如：female, low pitch, 四川话" />
            </div>
            <div class="provider-editor-field">
              <div class="provider-editor-label-row">
                <label class="provider-editor-label" for="ttsEditorKey">API Key</label>
                <a class="provider-editor-helper-link provider-editor-apikey-link" target="_blank" rel="noopener noreferrer" hidden>获取 Key ↗</a>
              </div>
              <input id="ttsEditorKey" class="provider-editor-apikey" type="password" autocomplete="off" spellcheck="false" />
            </div>
            <div class="provider-editor-field provider-editor-field-toggle" data-tts-field="normalizeNumbers">
              <div class="biliscript-toggle-row">
                <span class="biliscript-toggle-text">数字口语化规范</span>
                <label class="biliscript-toggle-switch">
                  <input id="ttsEditorNormalizeNumbers" class="biliscript-toggle-input" type="checkbox" aria-label="数字口语化规范" />
                  <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
                </label>
              </div>
            </div>
            <p class="provider-editor-protocol-notes provider-editor-preset-note"></p>
            <div class="provider-editor-testrow">
              <button type="button" class="provider-editor-test" data-tts-editor-action="test">试听</button>
            </div>
          </div>
          <p class="provider-editor-status" role="status" aria-live="polite" hidden></p>
          <footer class="provider-editor-foot">
            ${editing ? `<button type="button" class="provider-editor-delete" data-tts-editor-action="delete" title="删除该平台">${renderUiIcon("trash", { size: 14 })}<span>删除平台</span></button>` : ""}
            <div class="provider-editor-foot-actions">
              <button type="button" class="provider-editor-cancel" data-tts-editor-action="close">取消</button>
              <button type="submit" class="provider-editor-save" data-tts-editor-action="save">保存</button>
            </div>
          </footer>
        </form>
      </section>
    `,
    dialogSelector: ".provider-editor-dialog",
    maskSelector: ".provider-editor-mask",
    isTopLayer: () => !disposed && !isConfirmDialogOpen() && !hasReaderSettingsDropdownOpen(),
    isFocusActive: () => !disposed && !isConfirmDialogOpen(),
    enterMotion: { scale: 0.94, durationMs: 200 },
    exitMotion: { scale: 0.94, durationMs: 140 },
    onRequestDismiss: () => {
      void requestClose();
    },
    onForceDismiss: () => dispose()
  });

  const host = modal.host;
  const dialog = modal.dialog;
  if (!dialog) {
    modal.dispose(false);
    throw new Error("朗读平台编辑弹层挂载失败");
  }
  const dialogNode = dialog;
  const doc = dialog.ownerDocument;

  function required<T extends Element>(selector: string): T {
    const node = dialogNode.querySelector<T>(selector);
    if (!node) throw new Error(`朗读平台编辑弹层缺少 ${selector}`);
    return node;
  }

  const presetField = required<HTMLElement>('[data-tts-field="preset"]');
  const endpointField = required<HTMLElement>('[data-tts-field="endpoint"]');
  const modelField = required<HTMLElement>('[data-tts-field="model"]');
  const voiceField = required<HTMLElement>('[data-tts-field="voice"]');
  const voiceLabel = required<HTMLElement>("#ttsEditorVoiceLabel");
  const fetchVoicesButton = required<HTMLButtonElement>("#ttsEditorFetchVoices");
  const customVoiceField = required<HTMLElement>('[data-tts-field="customVoice"]');
  const customVoiceLabel = required<HTMLElement>("#ttsEditorCustomVoiceLabel");
  const instructionsField = required<HTMLElement>('[data-tts-field="instructions"]');
  const presetSelect = required<HTMLSelectElement>("#ttsEditorPreset");
  const nameInput = required<HTMLInputElement>("#ttsEditorName");
  const endpointLabel = required<HTMLElement>("#ttsEditorEndpointLabel");
  const endpointInput = required<HTMLInputElement>("#ttsEditorEndpoint");
  const modelInput = required<HTMLInputElement>("#ttsEditorModel");
  const voiceSelect = required<HTMLSelectElement>("#ttsEditorVoice");
  const customVoiceInput = required<HTMLInputElement>("#ttsEditorCustomVoice");
  const instructionsInput = required<HTMLInputElement>("#ttsEditorInstructions");
  const keyInput = required<HTMLInputElement>("#ttsEditorKey");
  const normalizeNumbersInput = required<HTMLInputElement>("#ttsEditorNormalizeNumbers");
  const keyLink = required<HTMLAnchorElement>(".provider-editor-apikey-link");
  const presetNote = required<HTMLElement>(".provider-editor-preset-note");
  const testButton = required<HTMLButtonElement>(".provider-editor-test");
  const statusNode = required<HTMLElement>(".provider-editor-status");
  const editorHead = dialogNode.querySelector<HTMLElement>(".provider-editor-head");
  const editorBody = dialogNode.querySelector<HTMLElement>(".provider-editor-body");
  const bodyScrollState =
    editorBody && editorHead
      ? bindSubpageScrollState(editorBody, { target: editorHead })
      : null;

  function setSelectOptions(
    select: HTMLSelectElement,
    pairs: ReadonlyArray<readonly [string, string, string?]>,
    value: string
  ): void {
    select.replaceChildren(...pairs.map(([key, label, logo]) => {
      const option = doc.createElement("option");
      option.value = key;
      option.textContent = label;
      if (logo) option.dataset.providerLogo = logo;
      return option;
    }));
    select.value = value;
    if (select.dataset.customSelectInitialized === "1") rebuildCustomSelectOptions(select);
  }

  setSelectOptions(
    presetSelect,
    TTS_PRESETS.map(preset => [presetKey(preset), preset.name, preset.kind] as const),
    selectedPresetKey
  );
  const initialPreset = presetByKey(selectedPresetKey);
  const initialVoice = editing?.voice ?? initialPreset.voice;
  setSelectOptions(voiceSelect, voicePairs(initialPreset, initialVoice), initialVoice);
  initCustomSelect(presetSelect, "custom-select-wrapper provider-editor-preset-wrapper");
  initCustomSelect(voiceSelect, "custom-select-wrapper provider-editor-voice-wrapper");

  function setStatus(message: string, isError = false): void {
    statusNode.textContent = message;
    statusNode.hidden = message.length === 0;
    if (isError) statusNode.dataset.error = "true";
    else delete statusNode.dataset.error;
  }

  function showError(error: unknown): void {
    setStatus(readErrorMessage(error, "语音设置操作失败，请重试。"), true);
  }

  function syncKeyPlaceholder(): void {
    const unchanged = Boolean(
      editing &&
      options.current.saved.includes(editing.id) &&
      endpointInput.value.trim() === editing.baseUrl
    );
    const loopback = presetKind === "openai" && isLoopbackTtsUrl(endpointInput.value);
    keyInput.placeholder = unchanged ? "已保存，留空保留"
      : loopback ? "本地服务可留空"
      : presetKind === "openai" ? "按需填写"
      : presetKind === "azure" ? "填写语音资源密钥"
      : presetKind === "sambert" ? "可复用百炼北京 Key"
      : presetKind === "moss" ? "可复用伴看 MOSS Key"
      : presetKind === "mimo" ? "填写普通 API Key（Token Plan 不通用）"
      : "可复用官方 AI Key";
  }

  function mossVoiceOptions(selected: string): Array<[string, string]> {
    if (!fetchedMossVoices.length) {
      return selected
        ? [[selected, selected]]
        : [["", "点击「拉取音色」获取列表"]];
    }
    const items: Array<[string, string]> = fetchedMossVoices.map(item => [
      item.id,
      item.scope === "private" ? `${item.name}（私有）`
        : item.scope === "public" ? `${item.name}（公开）`
        : item.name
    ]);
    if (selected && !items.some(([id]) => id === selected)) items.unshift([selected, selected]);
    return items;
  }

  function applyPreset(
    nextKey: string,
    initial?: { name: string; baseUrl: string; model: string; voice: string; normalizeNumbers?: boolean; instructions?: string }
  ): void {
    const preset = presetByKey(nextKey);
    selectedPresetKey = presetKey(preset);
    presetKind = preset.kind;
    stopFetchVoices();
    presetField.hidden = Boolean(editing);
    endpointField.hidden = presetKind === "gemini" || presetKind === "mimo" || presetKind === "moss";
    endpointLabel.textContent = presetKind === "azure" ? "资源区域"
      : presetKind === "sambert" ? "业务空间 ID" : "接口地址";
    endpointInput.placeholder = presetKind === "sambert" ? "留空使用北京通用地址" : preset.baseUrl;
    modelField.hidden = presetKind !== "openai";
    const usesCustomVoice = presetKind === "openai" || presetKind === "moss";
    customVoiceField.hidden = !usesCustomVoice;
    customVoiceLabel.textContent = presetKind === "moss" ? "音色 ID（voice_id）" : "音色";
    instructionsField.hidden = presetKind !== "openai";
    voiceField.hidden = presetKind === "openai";
    voiceLabel.textContent = presetKind === "moss" ? "音色列表" : "音色";
    fetchVoicesButton.hidden = presetKind !== "moss";
    customVoiceInput.placeholder = presetKind === "openai" ? "留空使用自动音色"
      : presetKind === "moss" ? "选择上方音色或手动输入 voice_id" : "";
    keyLink.hidden = !preset.keyUrl;
    if (preset.keyUrl) {
      keyLink.href = preset.keyUrl;
      keyLink.textContent = "获取 Key ↗";
    } else {
      keyLink.removeAttribute("href");
    }

    const voice = initial ? initial.voice : preset.voice;
    nameInput.value = initial ? initial.name : preset.name;
    endpointInput.value = initial ? initial.baseUrl : preset.baseUrl;
    modelInput.value = initial ? initial.model : preset.model;
    customVoiceInput.value = voice;
    instructionsInput.value = initial ? (initial.instructions ?? "") : (preset.instructions ?? "");
    normalizeNumbersInput.checked = initial ? initial.normalizeNumbers === true : preset.normalizeNumbers === true;
    setSelectOptions(
      voiceSelect,
      presetKind === "moss" ? mossVoiceOptions(voice) : voicePairs(preset, voice),
      voice
    );
    presetNote.textContent = `${preset.quota}。试听和朗读会将文字发送到该平台。`;
    syncKeyPlaceholder();
  }

  applyPreset(selectedPresetKey, editing ? {
    name: editing.name,
    baseUrl: editing.baseUrl,
    model: editing.model,
    voice: editing.voice,
    ...(editing.normalizeNumbers === true ? { normalizeNumbers: true } : {}),
    ...(editing.instructions ? { instructions: editing.instructions } : {})
  } : undefined);

  const readFormSnapshot = () => ({
    kind: presetKind,
    name: nameInput.value.trim(),
    baseUrl: endpointInput.value.trim(),
    model: modelInput.value.trim(),
    voice: presetKind === "openai" || presetKind === "moss" ? customVoiceInput.value.trim() : voiceSelect.value,
    instructions: instructionsInput.value.trim(),
    normalizeNumbers: normalizeNumbersInput.checked,
    apiKey: keyInput.value.trim()
  });

  const baselineSnapshot = readFormSnapshot();

  function isDirty(): boolean {
    const currentSnapshot = readFormSnapshot();
    return (
      currentSnapshot.kind !== baselineSnapshot.kind ||
      currentSnapshot.name !== baselineSnapshot.name ||
      currentSnapshot.baseUrl !== baselineSnapshot.baseUrl ||
      currentSnapshot.model !== baselineSnapshot.model ||
      currentSnapshot.voice !== baselineSnapshot.voice ||
      currentSnapshot.instructions !== baselineSnapshot.instructions ||
      currentSnapshot.normalizeNumbers !== baselineSnapshot.normalizeNumbers ||
      currentSnapshot.apiKey !== baselineSnapshot.apiKey
    );
  }

  async function requestClose(): Promise<void> {
    if (disposed || busyAction || isConfirmDialogOpen()) return;
    if (isDirty()) {
      const confirmed = await confirmDialog({
        title: "放弃更改",
        message: "未保存的更改将丢失，确定关闭？",
        confirmText: "放弃更改",
        danger: true,
        ...(host.parentElement ? { mountHost: host.parentElement } : {})
      });
      if (!confirmed || disposed || busyAction) return;
    }
    dispose();
  }

  function buildDraft(options: { validate?: boolean } = {}): TtsDraft {
    const preset = presetByKey(selectedPresetKey);
    const baseUrl = presetKind === "gemini" || presetKind === "mimo" || presetKind === "moss"
      ? preset.baseUrl
      : endpointInput.value.trim();
    const model = presetKind === "openai" ? modelInput.value.trim() : preset.model;
    const voice = presetKind === "openai" || presetKind === "moss"
      ? customVoiceInput.value.trim()
      : voiceSelect.value;
    const instructions = instructionsInput.value.trim();
    const provider: TtsProvider = {
      id: providerId,
      kind: presetKind,
      name: nameInput.value.trim(),
      baseUrl,
      model,
      voice,
      ...(normalizeNumbersInput.checked ? { normalizeNumbers: true } : {}),
      ...(instructions ? { instructions } : {})
    };
    if (options.validate !== false) validateTtsProvider(provider);
    return { provider, apiKey: keyInput.value.trim() };
  }

  function stopFetchVoices(): void {
    if (!voicesController) return;
    const controller = voicesController;
    voicesController = undefined;
    controller.abort();
    fetchVoicesButton.disabled = false;
    fetchVoicesButton.textContent = "拉取音色";
  }

  async function pullMossVoices(): Promise<void> {
    if (disposed || busyAction || presetKind !== "moss") return;
    stopFetchVoices();
    const controller = new AbortController();
    voicesController = controller;
    fetchVoicesButton.disabled = true;
    fetchVoicesButton.textContent = "拉取中…";
    setStatus("");
    try {
      const draft = buildDraft({ validate: false });
      await ensureOrigins(draft.provider);
      if (controller.signal.aborted || disposed) return;
      const voices = await fetchTtsVoices(draft, controller.signal);
      if (controller.signal.aborted || disposed) return;
      fetchedMossVoices = voices;
      const selected = customVoiceInput.value.trim() || voices[0]?.id || "";
      if (!customVoiceInput.value.trim() && selected) customVoiceInput.value = selected;
      setSelectOptions(voiceSelect, mossVoiceOptions(selected), selected);
      setStatus(voices.length ? `已拉取 ${voices.length} 个音色` : "未拉取到可用音色，可手动输入 voice_id");
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
        showError(error);
      }
    } finally {
      if (voicesController === controller) {
        voicesController = undefined;
        fetchVoicesButton.disabled = false;
        fetchVoicesButton.textContent = "拉取音色";
      }
    }
  }

  async function ensureOrigins(provider: TtsProvider): Promise<void> {
    const permission = await requestProviderOriginsViaBackground(ttsOrigins(provider));
    if (!permission.ok) throw new Error(permission.error || "请授权语音平台域名后重试。");
  }

  function stopPreview(): void {
    if (!previewController) return;
    const controller = previewController;
    previewController = undefined;
    controller.abort();
    testButton.textContent = "试听";
  }

  function setBusy(action: "save" | "delete" | null): void {
    busyAction = action;
    const busy = action !== null;
    dialogNode.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input, button, select, textarea"
    ).forEach(control => {
      control.disabled = busy;
    });
    setCustomSelectState(presetSelect, { disabled: busy, busy: false });
    setCustomSelectState(voiceSelect, { disabled: busy, busy: false });
    const buttons: ReadonlyArray<readonly ["save" | "delete", string]> = [
      ["save", ".provider-editor-save"],
      ["delete", ".provider-editor-delete"]
    ];
    for (const [kind, selector] of buttons) {
      const button = dialogNode.querySelector<HTMLButtonElement>(selector);
      if (!button) continue;
      if (action === kind) button.setAttribute("aria-busy", "true");
      else button.removeAttribute("aria-busy");
    }
  }

  async function save(): Promise<void> {
    if (disposed || busyAction) return;
    stopPreview();
    setStatus("");
    let draft: TtsDraft;
    try {
      draft = buildDraft();
    } catch (error) {
      showError(error);
      return;
    }
    setBusy("save");
    setStatus("正在保存...");
    try {
      await ensureOrigins(draft.provider);
      if (disposed) return;
      const next = await ttsSettingsRequest({ action: "save", draft });
      if (disposed) return;
      options.onChanged(next, "平台已保存");
      dispose();
    } catch (error) {
      if (disposed) return;
      setBusy(null);
      showError(error);
    }
  }

  async function removeProvider(): Promise<void> {
    if (disposed || busyAction || !editing) return;
    stopPreview();
    const active = options.current.settings.activeId === editing.id;
    const confirmed = await confirmDialog({
      title: "删除朗读平台",
      message: `删除朗读平台「${editing.name}」及其本机密钥？${active ? "当前正在使用，将切回系统语音。" : ""}`,
      confirmText: "删除",
      danger: true,
      ...(host.parentElement ? { mountHost: host.parentElement } : {})
    });
    if (!confirmed || disposed || busyAction) return;
    setBusy("delete");
    setStatus("正在删除...");
    try {
      const next = await ttsSettingsRequest({ action: "delete", id: editing.id });
      if (disposed) return;
      options.onChanged(next, "平台已删除");
      dispose();
    } catch (error) {
      if (disposed) return;
      setBusy(null);
      showError(error);
    }
  }

  async function testPreview(): Promise<void> {
    if (disposed || busyAction) return;
    if (previewController) {
      stopPreview();
      return;
    }
    setStatus("");
    let draft: TtsDraft;
    try {
      draft = buildDraft();
    } catch (error) {
      showError(error);
      return;
    }
    const controller = new AbortController();
    previewController = controller;
    testButton.textContent = "停止";
    try {
      await ensureOrigins(draft.provider);
      if (controller.signal.aborted) return;
      const gain = (state.settings?.speechVoiceVolume ?? 100) / 100;
      await previewCloud(draft, options.current.settings.rate, {
        volume: gain,
        signal: controller.signal,
        onStart: () => {}
      });
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
        showError(error);
      }
    } finally {
      if (previewController === controller) {
        previewController = undefined;
        testButton.textContent = "试听";
      }
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stopPreview();
    stopFetchVoices();
    try {
      bodyScrollState?.destroy();
    } catch {
    }
    try {
      modal.dispose(true);
    } catch {
    }
  }

  host.addEventListener("click", (event) => {
    const target = event.target;
    const action = isElementNode(target)
      ? target.closest<HTMLElement>("[data-tts-editor-action]")?.dataset.ttsEditorAction
      : undefined;
    if (action === "close") {
      void requestClose();
    } else if (action === "save") {
      event.preventDefault();
      void save();
    } else if (action === "test") {
      void testPreview();
    } else if (action === "fetch-voices") {
      void pullMossVoices();
    } else if (action === "delete") {
      void removeProvider();
    }
  });

  dialog.querySelector<HTMLFormElement>(".provider-editor-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void save();
  });

  presetSelect.addEventListener("change", () => {
    if (busyAction) return;
    setStatus("");
    const nextPreset = TTS_PRESETS.find(preset => presetKey(preset) === presetSelect.value);
    if (nextPreset) applyPreset(presetKey(nextPreset));
  });

  voiceSelect.addEventListener("change", () => {
    if (presetKind === "moss" && voiceSelect.value) {
      customVoiceInput.value = voiceSelect.value;
    }
  });

  endpointInput.addEventListener("input", syncKeyPlaceholder);
  dialog.addEventListener("input", () => {
    if (!busyAction) setStatus("");
  });
  dialog.addEventListener("change", () => {
    if (!busyAction) setStatus("");
  });

  return { dispose };
}
