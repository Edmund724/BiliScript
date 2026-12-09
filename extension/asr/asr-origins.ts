import {
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS,
  TENCENT_ASR_PRESET_ID,
  TENCENT_EXTRA_PERMISSION_ORIGINS
} from "../core/presets.js";

const BAILIAN_API_HOSTNAME = "dashscope.aliyuncs.com";
const TENCENT_API_HOSTNAME = "asr.tencentcloudapi.com";
const TENCENT_FLASH_API_HOSTNAME = "asr.cloud.tencent.com";

export interface AsrPermissionOriginInput {
  baseUrl?: string;
  presetId?: string;
  type?: string;
}

function readHostname(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isBailianAsrOriginInput(input: AsrPermissionOriginInput, baseUrl: string): boolean {
  if (input.presetId === BAILIAN_ASR_PRESET_ID) return true;
  if (input.type === "dashscope-paraformer") return true;
  return readHostname(baseUrl) === BAILIAN_API_HOSTNAME;
}

function isTencentAsrOriginInput(input: AsrPermissionOriginInput, baseUrl: string): boolean {
  if (input.presetId === TENCENT_ASR_PRESET_ID) return true;
  if (input.type === "tencent-asr") return true;
  const hostname = readHostname(baseUrl);
  return hostname === TENCENT_API_HOSTNAME || hostname === TENCENT_FLASH_API_HOSTNAME;
}

export function resolveAsrPermissionOrigins(input: AsrPermissionOriginInput): string[] {
  const baseUrl = String(input.baseUrl || "").trim();
  const origins: string[] = [];
  if (baseUrl) {
    origins.push(baseUrl);
  }
  if (isBailianAsrOriginInput(input, baseUrl)) {
    for (const extraOrigin of BAILIAN_EXTRA_PERMISSION_ORIGINS) {
      if (!origins.includes(extraOrigin)) {
        origins.push(extraOrigin);
      }
    }
  }
  if (isTencentAsrOriginInput(input, baseUrl)) {
    for (const extraOrigin of TENCENT_EXTRA_PERMISSION_ORIGINS) {
      if (!origins.includes(extraOrigin)) {
        origins.push(extraOrigin);
      }
    }
  }
  return origins;
}
