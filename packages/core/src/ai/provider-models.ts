import type { HttpStreamPort } from "../ports/http-stream.js";
import { presetBaseUrlForProtocol } from "../settings/presets.js";
import {
  resolveAdapter,
  type ListModelsResult,
  type ModelListFetchImpl
} from "./protocol-adapter.js";

export type ModelListPresetLike = Parameters<typeof presetBaseUrlForProtocol>[0];

export interface ResolveAiModelListTargetInput {
  baseUrl?: string | null;
  protocol?: string | null;
  preset?: ModelListPresetLike;
}

export interface AiModelListTarget {
  baseUrl: string;
  permissionBaseUrls: string[];
}

export interface ListProviderModelsInput {
  baseUrl?: string;
  apiKey?: string;
  protocol?: string;
  preset?: ModelListPresetLike;
  fetchImpl?: ModelListFetchImpl;
  http?: HttpStreamPort;
}

export type FetchProviderModelsResult = ListModelsResult;

export function resolveAiModelListTarget({
  baseUrl,
  protocol,
  preset
}: ResolveAiModelListTargetInput = {}): AiModelListTarget {
  const trimmedBaseUrl = String(baseUrl || "").trim();
  const normalizedProtocol = resolveAdapter(protocol ?? undefined).protocol;
  const presetAnthropicBaseUrl = presetBaseUrlForProtocol(preset, "anthropic");
  const presetOpenaiBaseUrl = presetBaseUrlForProtocol(preset, "openai");
  const probeBaseUrl =
    normalizedProtocol === "anthropic" &&
    Boolean(preset) &&
    trimmedBaseUrl === presetAnthropicBaseUrl &&
    Boolean(presetOpenaiBaseUrl)
      ? presetOpenaiBaseUrl
      : trimmedBaseUrl;
  const permissionBaseUrls = [...new Set([trimmedBaseUrl, probeBaseUrl].filter(Boolean))];
  return {
    baseUrl: probeBaseUrl,
    permissionBaseUrls
  };
}

export async function listProviderModels({
  baseUrl,
  apiKey,
  protocol,
  preset,
  fetchImpl,
  http
}: ListProviderModelsInput): Promise<FetchProviderModelsResult> {
  const { baseUrl: normalizedBaseUrl } = resolveAiModelListTarget({
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(preset !== undefined ? { preset } : {})
  });
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  try {
    return await resolveAdapter(protocol).listModels({
      baseUrl: normalizedBaseUrl,
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
      ...(http !== undefined ? { http } : {})
    });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false, error: "无法解析模型列表" };
    }
    const errorMessage =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
    return { ok: false, error: errorMessage || String(error) };
  }
}
