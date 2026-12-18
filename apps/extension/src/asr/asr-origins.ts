import {
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS,
  BCUT_ASR_BASE_URL,
  BCUT_ASR_PRESET_ID,
  BCUT_EXTRA_PERMISSION_ORIGINS,
  TENCENT_ASR_DEFAULT_HOST,
  TENCENT_ASR_FLASH_HOST,
  TENCENT_ASR_PRESET_ID,
  TENCENT_EXTRA_PERMISSION_ORIGINS
} from "@biliscript/core/settings/presets";

const BAILIAN_API_HOSTNAME = "dashscope.aliyuncs.com";

export interface AsrPermissionOriginInput {
  baseUrl?: string;
  presetId?: string;
  type?: string;
  includeTencentFlash?: boolean;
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
  return hostname === TENCENT_ASR_DEFAULT_HOST || hostname === TENCENT_ASR_FLASH_HOST;
}

export function resolveAsrPermissionOrigins(input: AsrPermissionOriginInput): string[] {
  if ((input.type || input.presetId) === BCUT_ASR_PRESET_ID) {
    return [BCUT_ASR_BASE_URL, ...BCUT_EXTRA_PERMISSION_ORIGINS];
  }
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
  const shouldIncludeTencentFlash =
    input.includeTencentFlash !== false || readHostname(baseUrl) === TENCENT_ASR_FLASH_HOST;
  if (shouldIncludeTencentFlash && isTencentAsrOriginInput(input, baseUrl)) {
    for (const extraOrigin of TENCENT_EXTRA_PERMISSION_ORIGINS) {
      if (!origins.includes(extraOrigin)) {
        origins.push(extraOrigin);
      }
    }
  }
  return origins;
}
