import { OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { mountOfflineAsrModelPanel } from "../ui/offline-asr-model-panel.js";

export function mountOcrModelPanel(container: HTMLElement, modelId: string = OCR_MODEL_ID): { dispose(): void } {
  const panel = mountOfflineAsrModelPanel({ container, modelId });
  void panel.refresh();
  return panel;
}
