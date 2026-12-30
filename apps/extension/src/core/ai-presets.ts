import {
  MAGPIE_AI_BASE_URL,
  MAGPIE_AI_PRESET_ID,
  MAGPIE_GATEWAY_ORIGIN,
  PRESETS,
  type AiProviderPreset
} from "@biliscript/core/settings/presets";

export const MAGPIE_BASE_URL = MAGPIE_GATEWAY_ORIGIN;

const magpie: AiProviderPreset = {
  id: MAGPIE_AI_PRESET_ID,
  name: "Magpie",
  baseUrl: MAGPIE_AI_BASE_URL,
  protocolBaseUrls: { anthropic: MAGPIE_BASE_URL, gemini: MAGPIE_BASE_URL },
  requiresKey: false
};

export const EXTENSION_AI_PRESETS = PRESETS.flatMap(preset => preset.id === "custom" ? [magpie, preset] : [preset]);
