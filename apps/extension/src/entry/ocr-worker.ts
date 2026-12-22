import { createOnnxRuntimeManager, ORT_WASM_BUNDLE_PATH, ORT_WASM_DIR_PATH } from "../asr/onnx-runtime-manager.js";
import { createRecognizer, type OcrModel, type Recognizer } from "../ocr/engine-recognizer.js";
import { probe, readRegion } from "../ocr/engine-region.js";
import type { OcrFrame } from "../ocr/workers.js";

let reader: Recognizer | undefined;

self.onmessage = async ({ data }: MessageEvent<OcrModel | OcrFrame>) => {
  try {
    if ("alphabet" in data) {
      const runtime = createOnnxRuntimeManager({
        ...(__BILISCRIPT_TARGET__ === "firefox" ? { getHardwareConcurrency: () => 1 } : {}),
        getWasmPaths: () => new URL(ORT_WASM_DIR_PATH, self.location.origin).href,
        ortLoader: () => import(new URL(ORT_WASM_BUNDLE_PATH, self.location.origin).href)
      });
      reader = createRecognizer(runtime, data, new AbortController().signal);
      return;
    }
    if (!reader) return self.postMessage(null);
    const { frame, area, change } = data;
    self.postMessage(area ? await readRegion(reader, frame, area, change) : await probe(reader, frame));
  } catch {
    self.postMessage(null);
  } finally {
    if ("frame" in data) data.frame.close();
  }
};
