import { isHtmlElement } from "../shared/cross-doc.js";
import { HOST_INVALID_ORIGIN_HINT, toPermissionMatchPattern } from "../core/host-permissions.js";
import { stripNetworkErrorPrefix } from "../core/provider-store.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { escapeHtml } from "../shared/string-utils.js";
import type { CatalogModelMeta } from "../ai/model-catalog.js";
import { testAiProviderConnection } from "../ai/provider-test.js";
import { renderUiIcon } from "./icon-registry.js";
import { loadModelCatalog, loadedModelCatalog } from "./lazy-model-catalog.js";
import { KEY_RECONFIRM_MESSAGE } from "./provider-editor-projection.js";
import type { ProviderEditorSession } from "./provider-editor-session.js";
import { PROVIDER_FAMILY_ROWS } from "./provider-family.js";

const catalogErrorOwnerBySession = new WeakMap<ProviderEditorSession, HTMLElement>();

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

export function showCatalogError(session: ProviderEditorSession, message: string): void {
  catalogErrorOwnerBySession.delete(session);
  const error = session.getDialog()?.querySelector<HTMLElement>(".provider-editor-catalog-error");
  if (!error) return;
  error.hidden = !message;
  error.textContent = message;
}

function showModelTestCatalogError(session: ProviderEditorSession, row: HTMLElement, message: string): void {
  showCatalogError(session, message);
  if (message) {
    catalogErrorOwnerBySession.set(session, row);
  }
}

function clearOwnedCatalogError(session: ProviderEditorSession, row: HTMLElement): void {
  if (catalogErrorOwnerBySession.get(session) === row) {
    showCatalogError(session, "");
  }
}

function formatModelTestError(raw: unknown, fallback = "未知错误"): string {
  const text = (typeof raw === "string" ? raw : readErrorMessage(raw, fallback)).trim();
  const stripped = stripNetworkErrorPrefix(text);
  return stripped || fallback;
}

export function isModelRowTestable(session: ProviderEditorSession, modelId: string): boolean {
  if (session.kind !== "ai") return false;
  if (!modelId.trim()) return false;
  if (!session.draft.baseUrl.trim()) return false;
  const family = PROVIDER_FAMILY_ROWS.ai;
  const preset = family.resolvePreset(session.presets, session.draft.presetId);
  const keyRequired = family.editor.isKeyRequired(preset);
  if (!keyRequired) return true;
  if (session.draft.apiKey.trim()) return true;
  return session.resolveKeyReconfirm().effectiveHasSavedKey;
}

function resolveRowModelId(session: ProviderEditorSession, row: HTMLElement, explicitModelId?: string): string {
  if (explicitModelId !== undefined) return explicitModelId;
  const list = row.closest<HTMLElement>(".provider-editor-model-list");
  if (list) {
    const index = Array.from(list.children).indexOf(row);
    if (index >= 0 && index < session.draft.models.length) {
      return String(session.draft.models[index] ?? "");
    }
  }
  return row.querySelector<HTMLInputElement>(".provider-editor-model-id")?.value ?? "";
}

export function syncModelRowTestButtonDisabled(
  session: ProviderEditorSession,
  row: HTMLElement,
  modelId?: string
): void {
  if (session.kind !== "ai") return;
  const button = row.querySelector<HTMLButtonElement>(".provider-editor-model-test");
  if (!button) return;
  const isLoading = row.querySelector<HTMLElement>(".provider-editor-model-result")?.dataset.state === "loading";
  const resolvedModelId = resolveRowModelId(session, row, modelId);
  button.disabled = session.isActionBusy() || isLoading || !isModelRowTestable(session, resolvedModelId);
}

export function syncModelTestButtonsDisabled(session: ProviderEditorSession): void {
  if (session.kind !== "ai") return;
  const list = session.getDialog()?.querySelector<HTMLElement>(".provider-editor-model-list");
  if (!list) return;
  Array.from(list.children).forEach((child, index) => {
    if (isHtmlElement(child) && child.classList.contains("provider-editor-model-row")) {
      syncModelRowTestButtonDisabled(session, child, String(session.draft.models[index] ?? ""));
    }
  });
}

function resetRowResultDom(row: HTMLElement): void {
  row.dataset.testToken = String((Number(row.dataset.testToken) || 0) + 1);
  delete row.dataset.testState;
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  if (!result) return;
  result.hidden = true;
  result.dataset.state = "idle";
  result.title = "";
  result.removeAttribute("aria-label");
  delete result.dataset.unsaved;
}

export function resetModelRowTestState(session: ProviderEditorSession, row: HTMLElement): void {
  if (session.kind !== "ai") return;
  resetRowResultDom(row);
  clearOwnedCatalogError(session, row);
  syncModelRowTestButtonDisabled(session, row);
}

export function resetAllModelRowTestStates(session: ProviderEditorSession): void {
  if (session.kind !== "ai") return;
  const list = session.getDialog()?.querySelector<HTMLElement>(".provider-editor-model-list");
  if (list) {
    for (const child of Array.from(list.children)) {
      if (isHtmlElement(child) && child.classList.contains("provider-editor-model-row")) {
        resetRowResultDom(child);
      }
    }
  }
  showCatalogError(session, "");
  syncModelTestButtonsDisabled(session);
}

