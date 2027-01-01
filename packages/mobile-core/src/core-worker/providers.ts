import {
  INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_BASE_URL, SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
  SILICONFLOW_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_NAME, resolveSiliconFlowAsrApiKey
} from "@biliscript/core/ai/subtitle-translate-config";
import { normalizeAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { isLoopbackStreamingHost, resolveStreamingDefaults, validateStreamingUrl } from "@biliscript/core/asr/streaming";
import { decodeTencentCredentials, encodeTencentCredentials, mergeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { isRecord } from "@biliscript/core/shared/record";
import { resolveAiCredentialKey } from "@biliscript/core/settings/ai-credential-reference";
import { AI_PROTOCOLS, storedAiProtocol, type AiProtocol } from "@biliscript/core/settings/ai-protocol";
import { AI_PRESET_API_KEY_URLS, ASR_PRESET_API_KEY_URLS } from "@biliscript/core/settings/preset-key-urls";
import {
  ASR_PROVIDER_PRESETS, DEEPSEEK_API_KEY_URL, DEEPSEEK_ASR_PRESET_ID, PRESETS, SEARCH_PROVIDER_PRESETS,
  SILICONFLOW_API_KEY_URL, CUSTOM_STREAMING_ASR_PRESET_ID,
  effectivePresetBaseUrl, normalizeBaseUrl, presetBaseUrlForProtocol, type AiProviderPreset, type SearchProviderType
} from "@biliscript/core/settings/presets";
import {
  buildModelChoices, displayModelName, isEnabledAiProvider, modelAvailability, normalizeProviderModels,
  resolveCatalogModel, resolveModelChoice
} from "@biliscript/core/shared/selected-provider";
import type { ReaderProvider, ReaderProviderInput, ReaderProviderKind, ReaderTask } from "./host-contracts";

export const families = ["ai", "asr", "search"] as const;
export type Family = typeof families[number];
export type Provider = ReaderProvider & { presetId: string; protocol?: AiProtocol; apiKey: string };
export type Providers = Record<Family, Provider[]>;

export const defaultAiPresetId = "deepseek";
export const aiPresets: readonly AiProviderPreset[] = [
  ...PRESETS.filter(item => item.id !== "custom" && item.id !== "ollama"),
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", protocol: "anthropic", requiresKey: true }
];

const custom = { id: "custom", name: "自定义", baseUrl: "", requiresKey: true };
const siliconFlow = {
  ...SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
  id: SILICONFLOW_TRANSLATE_PROVIDER_ID,
  name: SILICONFLOW_TRANSLATE_PROVIDER_NAME,
  baseUrl: SILICONFLOW_TRANSLATE_BASE_URL
};

const presets: Record<Family, ReaderProvider[]> = {
  ai: [
    ...aiPresets.map(item => ({
      id: item.id, name: item.name, baseUrl: effectivePresetBaseUrl({}, item),
      protocolBaseUrls: Object.fromEntries(AI_PROTOCOLS.map(protocol => [protocol, presetBaseUrlForProtocol(item, protocol)])),
      ...(item.id === defaultAiPresetId ? { models: ["deepseek-flash"] } : {}),
      requiresKey: item.requiresKey, protocol: item.protocol ?? "openai"
    })),
    siliconFlow, { ...custom, protocol: "openai" }
  ],
  asr: ASR_PROVIDER_PRESETS.filter(item => item.baseUrl.startsWith("https:") ||
      item.id === "custom" || item.id === CUSTOM_STREAMING_ASR_PRESET_ID)
    .map(item => ({
      id: item.id, name: item.name, baseUrl: item.baseUrl, type: item.type, model: item.model,
      models: [...(item.modelOptions ?? [])], supportsTimestamps: item.supportsTimestamps,
      ...(item.supportsStreaming ? resolveStreamingDefaults(item.type, item) : {}),
      requiresKey: item.requiresKey !== false
    })),
  search: [
    ...SEARCH_PROVIDER_PRESETS.map(({ id, name, baseUrl, type, access }) =>
      ({ id, name, baseUrl, type, requiresKey: access !== "keyless" })),
    { ...custom, type: "tavily" }
  ]
};

export function family(kind: ReaderProviderKind): Family {
  if (kind === "ai" || kind === "asr" || kind === "search") return kind;
  throw new Error("平台类型无效，请重新选择。");
}

const presetKeyUrls: Record<Family, Record<string, string>> = {
  ai: {
    ...AI_PRESET_API_KEY_URLS,
    anthropic: "https://platform.claude.com/keys/api-keys",
    [SILICONFLOW_TRANSLATE_PROVIDER_ID]: SILICONFLOW_API_KEY_URL
  },
  asr: { ...ASR_PRESET_API_KEY_URLS, [DEEPSEEK_ASR_PRESET_ID]: DEEPSEEK_API_KEY_URL },
  search: {
    keenable: "https://app.keenable.ai/console/api-keys",
    tavily: "https://app.tavily.com/",
    exa: "https://dashboard.exa.ai/api-keys",
    firecrawl: "https://www.firecrawl.dev/app/api-keys"
  }
};

function defaultAiFirst(a: ReaderProvider, b: ReaderProvider) {
  return Number(b.presetId === defaultAiPresetId) - Number(a.presetId === defaultAiPresetId);
}

export function listPresets(kind: ReaderProviderKind) {
  const group = family(kind);
  const rows = presets[group].map(item => {
    const apiKeyUrl = presetKeyUrls[group][item.id];
    return { ...item, presetId: item.id, enabled: true, ...(apiKeyUrl ? { apiKeyUrl } : {}) };
  });
  return group === "ai" ? rows.sort(defaultAiFirst) : rows;
}

function clean(value: unknown) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() : "";
}

function credential(value: unknown, type?: string) {
  const key = clean(value);
  if (type !== "tencent-asr") return key;
  const { secretId, secretKey, appId } = decodeTencentCredentials(key);
  return encodeTencentCredentials({ secretId: clean(secretId), secretKey: clean(secretKey), appId: clean(appId) });
}

function streamingAddress(value: unknown) {
  const result = validateStreamingUrl(value);
  if (!result.ok || !result.url) throw new Error("请填写不含密钥的公网 WSS 地址。");
  const url = new URL(result.url);
  if (url.protocol !== "wss:" || isLoopbackStreamingHost(url.hostname) || url.hostname.endsWith(".local")) {
    throw new Error("实时字幕仅支持公网 WSS 地址。");
  }
  return result.url;
}

function validateProviderUrl(baseUrl: string) {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("请设置平台标识和不带凭据或查询参数的 HTTPS 地址。");
  }
}

