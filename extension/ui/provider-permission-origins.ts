import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import { resolveMossLivePermissionOrigins } from "../live/live-protocol-constants.js";
import type { ProviderEditorKind } from "./provider-editor.js";

export function resolveProviderPermissionOrigins(
  kind: ProviderEditorKind,
  baseUrl: string,
  model?: string
): string[] {
  switch (kind) {
    case "asr":
      return resolveAsrPermissionOrigins({ baseUrl });
    case "live":
      return resolveMossLivePermissionOrigins(baseUrl, model);
    case "ai":
    case "search":
      return [baseUrl];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
