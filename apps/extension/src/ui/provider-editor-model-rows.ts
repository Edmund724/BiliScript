import { isHtmlElement } from "@biliscript/reader/shared/cross-doc";
import { stripNetworkErrorPrefix } from "../core/provider-store.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import type { CatalogModelMeta } from "@biliscript/core/ai/model-catalog";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { loadedModelCatalog } from "@biliscript/reader/ui/lazy-model-catalog";
import type { EditorDraftView } from "./provider-editor-projection.js";
import { PROVIDER_FAMILY_ROWS, type ProviderEditorKind } from "./provider-family.js";
import type { ProviderRowPreset } from "./provider-row.js";

export function modelRowHtml(value: string): string {
  return `
    <div class="provider-editor-model-row">
      <input class="provider-editor-model-id" type="text" placeholder="模型 ID（如 gpt-4o-mini）" value="${escapeHtml(value)}" />
      <span class="provider-editor-model-meta" data-model-meta hidden></span>
      <span class="provider-editor-model-result" data-state="idle" hidden></span>
      <button type="button" class="provider-editor-model-test" data-provider-editor-action="test-model" title="用该行模型 ID 测试连通性">测试</button>
      <button type="button" class="provider-editor-model-remove" data-provider-editor-action="remove-model" aria-label="删除该模型" title="删除该模型">
        ${renderUiIcon("trash")}
      </button>
    </div>`;
}

export function formatModelTestError(raw: unknown, fallback = "未知错误"): string {
  const text = (typeof raw === "string" ? raw : readErrorMessage(raw, fallback)).trim();
  const stripped = stripNetworkErrorPrefix(text);
  return stripped || fallback;
}

export function isModelRowTestable(params: {
  kind: ProviderEditorKind;
  draft: EditorDraftView;
  presets: readonly ProviderRowPreset[];
  effectiveHasSavedKey: boolean;
  modelId: string;
}): boolean {
  if (params.kind !== "ai") return false;
  if (!params.modelId.trim()) return false;
  if (!params.draft.baseUrl.trim()) return false;
  const family = PROVIDER_FAMILY_ROWS.ai;
  const preset = family.resolvePreset(params.presets, params.draft.presetId);
  const keyRequired = family.editor.isKeyRequired(preset);
  if (!keyRequired) return true;
  if (params.draft.apiKey.trim()) return true;
  return params.effectiveHasSavedKey;
}

export function resolveRowModelId(
  draftModels: readonly string[],
  row: HTMLElement,
  explicitModelId?: string
): string {
  if (explicitModelId !== undefined) return explicitModelId;
  const list = row.closest<HTMLElement>(".provider-editor-model-list");
  if (list) {
    const index = Array.from(list.children).indexOf(row);
    if (index >= 0 && index < draftModels.length) {
      return String(draftModels[index] ?? "");
    }
  }
  return row.querySelector<HTMLInputElement>(".provider-editor-model-id")?.value ?? "";
}

export function syncModelRowTestButtonDom(
  row: HTMLElement,
  params: {
    actionBusy: boolean;
    testable: boolean;
  }
): void {
  const button = row.querySelector<HTMLButtonElement>(".provider-editor-model-test");
  if (!button) return;
  const isLoading = row.querySelector<HTMLElement>(".provider-editor-model-result")?.dataset.state === "loading";
  button.disabled = params.actionBusy || isLoading || !params.testable;
  if (isLoading) {
    button.setAttribute("aria-busy", "true");
  } else {
    button.removeAttribute("aria-busy");
  }
}

export function resetModelRowResultDom(row: HTMLElement): void {
  row.dataset.testToken = String((Number(row.dataset.testToken) || 0) + 1);
  delete row.dataset.testState;
  row.querySelector<HTMLButtonElement>(".provider-editor-model-test")?.removeAttribute("aria-busy");
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  if (!result) return;
  result.hidden = true;
  result.dataset.state = "idle";
  result.title = "";
  result.removeAttribute("aria-label");
  delete result.dataset.unsaved;
}

export function resetAllModelRowResultDoms(dialog: HTMLElement | null): void {
  const list = dialog?.querySelector<HTMLElement>(".provider-editor-model-list");
  if (!list) return;
  for (const child of Array.from(list.children)) {
    if (isHtmlElement(child) && child.classList.contains("provider-editor-model-row")) {
      resetModelRowResultDom(child);
    }
  }
}

