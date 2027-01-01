import { validateBatchSummaryConfig, type BackgroundBatchPart } from "@biliscript/core/ai/batch-summary";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import { initCustomSelect, setCustomSelectState } from "@biliscript/reader/ui/custom-select";
import { MAX_ATTACHED_AT_MENTIONS } from "../../chat/at-mentions.js";
import { partKey, type CollectionExportFormat, type CollectionFailure } from "../../chat/background-batch-protocol.js";
import { COLLECTION_ACTIONS, type CollectionAction, type CollectionIntent } from "../../shared/collection-actions.js";
import type { createBackgroundBatchClient } from "./background-batch-client.js";
import { buildModelOptionValue, parseModelOptionValue, type ReaderChatModelPanel } from "./model-panel.js";
import { downloadCollection } from "./collection-download.js";

interface ReviewOptions {
  root: HTMLElement;
  intent: CollectionIntent;
  batch: ReturnType<typeof createBackgroundBatchClient>;
  models: ReaderChatModelPanel;
  defaultPrompt: string;
  signal: AbortSignal;
  ask(parts: BackgroundBatchPart[]): void;
}

const actions = new Map<CollectionAction, string>(COLLECTION_ACTIONS);

function exportFormat(action: CollectionAction, value: string): CollectionExportFormat {
  if (action === "notes") return "notes";
  if (value === "md" || value === "txt" || value === "srt" || value === "vtt") return value;
  throw new Error("请选择字幕格式。");
}

function renderParts(parts: BackgroundBatchPart[]) {
  const groups = new Map<string, BackgroundBatchPart[]>();
  for (const part of parts) {
    const group = groups.get(part.bvid);
    if (group) group.push(part);
    else groups.set(part.bvid, [part]);
  }
  return [...groups.values()].map(group => {
    const multi = group.length > 1;
    const first = group[0];
    if (!first) return "";
    const rows = group.map(part => {
      const title = (multi ? "P" + part.pageIndex + "  " : "") + part.title;
      const marker = part.blocked ? "受限" : part.existingSummaryId ? "已总结" : "";
      return `<label class="collection-part">
        <input type="checkbox" data-collection-part="${escapeHtml(partKey(part))}" ${part.blocked ? "disabled" : multi ? "" : "checked"}>
        <span title="${escapeHtml(title)}">${escapeHtml(title)}</span>
        ${marker ? `<small>${marker}</small>` : ""}
        <time>${formatClock(part.duration, { hours: "auto" })}</time>
      </label>`;
    }).join("");
    if (!multi) return rows;
    return `<details open><summary>${escapeHtml(first.videoTitle || first.bvid)} · ${group.length} P</summary>${rows}</details>`;
  }).join("");
}

function showFailures(host: HTMLElement, errors: CollectionFailure[]) {
  host.replaceChildren();
  host.hidden = !errors.length;
  if (!errors.length) return;
  const summary = host.ownerDocument.createElement("summary");
  summary.textContent = "未处理 " + errors.length + " 项，查看原因";
  host.append(summary);
  for (const item of errors) {
    const row = host.ownerDocument.createElement("div");
    row.textContent = item.bvid + " · " + item.reason;
    host.append(row);
  }
}

