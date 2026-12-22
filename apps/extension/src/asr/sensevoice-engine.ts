import { OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR } from "@biliscript/core/settings/asr-failure-notice";
import type {
  OfflineAsrEngine,
  OfflineAsrSelfTestOptions,
  OfflineAsrSelfTestResult,
  OfflineAsrTranscribeOptions,
  OfflineAsrTranscribeResult
} from "./offline-asr-engine.js";
import {
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";
import {
  DEFAULT_ONNX_IDLE_TIMEOUT_MS,
  createOnnxRuntimeManager,
  type OnnxBackend,
  type OnnxFeeds,
  type OnnxOutputs,
  type OnnxRuntimeManager,
  type OnnxSessionHandle,
  type OnnxTensorLike,
  type OnnxWasmRuntimeInfo
} from "./onnx-runtime-manager.js";
import { decodeSenseVoiceCtc, parseSenseVoiceTokens } from "./sensevoice-decoder.js";
import {
  SENSEVOICE_FEATURE_DIM,
  SENSEVOICE_SAMPLE_RATE,
  extractSenseVoiceFeatures,
  parseSenseVoiceAmMvn,
  type SenseVoiceCmvn
} from "./sensevoice-frontend.js";

export const SENSEVOICE_ENGINE_ID = SENSEVOICE_SMALL_INT8_MODEL_ID;
export const SENSEVOICE_MODEL_FILE = "model_quant.onnx" as const;
export const SENSEVOICE_TOKENS_FILE = "tokens.json" as const;
export const SENSEVOICE_CMVN_FILE = "am.mvn" as const;
export const SENSEVOICE_TEXTNORM_WITH_ITN = 14 as const;
export const SENSEVOICE_TEXTNORM_WITHOUT_ITN = 15 as const;

export const SENSEVOICE_LANGUAGE_IDS = {
  auto: 0,
  zh: 3,
  en: 4,
  yue: 7,
  ja: 11,
  ko: 12
} as const;

export type SenseVoiceLanguageCode = keyof typeof SENSEVOICE_LANGUAGE_IDS;

export { OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR };
export const OFFLINE_MODEL_NOT_INSTALLED_TRANSCRIBE_ERROR =
  "离线语音模型尚未下载，请先在设置页下载模型" as const;

export interface SenseVoiceEngineDeps {
  readonly spec?: OfflineModelSpec;
  readonly store?: OfflineModelStore;
  readonly runtimeManager?: OnnxRuntimeManager;
  readonly idleTimeoutMs?: number;
  readonly onBackendUsed?: (backend: OnnxBackend) => void;
  readonly now?: () => number;
}

export function resolveSenseVoiceLanguageId(language?: string): number {
  const raw = String(language ?? "auto").trim().toLowerCase();
  if (!raw || raw === "auto") return SENSEVOICE_LANGUAGE_IDS.auto;
  if (raw === "yue" || raw === "zh-hk" || raw === "zh-yue" || raw === "cantonese") {
    return SENSEVOICE_LANGUAGE_IDS.yue;
  }
  if (raw === "zh" || raw.startsWith("zh-")) return SENSEVOICE_LANGUAGE_IDS.zh;
  if (raw === "en" || raw.startsWith("en-")) return SENSEVOICE_LANGUAGE_IDS.en;
  if (raw === "ja" || raw.startsWith("ja-") || raw === "jp") return SENSEVOICE_LANGUAGE_IDS.ja;
  if (raw === "ko" || raw.startsWith("ko-") || raw === "kr") return SENSEVOICE_LANGUAGE_IDS.ko;
  return SENSEVOICE_LANGUAGE_IDS.auto;
}

export function createSenseVoiceSelfTestPcm(sampleRate = SENSEVOICE_SAMPLE_RATE): Float32Array {
  const pcm = new Float32Array(sampleRate);
  for (let i = 0; i < sampleRate; i += 1) {
    pcm[i] = 0.02 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return pcm;
}

function makeAbortError(): Error {
  const err = new Error("离线转写已取消");
  err.name = "AbortError";
  return err;
}

function disposeMap(map: OnnxFeeds | OnnxOutputs): void {
  for (const key of Object.keys(map)) {
    const tensor = map[key];
    if (tensor && "dispose" in tensor && typeof tensor.dispose === "function") {
      try {
        tensor.dispose();
      } catch {
      }
    }
  }
}

function readFirstInt(tensor: OnnxTensorLike | undefined): number | undefined {
  if (!tensor) return undefined;
  const data = tensor.data;
  if (Array.isArray(data)) {
    const n = Number(data[0]);
    return Number.isFinite(n) ? Math.floor(n) : undefined;
  }
  const first: unknown = Reflect.get(data, 0);
  if (typeof first === "bigint") return Number(first);
  if (typeof first === "number" && Number.isFinite(first)) return Math.floor(first);
  return undefined;
}

function readLogitsView(outputs: OnnxOutputs): {
  logits: Float32Array;
  logitsLength: number;
  vocabSize: number;
  encoderOutLen?: number;
} {
  const tensor = outputs.ctc_logits ?? outputs[Object.keys(outputs)[0] ?? ""];
  if (!tensor || !Array.isArray(tensor.dims) || tensor.dims.length < 2) {
    throw new Error("SenseVoice 输出 ctc_logits 异常");
  }
  const dims = tensor.dims;
  const vocabSize = Number(dims[dims.length - 1]) || 0;
  const logitsLength = Number(dims[dims.length - 2]) || 0;
  if (!(logitsLength > 0) || !(vocabSize > 0)) {
    throw new Error("SenseVoice 输出形状无效");
  }
  const raw = tensor.data;
  const logits =
    raw instanceof Float32Array
      ? raw
      : raw instanceof Float64Array
        ? Float32Array.from(raw)
        : Array.isArray(raw)
          ? Float32Array.from(raw, Number)
          : null;
  if (!logits) {
    throw new Error("SenseVoice 输出数据类型异常");
  }
  const encoderOutLen = readFirstInt(outputs.encoder_out_lens);
  return {
    logits,
    logitsLength,
    vocabSize,
    ...(encoderOutLen !== undefined ? { encoderOutLen } : {})
  };
}

export function createSenseVoiceEngine(deps: SenseVoiceEngineDeps = {}): OfflineAsrEngine {
  const spec = deps.spec ?? SENSEVOICE_SMALL_INT8_SPEC;
  const store = deps.store ?? createOfflineModelStore();
  const runtimeManager = deps.runtimeManager ?? createOnnxRuntimeManager();
  const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS;
  const onBackendUsed = deps.onBackendUsed;
  const now = deps.now ?? Date.now;

  let cachedArtifacts: { tokens: readonly string[]; cmvn: SenseVoiceCmvn } | null = null;
  let pendingArtifacts: Promise<{ tokens: readonly string[]; cmvn: SenseVoiceCmvn }> | null = null;
  let pendingModelBytes: Promise<Uint8Array> | null = null;
  let lastBackend: OnnxBackend | null = null;

  async function isModelInstalled(): Promise<boolean> {
    return (await store.getStatus(spec)).installed;
  }

  async function ensureInstalled(missingMessage: string): Promise<void> {
    if (!(await isModelInstalled())) {
      throw Object.assign(new Error(missingMessage), { kind: "no-asr-config" });
    }
  }

  async function ensureArtifacts(missingMessage: string): Promise<{ tokens: readonly string[]; cmvn: SenseVoiceCmvn }> {
    if (cachedArtifacts) return cachedArtifacts;
    if (pendingArtifacts) return pendingArtifacts;
    const loadTask = (async () => {
      await ensureInstalled(missingMessage);
      const [tokensText, mvnText] = await Promise.all([
        store.readFileText(spec.id, SENSEVOICE_TOKENS_FILE),
        store.readFileText(spec.id, SENSEVOICE_CMVN_FILE)
      ]);
      const loaded = {
        tokens: parseSenseVoiceTokens(tokensText),
        cmvn: parseSenseVoiceAmMvn(mvnText)
      };
      cachedArtifacts = loaded;
      return loaded;
    })();
    pendingArtifacts = loadTask;
    try {
      return await loadTask;
    } finally {
      if (pendingArtifacts === loadTask) {
        pendingArtifacts = null;
      }
    }
  }

  async function readModelBytesOnce(missingMessage: string): Promise<Uint8Array> {
    if (pendingModelBytes) {
      return pendingModelBytes;
    }
    const readTask = (async () => {
      await ensureInstalled(missingMessage);
      return store.readFileBytes(spec.id, SENSEVOICE_MODEL_FILE);
    })();
    pendingModelBytes = readTask;
    try {
      return await readTask;
    } finally {
      if (pendingModelBytes === readTask) {
        pendingModelBytes = null;
      }
    }
  }

  async function acquireSession(missingMessage: string): Promise<OnnxSessionHandle> {
    if (runtimeManager.hasActiveSession(spec.id)) {
      return runtimeManager.acquireSession({
        modelId: spec.id,
        modelSource: new Uint8Array(0),
        idleTimeoutMs
      });
    }
    const modelSource = await readModelBytesOnce(missingMessage);
    return runtimeManager.acquireSession({
      modelId: spec.id,
      modelSource,
      idleTimeoutMs
    });
  }

  async function runSessionAndDecode(
    session: OnnxSessionHandle,
    data: Float32Array,
    numFrames: number,
    languageId: number,
    tokens: readonly string[],
    chunkOffsetSec: number,
    chunkDurationSec: number
  ) {
    const [speech, speechLengths, language, textnorm] = await Promise.all([
      runtimeManager.createTensor("float32", data, [1, numFrames, SENSEVOICE_FEATURE_DIM]),
      runtimeManager.createTensor("int32", new Int32Array([numFrames]), [1]),
      runtimeManager.createTensor("int32", new Int32Array([languageId]), [1]),
      runtimeManager.createTensor("int32", new Int32Array([SENSEVOICE_TEXTNORM_WITH_ITN]), [1])
    ]);
    const feeds: OnnxFeeds = { speech, speech_lengths: speechLengths, language, textnorm };
    let outputs: OnnxOutputs | null = null;
    try {
      outputs = await session.run(feeds);
      const rawOutput = readLogitsView(outputs);
      return decodeSenseVoiceCtc({
        ...rawOutput,
        tokens,
        chunkOffsetSec,
        chunkDurationSec
      });
    } finally {
      disposeMap(feeds);
      if (outputs) disposeMap(outputs);
    }
  }

  async function transcribeInternal(
    pcm16k: Float32Array,
    options: OfflineAsrTranscribeOptions,
    missingMessage: string
  ): Promise<OfflineAsrTranscribeResult> {
    const signal = options.signal;
    const checkAbort = (): void => {
      if (signal?.aborted) throw makeAbortError();
    };
    checkAbort();

    const durationSec = pcm16k.length / SENSEVOICE_SAMPLE_RATE;
    const artifacts = await ensureArtifacts(missingMessage);
    checkAbort();

    const features = extractSenseVoiceFeatures(pcm16k, artifacts.cmvn);
    if (features.numFrames === 0) {
      return {
        segments: [],
        text: "",
        backend: runtimeManager.getSessionBackend(spec.id) ?? lastBackend ?? "wasm",
        durationSec
      };
    }

    const languageId = resolveSenseVoiceLanguageId(options.language);
    const session = await acquireSession(missingMessage);
    checkAbort();

    let decoded;
    try {
      decoded = await runSessionAndDecode(
        session,
        features.data,
        features.numFrames,
        languageId,
        artifacts.tokens,
        options.chunkOffsetSec ?? 0,
        durationSec
      );
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw makeAbortError();
      }
      throw error;
    }
    checkAbort();

    lastBackend = session.backend;
    try {
      onBackendUsed?.(session.backend);
    } catch {
    }

    return {
      segments: decoded.segments,
      tokens: decoded.tokens,
      text: decoded.text,
      backend: session.backend,
      durationSec
    };
  }

  return {
    id: spec.id,
    modelId: spec.id,
    sampleRate: SENSEVOICE_SAMPLE_RATE,
    isModelInstalled,

    async warmUp(options: { signal?: AbortSignal } = {}): Promise<void> {
      if (options.signal?.aborted) {
        return;
      }
      if (!(await isModelInstalled())) {
        return;
      }
      if (options.signal?.aborted) {
        return;
      }
      await Promise.all([
        ensureArtifacts(OFFLINE_MODEL_NOT_INSTALLED_TRANSCRIBE_ERROR),
        acquireSession(OFFLINE_MODEL_NOT_INSTALLED_TRANSCRIBE_ERROR)
      ]);
    },

    transcribeChunk(
      pcm16k: Float32Array,
      options: OfflineAsrTranscribeOptions = {}
    ): Promise<OfflineAsrTranscribeResult> {
      return transcribeInternal(pcm16k, options, OFFLINE_MODEL_NOT_INSTALLED_TRANSCRIBE_ERROR);
    },

    async selfTest(options: OfflineAsrSelfTestOptions = {}): Promise<OfflineAsrSelfTestResult> {
      const startedAt = now();
      await ensureInstalled(OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR);
      const res = await transcribeInternal(
        createSenseVoiceSelfTestPcm(SENSEVOICE_SAMPLE_RATE),
        {
          language: options.language ?? "auto",
          ...(options.signal !== undefined ? { signal: options.signal } : {})
        },
        OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR
      );
      const runtimeInfo = runtimeManager.getWasmRuntimeInfo();
      return {
        ok: true,
        backend: res.backend,
        threads: runtimeInfo.threads,
        elapsedMs: Math.max(0, now() - startedAt)
      };
    },

    getActiveBackend(): OnnxBackend | null {
      return runtimeManager.getSessionBackend(spec.id);
    },

    getLastBackend(): OnnxBackend | null {
      return lastBackend;
    },

    getRuntimeInfo(): OnnxWasmRuntimeInfo {
      return runtimeManager.getWasmRuntimeInfo();
    },

    resetObservedBackend(): void {
      lastBackend = null;
    },

    async release(): Promise<void> {
      cachedArtifacts = null;
      pendingArtifacts = null;
      pendingModelBytes = null;
      await runtimeManager.releaseSession(spec.id);
    }
  };
}
