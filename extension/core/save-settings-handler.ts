import { withOkResponse } from "./provider-handlers.js";
import { isSearchOptOut } from "../search/search-opt-out.js";
import type { SaveSettingsResponse } from "../shared/messaging-protocol.js";

export interface SaveSettingsHandlerDeps {
  saveSettingsWithInvalidate: (payload: unknown) => Promise<unknown>;
  getSettingsSnapshot: () => Promise<{ webSearchEnabled?: boolean }>;
  onSearchOptOut?: () => Promise<void>;
  onSettingsSaved?: () => Promise<void>;
}

export function createSaveSettingsHandler({
  saveSettingsWithInvalidate,
  getSettingsSnapshot,
  onSearchOptOut,
  onSettingsSaved
}: SaveSettingsHandlerDeps): (
  message: unknown,
  sender: unknown,
  sendResponse: (response: SaveSettingsResponse) => void
) => void {
  return function handleSaveSettings(
    message: unknown,
    _sender: unknown,
    sendResponse: (response: SaveSettingsResponse) => void
  ): void {
    withOkResponse(
      (async () => {
        const payload =
          message && typeof message === "object" && "settings" in message && message.settings
            ? message.settings
            : {};
        const searchOptOut = isSearchOptOut(
          (await getSettingsSnapshot()).webSearchEnabled === true,
          payload
        );
        await saveSettingsWithInvalidate(payload);
        if (searchOptOut && onSearchOptOut) {
          await onSearchOptOut();
        }
        await onSettingsSaved?.();
        return { ok: true as const };
      })(),
      sendResponse
    );
  };
}
