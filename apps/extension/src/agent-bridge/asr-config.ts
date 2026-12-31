import type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";

export function bridgeAsrConfigKey(provider: AsrProvider, language: string | undefined): string {
  return JSON.stringify([
    provider.id, provider.type, provider.presetId, provider.baseUrl, provider.model?.trim() || "",
    language?.trim() || "auto", provider.supportsTimestamps !== false
  ]);
}

export async function bridgeAsrConfigHash(key: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
