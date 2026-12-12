import { withOkResponse, type MessageErrorEnvelope } from "./provider-http-shared.js";

export type SaveSettingsResponse = { ok: true } | MessageErrorEnvelope;

export interface SaveSettingsSnapshot {
  webSearchEnabled?: boolean;
  activeAsrProviderId?: string;
  asrSiliconFlowPaidConfirmed?: boolean;
  videoCacheMaxMb?: number;
}

export interface SaveSettingsCompletedContext {
  prevSnapshot: SaveSettingsSnapshot;
  payload: unknown;
}

export interface SaveSettingsHandlerDeps {
  saveSettingsWithInvalidate: (payload: unknown) => Promise<unknown>;
  getSettingsSnapshot: () => Promise<SaveSettingsSnapshot>;
  onSettingsSaved?: (context: SaveSettingsCompletedContext) => Promise<void>;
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
        const effectivePayload = applyAsrProviderSwitchReset(
          rawPayload,
          prevSnapshot.activeAsrProviderId
        );
        await saveSettingsWithInvalidate(effectivePayload);
        await onSettingsSaved?.({ prevSnapshot, payload: effectivePayload });
        return { ok: true as const };
      })(),
      sendResponse
    );
  };
}
