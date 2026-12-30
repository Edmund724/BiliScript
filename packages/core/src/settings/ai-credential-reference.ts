import {
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  MAGPIE_AI_BASE_URL,
  MAGPIE_AI_PRESET_ID,
  MAGPIE_ASR_PRESET_ID,
  PRESETS,
  effectivePresetBaseUrl,
  normalizeMagpieGatewayBaseUrl,
  type AiProviderPreset
} from "./presets.js";

export type AiCredentialPresetLike = Pick<
  AiProviderPreset,
  "id" | "name" | "baseUrl" | "protocol" | "protocolBaseUrls"
>;

export type AiCredentialReferenceTarget = "gemini-live" | "deepseek-asr" | "magpie-asr";

export type AiCredentialEndpointKind = "official-https" | "magpie-gateway";

export type AiCredentialStatus = "ok" | "no-record" | "unofficial" | "no-key";

export interface AiCredentialRecordLike {
  id?: string;
  name?: string;
  presetId?: string;
  baseUrl?: string;
  protocol?: string;
  enabled?: boolean;
  hasSavedKey?: boolean;
}

export interface AiCredentialResolution<T extends AiCredentialRecordLike = AiCredentialRecordLike> {
  status: AiCredentialStatus;
  record: T | null;
}

export interface AiCredentialKeyResolution {
  key: string;
  status: AiCredentialStatus;
}

export interface AiCredentialReferenceSpec {
  readonly target: AiCredentialReferenceTarget;
  readonly consumerKind: "live" | "asr";
  readonly consumerPresetId: string;
  readonly aiPresetId: string;
  readonly endpointKind: AiCredentialEndpointKind;
  readonly officialHost: string;
  readonly keyOptional?: boolean;
  readonly rowStatusText: Readonly<Record<AiCredentialStatus, string>>;
}

export const AI_CREDENTIAL_REFERENCE_SPECS: Readonly<
  Record<AiCredentialReferenceTarget, AiCredentialReferenceSpec>
> = {
  "gemini-live": {
    target: "gemini-live",
    consumerKind: "live",
    consumerPresetId: "gemini-live",
    aiPresetId: "gemini",
    endpointKind: "official-https",
    officialHost: "generativelanguage.googleapis.com",
    rowStatusText: {
      ok: "已复用 AI 平台 Key",
      "no-record": "尚未配置官方 Gemini AI Key",
      "no-key": "官方 Gemini AI Key 缺失或引用已失效",
      unofficial: "AI 平台配置的并非 Gemini 官方接口地址"
    }
  },
  "deepseek-asr": {
    target: "deepseek-asr",
    consumerKind: "asr",
    consumerPresetId: DEEPSEEK_ASR_PRESET_ID,
    aiPresetId: "deepseek",
    endpointKind: "official-https",
    officialHost: "api.deepseek.com",
    rowStatusText: {
      ok: "已复用 AI 平台 Key",
      "no-record": "尚未配置官方 DeepSeek AI Key",
      "no-key": "官方 DeepSeek AI Key 缺失或引用已失效",
      unofficial: "AI 平台配置的并非 DeepSeek 官方接口地址"
    }
  },
  "magpie-asr": {
    target: "magpie-asr",
    consumerKind: "asr",
    consumerPresetId: MAGPIE_ASR_PRESET_ID,
    aiPresetId: MAGPIE_AI_PRESET_ID,
    endpointKind: "magpie-gateway",
    officialHost: "",
    keyOptional: true,
    rowStatusText: {
      ok: "已复用 AI 平台 Magpie 网关配置",
      "no-record": "未配置 AI 平台 Magpie，使用默认本机网关（免 Key）",
      "no-key": "AI 平台 Magpie 未保存 Key，将按免 Key 连接",
      unofficial: "AI 平台 Magpie 的网关地址无效"
    }
  }
};

const ALL_CREDENTIAL_SPECS: readonly AiCredentialReferenceSpec[] = Object.values(
  AI_CREDENTIAL_REFERENCE_SPECS
);

