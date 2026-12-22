import { PRESETS } from "./presets.js";

const PRESET_HOST_INDEX = new Map<string, string>();

export function hostOf(baseUrl: unknown): string {
  try {
    return new URL(String(baseUrl || "")).hostname.toLowerCase();
  } catch {
    return "";
  }
}

for (const preset of PRESETS) {
  const host = hostOf(preset.baseUrl);
  if (host) {
    PRESET_HOST_INDEX.set(host, preset.id);
  }
}
// 已保存记录与自定义端点可能仍指向按量 API 旧域名，保留平台识别。
PRESET_HOST_INDEX.set("dashscope.aliyuncs.com", "qwen");
PRESET_HOST_INDEX.set("api.xiaomimimo.com", "mimo");
PRESET_HOST_INDEX.set("api.siliconflow.cn", "siliconflow");

export function presetIdForHost(host: string): string | null {
  return PRESET_HOST_INDEX.get(host) ?? null;
}
