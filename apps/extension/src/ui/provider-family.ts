import { createProviderFamilyRows as createRows, type CreateFamilyRowsDeps } from "@biliscript/reader/ui/provider-family";
import { sendRuntimeMessage } from "../shared/messaging.js";

export * from "@biliscript/reader/ui/provider-family";

export function createProviderFamilyRows(deps: Omit<CreateFamilyRowsDeps, "saveSettings" | "canReorder">) {
  return createRows({ ...deps, canReorder: true, saveSettings: settings => sendRuntimeMessage({ type: "save-settings", settings }) });
}
