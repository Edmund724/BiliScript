import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import { resolveMossLivePermissionOrigins } from "../live/live-protocol-constants.js";
import type { ProviderEditorKind, ProviderPermissionOriginTarget } from "@biliscript/reader/ui/provider-preset-policy";

export * from "@biliscript/reader/ui/provider-preset-policy";

export function resolveProviderPermissionOrigins(
  kind: ProviderEditorKind,
  target: ProviderPermissionOriginTarget
): string[] {
  switch (kind) {
    case "asr":
      return resolveAsrPermissionOrigins({
        baseUrl: target.baseUrl,
        ...(target.streamingUrl !== undefined ? { streamingUrl: target.streamingUrl } : {}),
        ...(target.presetId !== undefined ? { presetId: target.presetId } : {}),
        ...(target.type !== undefined ? { type: target.type } : {}),
        ...(target.includeTencentFlash !== undefined
          ? { includeTencentFlash: target.includeTencentFlash }
          : {})
      });
    case "live":
      return resolveMossLivePermissionOrigins(target.baseUrl, target.model, target.type);
    case "ai":
    case "search":
      return [target.baseUrl];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
