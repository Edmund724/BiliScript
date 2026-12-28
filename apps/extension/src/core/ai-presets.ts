import { PRESETS, type AiProviderPreset } from "@biliscript/core/settings/presets";

export const MAGPIE_BASE_URL = "http://127.0.0.1:3425";

const magpie: AiProviderPreset = {
  id: "magpie",
  name: "Magpie",
  baseUrl: MAGPIE_BASE_URL + "/v1",
  protocolBaseUrls: { anthropic: MAGPIE_BASE_URL, gemini: MAGPIE_BASE_URL },
  requiresKey: false
};

export const EXTENSION_AI_PRESETS = PRESETS.flatMap(preset => preset.id === "custom" ? [magpie, preset] : [preset]);