export function applyModelRowTestLoadingDom(row: HTMLElement): number {
  const token = (Number(row.dataset.testToken) || 0) + 1;
  row.dataset.testToken = String(token);
  row.dataset.testState = "loading";
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  if (result) {
    result.hidden = false;
    result.dataset.state = "loading";
    result.title = "";
    result.removeAttribute("aria-label");
    delete result.dataset.unsaved;
  }
  const button = row.querySelector<HTMLButtonElement>(".provider-editor-model-test");
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }
  return token;
}

export function applyModelRowTestOkDom(row: HTMLElement, elapsedMs: number, dirtyDraft: boolean): void {
  row.dataset.testState = "ok";
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  if (!result) return;
  result.hidden = false;
  result.dataset.state = "ok";
  const label = dirtyDraft ? `连通 · ${elapsedMs}ms（当前表单未保存）` : `连通 · ${elapsedMs}ms`;
  if (dirtyDraft) {
    result.dataset.unsaved = "true";
  } else {
    delete result.dataset.unsaved;
  }
  result.title = label;
  result.setAttribute("aria-label", label);
}

export function applyModelRowTestErrorDom(row: HTMLElement, titleText: string): void {
  row.dataset.testState = "error";
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  if (!result) return;
  result.hidden = false;
  result.dataset.state = "error";
  result.title = titleText;
  result.setAttribute("aria-label", titleText);
  delete result.dataset.unsaved;
}

function formatContextWindow(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return "";
  }
  if (tokens >= 1_000_000) {
    return `${Math.round(tokens / 100_000) / 10}M`;
  }
  return `${Math.round(tokens / 1000)}K`;
}

function modelMetaHtml(meta: CatalogModelMeta): string {
  const parts: string[] = [];
  const window = formatContextWindow(meta.contextWindow);
  if (window) {
    parts.push(`<span class="provider-editor-model-window">${escapeHtml(window)}</span>`);
  }
  if (meta.reasoning) {
    parts.push('<span class="provider-editor-model-badge">思考</span>');
  }
  if (meta.input.includes("image")) {
    parts.push('<span class="provider-editor-model-badge">图片</span>');
  }
  return parts.join("");
}

function modelMetaTitle(
  meta: CatalogModelMeta,
  source: { source: string; contentHash: string } | null
): string {
  const contextText = formatContextWindow(meta.contextWindow);
  const outputText = formatContextWindow(meta.maxTokens);
  const parts = [meta.name];
  if (contextText) {
    parts.push(`上下文 ${contextText}`);
  }
  if (outputText) {
    parts.push(`输出上限 ${outputText}`);
  }
  parts.push(
    meta.reasoning ? "支持思考" : "不支持思考",
    meta.input.includes("image") ? "支持图片" : "仅文本输入"
  );
  if (source) {
    parts.push(`目录 ${source.source} ${source.contentHash}`);
  }
  return parts.join(" · ");
}

function fillMetaSlot(slot: HTMLElement, meta: CatalogModelMeta | null): void {
  const html = meta ? modelMetaHtml(meta) : "";
  slot.hidden = !html;
  slot.innerHTML = html;
  if (meta && html) {
    slot.title = modelMetaTitle(meta, loadedModelCatalog()?.UPSTREAM_CATALOG_SOURCE ?? null);
  } else {
    slot.removeAttribute("title");
  }
}

export function refreshModelCatalogMetaDom(
  host: HTMLElement,
  dialog: HTMLElement | null,
  params: {
    presetId: string;
    baseUrl: string;
    models: readonly string[];
  }
): void {
  const catalog = loadedModelCatalog();
  const baseUrl = params.baseUrl.trim();
  const modelList = dialog?.querySelector<HTMLElement>(".provider-editor-model-list");
  const modelRows = modelList ? Array.from(modelList.children) : [];
  host.querySelectorAll<HTMLElement>("[data-model-meta]").forEach((slot) => {
    const row = slot.closest<HTMLElement>(".provider-editor-model-row, .provider-editor-fetch-item");
    let modelId = "";
    if (row?.classList.contains("provider-editor-model-row")) {
      const index = modelRows.indexOf(row);
      modelId = index >= 0 ? String(params.models[index] ?? "").trim() : "";
    } else {
      modelId = row?.dataset.modelId || "";
    }
    fillMetaSlot(slot, catalog && modelId ? catalog.lookupCatalogMeta(params.presetId, baseUrl, modelId) : null);
  });
}