const extensionSearchTypes = ["you", "contextdev", "searxng", "volcengine"] satisfies SearchProviderType[];

export function isExtensionSearchBackup(item: unknown): boolean {
  if (!isRecord(item) || !clean(item.id)) return false;
  if (item.type === "mcp") {
    return item.presetId === "mcp" && item.baseUrl === "" && !!clean(item.mcpServerName) && !!clean(item.mcpToolName);
  }
  if (!extensionSearchTypes.some(type => type === item.type) ||
      typeof item.baseUrl !== "string" || !item.baseUrl.startsWith("https://")) return false;
  validateProviderUrl(normalizeBaseUrl(item.baseUrl));
  return true;
}

export function normalize(kind: Family, input: ReaderProviderInput, saved: Provider[]): Provider {
  const id = clean(input.id);
  const presetId = clean(input.presetId) || "custom";
  const preset = presets[kind].find(item => item.id === presetId);
  const customStream = kind === "asr" && presetId === CUSTOM_STREAMING_ASR_PRESET_ID;
  const baseUrl = customStream ? "" : normalizeBaseUrl(input.baseUrl || preset?.baseUrl);
  const streamingUrl = customStream ? streamingAddress(input.streamingUrl) : preset?.streamingUrl;
  if (!id) throw new Error("请填写平台标识。");
  if (!customStream) validateProviderUrl(baseUrl);
  if (id === INDEX_TRANSLATE_PROVIDER_ID ||
      (id === SILICONFLOW_TRANSLATE_PROVIDER_ID && (kind !== "ai" || baseUrl !== SILICONFLOW_TRANSLATE_BASE_URL))) {
    throw new Error("内置翻译平台仅支持官方接口，请使用自定义平台。");
  }
  const name = clean(input.name) || preset?.name || "自定义";
  const common = { id, name, baseUrl, presetId, enabled: input.enabled !== false };
  const type = kind === "asr" ? preset?.type ?? clean(input.type) : clean(input.type) || preset?.type;
  const previous = saved.find(item => item.id === id && item.baseUrl === baseUrl &&
    (kind !== "asr" || item.type === type) && (!customStream || item.streamingUrl === streamingUrl));
  let apiKey = input.apiKey === undefined ? previous?.apiKey ?? "" : credential(input.apiKey, type);
  if (type === "tencent-asr" && apiKey && previous?.apiKey) {
    apiKey = mergeTencentCredentials(apiKey, previous.apiKey);
  }
  const requiresKey = preset?.requiresKey ?? input.requiresKey !== false;
  if (kind === "ai") {
    const protocol = storedAiProtocol(input.protocol, preset);
    const models = normalizeProviderModels(input);
    return { ...common, models, protocol, requiresKey, apiKey };
  }
  if (kind === "search") {
    const provider = normalizeSearchProvider({ ...common, type });
    if (provider) return { ...provider, requiresKey, apiKey };
  } else {
    const provider = normalizeAsrProvider({
      ...common, type, model: clean(input.model) || preset?.model,
      supportsTimestamps: input.supportsTimestamps,
      streamingUrl, streamingModel: clean(input.streamingModel),
      streamingLanguage: input.streamingLanguage, streamingProtocol: input.streamingProtocol
    });
    if (provider && provider.type !== "builtin-offline" && (provider.type !== "custom-streaming" || customStream)) {
      if (customStream && provider.streamingProtocol === "openai-realtime" && !provider.streamingModel) {
        throw new Error("请填写 OpenAI Realtime 流式模型名。");
      }
      if (provider.type === "bcut-asr") return { ...provider, requiresKey: false, apiKey: "" };
      return { ...provider, requiresKey, apiKey: provider.type === DEEPSEEK_ASR_PRESET_ID ? "" : apiKey };
    }
  }
  throw new Error("不支持此平台，请检查接口类型。");
}

