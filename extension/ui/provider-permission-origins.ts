import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import { resolveMossLivePermissionOrigins } from "../live/live-protocol-constants.js";
import type { ProviderEditorKind } from "./provider-editor.js";

export interface ProviderPermissionOriginContext {
  presetId?: string;
  type?: string;
}

export function resolveProviderPermissionOrigins(
  kind: ProviderEditorKind,
  baseUrl: string,
  model?: string,
  context?: ProviderPermissionOriginContext
): string[] {
  switch (kind) {
    case "asr":
      return resolveAsrPermissionOrigins({
        baseUrl,
        ...(context?.presetId !== undefined ? { presetId: context.presetId } : {}),
        ...(context?.type !== undefined ? { type: context.type } : {})
      });
    case "live":
      return resolveMossLivePermissionOrigins(baseUrl, model, context?.type);
    case "ai":
    case "search":
      return [baseUrl];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
