import { isHtmlElement, resolveCreationDocument } from "../shared/cross-doc.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { confirmDialog } from "./confirm-dialog.js";
import {
  animateFlipEnter,
  animateFlipExit,
  captureFlipSnapshot,
  captureKeyedFlipSnapshot
} from "./flip-motion.js";
import { renderUiIcon } from "./icon-registry.js";
import type { AsrPresetModelAnnotation, SearchProviderAccess } from "@biliscript/core/settings/presets";
import type { AiCredentialStatus } from "@biliscript/core/settings/ai-credential-reference";

export type ProviderRowElement = HTMLElement;

export interface ProviderRowItem {
  id?: string;
  presetId?: string;
  name?: string;
  baseUrl?: string;
  model?: string;
  models?: string[];
  type?: string;
  mcpServerName?: string;
  mcpToolName?: string;
  requiresKey?: boolean;
  enabled?: boolean;
  apiKey?: string;
  hasSavedKey?: boolean;
  tencentAppId?: string;
  statusNote?: string;
  credentialStatus?: AiCredentialStatus;
  credentialSource?: string;
  protocol?: string;
  liveGeminiNativeSearch?: boolean;
  voiceId?: string;
  supportsTimestamps?: boolean;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
}

export interface ProviderRowPreset {
  id: string;
  name: string;
  baseUrl: string;
  model?: string;
  type?: string;
  requiresKey?: boolean;
  supportsTimestamps?: boolean;
  note?: string;
  modelOptions?: readonly string[];
  modelAnnotations?: Readonly<Record<string, AsrPresetModelAnnotation>>;
  access?: SearchProviderAccess;
  credentialMode?: string;
  protocol?: string;
  protocolBaseUrls?: Record<string, string>;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
  supportsStreaming?: boolean;
}

export type ProviderRowShowStatus = (
  node: HTMLElement | null | undefined,
  text: string,
  isError?: boolean
) => void;

export interface ProviderRowVirtualRow {
  id: string;
  label: string;
  hint?: string;
  title?: string;
}

export interface CreateProviderRowConfig {
  rowClass: string;
  editClass: string;
  removeClass: string;
  idPrefix: string;
  resolvePreset: (presets: readonly ProviderRowPreset[], presetId: string) => ProviderRowPreset | null;
  displayName: (item: ProviderRowItem, preset: ProviderRowPreset | null) => string;
  displayModel: (item: ProviderRowItem, preset: ProviderRowPreset | null) => string;
  resolveBadge?: (preset: ProviderRowPreset | null, hasSavedKey: boolean, item?: ProviderRowItem) => string;
  dragHandleClass?: string;
  virtualRow?: ProviderRowVirtualRow;
  buildTailFields?: (ctx: { id: string; isActive: boolean }) => string;
  wireTailExtras?: (row: ProviderRowElement, ctx: { listNode: HTMLElement }) => void;
  onRowEdit: (row: ProviderRowElement) => void;
  onRowDelete: (target: { id: string; baseUrl: string }) => Promise<{ ok: boolean; error?: string }>;
  getConfirmMountHost?: () => HTMLElement | null;
}

export type ActiveRadioChangeHandler = (
  activeId: string,
  meta: { pending: boolean; rolledBack: boolean }
) => void;

export type ProviderRowErrorHandler = (message: string) => void;

export interface ProviderRowController {
  generateId: () => string;
  render: (
    listNode: HTMLElement,
    emptyNode: HTMLElement,
    items: unknown,
    addOptions?: { presets?: readonly ProviderRowPreset[]; activeId?: string }
  ) => ProviderRowItem[];
  updateEmptyState: (listNode: HTMLElement, emptyNode: HTMLElement) => void;
  setErrorHandler: (handler: ProviderRowErrorHandler) => void;
}

export interface ActiveRadioTailConfig {
  classPrefix: string;
  title: string;
  settingsKey: string;
  buildSaveSettings?: (providerId: string, prevActiveId: string) => Record<string, unknown>;
}

export interface ActiveRadioTail {
  buildTailFields: (ctx: { id: string; isActive: boolean }) => string;
  wireTailExtras: (row: ProviderRowElement, ctx: { listNode: HTMLElement }) => void;
  setActive: (listNode: HTMLElement, activeId: string) => void;
  getActiveId: (listNode: HTMLElement) => string;
  syncRendered: (listNode: HTMLElement) => void;
  setErrorHandler: (handler: ProviderRowErrorHandler) => void;
  setActiveChangeHandler: (handler: ActiveRadioChangeHandler) => void;
}

