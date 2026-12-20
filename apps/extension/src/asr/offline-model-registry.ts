import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/presets";

export const SENSEVOICE_SMALL_INT8_MODEL_ID = BUILTIN_OFFLINE_ASR_MODEL_ID;
export const OCR_MODEL_ID = "pp-ocrv6-tiny";
export const OCR_DETECTOR_ID = `${OCR_MODEL_ID}-det`;
export const OCR_RECOGNIZER_ID = `${OCR_MODEL_ID}-rec`;

export type OfflineModelSourceId = "modelscope" | "huggingface";

export interface OfflineModelFileSpec {
  readonly name: string;
  readonly remotePath?: Readonly<Record<OfflineModelSourceId, string>>;
  readonly bytes: number;
  readonly sha256: string;
}

export interface OfflineModelSourceSpec {
  readonly id: OfflineModelSourceId;
  readonly label: string;
  readonly baseUrl: string;
  readonly permissionOrigins: readonly string[];
}

export interface OfflineModelSpec {
  readonly id: string;
  readonly name: string;
  readonly totalBytes: number;
  readonly files: readonly OfflineModelFileSpec[];
  readonly defaultSource: OfflineModelSourceId;
  readonly fallbackOrder: readonly OfflineModelSourceId[];
  readonly sources: Readonly<Partial<Record<OfflineModelSourceId, OfflineModelSourceSpec>>>;
}

const SENSEVOICE_SMALL_INT8_FILES: readonly OfflineModelFileSpec[] = [
  {
    name: "model_quant.onnx",
    bytes: 241216270,
    sha256: "21dc965f689a78d1604717bf561e40d5a236087c85a95584567835750549e822"
  },
  {
    name: "tokens.json",
    bytes: 352064,
    sha256: "a2594fc1474e78973149cba8cd1f603ebed8c39c7decb470631f66e70ce58e97"
  },
  {
    name: "am.mvn",
    bytes: 11203,
    sha256: "29b3c740a2c0cfc6b308126d31d7f265fa2be74f3bb095cd2f143ea970896ae5"
  },
  {
    name: "config.yaml",
    bytes: 1855,
    sha256: "f71e239ba36705564b5bf2d2ffd07eece07b8e3f2bbf6d2c99d8df856339ac19"
  }
];

function modelSources(paths: Readonly<Record<OfflineModelSourceId, string>>) {
  return {
    defaultSource: "modelscope",
    fallbackOrder: ["modelscope", "huggingface"],
    sources: {
      modelscope: {
        id: "modelscope",
        label: "ModelScope（国内直连）",
        baseUrl: "https://www.modelscope.cn/models/" + paths.modelscope,
        permissionOrigins: ["https://www.modelscope.cn/*", "https://*.modelscope.cn/*"]
      },
      huggingface: {
        id: "huggingface",
        label: "HuggingFace（备用源）",
        baseUrl: "https://huggingface.co/" + paths.huggingface,
        permissionOrigins: ["https://huggingface.co/*", "https://*.hf.co/*", "https://*.huggingface.co/*"]
      }
    }
  } as const;
}

export const SENSEVOICE_SMALL_INT8_SPEC: OfflineModelSpec = {
  id: SENSEVOICE_SMALL_INT8_MODEL_ID,
  name: "SenseVoice Small (int8)",
  totalBytes: 241581392,
  files: SENSEVOICE_SMALL_INT8_FILES,
  ...modelSources({
    modelscope: "iic/SenseVoiceSmall-onnx/resolve/master/",
    huggingface: "haixuantao/SenseVoiceSmall-onnx/resolve/main/"
  })
};

function recognitionFile(file: string) {
  return {
    modelscope: "PP-OCRv6_tiny_rec_onnx/resolve/a0542d3d31b789512446abc4ddbdda0d48e764e8/" + file,
    huggingface: "PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/" + file
  };
}

const OCR_MODEL_FILES = [
  {
    name: "det.onnx",
    remotePath: {
      modelscope: "PP-OCRv6_tiny_det_onnx/resolve/750411b8371743f219e6fd76c33372292f55f92f/inference.onnx",
      huggingface: "PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx"
    },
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
] as const satisfies readonly OfflineModelFileSpec[];

export const OCR_MODEL_SPEC = {
  id: OCR_MODEL_ID,
  name: "PP-OCRv6 tiny",
  totalBytes: OCR_MODEL_FILES.reduce((total, file) => total + file.bytes, 0),
  files: OCR_MODEL_FILES,
  ...modelSources({ modelscope: "PaddlePaddle/", huggingface: "PaddlePaddle/" })
} as const satisfies OfflineModelSpec;

export function isOfflineModelSourceId(value: unknown): value is OfflineModelSourceId {
  return value === "modelscope" || value === "huggingface";
}

export function getOfflineModelSpec(modelId: string = SENSEVOICE_SMALL_INT8_MODEL_ID): OfflineModelSpec | null {
  return listOfflineModelSpecs().find((spec) => spec.id === modelId) ?? null;
}

export function listOfflineModelSpecs(): readonly OfflineModelSpec[] {
  return typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? [SENSEVOICE_SMALL_INT8_SPEC]
    : [SENSEVOICE_SMALL_INT8_SPEC, OCR_MODEL_SPEC];
}

export function getOfflineModelSource(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId
): OfflineModelSourceSpec {
  const source = spec.sources[sourceId];
  if (!source) throw new Error(`${spec.name} 不支持此下载源，请重新选择。`);
  return source;
}

export function resolveOfflineModelFileUrl(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId,
  fileName: string
): string {
  const base = getOfflineModelSource(spec, sourceId).baseUrl;
  const file = spec.files.find((entry) => entry.name === fileName);
  if (!file) throw new Error(`${spec.name} 的下载清单中没有文件 ${fileName}。`);
  return base + (file.remotePath?.[sourceId] ?? file.name);
}

export function getOfflineModelSourcePermissionOrigins(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId
): readonly string[] {
  return getOfflineModelSource(spec, sourceId).permissionOrigins;
}

export function getAlternateOfflineModelSource(
  spec: OfflineModelSpec,
  currentSource: OfflineModelSourceId
): OfflineModelSourceId | null {
  for (const candidate of spec.fallbackOrder) {
    if (candidate !== currentSource) {
      return candidate;
    }
  }
  return null;
}
