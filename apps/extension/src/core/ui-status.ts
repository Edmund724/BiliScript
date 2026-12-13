import { uiState } from "@biliscript/reader/core/state";

export function setStatus(text: string): void {
  uiState.setStatusText(String(text || ""));
}
