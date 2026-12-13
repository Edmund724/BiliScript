import {
  ASR_AUTO_FALLBACK_LABELS,
  ASR_AUTO_FALLBACK_MODES,
  DEFAULT_SETTINGS,
  SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS,
  type KnownSettings
} from "@biliscript/core/settings/defaults";
import { normalizeAsrAutoFallback } from "@biliscript/core/settings/validators";
import { AI_THINKING_LEVEL_VALUES } from "@biliscript/core/settings/thinking-levels";
import type { ReaderProvider } from "@biliscript/reader/host/contracts";
import { dispatch } from "../plugins/reader.js";
import { providerEditor, providerAction, translationId, type Kind } from "./provider-editor.js";
import "./providers.css";

const titles = { ai: "AI 平台", asr: "语音识别", search: "联网搜索" };
const index = { id: DEFAULT_SETTINGS.subtitleTranslateProviderId, model: DEFAULT_SETTINGS.subtitleTranslateModel };

function enabled(p: ReaderProvider) {
  return p.enabled !== false;
}

function modelOptions(providers: ReaderProvider[]) {
  return providers.filter(enabled).flatMap(p =>
    [...new Set([p.model, ...(p.models ?? [])])].flatMap(model =>
      model ? [{ id: p.id, model, label: `${p.name} · ${model}` }] : []));
}

