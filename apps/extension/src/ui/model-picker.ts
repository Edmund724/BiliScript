import { wireModelPicker as wire, type WireModelPickerOptions } from "@biliscript/reader/ui/model-picker";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";

export * from "@biliscript/reader/ui/model-picker";

export function wireModelPicker(row: HTMLElement, options: Omit<WireModelPickerOptions, "requestOrigins">): void {
  wire(row, { ...options, requestOrigins: requestProviderOriginsViaBackground });
}