export function onModelRowRemoved(session: ProviderEditorSession, row: HTMLElement | null): void {
  if (!row || session.kind !== "ai") return;
  clearOwnedCatalogError(session, row);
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

export function refreshModelCatalogMeta(session: ProviderEditorSession): void {
  const catalog = loadedModelCatalog();
  const presetId = session.draft.presetId;
  const baseUrl = session.draft.baseUrl.trim();
  const modelList = session.getDialog()?.querySelector<HTMLElement>(".provider-editor-model-list");
  const modelRows = modelList ? Array.from(modelList.children) : [];
  session.host.querySelectorAll<HTMLElement>("[data-model-meta]").forEach((slot) => {
    const row = slot.closest<HTMLElement>(".provider-editor-model-row, .provider-editor-fetch-item");
    let modelId = "";
    if (row?.classList.contains("provider-editor-model-row")) {
      const index = modelRows.indexOf(row);
      modelId = index >= 0 ? String(session.draft.models[index] ?? "").trim() : "";
    } else {
      modelId = row?.dataset.modelId || "";
    }
    fillMetaSlot(slot, catalog && modelId ? catalog.lookupCatalogMeta(presetId, baseUrl, modelId) : null);
  });
}

export function primeModelCatalogMeta(session: ProviderEditorSession): void {
  if (loadedModelCatalog()) {
    refreshModelCatalogMeta(session);
    return;
  }
  void session.runIfCurrent(
    () => loadModelCatalog(),
    {
      ok: () => {
        refreshModelCatalogMeta(session);
      },
      fail: () => {}
    }
  );
}

export function runModelTest(session: ProviderEditorSession, row: HTMLElement | null): Promise<void> {
  if (!row || session.kind !== "ai" || session.isActionBusy()) return Promise.resolve();
  const dirtyDraft = session.isDirty();
  const result = row.querySelector<HTMLElement>(".provider-editor-model-result");
  const button = row.querySelector<HTMLButtonElement>(".provider-editor-model-test");
  const clearResultMeta = (): void => {
    if (!result) return;
    delete result.dataset.unsaved;
  };
  const list = row.closest<HTMLElement>(".provider-editor-model-list");
  const index = list ? Array.from(list.children).indexOf(row) : -1;
  const model = String(session.draft.models[index] ?? "").trim();
  const baseUrl = session.draft.baseUrl.trim();
  const fail = (titleText: string, catalogText = titleText): void => {
    row.dataset.testState = "error";
    if (result) {
      result.hidden = false;
      result.dataset.state = "error";
      result.title = titleText;
      result.setAttribute("aria-label", titleText);
      clearResultMeta();
    }
    showModelTestCatalogError(session, row, catalogText);
  };
  if (!model) {
    fail("请先填写模型 ID");
    syncModelRowTestButtonDisabled(session, row, model);
    return Promise.resolve();
  }
  if (!baseUrl) {
    fail("请先填写 API 地址");
    syncModelRowTestButtonDisabled(session, row, model);
    return Promise.resolve();
  }
  if (!toPermissionMatchPattern(baseUrl)) {
    fail(HOST_INVALID_ORIGIN_HINT, HOST_INVALID_ORIGIN_HINT);
    syncModelRowTestButtonDisabled(session, row, model);
    return Promise.resolve();
  }
  const protocol = session.draft.protocol;
  const presetId = session.draft.presetId;
  const apiKey = session.draft.apiKey.trim();
  const family = PROVIDER_FAMILY_ROWS.ai;
  const preset = family.resolvePreset(session.presets, presetId);
  const keyRequired = family.editor.isKeyRequired(preset);
  const reconfirm = session.resolveKeyReconfirm();
  if (!apiKey && reconfirm.required) {
    fail(KEY_RECONFIRM_MESSAGE);
    syncModelRowTestButtonDisabled(session, row, model);
    return Promise.resolve();
  }
  if (keyRequired && !apiKey && !reconfirm.effectiveHasSavedKey) {
    fail("请先填写 API Key");
    syncModelRowTestButtonDisabled(session, row, model);
    return Promise.resolve();
  }
  clearOwnedCatalogError(session, row);
  const token = (Number(row.dataset.testToken) || 0) + 1;
  row.dataset.testToken = String(token);
  row.dataset.testState = "loading";
  if (result) {
    result.hidden = false;
    result.dataset.state = "loading";
    result.title = "";
    result.removeAttribute("aria-label");
    clearResultMeta();
  }
  if (button) {
    button.disabled = true;
  }
  let probeStartedAt = 0;
  return session.runWithOriginPreflight(
    [baseUrl],
    () => {
      probeStartedAt = Date.now();
      return testAiProviderConnection({
        providerId: reconfirm.remoteProviderId,
        baseUrl,
        apiKey,
        model,
        protocol,
        presetId
      });
    },
    {
      alive: () => row.isConnected,
      workAlive: () => Number(row.dataset.testToken) === token,
      denied: (error) => {
        const detail = formatModelTestError(error, "未取得该平台域名权限，无法测试连接");
        fail(detail, detail);
        syncModelRowTestButtonDisabled(session, row);
      },
      ok: (resp) => {
        const elapsedMs = Math.max(0, Math.round(Date.now() - probeStartedAt));
        if (resp?.ok) {
          row.dataset.testState = "ok";
          if (result) {
            result.hidden = false;
            result.dataset.state = "ok";
            const label = dirtyDraft
              ? `连通 · ${elapsedMs}ms（当前表单未保存）`
              : `连通 · ${elapsedMs}ms`;
            if (dirtyDraft) {
              result.dataset.unsaved = "true";
            } else {
              delete result.dataset.unsaved;
            }
            result.title = label;
            result.setAttribute("aria-label", label);
          }
          clearOwnedCatalogError(session, row);
        } else {
          const detail = formatModelTestError(resp?.error, "未知错误");
          fail(`失败：${detail}`, `${model}：${detail}`);
        }
        syncModelRowTestButtonDisabled(session, row);
      },
      fail: (error) => {
        const detail = formatModelTestError(error, "未知错误");
        fail(`失败：${detail}`, `${model}：${detail}`);
        syncModelRowTestButtonDisabled(session, row);
      }
    }
  );
}
