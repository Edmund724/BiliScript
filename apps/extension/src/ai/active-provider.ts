import { NO_ACTIVE_MODEL_MESSAGE } from "@biliscript/core/settings/overview-setup-error";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { resolveCatalogModel } from "@biliscript/core/shared/selected-provider";
import type { ResolvedAiProvider } from "@biliscript/core/ai/types";
import { isAiProtocol } from "@biliscript/core/ai/protocol-vocab";

export async function resolveActiveProvider(): Promise<ResolvedAiProvider> {
  const resp = await sendRuntimeMessage({ type: "resolve-ai-provider" });
  if (!resp?.ok) {
    throw new Error(String(resp?.error || "解析 AI 平台配置失败"));
  }
  const model = String(resp.model || "").trim() || firstCatalogModel(resp.provider);
  if (!model) {
    throw new Error(NO_ACTIVE_MODEL_MESSAGE);
  }
  const rawProtocol = resp.provider?.protocol;
  const protocol = isAiProtocol(rawProtocol) ? rawProtocol : undefined;
  return {
    ...(resp.provider?.id ? { id: resp.provider.id } : {}),
    baseUrl: String(resp.provider?.baseUrl || "").trim(),
    apiKey: String(resp.apiKey || "").trim(),
    model,
    presetId: String(resp.provider?.presetId || ""),
    ...(protocol !== undefined ? { protocol } : {})
  };
}

export function firstCatalogModel(provider: { models?: unknown; model?: unknown } | null | undefined): string {
  return resolveCatalogModel(provider);
}