export function buildActiveRadioTail({
  classPrefix,
  title,
  settingsKey,
  buildSaveSettings
}: ActiveRadioTailConfig, saveSettings: (settings: Record<string, unknown>) => Promise<{ ok?: boolean; error?: string }>): ActiveRadioTail {
  const radioClass = `${classPrefix}-provider-active-radio`;
  const rowClass = `${classPrefix}-provider-row`;
  let onError: ProviderRowErrorHandler = () => {};
  let onActiveChange: ActiveRadioChangeHandler = () => {};
  const lastActiveByList = new WeakMap<HTMLElement, string>();
  const requestSeqByList = new WeakMap<HTMLElement, number>();

  function buildTailFields({ isActive }: { id: string; isActive: boolean }): string {
    return `
    <label class="${classPrefix}-provider-active" title="${title}">
      <input class="${radioClass}" type="radio" name="${classPrefix}ActiveProvider" ${isActive ? "checked" : ""} />
      选用
    </label>`;
  }

  function wireTailExtras(row: ProviderRowElement, { listNode }: { listNode: HTMLElement }): void {
    const radio = row.querySelector<HTMLInputElement>(`.${radioClass}`);
    radio?.addEventListener("change", async () => {
      if (!radio.checked) return;
      const providerId = row.dataset.providerId || "";
      const prevActiveId = lastActiveByList.get(listNode) ?? "";
      const reqId = (requestSeqByList.get(listNode) ?? 0) + 1;
      requestSeqByList.set(listNode, reqId);
      onActiveChange(providerId, { pending: true, rolledBack: false });
      try {
        const savePayload = buildSaveSettings
          ? buildSaveSettings(providerId, prevActiveId)
          : { [settingsKey]: providerId };
        const resp = await saveSettings(savePayload);
        if (requestSeqByList.get(listNode) !== reqId) return;
        if (!resp?.ok) {
          const respError =
            resp && typeof resp === "object" && "error" in resp && typeof resp.error === "string"
              ? resp.error
              : "";
          throw new Error(respError || "保存选用平台失败");
        }
        setActive(listNode, providerId);
        onActiveChange(providerId, { pending: false, rolledBack: false });
      } catch (error) {
        if (requestSeqByList.get(listNode) !== reqId) return;
        setActive(listNode, prevActiveId);
        onError(readErrorMessage(error, "保存选用平台失败"));
        onActiveChange(prevActiveId, { pending: false, rolledBack: true });
      }
    });
  }

  function setActive(listNode: HTMLElement, activeId: string): void {
    const target = String(activeId || "");
    listNode.querySelectorAll<HTMLInputElement>(`.${radioClass}`).forEach((radio) => {
      const row = radio.closest<HTMLElement>(`.${rowClass}`);
      radio.checked = Boolean(row && row.dataset.providerId === target);
    });
    lastActiveByList.set(listNode, getActiveId(listNode));
  }

  function getActiveId(listNode: HTMLElement): string {
    const checked = listNode.querySelector<HTMLInputElement>(`.${radioClass}:checked`);
    const row = checked?.closest<HTMLElement>(`.${rowClass}`);
    return row?.dataset.providerId || "";
  }

  function syncRendered(listNode: HTMLElement): void {
    lastActiveByList.set(listNode, getActiveId(listNode));
  }

  return {
    buildTailFields,
    wireTailExtras,
    setActive,
    getActiveId,
    syncRendered,
    setErrorHandler(handler) {
      onError = handler;
    },
    setActiveChangeHandler(handler) {
      onActiveChange = handler;
    }
  };
}

