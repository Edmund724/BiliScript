export const OCR_MODEL_ID = "pp-ocrv6-tiny";
export const OCR_MODEL_NAME = "PP-OCRv6 tiny";

function sourceFilePaths(modelscope: string, huggingface: string) {
  return {
    modelscope,
    huggingface,
    "hf-mirror": huggingface
  };
}

function recognitionFile(file: string) {
  return sourceFilePaths(
    "PP-OCRv6_tiny_rec_onnx/resolve/a0542d3d31b789512446abc4ddbdda0d48e764e8/" + file,
    "PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/" + file
  );
}

export const OCR_MODEL_FILES = [
  {
    name: "det.onnx",
    remotePath: sourceFilePaths(
      "PP-OCRv6_tiny_det_onnx/resolve/750411b8371743f219e6fd76c33372292f55f92f/inference.onnx",
      "PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx"
    ),
    bytes: 1780590,
    sha256: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8"
  },
  {
    name: "tiny.onnx",
    remotePath: recognitionFile("inference.onnx"),
    bytes: 4462639,
    sha256: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6"
  },
  {
    name: "tiny.yml",
    remotePath: recognitionFile("inference.yml"),
    bytes: 55571,
    sha256: "66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1"
  }
] as const;
