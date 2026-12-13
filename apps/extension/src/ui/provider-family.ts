import { createProviderFamilyRows as createRows, type CreateFamilyRowsDeps } from "@biliscript/reader/ui/provider-family";
import { sendRuntimeMessage } from "../shared/messaging.js";

export * from "@biliscript/reader/ui/provider-family";

export function createProviderFamilyRows(deps: Omit<CreateFamilyRowsDeps, "saveSettings">) {
  return createRows({ ...deps, saveSettings: settings => sendRuntimeMessage({ type: "save-settings", settings }) });
}
