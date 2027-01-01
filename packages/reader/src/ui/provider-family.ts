import {
  BAILIAN_ASR_PRESET_ID,
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  DEFAULT_SEARCH_PROVIDER_PRESET,
  SILICONFLOW_ASR_PRESET_ID,
  searchRequiresKey,
  normalizeAsrStreamingLanguage
} from "@biliscript/core/settings/presets";
import { isKnownTimestamplessAsrModel } from "@biliscript/core/asr/asr-provider-normalize";
import { SMART_SEARCH_ACTIVE_ID } from "@biliscript/core/settings/search-mode";
import { validateAiProviders } from "@biliscript/core/settings/validators";
import type { AiProtocol } from "@biliscript/core/ai/protocol-vocab";
import {
  SILICONFLOW_PAID_BADGE_LABEL,
  isSiliconFlowAsrProvider
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { isDeepSeekAsrPreset, isGeminiLivePreset, isMagpieAsrPreset } from "./ai-credential-link.js";
import { resolveProviderPresetPolicy, type ProviderEditorKind } from "./provider-preset-policy.js";
import {
  buildActiveRadioTail,
  createProviderRow,
  type ActiveRadioChangeHandler,
  type ActiveRadioTailConfig,
  type ProviderRowController,
  type ProviderRowItem,
  type ProviderRowPreset,
  type ProviderRowVirtualRow
} from "./provider-row.js";

export type { ProviderEditorKind };

export interface EditorUpsertFields {
  mcpServerName?: string;
  mcpToolName?: string;
  id: string;
  preset: ProviderRowPreset | null;
  name: string;
  baseUrl: string;
  apiKey: string;
  hasSavedKey: boolean;
  models: string[];
  model: string;
  protocol: AiProtocol;
  liveGeminiNativeSearch?: boolean;
  voiceId?: string;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
}

export interface FamilyEditorDeclaration {
  title: string;
  defaultPresetId: (presets: readonly ProviderRowPreset[]) => string;
  apiKeyPlaceholder: (preset: ProviderRowPreset | null, hasSavedKey: boolean) => string;
  isKeyRequired: (preset: ProviderRowPreset | null) => boolean;
  accessBadge: (preset: ProviderRowPreset | null, hasSavedKey: boolean, item?: ProviderRowItem) => string;
  modelSource: "catalog" | "input" | "none";
  usesProtocol: boolean;
  supportsPlatformTest: boolean;
  serializeUpsert: (fields: EditorUpsertFields) => { upsert: ProviderRowItem; validationError?: string };
}

function presetKeyRequired(preset: ProviderRowPreset | null): boolean {
  return preset?.requiresKey !== false;
}

interface FamilyRowDeclaration {
  rowClass: string;
  editClass: string;
  removeClass: string;
  idPrefix: string;
  resolvePreset: (presets: readonly ProviderRowPreset[], presetId: string) => ProviderRowPreset | null;
  displayName: (item: ProviderRowItem, preset: ProviderRowPreset | null) => string;
  displayModel: (item: ProviderRowItem, preset: ProviderRowPreset | null) => string;
  activeRadio?: ActiveRadioTailConfig;
  dragHandleClass?: string;
  virtualRow?: ProviderRowVirtualRow;
  buildTailFields?: (ctx: { id: string; isActive: boolean }) => string;
  editor: FamilyEditorDeclaration;
}

const AI_FAMILY: FamilyRowDeclaration = {
  rowClass: "ai-provider-row",
  editClass: "provider-row-edit",
  removeClass: "provider-row-remove",
  idPrefix: "p_",
  resolvePreset: (presets, presetId) => presets.find((p) => p.id === presetId) ?? presets[presets.length - 1] ?? null,
  displayName: (item, preset) => String(item.name || preset?.name || "自定义"),
  displayModel: () => "",
  editor: {
    title: "AI 平台",
    defaultPresetId: () => "custom",
    apiKeyPlaceholder: (preset, hasSavedKey) => {
      const requiresKey = presetKeyRequired(preset);
      return hasSavedKey ? "已保存" : (requiresKey ? "API Key" : "API Key（可选）");
    },
    isKeyRequired: presetKeyRequired,
    accessBadge: () => "",
    modelSource: "catalog",
    usesProtocol: true,
    supportsPlatformTest: false,
    serializeUpsert: ({ id, preset, name, baseUrl, apiKey, hasSavedKey, models, protocol }) => {
      const upsert: ProviderRowItem = {
        id,
        presetId: preset?.id || "custom",
        name,
        baseUrl,
        models,
        requiresKey: preset?.requiresKey !== false,
        enabled: true,
        apiKey,
        hasSavedKey,
        protocol
      };
      const validation = validateAiProviders([upsert]);
      return validation.ok ? { upsert } : { upsert, validationError: validation.message };
    }
  }
};

const ASR_FAMILY: FamilyRowDeclaration = {
  rowClass: "asr-provider-row",
  editClass: "provider-row-edit",
  removeClass: "provider-row-remove",
  idPrefix: "asr_",
  resolvePreset: (presets, presetId) => presets.find((p) => p.id === presetId) || null,
  displayName: (item, preset) => String(item.name || preset?.name || "自定义"),
  displayModel: (item, preset) => {
    if (item.type === "bcut-asr" || preset?.type === "bcut-asr") return "";
    if (item.type === "custom-streaming" || preset?.type === "custom-streaming") {
      return String(item.streamingModel || preset?.streamingModel || item.streamingUrl || "");
    }
    if (isDeepSeekAsrPreset(preset) || isDeepSeekAsrPreset(item)) {
      return String(item.statusNote || "");
    }
    if (isMagpieAsrPreset(preset) || isMagpieAsrPreset(item)) {
      return String(item.statusNote || item.model || preset?.model || "");
    }
    return String(item.model ?? preset?.model ?? "");
  },
  activeRadio: {
    classPrefix: "asr",
    title: "选用该平台自动生成字幕",
    settingsKey: "activeAsrProviderId",
    buildSaveSettings: (providerId, prevActiveId) =>
      Boolean(prevActiveId) && providerId !== prevActiveId
        ? { activeAsrProviderId: providerId, asrSiliconFlowPaidConfirmed: false }
        : { activeAsrProviderId: providerId }
  },
  editor: {
    title: "语音转写平台",
    defaultPresetId: (presets) => presets.find((p) => p.id === BAILIAN_ASR_PRESET_ID)?.id || BAILIAN_ASR_PRESET_ID,
    apiKeyPlaceholder: (preset, hasSavedKey) => {
      const requiresKey = presetKeyRequired(preset);
      return hasSavedKey ? "已保存" : (requiresKey ? "API Key" : "API Key（可选）");
    },
    isKeyRequired: presetKeyRequired,
    accessBadge: (preset, _hasSavedKey, item) => {
      const target = item ?? (preset ? { presetId: preset.id, baseUrl: preset.baseUrl, model: preset.model } : null);
      if (preset?.id === SILICONFLOW_ASR_PRESET_ID || isSiliconFlowAsrProvider(target)) {
        return isKnownTimestamplessAsrModel(target) ? "" : SILICONFLOW_PAID_BADGE_LABEL;
      }
      return "";
    },
    modelSource: "input",
    usesProtocol: false,
    supportsPlatformTest: true,
    serializeUpsert: ({
      id,
      preset,
      name,
      baseUrl,
      apiKey,
      hasSavedKey,
      model,
      streamingUrl,
      streamingModel,
      streamingLanguage,
      streamingProtocol
    }) => {
      const policy = resolveProviderPresetPolicy("asr", preset);
      if (policy.isBuiltinOffline) {
        return {
          upsert: {
            id,
            presetId: preset?.id || BUILTIN_OFFLINE_ASR_PRESET_ID,
            name: name || preset?.name || "浏览器内置离线（SenseVoice · 免 Key）",
            type: "builtin-offline",
            baseUrl: "",
            model: policy.normalizeModel(model, { trim: true }),
            supportsTimestamps: true,
            apiKey: "",
            hasSavedKey: false
          }
        };
      }
      const omitCredential = policy.credentialMode === "ai-reference" || policy.credentialMode === "none";
      const resolvedType = preset?.type || "openai-transcriptions";
      const resolvedModel = policy.normalizeModel(model);
      const knownTimestampless = isKnownTimestamplessAsrModel({
        type: resolvedType,
        presetId: preset?.id || "custom",
        model: resolvedModel
      });
      const streamingActive = policy.asrStreaming !== "none";
      const resolvedStreamingUrl =
        policy.asrStreaming === "preset"
          ? String(preset?.streamingUrl || streamingUrl || "")
          : String(streamingUrl || "").trim();
      const resolvedStreamingModel =
        policy.asrStreaming === "preset"
          ? String(streamingModel || preset?.streamingModel || "").trim()
          : String(streamingModel || "").trim();
      const resolvedStreamingProtocol =
        policy.asrStreaming === "preset"
          ? String(preset?.streamingProtocol || streamingProtocol || "")
          : streamingProtocol === "pcm-json"
            ? "pcm-json"
            : "openai-realtime";
      return {
        upsert: {
          id,
          presetId: preset?.id || "custom",
          name: name || preset?.name || "自定义",
          type: resolvedType,
          baseUrl: policy.fixedBaseUrl ?? baseUrl,
          model: resolvedModel,
          supportsTimestamps: knownTimestampless
            ? false
            : preset?.supportsTimestamps !== false,
          apiKey: omitCredential ? "" : apiKey,
          hasSavedKey: policy.credentialMode === "none" ? false : hasSavedKey,
          ...(streamingActive
            ? {
                streamingUrl: resolvedStreamingUrl,
                streamingModel: resolvedStreamingModel,
                streamingLanguage: normalizeAsrStreamingLanguage(
                  streamingLanguage ?? preset?.streamingLanguage
                ),
                streamingProtocol: resolvedStreamingProtocol
              }
            : {})
        }
      };
    }
  }
};

function searchKeyRequired(preset: ProviderRowPreset | null): boolean {
  return searchRequiresKey(preset?.access);
}

function searchAccessBadge(preset: ProviderRowPreset | null, hasSavedKey: boolean): string {
  const access = preset?.access;
  if (access === "keyless") return hasSavedKey ? "已配 Key" : "免 Key";
  if (access === "free-quota") return "免费额度";
  if (access === "paid") return "付费";
  return "";
}

const SEARCH_FAMILY: FamilyRowDeclaration = {
  rowClass: "search-provider-row",
  editClass: "provider-row-edit",
  removeClass: "provider-row-remove",
  idPrefix: "search_",
  resolvePreset: (presets, presetId) => presets.find((p) => p.id === presetId) || null,
  displayName: (item, preset) => String(item.name || preset?.name || "自定义"),
  displayModel: (item, preset) => {
    if (preset?.access === "mcp") return [item.mcpServerName, item.mcpToolName].filter(Boolean).join(" / ");
    const note = String(item.statusNote ?? preset?.note ?? "");
    const source = String(item.credentialSource || "");
    return [note, source].filter(Boolean).join(" · ");
  },
  activeRadio: {
    classPrefix: "search",
    title: "选用该平台联网搜索",
    settingsKey: "activeSearchProviderId"
  },
  dragHandleClass: "provider-row-drag-handle",
  virtualRow: {
    id: SMART_SEARCH_ACTIVE_ID,
    label: "智能",
    hint: "自动选择可用平台并按顺序回退，自动跳过故障平台"
  },
  editor: {
    title: "搜索平台",
    defaultPresetId: (presets) =>
      presets.find((p) => p.id === DEFAULT_SEARCH_PROVIDER_PRESET.id)?.id || DEFAULT_SEARCH_PROVIDER_PRESET.id,
    apiKeyPlaceholder: (preset, hasSavedKey) =>
      hasSavedKey ? "已保存" : searchKeyRequired(preset) ? "API Key" : "API Key（可选）",
    isKeyRequired: searchKeyRequired,
    accessBadge: searchAccessBadge,
    modelSource: "none",
    usesProtocol: false,
    supportsPlatformTest: true,
    serializeUpsert: ({ id, preset, name, baseUrl, apiKey, hasSavedKey, mcpServerName, mcpToolName }) => ({
      ...(preset?.access === "mcp" && (!mcpServerName || !mcpToolName) ? { validationError: "请先选择 MCP 搜索工具" } : {}),
      upsert: {
        id,
        presetId: preset?.id || DEFAULT_SEARCH_PROVIDER_PRESET.id,
        ...(preset?.access === "mcp" && mcpServerName && mcpToolName ? { mcpServerName, mcpToolName } : {}),
        name,
        type: preset?.type || DEFAULT_SEARCH_PROVIDER_PRESET.type,
        baseUrl,
        apiKey,
        hasSavedKey
      }
    })
  }
};

const LIVE_FAMILY: FamilyRowDeclaration = {
  rowClass: "live-provider-row",
  editClass: "provider-row-edit",
  removeClass: "provider-row-remove",
  idPrefix: "live_",
  resolvePreset: (presets, presetId) => presets.find((p) => p.id === presetId) || presets[0] || null,
  displayName: (item, preset) => String(item.name || preset?.name || "MOSS Live"),
  displayModel: (item, preset) => {
    const model = String(item.model ?? preset?.model ?? "moss-live-1.0");
    return (isGeminiLivePreset(preset) || isGeminiLivePreset(item)) && item.statusNote
      ? `${model} · ${item.statusNote}`
      : model;
  },
  activeRadio: {
    classPrefix: "live",
    title: "选用该平台进行实时伴看",
    settingsKey: "activeLiveProviderId"
  },
  editor: {
    title: "实时伴看平台",
    defaultPresetId: (presets) => presets.find((p) => p.id === "moss-live")?.id || "moss-live",
    apiKeyPlaceholder: (_preset, hasSavedKey) => (hasSavedKey ? "已保存" : "API Key"),
    isKeyRequired: presetKeyRequired,
    accessBadge: () => "",
    modelSource: "input",
    usesProtocol: false,
    supportsPlatformTest: true,
    serializeUpsert: ({ id, preset, name, baseUrl, apiKey, hasSavedKey, model, liveGeminiNativeSearch, voiceId }) => {
      const gemini = resolveProviderPresetPolicy("live", preset).liveFeatures === "gemini-native-search";
      const trimmedVoiceId = String(voiceId || "").trim();
      return {
        upsert: {
          id,
          presetId: preset?.id || "moss-live",
          name: name || preset?.name || "MOSS Live",
          type: preset?.type || "moss-live",
          baseUrl: baseUrl || preset?.baseUrl || "https://api.moss.cn",
          model: model || preset?.model || "moss-live-1.0",
          apiKey,
          hasSavedKey,
          ...(gemini ? { liveGeminiNativeSearch: liveGeminiNativeSearch === true } : {}),
          ...(!gemini && trimmedVoiceId ? { voiceId: trimmedVoiceId } : {})
        }
      };
    }
  }
};

export const PROVIDER_FAMILY_ROWS: Record<ProviderEditorKind, FamilyRowDeclaration> = {
  ai: AI_FAMILY,
  asr: ASR_FAMILY,
  search: SEARCH_FAMILY,
  live: LIVE_FAMILY
};

export interface FamilyRowsBinding {
  controller: ProviderRowController;
  render: (
    listNode: HTMLElement,
    emptyNode: HTMLElement,
    items: ProviderRowItem[] | null | undefined,
    options?: { presets?: readonly ProviderRowPreset[]; activeId?: string }
  ) => ProviderRowItem[];
  getActiveId: ((listNode: HTMLElement) => string) | null;
  setActiveChangeHandler: ((handler: ActiveRadioChangeHandler) => void) | null;
  syncActiveRendered: ((listNode: HTMLElement) => void) | null;
}

export interface CreateFamilyRowsDeps {
  canReorder: boolean;
  saveSettings: Parameters<typeof buildActiveRadioTail>[1];
  onRowEdit: (kind: ProviderEditorKind, providerId: string) => void;
  onRowDelete: (
    kind: ProviderEditorKind,
    target: { id: string; baseUrl: string }
  ) => Promise<{ ok: boolean; error?: string }>;
  getConfirmMountHost?: () => HTMLElement | null;
}

export type ProviderFamilyRows = Record<ProviderEditorKind, FamilyRowsBinding>;

export function createProviderFamilyRows(deps: CreateFamilyRowsDeps): ProviderFamilyRows {
  const entries = (Object.entries(PROVIDER_FAMILY_ROWS) as [ProviderEditorKind, FamilyRowDeclaration][]).map(
    ([kind, decl]) => {
      const activeRadio = decl.activeRadio ? buildActiveRadioTail(decl.activeRadio, deps.saveSettings) : null;
      const buildTailFields = decl.buildTailFields ?? activeRadio?.buildTailFields;
      const rawController = createProviderRow({
        rowClass: decl.rowClass,
        editClass: decl.editClass,
        removeClass: decl.removeClass,
        idPrefix: decl.idPrefix,
        resolvePreset: decl.resolvePreset,
        displayName: decl.displayName,
        displayModel: decl.displayModel,
        resolveBadge: decl.editor.accessBadge,
        ...(deps.canReorder && decl.dragHandleClass !== undefined ? { dragHandleClass: decl.dragHandleClass } : {}),
        ...(decl.virtualRow !== undefined ? { virtualRow: decl.virtualRow } : {}),
        ...(buildTailFields !== undefined ? { buildTailFields } : {}),
        ...(activeRadio?.wireTailExtras !== undefined ? { wireTailExtras: activeRadio.wireTailExtras } : {}),
        onRowEdit: (row) => deps.onRowEdit(kind, row.dataset.providerId || ""),
        onRowDelete: (target) => deps.onRowDelete(kind, target),
        ...(deps.getConfirmMountHost !== undefined ? { getConfirmMountHost: deps.getConfirmMountHost } : {})
      });
      const controller: ProviderRowController = {
        ...rawController,
        setErrorHandler(handler) {
          rawController.setErrorHandler(handler);
          activeRadio?.setErrorHandler(handler);
        }
      };
      const render: FamilyRowsBinding["render"] = (listNode, emptyNode, items, options) => {
        const rendered = controller.render(listNode, emptyNode, items, options);
        activeRadio?.syncRendered(listNode);
        return rendered;
      };
      return [
        kind,
        {
          controller,
          render,
          getActiveId: activeRadio?.getActiveId ?? null,
          setActiveChangeHandler: activeRadio
            ? (handler: ActiveRadioChangeHandler) => activeRadio.setActiveChangeHandler(handler)
            : null,
          syncActiveRendered: activeRadio
            ? (listNode: HTMLElement) => activeRadio.syncRendered(listNode)
            : null
        }
      ] as const;
    }
  );
  return Object.fromEntries(entries) as ProviderFamilyRows;
}
