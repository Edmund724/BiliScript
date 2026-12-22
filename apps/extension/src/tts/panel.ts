import {
  TTS_PRESETS, validateTtsProvider, type TtsProvider
} from "@biliscript/core/shared/tts";
import { state } from "@biliscript/reader/state/page-state";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { initCustomSelect, rebuildCustomSelectOptions } from "@biliscript/reader/ui/custom-select";
import { isTagElement } from "@biliscript/reader/shared/cross-doc";
import { createDefaultSpeechEngine, type ChatSpeechVoice } from "../chat/chat-speech.js";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { previewCloud, ttsSettingsRequest } from "./playback.js";
import { TTS_SAMPLE, ttsOrigins, type TtsDraft, type TtsState } from "./protocol.js";

export function mountTtsPanel(host: HTMLElement, openVolume: () => Promise<void>) {
  const doc = host.ownerDocument;
  const engine = createDefaultSpeechEngine();
  const group = doc.createElement("section");
  group.className = "biliscript-set-group";
  const heading = doc.createElement("div");
  heading.className = "biliscript-set-h";
  heading.textContent = "朗读设置";
  const card = doc.createElement("div");
  card.className = "biliscript-set-card";
  group.append(heading, card);
  host.replaceChildren(group);

  function row<T extends "input" | "select">(tag: T, id: string, label: string, settingKey?: string) {
    const container = doc.createElement("div");
    container.className = "biliscript-set-row";
    if (settingKey) container.dataset.settingKey = settingKey;
    if (tag === "input") container.classList.add("biliscript-set-row-stack");
    const caption = doc.createElement("label");
    caption.className = "biliscript-set-label";
    caption.textContent = label;
    caption.htmlFor = id;
    const field = doc.createElement(tag);
    field.className = "biliscript-set-" + tag;
    field.id = id;
    field.setAttribute("autocomplete", "off");
    container.append(caption, field);
    card.append(container);
    if (tag === "select" && isTagElement(field, "select")) {
      initCustomSelect(field);
    }
    return { container, caption, field };
  }

  function fill(select: HTMLSelectElement, options: [string, string][], value: string) {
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

  const platform = row("select", "ttsPlatform", "朗读平台", "tts.platform").field;
  const preset = row("select", "ttsPreset", "平台预设", "tts.preset");
  const name = row("input", "ttsName", "名称", "tts.name");
  const endpoint = row("input", "ttsEndpoint", "接口地址", "tts.endpoint");
  const model = row("input", "ttsModel", "模型", "tts.model");
  const voice = row("select", "ttsVoice", "音色", "tts.voice");
  const custom = row("input", "ttsCustomVoice", "音色", "tts.customVoice");
  const key = row("input", "ttsApiKey", "API Key", "tts.apiKey");
  key.field.type = "password";
  key.field.spellcheck = false;
  const keyLink = doc.createElement("a");
  keyLink.className = "biliscript-reading-mini-btn biliscript-set-inline-link";
  keyLink.target = "_blank";
  keyLink.rel = "noopener noreferrer";
  keyLink.textContent = "获取 Key ↗";
  const keyRow = doc.createElement("div");
  keyRow.className = "biliscript-set-inline-input";
  keyRow.append(key.field, keyLink);
  key.container.append(keyRow);
  const rate = row("select", "ttsRate", "语速", "tts.rate").field;
  const hint = doc.createElement("p");
  hint.className = "biliscript-set-hint";
  const buttons = doc.createElement("div");
  buttons.className = "biliscript-set-inline-input";
  const status = doc.createElement("p");
  status.id = "ttsStatus";
  status.className = "biliscript-set-status";
  status.setAttribute("role", "status");
  group.append(hint, buttons, status);

  function button(id: string, text: string, settingKey?: string) {
    const btn = doc.createElement("button");
    if (settingKey) btn.dataset.settingKey = settingKey; else btn.dataset.searchIgnore = "true";
    btn.type = "button";
    btn.className = "biliscript-reading-mini-btn";
    btn.textContent = text;
    btn.id = id;
    buttons.append(btn);
    return btn;
  }

  const volume = button("ttsVolume", "音量");
  const preview = button("ttsPreview", "试听", "tts.preview");
  const remove = button("ttsDelete", "删除");
  const save = button("ttsSave", "保存并使用");
  let current: TtsState;
  let selected: TtsProvider | undefined;
  let voices: ChatSpeechVoice[] = [];
  let playback: AbortController | undefined;
  let disposed = false;

  function notice(error: unknown) {
    status.textContent = error instanceof Error ? error.message : "语音设置操作失败，请重试。";
  }

  function stop() {
    if (!playback) return;
    playback.abort();
    playback = undefined;
    preview.textContent = "试听";
  }

  function showVoices() {
    const options = new Map<string, string>([["", "自动选择"]]);
    for (const item of voices) {
      if (item.voiceName) options.set(item.voiceName, item.voiceName + (item.remote ? "（在线）" : ""));
    }
    if (current.settings.voice && !options.has(current.settings.voice)) {
      options.set(current.settings.voice, current.settings.voice + "（当前不可用）");
    }
    fill(voice.field, [...options], current.settings.voice);
  }

  function showProvider() {
    stop();
    status.textContent = "";
    key.field.value = "";
    const entry = TTS_PRESETS.find(p => p.kind === selected?.kind);
    preset.container.hidden = platform.value !== "new";
    name.container.hidden = key.container.hidden = !selected;
    model.container.hidden = custom.container.hidden = entry?.kind !== "openai";
    voice.container.hidden = entry?.kind === "openai";
    endpoint.container.hidden = !entry || entry.kind === "gemini" || entry.kind === "mimo";
    remove.hidden = !selected || platform.value === "new";
    if (!selected || !entry) {
      showVoices();
      hint.textContent = "系统语音由浏览器提供。使用在线音色时，浏览器会将朗读文字发送给语音服务。";
      return;
    }
    const p = selected;
    name.field.value = p.name;
    endpoint.field.value = p.baseUrl;
    endpoint.caption.textContent = p.kind === "azure" ? "资源区域" : p.kind === "sambert" ? "业务空间 ID" : "接口地址";
    endpoint.field.placeholder = p.kind === "sambert" ? "留空使用北京通用地址" : entry.baseUrl;
    model.field.value = p.model;
    custom.field.value = p.voice;
    if (entry.voices.length) fill(voice.field, entry.voices.map(v => [v, v]), p.voice);
    keyLink.hidden = !entry.keyUrl;
    if (entry.keyUrl) {
      keyLink.href = entry.keyUrl;
      keyRow.append(keyLink);
    } else {
      keyLink.remove();
    }
    key.field.placeholder = current.saved.includes(p.id) ? "已保存，留空保留"
      : p.kind === "openai" ? "按需填写"
      : p.kind === "azure" ? "填写语音资源密钥"
      : p.kind === "sambert" ? "可复用百炼北京 Key" : "可复用官方 AI Key";
    hint.textContent = entry.quota + "。试听和朗读会将文字发送到该平台。";
  }

  function changeProvider() {
    if (platform.value === "new") {
      const entry = TTS_PRESETS.find(item => item.kind === preset.field.value);
      if (!entry) return;
      selected = { ...entry, id: crypto.randomUUID() };
    } else {
      selected = current.settings.providers.find(p => p.id === platform.value);
    }
    showProvider();
  }

  function refresh(next: TtsState) {
    if (disposed) return;
    current = next;
    const { providers, activeId, rate: speed } = next.settings;
    fill(platform, [
      ["", "系统语音"],
      ...providers.map((p): [string, string] => [p.id, p.name]),
      ["new", "＋ 添加平台"]
    ], activeId);
    fill(preset.field, TTS_PRESETS.map(p => [p.kind, p.name]), TTS_PRESETS[0]?.kind ?? "");
    const rates = Array.from({ length: 16 }, (_, i) => (i + 5) / 10);
    if (!rates.includes(speed)) rates.push(speed);
    fill(rate, rates.map(v => [String(v), v + "×"]), String(speed));
    changeProvider();
    busy(false);
  }

  async function draftProvider(): Promise<TtsDraft | undefined> {
    if (!selected) return;
    const provider = {
      id: selected.id, kind: selected.kind, name: name.field.value.trim(), baseUrl: endpoint.field.value.trim(), model: model.field.value.trim(),
      voice: selected.kind === "openai" ? custom.field.value.trim() : voice.field.value
    };
    validateTtsProvider(provider);
    const apiKey = key.field.value.trim();
    const permission = await requestProviderOriginsViaBackground(ttsOrigins(provider));
    if (!permission.ok) throw new Error(permission.error || "请授权语音平台域名后重试。");
    return { provider, apiKey };
  }

  function busy(value: boolean) {
    card.inert = value;
    save.disabled = remove.disabled = preview.disabled = value;
  }

  async function commit(deleting: boolean) {
    stop();
    busy(true);
    status.textContent = "";
    try {
      if (deleting && selected) {
        if (!await confirmDialog({ message: "删除朗读平台「" + selected.name + "」及其本机密钥？", confirmText: "删除", danger: true }) || disposed) return;
        refresh(await ttsSettingsRequest({ action: "delete", id: selected.id }));
        status.textContent = "已删除朗读平台";
      } else {
        const draft = await draftProvider();
        if (disposed) return;
        refresh(await ttsSettingsRequest({
          action: "save", rate: Number(rate.value), voice: draft ? current.settings.voice : voice.field.value,
          ...(draft ? { draft } : {})
        }));
        status.textContent = "已保存朗读设置";
      }
    } catch (error) {
      notice(error);
    } finally {
      if (!disposed) busy(false);
    }
  }

  async function listen() {
    if (playback) return stop();
    const controller = new AbortController();
    const { signal } = controller;
    playback = controller;
    preview.textContent = "停止";
    status.textContent = "";
    try {
      const draft = await draftProvider();
      if (signal.aborted) return;
      const speed = Number(rate.value);
      const gain = (state.settings?.speechVoiceVolume ?? 100) / 100;
      if (draft) {
        await previewCloud(draft, speed, { volume: gain, signal, onStart: () => {} });
      } else {
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => { engine.stop(); resolve(); }, { once: true });
          const options = {
            voiceName: voice.field.value, rate: speed, volume: gain,
            onEvent(event: { type: string }) {
              if (event.type === "error") reject(new Error("当前系统音色不可用，请换个音色后重试。"));
              if (["end", "interrupted", "cancelled"].includes(event.type)) resolve();
            }
          };
          void Promise.resolve(engine.speak(TTS_SAMPLE, options)).catch(reject);
        });
      }
    } catch (error) {
      if (!signal.aborted && !(error instanceof Error && error.name === "AbortError")) notice(error);
    } finally {
      if (playback === controller) {
        playback = undefined;
        preview.textContent = "试听";
      }
    }
  }

  platform.addEventListener("change", changeProvider);
  preset.field.addEventListener("change", changeProvider);
  card.addEventListener("input", stop);
  card.addEventListener("change", stop);
  volume.addEventListener("click", () => void openVolume());
  save.addEventListener("click", () => void commit(false));
  remove.addEventListener("click", () => void commit(true));
  preview.addEventListener("click", () => void listen());
  busy(true);
  void ttsSettingsRequest({ action: "read" }).then(refresh).catch(notice);
  void engine.getVoices().then(items => {
    voices = items;
    if (current && !selected && !disposed) showVoices();
  }).catch(() => {});
  return {
    dispose() {
      disposed = true;
      stop();
      engine.dispose?.();
      group.remove();
    }
  };
}