export function extractHttpsHost(baseUrl: unknown): string {
  const raw = String(baseUrl || "").trim();
  if (!raw) return "";
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    const url = new URL(withScheme);
    if (url.protocol !== "https:") return "";
    if (url.port && url.port !== "443") return "";
    return url.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isOfficialAiCredentialEndpoint(
  target: AiCredentialReferenceTarget,
  baseUrl: unknown
): boolean {
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  if (spec.endpointKind === "magpie-gateway") {
    return normalizeMagpieGatewayBaseUrl(baseUrl) !== "";
  }
  return extractHttpsHost(baseUrl) === spec.officialHost;
}

export function resolveAiCredentialEndpointBaseUrl(
  target: AiCredentialReferenceTarget,
  record: AiCredentialRecordLike | null | undefined,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): string {
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  if (spec.endpointKind === "magpie-gateway") {
    const fallbackPreset: AiCredentialPresetLike = {
      id: MAGPIE_AI_PRESET_ID,
      name: "Magpie",
      baseUrl: MAGPIE_AI_BASE_URL
    };
    const preset =
      presets.find((item) => item?.id === spec.aiPresetId) ?? fallbackPreset;
    return normalizeMagpieGatewayBaseUrl(effectivePresetBaseUrl(record, preset));
  }
  return target === "deepseek-asr" ? DEEPSEEK_ASR_BASE_URL : "";
}

export function resolveAiCredentialTargetForConsumer(
  kind: "live" | "asr",
  presetId: string | null | undefined
): AiCredentialReferenceTarget | null {
  const normalizedPresetId = String(presetId || "").trim();
  if (!normalizedPresetId) return null;
  return (
    ALL_CREDENTIAL_SPECS.find(
      (spec) => spec.consumerKind === kind && spec.consumerPresetId === normalizedPresetId
    )?.target ?? null
  );
}

export function isAiCredentialKeyOptional(target: AiCredentialReferenceTarget): boolean {
  return AI_CREDENTIAL_REFERENCE_SPECS[target].keyOptional === true;
}

export function usesAiCredentialReference(
  kind: string,
  presetId: string | null | undefined
): boolean {
  const normalizedPresetId = String(presetId || "").trim();
  if (!normalizedPresetId) return false;
  return ALL_CREDENTIAL_SPECS.some(
    (spec) => spec.consumerKind === kind && spec.consumerPresetId === normalizedPresetId
  );
}

export function getAiCredentialStatusText(
  target: AiCredentialReferenceTarget,
  status: AiCredentialStatus
): string {
  return AI_CREDENTIAL_REFERENCE_SPECS[target].rowStatusText[status];
}

export function getAiCredentialSourceLabel(
  target: AiCredentialReferenceTarget,
  record: AiCredentialRecordLike | null | undefined,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): string {
  const name = String(record?.name || "").trim();
  if (name) return name;
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  return (
    presets.find((item) => item?.id === spec.aiPresetId)?.name ||
    (spec.aiPresetId === MAGPIE_AI_PRESET_ID ? "Magpie" : spec.officialHost)
  );
}

export function resolveAiCredentialReference<T extends AiCredentialRecordLike>(
  target: AiCredentialReferenceTarget,
  aiProviders: readonly T[] | null | undefined,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): AiCredentialResolution<T> {
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  const list = Array.isArray(aiProviders) ? aiProviders : [];
  const preset = presets.find((item) => item?.id === spec.aiPresetId) || null;
  let sawUnofficial = false;

  for (const record of list) {
    if (!record || record.enabled === false) continue;
    if (String(record.presetId || "") !== spec.aiPresetId) continue;
    if (isOfficialAiCredentialEndpoint(target, effectivePresetBaseUrl(record, preset))) {
      if (!spec.keyOptional && record.hasSavedKey === false) {
        return { status: "no-key", record };
      }
      return { status: "ok", record };
    }
    sawUnofficial = true;
  }

  return { status: sawUnofficial ? "unofficial" : "no-record", record: null };
}

export function resolveAiCredentialKey(
  target: AiCredentialReferenceTarget,
  aiProviders: readonly AiCredentialRecordLike[] | null | undefined,
  aiKeys: Record<string, string> | null | undefined,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): AiCredentialKeyResolution {
  const { status, record } = resolveAiCredentialReference(target, aiProviders, presets);
  if (status !== "ok" || !record) {
    return { key: "", status };
  }
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  const id = String(record.id || "").trim();
  if (!id) {
    return { key: "", status: spec.keyOptional ? "ok" : "no-key" };
  }
  const key = String(aiKeys?.[id] || "").trim();
  if (!key) {
    return { key: "", status: spec.keyOptional ? "ok" : "no-key" };
  }
  return { key, status: "ok" };
}

export interface AiCredentialRowAnnotation {
  presetId?: string;
  statusNote?: string;
  credentialStatus?: AiCredentialStatus;
  credentialSource?: string;
}

export function annotateAiCredentialRows<T extends AiCredentialRowAnnotation>(
  kind: string,
  items: T[],
  aiProviders: readonly AiCredentialRecordLike[] | null | undefined,
  presets: readonly AiCredentialPresetLike[] = PRESETS,
  statusOverrides: Partial<Record<AiCredentialReferenceTarget, AiCredentialStatus>> = {}
): T[] {
  const matchingSpecs = ALL_CREDENTIAL_SPECS.filter((spec) => spec.consumerKind === kind);
  if (matchingSpecs.length === 0 || items.length === 0) {
    return items;
  }

  let result = items;
  for (const spec of matchingSpecs) {
    if (!result.some((item) => String(item.presetId || "") === spec.consumerPresetId)) {
      continue;
    }
    const resolution = resolveAiCredentialReference(spec.target, aiProviders, presets);
    const status = statusOverrides[spec.target] ?? resolution.status;
    const text = spec.rowStatusText[status];
    const source = status === "ok" && resolution.status === "ok"
      ? getAiCredentialSourceLabel(spec.target, resolution.record, presets)
      : "";
    const exposeCredentialStatus = !spec.keyOptional || status === "ok";
    result = result.map((item) =>
      String(item.presetId || "") === spec.consumerPresetId
        ? {
            ...item,
            statusNote: text,
            ...(exposeCredentialStatus ? { credentialStatus: status } : {}),
            ...(source ? { credentialSource: source } : {})
          }
        : item
    );
  }
  return result;
}

export type AiCredentialMessage =
  | { type: "ai-providers-list" }
  | { type: "get-ai-provider-key"; providerId: string };

export type AiCredentialMessageSender = (message: AiCredentialMessage) => Promise<{
  ok?: boolean;
  providers?: AiCredentialRecordLike[];
  apiKey?: string;
}>;

export interface AiCredentialQueryResult extends AiCredentialKeyResolution {
  record: AiCredentialRecordLike | null;
  baseUrl: string;
}

export async function queryAiCredential(
  target: AiCredentialReferenceTarget,
  send: AiCredentialMessageSender,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): Promise<AiCredentialQueryResult> {
  try {
    const resp = await send({ type: "ai-providers-list" });
    if (!resp?.ok || !Array.isArray(resp.providers)) {
      return { key: "", status: "no-record", record: null, baseUrl: "" };
    }
    const { status, record } = resolveAiCredentialReference(target, resp.providers, presets);
    if (status !== "ok" || !record?.id) {
      return { key: "", status, record, baseUrl: "" };
    }
    const baseUrl = resolveAiCredentialEndpointBaseUrl(target, record, presets);
    const keyOptional = isAiCredentialKeyOptional(target);
    if (keyOptional && record.hasSavedKey === false) {
      return { key: "", status: "ok", record, baseUrl };
    }
    const keyResp = await send({ type: "get-ai-provider-key", providerId: record.id });
    const key = keyResp?.ok ? String(keyResp.apiKey || "").trim() : "";
    if (!key) {
      return {
        key: "",
        status: keyOptional ? "ok" : "no-key",
        record,
        baseUrl
      };
    }
    return { key, status: "ok", record, baseUrl };
  } catch {
    return { key: "", status: "no-record", record: null, baseUrl: "" };
  }
}

export async function queryAiCredentialKey(
  target: AiCredentialReferenceTarget,
  send: AiCredentialMessageSender,
  presets: readonly AiCredentialPresetLike[] = PRESETS
): Promise<AiCredentialKeyResolution> {
  const { key, status } = await queryAiCredential(target, send, presets);
  return { key, status };
}