export function providerSettings(root: HTMLElement) {
  const content = document.createElement("div");
  content.className = "provider-settings";
  content.innerHTML = `
    <button type="button" data-import>导入桌面版 JSON</button>
    <input type="file" accept="application/json,.json" hidden>
    <output></output>
    <div></div>`;
  root.append(content);
  const notice = content.querySelector("output")!;
  const groups = content.querySelector("div")!;
  const file = content.querySelector("input")!;
  let editor: ReturnType<typeof providerEditor> | undefined;
  let settings: KnownSettings;
  let opener: HTMLButtonElement;
  const run = providerAction(content, notice);

  function close() {
    editor?.form.remove();
    editor = undefined;
    content.hidden = false;
    if (opener.isConnected) opener.focus();
  }

  function back() {
    if (!editor) return content.inert;
    if (editor.canClose()) close();
    return true;
  }

  async function updateSelection(kind: Kind, provider: ReaderProvider) {
    if (!enabled(provider)) return;
    const { id, model } = provider;
    if (id === translationId && model) {
      await dispatch("saveSettings", { subtitleTranslateProviderId: id, subtitleTranslateModel: model });
    } else if (kind === "ai" && model && (!settings.defaultModel || settings.defaultModel === id)) {
      await dispatch("saveSettings", { defaultModel: id, defaultAiModel: model });
    } else if (kind === "asr" && !settings.activeAsrProviderId) {
      await dispatch("saveSettings", { activeAsrProviderId: id });
    }
  }

  function edit(kind: Kind, button: HTMLButtonElement, records: ReaderProvider[], item?: ReaderProvider) {
    void run("正在读取平台…", "无法读取平台预设，请重试。", async () => {
      const presets = item ? [] : (await dispatch("listPresets", kind))
        .filter(p => p.id !== translationId || !records.some(r => r.id === translationId));
      opener = button;
      editor = providerEditor({
        kind, presets, ...(item ? { item } : {}),
        cancel: back,
        async save(provider) {
          const current = await dispatch("listProviders", kind);
          const next = current.slice();
          const at = next.findIndex(p => p.id === provider.id);
          if (at < 0) next.push(provider);
          else next[at] = provider;
          await dispatch("saveProviders", kind, next);
          close();
          await run("正在更新设置…", "平台已保存，请重新打开设置确认默认选项。", async () => {
            await updateSelection(kind, provider);
            await refresh("平台已保存。");
          });
        },
        async remove(id) {
          await dispatch("deleteProvider", kind, id);
          close();
          await run("正在更新设置…", "平台已删除，请重新打开设置。", () => refresh("平台已删除。"));
        }
      });
      content.hidden = true;
      notice.textContent = "";
      root.append(editor.form);
      editor.form.querySelector<HTMLElement>("label:not([hidden]) > *")?.focus();
    });
  }

  function select<T>(section: HTMLElement, title: string, values: T[], label: (v: T) => string,
    active: (v: T) => boolean, patch: (v: T) => Partial<KnownSettings>) {
    const row = document.createElement("label");
    const control = document.createElement("select");
    control.replaceChildren(...values.map((v, i) => new Option(label(v), String(i))));
    let selected = values.findIndex(active);
    if (selected < 0) selected = 0;
    control.selectedIndex = selected;
    control.onchange = () => {
      const next = control.selectedIndex;
      const changes = patch(values[next]!);
      void run("正在保存…", `无法保存${title}，请重试。`, async () => {
        try {
          await dispatch("saveSettings", changes);
          Object.assign(settings, changes);
          selected = next;
          notice.textContent = `已更新${title}。`;
        } finally {
          control.selectedIndex = selected;
        }
      });
    };
    row.append(title, control);
    section.append(row);
  }

  function group(kind: Kind, providers: ReaderProvider[]) {
    const section = document.createElement("section");
    const title = document.createElement("h2");
    title.textContent = titles[kind];
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "添加";
    add.setAttribute("aria-label", `添加${titles[kind]}`);
    add.onclick = () => edit(kind, add, providers);
    title.append(add);
    section.append(title);
    for (const p of providers) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = p.name;
      const state = document.createElement("small");
      state.textContent = !enabled(p) ? "已停用" : p.hasSavedKey ? "已配置" : p.requiresKey ? "缺少密钥" : "编辑";
      button.append(state);
      button.onclick = () => edit(kind, button, providers, p);
      section.append(button);
    }
    groups.append(section);
    return section;
  }

  async function refresh(message: string) {
    const [current, ai, asr, search] = await Promise.all([
      dispatch("getSettings"), dispatch("listProviders", "ai"),
      dispatch("listProviders", "asr"), dispatch("listProviders", "search")
    ]);
    settings = current;
    groups.replaceChildren();
    const models = modelOptions(ai);
    const chat = models.filter(p => p.id !== translationId);
    const aiGroup = group("ai", ai);
    if (chat.length) {
      select(aiGroup, "默认模型", chat, v => v.label,
        v => v.id === settings.defaultModel && v.model === settings.defaultAiModel,
        v => ({ defaultModel: v.id, defaultAiModel: v.model }));
    }
    select(aiGroup, "思考强度", [...AI_THINKING_LEVEL_VALUES], v => v === "default" ? "跟随模型" : v === "off" ? "关闭" : v,
      v => v === settings.aiThinkingLevel, v => ({ aiThinkingLevel: v }));
    select(aiGroup, "概览包含热评", [false, true], v => v ? "开启" : "关闭", v => v === settings.summaryIncludeComments,
      v => ({ summaryIncludeComments: v }));
    select(aiGroup, "概览包含弹幕", [false, true], v => v ? "开启" : "关闭", v => v === settings.summaryIncludeDanmaku,
      v => ({ summaryIncludeDanmaku: v }));
    select(aiGroup, "字幕翻译", [{ ...index, label: "Index-Translate（免密钥）" }, ...models], v => v.label,
      v => v.id === settings.subtitleTranslateProviderId && v.model === settings.subtitleTranslateModel,
      v => ({ subtitleTranslateProviderId: v.id, subtitleTranslateModel: v.model }));
    select(aiGroup, "断句策略", [...SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS], v => v.label,
      v => v.value === settings.subtitleSegmentationStrategy,
      v => ({ subtitleSegmentationStrategy: v.value }));
    const asrGroup = group("asr", asr);
    if (asr.some(enabled)) {
      select(asrGroup, "语音平台", asr.filter(enabled), v => v.name, v => v.id === settings.activeAsrProviderId,
        v => ({ activeAsrProviderId: v.id }));
    }
    select(
      asrGroup,
      "无字幕语音转写",
      [...ASR_AUTO_FALLBACK_MODES],
      v => ASR_AUTO_FALLBACK_LABELS[v],
      v => v === normalizeAsrAutoFallback(settings.asrAutoFallback),
      v => ({ asrAutoFallback: v })
    );
    const searchGroup = group("search", search);
    select(searchGroup, "联网搜索", [false, true], v => v ? "开启" : "关闭", v => v === settings.webSearchEnabled,
      v => ({ webSearchEnabled: v }));
    if (search.some(enabled)) {
      select(searchGroup, "搜索平台", [{ id: "", name: "自动选择" }, ...search.filter(enabled)], v => v.name,
        v => v.id === settings.activeSearchProviderId, v => ({ activeSearchProviderId: v.id }));
    }
    notice.textContent = message;
  }

  content.querySelector("button")!.onclick = () => file.click();
  file.onchange = () => {
    const selected = file.files?.[0];
    file.value = "";
    if (!selected) return;
    if (selected.size > 1024 * 1024) {
      notice.textContent = "文件过大，请选择不超过 1 MiB 的桌面版 JSON 配置。";
      return;
    }
    if (!confirm("导入会更新同名配置和匹配的平台密钥，请确认文件来源可信。继续导入？")) return;
    void run("正在导入…", "导入失败，请检查文件是否为桌面版导出的 JSON 配置。", async () => {
      await dispatch("importSettings", await selected.text());
      await refresh("配置已导入。");
    });
  };
  void run("正在读取设置…", "无法读取设置，请重新打开配置页。", () => refresh(""));
  return { back, canLeave: () => !content.inert && (!editor || editor.canClose()) };
}
