import { isBuiltinOfflineAsrProvider, resolveActiveAsrProviderId } from "@biliscript/core/asr/asr-provider-normalize";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import { ASR_PROVIDER_PRESETS, PRESETS, SEARCH_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { SMART_SEARCH_ACTIVE_ID } from "@biliscript/core/settings/search-mode";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { parseModelOptionValue } from "@biliscript/core/shared/selected-provider";
import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import type { ReaderHost, ReaderProvider, ReaderProviderInput } from "../host/contracts.js";
import type { ReaderClient } from "../host/session.js";
import { requirePanelElement } from "../shared/panel-element.js";
import { linkedCredentialTargetForDraft, resolveAiCredentialPlan } from "./ai-credential-link.js";
import { dismissConfirmDialog } from "./confirm-dialog.js";
import { closeAllCustomSelects } from "./custom-select.js";
import { closeProviderEditor, openProviderEditor } from "./provider-editor.js";
import type { ProviderEditorServices } from "./provider-editor-session.js";
import { createProviderFamilyRows } from "./provider-family.js";
import type { ProviderRowItem, ProviderRowPreset } from "./provider-row.js";
import { createProviderTransactions, type ProviderFamilyTable } from "./provider-transaction.js";
import { SETTINGS_PANEL_DOM_IDS as ids } from "./settings/dom-ids.js";
import { renderProviderModelSelect } from "./settings/model-selects.js";

type Kind = "ai" | "asr" | "search";

function editorServices(host: ReaderHost): ProviderEditorServices {
  return {
    invalidOrigin: url => {
      try {
        if (["https:", "http:"].includes(new URL(url).protocol)) return null;
      } catch {}
      return "请填写有效的 HTTP 或 HTTPS 地址";
    },
    testAiProviderConnection: ({ providerId, ...draft }) =>
      host.testProvider("ai", { id: providerId, name: draft.presetId, ...draft }),
    fetchProviderModels: async ({ providerId, ...draft }) => ({
      ok: true, models: await host.listModels({ id: providerId, name: "", ...draft })
    }),
    probes: {
      asr: {
        probePlatform: draft => host.testProvider("asr", draft),
        fetchModels: async ({ providerId, ...draft }) => ({
          ok: true, models: await host.listModels({ id: providerId ?? "", name: "", ...draft })
        }),
        formatFailure: error => error || "转写平台连接失败"
      },
      search: {
        probePlatform: draft => host.testProvider("search", draft),
        formatFailure: error => error || "搜索平台连接失败"
      }
    }
  };
}

function providerInput(item: ProviderRowItem): ReaderProviderInput {
  if (!item.id || !item.name || item.baseUrl === undefined) throw new Error("缺少平台名称或地址");
  const { apiKey, ...entry } = item;
  return { ...entry, id: item.id, name: item.name, baseUrl: item.baseUrl, ...(apiKey ? { apiKey } : {}) };
}

export function bindProviderSettings(
  root: HTMLElement,
  client: ReaderClient,
  session: DisposableContext,
  settings: KnownSettings,
  save: (changes: Partial<KnownSettings>) => Promise<void>,
  report: (message: string) => void
): void {
  const { host, capabilities } = client;
  const services = editorServices(host);
  const supported = (provider: ReaderProvider | ProviderRowPreset): boolean =>
    capabilities.supportsBuiltinOfflineAsr || !isBuiltinOfflineAsrProvider(provider);
  const groups = {
    ai: { presets: PRESETS, add: ids.addAiProviderBtn, list: ids.aiProvidersList, empty: ids.aiProvidersEmpty },
    asr: { presets: ASR_PROVIDER_PRESETS.filter(supported), add: ids.addAsrProviderBtn, list: ids.asrProvidersList, empty: ids.asrProvidersEmpty },
    search: { presets: SEARCH_PROVIDER_PRESETS, add: ids.addSearchProviderBtn, list: ids.searchProvidersList, empty: ids.searchProvidersEmpty }
  };
  const records: Record<Kind, ReaderProvider[]> = { ai: [], asr: [], search: [] };
  const families: ProviderFamilyTable = {};
  const model = requirePanelElement<HTMLSelectElement>(root, "#" + ids.aiDefaultModel);
  model.disabled = true;
  model.addEventListener("change", async () => {
    const selection = parseModelOptionValue(model.value);
    model.disabled = true;
    try {
      await save({ defaultModel: selection.providerId, defaultAiModel: selection.model });
    } catch (error) {
      report(readErrorMessage(error, "默认模型保存失败，请重试"));
    } finally {
      if (!session.disposed) renderModels();
    }
  }, { signal: session.signal });

  function renderModels(): void {
    renderProviderModelSelect(model, records.ai, settings.defaultModel, settings.defaultAiModel);
  }

  const rows = createProviderFamilyRows({
    canReorder: false,
    saveSettings: async changes => {
      await save(changes);
      return { ok: true };
    },
    onRowEdit: (kind, id) => {
      if (kind !== "live") edit(kind, records[kind].find(item => item.id === id));
    },
    onRowDelete: (kind, target) => transactions.deleteProvider(kind, target),
    getConfirmMountHost: () => root
  });

  function render(kind: Kind, providers: ReaderProvider[]): void {
    if (session.disposed) return;
    const group = groups[kind];
    const visible = kind === "asr" ? providers.filter(supported) : providers;
    records[kind] = visible;
    const activeId = kind === "asr" ? resolveActiveAsrProviderId(visible, settings.activeAsrProviderId)
      : kind === "search" ? settings.activeSearchProviderId || SMART_SEARCH_ACTIVE_ID : "";
    rows[kind].render(
      requirePanelElement<HTMLElement>(root, "#" + group.list),
      requirePanelElement<HTMLElement>(root, "#" + group.empty),
      visible,
      { presets: group.presets, activeId }
    );
    if (kind === "ai") renderModels();
  }

  const transactions = createProviderTransactions({ families });
  function edit(kind: Kind, item?: ReaderProvider): void {
    if (session.disposed) return;
    openProviderEditor({
      kind, item: item ?? null, mountHost: root, presets: groups[kind].presets, services,
      onSave: (family, patch) => transactions.upsertProvider(family, patch),
      onDelete: transactions.deleteProvider,
      resolveLinkedCredential: draft => {
        if (kind === "ai") return null;
        const target = linkedCredentialTargetForDraft(kind, draft);
        if (!target) return null;
        const plan = resolveAiCredentialPlan(target, records.ai);
        return { statusText: plan.status === "ok" ? "复用 AI 平台的 API Key" : "请先在 AI 模型平台配置对应的官方 API Key" };
      }
    });
  }

  for (const kind of ["ai", "asr", "search"] as const) {
    const button = requirePanelElement<HTMLButtonElement>(root, "#" + groups[kind].add);
    const { controller } = rows[kind];
    controller.setErrorHandler(report);
    families[kind] = {
      generateId: controller.generateId,
      list: async () => ({ ok: true, providers: await host.listProviders(kind) }),
      save: async items => {
        const providers = await host.saveProviders(kind, items.map(providerInput));
        render(kind, providers);
        return { ok: true, providers };
      },
      remove: async id => {
        const providers = await host.deleteProvider(kind, id);
        render(kind, providers);
        return { ok: true, providers };
      }
    };
    button.disabled = true;
    button.dataset.readerAction = "provider-add";
    button.dataset.providerKind = kind;
    button.addEventListener("click", () => edit(kind), { signal: session.signal });
    void host.listProviders(kind).then(providers => {
      if (session.disposed) return;
      render(kind, providers);
      button.disabled = false;
    }).catch(error => report(readErrorMessage(error, "平台读取失败，请重新打开设置")));
  }

  session.track(() => {
    dismissConfirmDialog();
    closeAllCustomSelects(undefined, { animate: false });
    closeProviderEditor(true);
  });
}
