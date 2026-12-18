import { uiState } from "@biliscript/reader/state/page-state";

export function setStatus(text: string): void {
  uiState.setStatusText(String(text || ""));
}