export async function reviewCollection({ root, intent, batch, models, defaultPrompt, signal, ask }: ReviewOptions) {
  const doc = root.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = "biliscript-collection-review";
  dialog.setAttribute("aria-label", "处理选中的视频");
  dialog.innerHTML = `
    <header><strong>已选视频</strong><button type="button" class="biliscript-reading-icon-btn" aria-label="关闭" data-close>
      ${renderUiIcon("close", { size: 16 })}</button></header>
    <div class="chat-batch-sources" role="group" aria-label="批量操作"></div>
    <div class="collection-selection" hidden>
      <label><input type="checkbox" data-all> 全选</label>
      <label data-filter><input type="checkbox" data-hide> 隐藏已有总结</label>
    </div>
    <div class="collection-parts"></div>
    <details class="collection-failures" hidden></details>
    <section data-summary hidden>
      <div class="collection-field">本次模型<select aria-label="本次模型" data-model></select></div>
      <div class="collection-field">已有总结<select aria-label="已有总结" data-policy>
        <option value="skip">跳过</option><option value="regenerate">保留并重新生成</option>
        <option value="overwrite">覆盖旧总结，保留追问</option>
      </select></div>
      <label><input type="checkbox" data-skip> 跳过无字幕视频</label>
      <details class="collection-prompt"><summary>${READING_CHEVRON_DOWN_ICON}<span>本次提示词</span></summary><textarea rows="3" aria-label="本次提示词"></textarea></details>
    </section>
    <div class="collection-field" data-subtitles hidden>字幕格式<select aria-label="字幕格式" data-format>
      <option value="md">Markdown</option><option value="srt">SRT</option>
      <option value="vtt">WebVTT</option><option value="txt">TXT</option>
    </select></div>
    <div role="status" data-collection-result></div>
    <footer><span data-count></span><button type="button" class="chat-batch-btn-primary" data-collection-submit disabled>读取中</button></footer>`;
  const el = <T extends HTMLElement = HTMLElement>(key: string) => {
    const found = dialog.querySelector<T>(key);
    if (!found) throw new Error("缺少片单控件 " + key);
    return found;
  };
  const submit = el<HTMLButtonElement>("[data-collection-submit]");
  const status = el("[data-collection-result]");
  const failures = el(".collection-failures");
  const picker = el(".collection-parts");
  const all = el<HTMLInputElement>("[data-all]");
  const hide = el<HTMLInputElement>("[data-hide]");
  const skip = el<HTMLInputElement>("[data-skip]");
  const policy = el<HTMLSelectElement>("[data-policy]");
  const model = el<HTMLSelectElement>("[data-model]");
  const prompt = el<HTMLTextAreaElement>("textarea");
  const format = el<HTMLSelectElement>("[data-format]");
  const scope = new AbortController();
  let action = intent.action;
  let processing = false;
  let loaded = false;
  let parts: BackgroundBatchPart[] = [];
  let checks: HTMLInputElement[] = [];
  let unavailable: CollectionFailure[] = [];
  const tabs = Array.from(actions, ([key, text]) => {
    const tab = doc.createElement("button");
    tab.type = "button";
    tab.dataset.collectionAction = key;
    tab.textContent = text;
    tab.addEventListener("click", () => { action = key; sync(); });
    el(".chat-batch-sources").append(tab);
    return tab;
  });
  function setModels() {
    for (const group of models.getProviderGroups()) {
      for (const name of group.models) {
        const opt = doc.createElement("option");
        opt.value = buildModelOptionValue(group.providerId, name);
        opt.textContent = name;
        opt.dataset.group = group.label;
        model.append(opt);
      }
    }
    model.value = models.getSelectedValue();
  }
  function selected() {
    return parts.filter((part, i) => !part.blocked && checks[i]?.checked && !checks[i].parentElement?.hidden);
  }
  function sync() {
    const summary = action === "summary";
    for (const tab of tabs) {
      tab.disabled = processing;
      tab.setAttribute("aria-pressed", String(tab.dataset.collectionAction === action));
    }
    el("[data-summary]").hidden = !summary;
    el("[data-filter]").hidden = !summary;
    el("[data-subtitles]").hidden = action !== "subtitles";
    el(".collection-selection").hidden = !parts.length;
    checks.forEach((check, i) => {
      if (check.parentElement) check.parentElement.hidden = Boolean(summary && hide.checked && parts[i]?.existingSummaryId);
      check.disabled = processing || !!parts[i]?.blocked;
    });
    for (const field of [model, policy, format]) setCustomSelectState(field, { disabled: processing });
    for (const field of [skip, hide, prompt]) field.disabled = processing;
    const picked = selected();
    const available = checks.filter(check => !check.disabled && !check.parentElement?.hidden);
    all.disabled = !available.length;
    all.checked = !!available.length && picked.length === available.length;
    all.indeterminate = picked.length > 0 && picked.length < available.length;
    const videos = new Set(picked.map(p => p.bvid)).size;
    const time = formatClock(picked.reduce((sum, part) => sum + part.duration, 0), { hours: "auto" });
    el("[data-count]").textContent = loaded ? `${videos} 个视频 · ${picked.length} 集 · ${time}` : "";
    const count = summary && policy.value === "skip" ? picked.filter(p => !p.existingSummaryId).length : picked.length;
    const over = action === "ask" && count > MAX_ATTACHED_AT_MENTIONS;
    submit.disabled = processing || !count || over || (summary && !model.value);
    submit.textContent = processing ? "处理中…" : summary ? `后台总结 ${count} 集` : actions.get(action) ?? "";
    if (!loaded) {
      status.textContent = `正在读取 ${intent.bvids.length} 个视频的分 P 和已有总结…`;
      return;
    }
    if (processing) {
      status.textContent = summary ? "正在提交任务…" : "正在整理导出内容…";
      return;
    }
    if (!parts.length) status.textContent = "没有可处理的视频。";
    else if (summary && !model.value) status.textContent = "请先选择模型，或在设置中配置 AI 平台。";
    else if (over) status.textContent = `一次最多引用 ${MAX_ATTACHED_AT_MENTIONS} 项，请减少选择。`;
    else if (summary && picked.length && !count) status.textContent = "所选分 P 已有总结。";
    else if (summary) status.textContent = skip.checked ? "总结可能产生费用。" : "总结和按需转写可能产生费用。";
    else if (action === "ask") status.textContent = "加入对话草稿，发送时读取视频。";
    else status.textContent = action === "notes" ? "合并本地已有的笔记和总结，不生成新内容。" : "仅读取已有字幕，多个文件打包为 ZIP。";
  }

  async function execute() {
    if (submit.disabled) return;
    const picked = selected();
    if (!picked.length) return;
    processing = true;
    sync();
    let message = "";
    try {
      if (action === "ask") {
        ask(picked);
        dialog.close();
        return;
      }
      if (action === "summary") {
        const config = validateBatchSummaryConfig({
          prompt: prompt.value, existingSummaryPolicy: policy.value, skipNoSubtitle: skip.checked
        }, defaultPrompt);
        await batch.startSelection(config, picked, parseModelOptionValue(model.value));
        dialog.close();
        return;
      }
      const type = exportFormat(action, format.value);
      const result = await batch.exportSelection(picked.map(partKey), type, scope.signal);
      if (scope.signal.aborted) return;
      showFailures(failures, [...unavailable, ...result.failures]);
      if (result.files.length) {
        downloadCollection(doc, result.files);
        message = `已导出 ${result.files.length} 个文件，请在浏览器下载记录中查看。`;
      } else {
        message = "没有可导出的内容，请查看未处理原因。";
      }
    } catch (error) {
      message = getErrorMessage(error);
    } finally {
      processing = false;
      if (dialog.open) {
        sync();
        status.textContent = message;
      }
    }
  }

  function dismiss() {
    scope.abort();
    dialog.close();
    dialog.remove();
    signal.removeEventListener("abort", dismiss);
  }
  el("[data-close]").addEventListener("click", dismiss);
  dialog.addEventListener("close", dismiss, { once: true });
  dialog.addEventListener("change", event => {
    if (event.target === all) {
      for (const check of checks) {
        if (!check.disabled && !check.parentElement?.hidden) check.checked = all.checked;
      }
    }
    sync();
  });
  submit.addEventListener("click", () => void execute());
  signal.addEventListener("abort", dismiss, { once: true });
  root.append(dialog);
  dialog.showModal();
  prompt.value = defaultPrompt;
  setModels();
  initCustomSelect(model);
  initCustomSelect(policy);
  initCustomSelect(format);
  sync();
  try {
    const result = await batch.loadSelection(intent.bvids, scope.signal);
    if (scope.signal.aborted) return;
    parts = result.parts;
    unavailable = result.failures;
    loaded = true;
    picker.innerHTML = renderParts(parts);
    checks = Array.from(picker.querySelectorAll<HTMLInputElement>("[data-collection-part]"));
    showFailures(failures, unavailable);
    sync();
  } catch (error) {
    if (!scope.signal.aborted) status.textContent = getErrorMessage(error);
  }
}
