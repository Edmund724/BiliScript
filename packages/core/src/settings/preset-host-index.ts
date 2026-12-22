import { PRESETS } from "./presets.js";

const PRESET_HOST_INDEX = new Map<string, string>();

export function hostOf(baseUrl: unknown): string {
  try {
    return new URL(String(baseUrl || "")).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const LEGACY_PAYG_HOST_PRESET_IDS = {
  "dashscope.aliyuncs.com": "qwen",
  "api.xiaomimimo.com": "mimo",
  "api.siliconflow.cn": "siliconflow"
} as const;

for (const preset of PRESETS) {
  const host = hostOf(preset.baseUrl);
  if (host) {
    PRESET_HOST_INDEX.set(host, preset.id);
  }
}
for (const [host, presetId] of Object.entries(LEGACY_PAYG_HOST_PRESET_IDS)) {
  PRESET_HOST_INDEX.set(host, presetId);
}

export function presetIdForHost(host: string): string | null {
  return PRESET_HOST_INDEX.get(host) ?? null;
}
