import { DEFAULT_SETTINGS, type Settings } from "@biliscript/core/settings/defaults";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { getErrorMessage, withTimeout } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";

export async function getSettings(timeoutMs = 5000): Promise<Settings> {
  try {
    const response = await withTimeout(
      sendRuntimeMessage({ type: "get-settings" }),
      timeoutMs,
      new Error("getSettings timeout")
    );
    if (!response?.ok) {
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS, ...(response.settings || {}) };
  } catch (error) {
    logWarn("[BILISCRIPT] getSettings fallback to defaults", getErrorMessage(error));
    return { ...DEFAULT_SETTINGS };
  }
}
