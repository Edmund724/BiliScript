import { OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { mountOfflineAsrModelPanel, type OfflineAsrModelPanelOptions } from "../ui/offline-asr-model-panel.js";

export type OcrModelPanelOptions = Pick<
  OfflineAsrModelPanelOptions,
  "layout" | "primaryActionLabel" | "readyActionLabel" | "onReadyAction" | "onDownloadReady"
>;

export function mountOcrModelPanel(
  container: HTMLElement,
  modelId: string = OCR_MODEL_ID,
  options: OcrModelPanelOptions = {}
) {
  const panel = mountOfflineAsrModelPanel({ container, modelId, ...options });
  void panel.refresh();
  return panel;
}
