import type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { sha256Hex } from "../asr/sha256-stream.js";

export function bridgeAsrConfigHash(provider: AsrProvider, language: string | undefined): string {
  const config = JSON.stringify([
    provider.id, provider.type, provider.presetId, provider.baseUrl, provider.model.trim(),
    language?.trim() || "auto", provider.supportsTimestamps !== false
  ]);
  return sha256Hex(new TextEncoder().encode(config));
}
