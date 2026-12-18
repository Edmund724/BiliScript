import { OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { mountOfflineAsrModelPanel } from "../ui/offline-asr-model-panel.js";

export function mountOcrModelPanel(container: HTMLElement): { dispose(): void } {
  const panel = mountOfflineAsrModelPanel({ container, modelId: OCR_MODEL_ID });
  void panel.refresh();
  return panel;
}
