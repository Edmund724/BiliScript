import { closeProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { resetUiState } from "./reset-ui-state.js";

export { flushMicrotasks, waitForFast } from "./reset-ui-state.js";

export function resetProviderEditorState(): void {
  closeProviderEditor(true);
  resetUiState();
}
