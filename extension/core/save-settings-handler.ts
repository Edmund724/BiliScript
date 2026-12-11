import { withOkResponse } from "./provider-handlers.js";
import { isSearchOptOut } from "../search/search-opt-out.js";
import type { SaveSettingsResponse } from "../shared/messaging-protocol.js";

export interface SaveSettingsHandlerDeps {
  saveSettingsWithInvalidate: (payload: unknown) => Promise<unknown>;
  getSettingsSnapshot: () => Promise<{
    webSearchEnabled?: boolean;
    activeAsrProviderId?: string;
    asrSiliconFlowPaidConfirmed?: boolean;
  }>;
  onSearchOptOut?: () => Promise<void>;
  onSettingsSaved?: () => Promise<void>;
}

function applyAsrProviderSwitchReset(
  payload: unknown,
  prevActiveAsrProviderId: unknown
): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }
  if (
    !("activeAsrProviderId" in payload) ||
    !Object.hasOwn(payload, "activeAsrProviderId") ||
    payload.activeAsrProviderId === undefined ||
    ("asrSiliconFlowPaidConfirmed" in payload &&
      Object.hasOwn(payload, "asrSiliconFlowPaidConfirmed") &&
      payload.asrSiliconFlowPaidConfirmed !== undefined)
  ) {
    return payload;
  }
  const prevId = typeof prevActiveAsrProviderId === "string" ? prevActiveAsrProviderId.trim() : "";
  const nextId = typeof payload.activeAsrProviderId === "string" ? payload.activeAsrProviderId.trim() : "";
  if (!prevId || prevId === nextId) {
    return payload;
  }
  return {
    ...payload,
    asrSiliconFlowPaidConfirmed: false
  };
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
        const rawPayload =
          message && typeof message === "object" && "settings" in message && message.settings
            ? message.settings
            : {};
        const prevSnapshot = await getSettingsSnapshot();
        const searchOptOut = isSearchOptOut(prevSnapshot.webSearchEnabled === true, rawPayload);
        const effectivePayload = applyAsrProviderSwitchReset(
          rawPayload,
          prevSnapshot.activeAsrProviderId
        );
        await saveSettingsWithInvalidate(effectivePayload);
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
