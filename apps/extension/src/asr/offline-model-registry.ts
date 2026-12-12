import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/presets";

export const SENSEVOICE_SMALL_INT8_MODEL_ID = BUILTIN_OFFLINE_ASR_MODEL_ID;

export type OfflineModelSourceId = "modelscope" | "huggingface";

export interface OfflineModelFileSpec {
  readonly name: string;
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
  readonly sources: Readonly<Record<OfflineModelSourceId, OfflineModelSourceSpec>>;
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

const SENSEVOICE_SMALL_INT8_SOURCES: Readonly<Record<OfflineModelSourceId, OfflineModelSourceSpec>> = {
  modelscope: {
    id: "modelscope",
    label: "ModelScope（国内直连）",
    baseUrl: "https://www.modelscope.cn/models/iic/SenseVoiceSmall-onnx/resolve/master/",
    permissionOrigins: [
      "https://www.modelscope.cn/*",
      "https://*.modelscope.cn/*"
    ]
  },
  huggingface: {
    id: "huggingface",
    label: "HuggingFace（备用源）",
    baseUrl: "https://huggingface.co/haixuantao/SenseVoiceSmall-onnx/resolve/main/",
    permissionOrigins: [
      "https://huggingface.co/*",
      "https://*.hf.co/*",
      "https://*.huggingface.co/*"
    ]
  }
};

export const SENSEVOICE_SMALL_INT8_SPEC: OfflineModelSpec = {
  id: SENSEVOICE_SMALL_INT8_MODEL_ID,
  name: "SenseVoice Small (int8)",
  totalBytes: 241581392,
  files: SENSEVOICE_SMALL_INT8_FILES,
  defaultSource: "modelscope",
  fallbackOrder: ["modelscope", "huggingface"],
  sources: SENSEVOICE_SMALL_INT8_SOURCES
};

export function isOfflineModelSourceId(value: unknown): value is OfflineModelSourceId {
  return value === "modelscope" || value === "huggingface";
}

export function getOfflineModelSpec(modelId: string = SENSEVOICE_SMALL_INT8_MODEL_ID): OfflineModelSpec | null {
  return modelId === SENSEVOICE_SMALL_INT8_MODEL_ID ? SENSEVOICE_SMALL_INT8_SPEC : null;
}

export function listOfflineModelSpecs(): readonly OfflineModelSpec[] {
  return [SENSEVOICE_SMALL_INT8_SPEC];
}

export function resolveOfflineModelFileUrl(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId,
  fileName: string
): string {
  const base = spec.sources[sourceId].baseUrl;
  return base.endsWith("/") ? `${base}${fileName}` : `${base}/${fileName}`;
}

export function getOfflineModelSourcePermissionOrigins(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId
): readonly string[] {
  return spec.sources[sourceId].permissionOrigins;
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
