import { INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID } from "@biliscript/core/ai/subtitle-translate-config";
import { isBuiltinOfflineAsrProvider, isDeepSeekAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { decodeTencentCredentials, hasValidTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { isAiProtocol } from "@biliscript/core/settings/ai-protocol";
import { isRecord } from "@biliscript/core/shared/record";
import type { AndroidSettingsCommands, TransferEntry } from "../settings-contract";
import { listPresets, normalize, type Family, type Provider, type Providers } from "./providers";

const common = ["kind", "id", "presetId", "name", "baseUrl", "enabled", "apiKey"];
const fields = {
  ai: [...common, "protocol", "models", "requiresKey"],
  asr: [...common, "type", "model", "supportsTimestamps"],
  search: [...common, "type"],
  translation: ["kind", "apiKey"]
};
const reserved = new Set([INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID]);

function invalid(): never {
  throw new Error("凭据包无效，请在电脑上重新选择平台并生成二维码。");
}

function cleanText(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
}

function parseEntry(raw: unknown): { kind: TransferEntry["kind"]; row: Provider } {
  if (!isRecord(raw)) return invalid();
  const { kind, id, presetId, name, baseUrl, enabled, apiKey } = raw;
  if (kind !== "translation" && kind !== "ai" && kind !== "asr" && kind !== "search") return invalid();
  if (!cleanText(apiKey) || Object.keys(raw).some(key => !fields[kind].includes(key))) return invalid();
  if (kind === "translation") {
    const preset = listPresets("ai").find(item => item.id === SILICONFLOW_TRANSLATE_PROVIDER_ID);
    if (!preset) return invalid();
    return { kind, row: normalize("ai", { ...preset, apiKey }, []) };
  }
  if (!cleanText(id) || reserved.has(id) || !cleanText(presetId) || reserved.has(presetId) ||
      !cleanText(name) || typeof enabled !== "boolean" || !cleanText(baseUrl) ||
      !/^https:\/\/[^/@]+(?:\/|$)/.test(baseUrl) || /[\\?#\s]/.test(baseUrl)) return invalid();
  const input = { id, presetId, name, baseUrl, enabled, apiKey };
  if (kind === "ai") {
    const { protocol, models, requiresKey } = raw;
    if (!isAiProtocol(protocol) || !Array.isArray(models) || !models.every(cleanText) ||
        typeof requiresKey !== "boolean") return invalid();
    return { kind, row: normalize(kind, { ...input, protocol, models, requiresKey }, []) };
  }
  const { type, model, supportsTimestamps } = raw;
  if (!cleanText(type)) return invalid();
  if (kind === "search") return { kind, row: normalize(kind, { ...input, type }, []) };
  if (isBuiltinOfflineAsrProvider(raw) || isDeepSeekAsrProvider(raw) ||
      (model !== "" && !cleanText(model)) || typeof supportsTimestamps !== "boolean" ||
      (type === "tencent-asr" && !hasValidTencentCredentials(apiKey))) return invalid();
  const row = normalize(kind, { ...input, type, model, supportsTimestamps }, []);
  if (row.type !== type || row.apiKey !== apiKey) return invalid();
  return { kind, row };
}

interface Candidate {
  family: Family;
  row: Provider;
  previous: Provider | undefined;
  preview: TransferEntry;
}

function candidates(text: string, config: Providers): Candidate[] {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data) || Object.keys(data).length !== 1 || !Array.isArray(data.entries) ||
        !data.entries.length) return invalid();
    const seen = new Set<string>();
    const entries = data.entries.map(parseEntry);
    const secrets = entries.flatMap(({ row }) => {
      if (row.type !== "tencent-asr") return [row.apiKey];
      const { secretId, secretKey } = decodeTencentCredentials(row.apiKey);
      return [secretId, secretKey];
    });
    return entries.map(({ kind, row }, index): Candidate => {
      const family = kind === "translation" ? "ai" : kind;
      const { id, name, baseUrl } = row;
      const metadata = [id, name, baseUrl, row.presetId, row.model ?? "", ...row.models ?? []];
      if (metadata.some(field => secrets.some(secret => field.includes(secret)))) return invalid();
      const identity = family + ":" + id;
      if (seen.has(identity)) return invalid();
      seen.add(identity);
      const previous = config[family].find(item => item.id === id);
      const status = !previous ? "add" :
        previous.baseUrl === baseUrl && previous.apiKey === row.apiKey ? "keep" : "conflict";
      return {
        family, row, previous,
        preview: { index, kind, name, baseUrl, previousBaseUrl: previous?.baseUrl ?? "", status }
      };
    });
  } catch {
    return invalid();
  }
}

function validateSelection(rows: Candidate[], selected: number[], replacements: number[], config: Providers) {
  const confirmed = new Set(replacements);
  if (!selected.length || new Set(selected).size !== selected.length || confirmed.size !== replacements.length) {
    return invalid();
  }
  const changes = selected.map(index => {
    if (!Number.isInteger(index) || !rows[index]) return invalid();
    const item = rows[index];
    if (item.preview.status === "keep" || (item.preview.status === "conflict") !== confirmed.has(index)) {
      return invalid();
    }
    confirmed.delete(index);
    const current = config[item.family].find(row => row.id === item.row.id);
    if (JSON.stringify(current) !== JSON.stringify(item.previous)) {
      throw new Error("本机平台已变更，请重新接收并核对。");
    }
    return item;
  });
  if (confirmed.size) return invalid();
  return changes;
}

type TransferCommands = Pick<AndroidSettingsCommands, "previewTransfer" | "confirmTransfer" | "cancelTransfer">;

export function createTransferCommands<T extends Providers & { settings: { asrSiliconFlowPaidConfirmed?: boolean } }>(
  read: () => Promise<T>, save: (config: T) => Promise<void>
): TransferCommands {
  let pending: { token: string; rows: Candidate[]; expiresAtMillis: number; timer: ReturnType<typeof setTimeout> } | undefined;

  function take(token: string) {
    if (!pending || pending.token !== token) return;
    const active = pending;
    pending = undefined;
    clearTimeout(active.timer);
    return active;
  }

  return {
    async previewTransfer(token, text, expiresAtMillis) {
      if (pending) take(pending.token);
      const rows = candidates(text, await read());
      const remaining = expiresAtMillis - Date.now();
      if (!token || !Number.isSafeInteger(expiresAtMillis) || remaining <= 0) return invalid();
      const timer = setTimeout(() => take(token), remaining);
      pending = { token, rows, expiresAtMillis, timer };
      return rows.map(item => ({ ...item.preview }));
    },
    async cancelTransfer(token) {
      take(token);
    },
    async confirmTransfer(token, selected, replacements) {
      const active = take(token);
      const config = await read();
      if (!active || active.expiresAtMillis <= Date.now()) return invalid();
      const changes = validateSelection(active.rows, selected, replacements, config);
      for (const { family, row } of changes) {
        const rows = config[family];
        const index = rows.findIndex(item => item.id === row.id);
        if (index < 0) rows.push(row);
        else rows[index] = row;
        if (family === "asr") config.settings.asrSiliconFlowPaidConfirmed = false;
      }
      await save(config);
    }
  };
}