export function createProviderRow({
  rowClass,
  editClass,
  removeClass,
  idPrefix,
  resolvePreset,
  displayName,
  displayModel,
  resolveBadge,
  dragHandleClass,
  virtualRow,
  buildTailFields,
  wireTailExtras,
  onRowEdit,
  onRowDelete,
  getConfirmMountHost
}: CreateProviderRowConfig): ProviderRowController {
  let onError: ProviderRowErrorHandler = () => {};
  const initializedLists = new WeakSet<HTMLElement>();

  function generateId(): string {
    return `${idPrefix}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function updateEmptyState(listNode: HTMLElement, emptyNode: HTMLElement): void {
    const virtualId = virtualRow?.id;
    const hasRows = Array.from(listNode.children).some(
      (child) => (isHtmlElement(child) ? child.dataset["providerId"] : undefined) !== virtualId
    );
    emptyNode.hidden = hasRows;
  }

  function renderVirtualRow(listNode: HTMLElement, activeId: string): HTMLElement | null {
    if (!virtualRow) return null;
    const hint = String(virtualRow.hint || "");
    const row = resolveCreationDocument(listNode).createElement("div");
    row.className = rowClass;
    row.dataset.providerId = virtualRow.id;
    row.title = String(virtualRow.title || hint || "");
    const isActive = activeId === virtualRow.id;
    row.innerHTML = `
      <div class="provider-row-line">
        <span class="provider-row-name">${escapeHtml(virtualRow.label)}</span>
        ${buildTailFields ? buildTailFields({ id: virtualRow.id, isActive }) : ""}
      </div>
      ${hint ? `<div class="provider-row-model" title="${escapeHtml(hint)}">${escapeHtml(hint)}</div>` : ""}
    `;
    wireTailExtras?.(row, { listNode });
    listNode.appendChild(row);
    return row;
  }

  function render(
    listNode: HTMLElement,
    emptyNode: HTMLElement,
    items: unknown,
    addOptions: { presets?: readonly ProviderRowPreset[]; activeId?: string } = {}
  ): ProviderRowItem[] {
    const wasInitialized = initializedLists.has(listNode);
    const existingEntries: Array<readonly [string, HTMLElement]> = [];
    const existingIds = new Set<string>();
    if (wasInitialized) {
      for (const child of Array.from(listNode.children)) {
        if (!isHtmlElement(child)) continue;
        const existingId = child.dataset.providerId || "";
        if (!existingId) continue;
        existingEntries.push([existingId, child]);
        existingIds.add(existingId);
      }
    }
    const snapshot = existingEntries.length > 0 ? captureKeyedFlipSnapshot(existingEntries) : null;

    const activeId = String(addOptions.activeId || "");
    const list: ProviderRowItem[] = Array.isArray(items) ? (items as ProviderRowItem[]) : [];
    const resolvedItems = list.map((item) => ({
      item,
      id: String(item.id || generateId())
    }));
    const nextIds = new Set<string>(resolvedItems.map((entry) => entry.id));
    if (virtualRow) {
      nextIds.add(virtualRow.id);
    }

    if (wasInitialized && snapshot) {
      const removedEntries = existingEntries.filter(([oldId]) => !nextIds.has(oldId));
      if (removedEntries.length > 0 && removedEntries.length <= 4) {
        for (const [oldId, oldRow] of removedEntries) {
          animateFlipExit(oldRow, {
            host: listNode.parentElement,
            scope: listNode,
            guardTarget: listNode,
            rect: snapshot.getRect(oldId)
          });
        }
      }
    }

    listNode.innerHTML = "";
    const nextEntries: Array<readonly [string, HTMLElement]> = [];
    const addedRows: HTMLElement[] = [];
    const virtualNode = renderVirtualRow(listNode, activeId);
    if (virtualNode && virtualRow) {
      nextEntries.push([virtualRow.id, virtualNode]);
    }
    resolvedItems.forEach(({ item, id }) => {
      const presetId = String(item.presetId || "custom");
      const preset = resolvePreset(addOptions.presets || [], presetId);
      const baseUrl = String(item.baseUrl ?? preset?.baseUrl ?? "");
      const hasSavedKey = Boolean(item.hasSavedKey);
      const isActive = activeId === id;

      const row = resolveCreationDocument(listNode).createElement("div");
      row.className = rowClass;
      row.dataset.providerId = id;
      row.dataset.hasSavedKey = hasSavedKey ? "1" : "0";
      row.dataset.currentPresetId = presetId;
      row.dataset.baseUrl = baseUrl;

      const nameText = displayName(item, preset);
      const model = displayModel(item, preset);
      const credentialStatus = item.credentialStatus;
      const keyState = credentialStatus
        ? credentialStatus === "ok" ? "saved" : "missing"
        : hasSavedKey
          ? "saved"
          : preset?.access === "keyless" || preset?.access === "mcp" || preset?.id === "magpie" ||
              preset?.type === "builtin-offline" || item.type === "builtin-offline" ||
              preset?.type === "bcut-asr" || item.type === "bcut-asr" ||
              preset?.type === "custom-streaming" || item.type === "custom-streaming"
            ? "keyless"
            : "missing";
      const keyStateTitle = credentialStatus
        ? credentialStatus === "ok"
          ? presetId === "magpie" ? "已复用 AI 平台 Magpie 网关配置" : "已复用 AI 平台 Key"
          : "AI 平台 Key 不可用"
        : keyState === "saved"
          ? "已保存 API Key"
          : keyState === "keyless"
            ? preset?.access === "mcp" ? "通过本机 Bridge 调用" : "免 Key 可用"
            : "未保存 API Key";
      const badge = String(resolveBadge?.(preset, hasSavedKey, item) || "");
      const dragHandle = dragHandleClass
        ? `<button type="button" class="${dragHandleClass}" title="拖拽或按上下方向键调整搜索顺序" aria-label="调整 ${escapeHtml(nameText)} 搜索顺序">${renderUiIcon("gripVertical")}</button>`
        : "";
      row.innerHTML = `
        <div class="provider-row-line">
          <span class="provider-row-dot" data-state="${keyState}" title="${keyStateTitle}"></span>
          <span class="provider-row-name">${escapeHtml(nameText)}</span>
          ${badge ? `<span class="provider-row-badge">${escapeHtml(badge)}</span>` : ""}
          ${buildTailFields ? buildTailFields({ id, isActive }) : ""}
          <button type="button" class="${editClass}">编辑</button>
          <button type="button" class="${removeClass}" aria-label="删除" title="删除">
            ${renderUiIcon("trash")}
          </button>
          ${dragHandle}
        </div>
        ${model ? `<div class="provider-row-model" title="${escapeHtml(model)}">${escapeHtml(model)}</div>` : ""}
      `;

      row.querySelector(`.${editClass}`)?.addEventListener("click", () => {
        onRowEdit?.(row);
      });

      let deleting = false;
      row.querySelector(`.${removeClass}`)?.addEventListener("click", async () => {
        if (deleting) return;
        deleting = true;
        const removeBtn = row.querySelector<HTMLButtonElement>(`.${removeClass}`);
        const editBtn = row.querySelector<HTMLButtonElement>(`.${editClass}`);
        try {
          const confirmMountHost = getConfirmMountHost?.();
          if (!(await confirmDialog({
            title: "删除平台",
            message: "确定要删除这个平台吗？",
            confirmText: "删除",
            danger: true,
            ...(confirmMountHost ? { mountHost: confirmMountHost } : {})
          }))) {
            return;
          }
          if (removeBtn) {
            removeBtn.disabled = true;
            removeBtn.setAttribute("aria-busy", "true");
          }
          if (editBtn) editBtn.disabled = true;
          const providerId = row.dataset.providerId || "";
          const baseUrl = row.dataset.baseUrl || "";
          const resp = await onRowDelete({ id: providerId, baseUrl });
          if (!resp?.ok) {
            throw new Error(resp?.error || "删除平台失败");
          }
          if (row.isConnected) {
            const siblings = Array.from(listNode.children).filter(
              (child): child is HTMLElement => isHtmlElement(child) && child !== row
            );
            const deleteSnapshot = captureFlipSnapshot(siblings);
            animateFlipExit(row, {
              host: listNode.parentElement,
              scope: listNode,
              guardTarget: listNode
            });
            row.remove();
            updateEmptyState(listNode, emptyNode);
            deleteSnapshot.play({ spring: "crisp", axis: "y" });
          }
        } catch (error) {
          onError(readErrorMessage(error, "删除平台失败"));
        } finally {
          deleting = false;
          if (row.isConnected) {
            if (removeBtn) {
              removeBtn.disabled = false;
              removeBtn.removeAttribute("aria-busy");
            }
            if (editBtn) editBtn.disabled = false;
          }
        }
      });

      wireTailExtras?.(row, { listNode });

      listNode.appendChild(row);
      nextEntries.push([id, row]);
      if (wasInitialized && !existingIds.has(id)) {
        addedRows.push(row);
      }
    });
    updateEmptyState(listNode, emptyNode);
    initializedLists.add(listNode);
    if (snapshot) {
      snapshot.play(nextEntries, { spring: "crisp", axis: "y" });
    }
    if (wasInitialized && addedRows.length > 0 && addedRows.length <= 4) {
      for (const addedRow of addedRows) {
        animateFlipEnter(addedRow, { spring: "crisp", offsetY: -6, scaleFrom: 0.98 });
      }
    }
    return list;
  }

  return {
    generateId,
    render,
    updateEmptyState,
    setErrorHandler(handler) {
      onError = handler;
    }
  };
}
