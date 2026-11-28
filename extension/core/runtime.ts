import { DEFAULT_SETTINGS, type Settings } from "./defaults.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { getErrorMessage, withTimeout } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";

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
