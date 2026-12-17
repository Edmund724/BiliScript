import {
  INDEX_TRANSLATE_PROVIDER_ID, INDEX_TRANSLATE_PROVIDER_NAME, SILICONFLOW_TRANSLATE_BASE_URL,
  SILICONFLOW_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_NAME,
  SILICONFLOW_TRANSLATE_KEY_STORAGE, isIndexTranslateProvider, isSiliconFlowTranslateProvider
} from "@biliscript/core/ai/subtitle-translate-config";
import {
  ASR_PROVIDER_KEYS_STORAGE, ASR_PROVIDERS_STORAGE, isBuiltinOfflineAsrProvider,
  isDeepSeekAsrProvider, normalizeAsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { decodeTencentCredentials, encodeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { isRecord } from "@biliscript/core/shared/record";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { ASR_PROVIDER_PRESETS, PRESETS, effectivePresetBaseUrl } from "@biliscript/core/settings/presets";
import {
  AI_PROVIDER_KEYS_STORAGE, AI_PROVIDER_MODELS_LOCAL_KEY, AI_PROVIDERS_STORAGE,
  normalizeAiProvider, normalizeLocalModelsMap
} from "../core/ai-provider-store.js";
import { LIVE_PROVIDERS_STORAGE } from "../live/live-provider-store.js";
import { SEARCH_PROVIDER_KEYS_STORAGE, SEARCH_PROVIDERS_STORAGE } from "../search/search-provider-store.js";
import { sealTransfer } from "./protocol.js";

export type TransferRow = {
  kind: "ai" | "asr" | "search" | "translation" | "live";
  id: string;
  name: string;
  baseUrl: string;
  reason: string;
};

function supportedAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https:\/\/[^/@]+(?:\/|$)/.test(value) && !url.username && !url.password && !/[\s?#\\]/.test(value);
  } catch {
    return false;
  }
}

function readKey(keys: unknown, id: string): string {
  if (!isRecord(keys) || !Object.hasOwn(keys, id)) return "";
  const value = keys[id];
  return typeof value === "string" ? value.trim() : "";
}

function rows<T>(value: unknown, normalize: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(normalize).filter(item => item !== null) : [];
}

async function candidates() {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get([AI_PROVIDERS_STORAGE, ASR_PROVIDERS_STORAGE, SEARCH_PROVIDERS_STORAGE, LIVE_PROVIDERS_STORAGE]),
    chrome.storage.local.get([
      AI_PROVIDER_KEYS_STORAGE, AI_PROVIDER_MODELS_LOCAL_KEY, ASR_PROVIDER_KEYS_STORAGE,
      SEARCH_PROVIDER_KEYS_STORAGE, SILICONFLOW_TRANSLATE_KEY_STORAGE
    ])
  ]);
  const models = normalizeLocalModelsMap(local[AI_PROVIDER_MODELS_LOCAL_KEY]);
  const list: { row: TransferRow; entry?: object }[] = [];

  function add(
    kind: "ai" | "asr" | "search",
    provider: { id: string; presetId: string; name: string; baseUrl: string; enabled: boolean },
    apiKey: string,
    fields: object,
    unsupported = ""
  ) {
    const { id, presetId, name, enabled } = provider;
    const baseUrl = provider.baseUrl.replace(/^https:/i, "https:");
    const valid = supportedAddress(baseUrl);
    let reason = unsupported;
    if (isIndexTranslateProvider(provider) || isSiliconFlowTranslateProvider(provider)) {
      reason = "内置翻译平台请在翻译分组查看";
    } else if (!reason && !valid) {
      reason = "Android 仅支持不含登录信息、参数或片段的 HTTPS 地址";
    } else if (!reason && !apiKey) {
      reason = "未保存独立 API Key";
    }
    const row = { kind, id, name, baseUrl: valid ? baseUrl : "", reason };
    if (reason) list.push({ row });
    else list.push({ row, entry: { kind, id, presetId, name, baseUrl, enabled, ...fields, apiKey } });
  }

  for (const ai of rows(sync[AI_PROVIDERS_STORAGE], normalizeAiProvider)) {
    const preset = PRESETS.find(item => item.id === ai.presetId);
    add("ai", { ...ai, baseUrl: effectivePresetBaseUrl(ai, preset) }, readKey(local[AI_PROVIDER_KEYS_STORAGE], ai.id), {
      protocol: ai.protocol ?? preset?.protocol ?? "openai",
      models: models[ai.id] ?? ai.models,
      requiresKey: ai.requiresKey
    });
  }
  for (const asr of rows(sync[ASR_PROVIDERS_STORAGE], normalizeAsrProvider)) {
    const { type, model, supportsTimestamps } = asr;
    let apiKey = readKey(local[ASR_PROVIDER_KEYS_STORAGE], asr.id);
    let reason = "";
    const preset = ASR_PROVIDER_PRESETS.find(item => item.id === asr.presetId);
    if (isBuiltinOfflineAsrProvider(asr)) reason = "Android 不支持浏览器离线模型";
    else if (isDeepSeekAsrProvider(asr)) reason = "复用 DeepSeek 凭据，请在 AI 分组勾选";
    else if (preset && preset.type !== type) reason = "转写协议与平台预设不匹配";
    else if (type === "tencent-asr") {
      const credentials = decodeTencentCredentials(apiKey);
      if (!credentials.secretId || !credentials.secretKey) reason = "请先补全腾讯云凭据";
      apiKey = encodeTencentCredentials(credentials);
    }
    add("asr", asr, apiKey, { type, model, supportsTimestamps }, reason);
  }
  for (const search of rows(sync[SEARCH_PROVIDERS_STORAGE], normalizeSearchProvider)) {
    add("search", search, readKey(local[SEARCH_PROVIDER_KEYS_STORAGE], search.id), { type: search.type });
  }
  const apiKey = readKey(local, SILICONFLOW_TRANSLATE_KEY_STORAGE);
  list.push({
    row: {
      kind: "translation", id: SILICONFLOW_TRANSLATE_PROVIDER_ID, name: SILICONFLOW_TRANSLATE_PROVIDER_NAME,
      baseUrl: SILICONFLOW_TRANSLATE_BASE_URL, reason: apiKey ? "" : "未保存独立密钥，复用凭据请勾选对应的转写平台"
    },
    entry: { kind: "translation", apiKey }
  });
  list.push({ row: {
    kind: "translation", id: INDEX_TRANSLATE_PROVIDER_ID, name: INDEX_TRANSLATE_PROVIDER_NAME, baseUrl: "", reason: "不迁移 B 站登录凭据"
  } });
  const live = sync[LIVE_PROVIDERS_STORAGE];
  for (const item of Array.isArray(live) ? live : []) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    const name = typeof item.name === "string" && item.name ? item.name : item.id;
    list.push({ row: { kind: "live", id: item.id, name, baseUrl: "", reason: "Android 不支持实时伴看" } });
  }
  const seen = new Map<string, TransferRow>();
  for (const { row } of list) {
    const key = row.kind + ":" + row.id;
    const previous = seen.get(key);
    if (previous) previous.reason = row.reason = "平台标识重复，请先修改平台配置";
    seen.set(key, row);
  }
  return list;
}

export async function listTransferRows(): Promise<TransferRow[]> {
  return (await candidates()).map(item => item.row);
}

export async function encryptSelected(rows: TransferRow[], code: string, fingerprint: string): Promise<string> {
  const list = await candidates().catch(() => null);
  if (!list) throw new Error("读取凭据失败，请刷新页面后重试。");
  const entries = list.flatMap(({ row, entry }) => {
    if (!entry || row.reason) return [];
    const checked = rows.some(selected =>
      selected.kind === row.kind && selected.id === row.id &&
      selected.name === row.name && selected.baseUrl === row.baseUrl
    );
    return checked ? [entry] : [];
  });
  if (!entries.length || entries.length !== rows.length) {
    throw new Error("所选平台已变更，请刷新页面并重新勾选。");
  }
  return sealTransfer(code, fingerprint, { entries });
}