export function keys(rows: Provider[]) {
  return Object.fromEntries(rows.map(item => [item.id, item.apiKey]));
}

export function keyFor(provider: Provider, providers: Providers) {
  if (provider.type === DEEPSEEK_ASR_PRESET_ID) {
    return resolveAiCredentialKey("deepseek-asr", providers.ai, keys(providers.ai)).key;
  }
  if (provider.id === SILICONFLOW_TRANSLATE_PROVIDER_ID && !provider.apiKey) {
    return resolveSiliconFlowAsrApiKey(providers.asr, keys(providers.asr));
  }
  return provider.apiKey;
}

export function streamingCredentialIssue(row: Provider) {
  if (row.type === "tencent-asr") {
    const { secretId, secretKey, appId } = decodeTencentCredentials(row.apiKey);
    if (!secretId || !secretKey || !appId) return "请在腾讯云语音识别设置中补全 SecretId、SecretKey 和 AppID。";
  }
  if (row.type === "dashscope-paraformer" && !row.apiKey) return "请在阿里云百炼语音识别设置中填写 API Key。";
  return undefined;
}

export function publicRows(kind: Family, providers: Providers) {
  const rows = providers[kind].map(item => {
    const { apiKey, ...row } = item;
    const hasSavedKey = Boolean(keyFor(item, providers));
    const models = normalizeProviderModels(row);
    const modelLabels = Object.fromEntries((row.model ? [row.model, ...models] : models)
      .filter(model => model.includes("/"))
      .map(model => [model, displayModelName(model)]));
    if (kind === "asr") {
      const streamingIssue = streamingCredentialIssue(item);
      return { ...row, ...normalizeAsrProvider(row), hasSavedKey, modelLabels, ...(streamingIssue ? { streamingIssue } : {}) };
    }
    if (kind !== "ai") return { ...row, hasSavedKey, modelLabels };
    const provider = { ...row, hasSavedKey, models, modelLabels };
    return { ...provider, ...modelAvailability(provider, models) };
  });
  return kind === "ai" ? rows.sort(defaultAiFirst) : rows;
}

type ModelSettings = { defaultModel?: string; defaultAiModel?: string };

export function resolveDefaultModel(ai: Provider[], settings: ModelSettings) {
  const groups = buildModelChoices([...ai].sort(defaultAiFirst), "settings");
  const selected = resolveModelChoice(groups, { providerId: settings.defaultModel, model: settings.defaultAiModel });
  return { defaultModel: selected?.providerId ?? "", defaultAiModel: selected?.model ?? "" };
}

export function resolveGenerationModel(
  ai: Provider[], settings: ModelSettings, task: Extract<ReaderTask, { kind: "chat" | "overview" }>
) {
  const chat = task.kind === "chat" ? task : undefined;
  const id = chat?.providerId || settings.defaultModel;
  const provider = ai.find(item => item.id === id && isEnabledAiProvider(item));
  if (!provider) throw new Error("请在设置中添加并启用 AI 平台。");
  if (provider.requiresKey && !provider.apiKey) throw new Error("请在设置中填写 AI 平台密钥。");
  const preferred = chat?.model || (settings.defaultModel === id ? settings.defaultAiModel : undefined);
  return { provider, model: resolveCatalogModel(provider, preferred) };
}
