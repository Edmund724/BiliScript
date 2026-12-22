import type { OnnxBackend, OnnxWasmRuntimeInfo } from "./onnx-runtime-manager.js";
import type { DecodedCtcToken } from "./sensevoice-decoder.js";

export interface OfflineAsrSegment {
  readonly from: number;
  readonly to: number;
  readonly content: string;
}

export interface OfflineAsrTranscribeOptions {
  readonly language?: string;
  readonly chunkOffsetSec?: number;
  readonly signal?: AbortSignal;
}

export interface OfflineAsrTranscribeResult {
  readonly tokens?: readonly DecodedCtcToken[];
  readonly segments: readonly OfflineAsrSegment[];
  readonly text: string;
  readonly backend: OnnxBackend;
  readonly durationSec: number;
}

export interface OfflineAsrSelfTestOptions {
  readonly language?: string;
  readonly signal?: AbortSignal;
}

export interface OfflineAsrSelfTestResult {
  readonly ok: true;
  readonly backend: OnnxBackend;
  readonly threads?: number;
  readonly elapsedMs: number;
}

export interface OfflineAsrEngine {
  readonly id: string;
  readonly modelId: string;
  readonly sampleRate: number;
  isModelInstalled(): Promise<boolean>;
  warmUp?(options?: { signal?: AbortSignal }): Promise<void>;
  transcribeChunk(
    pcm16k: Float32Array,
    options?: OfflineAsrTranscribeOptions
  ): Promise<OfflineAsrTranscribeResult>;
  selfTest(options?: OfflineAsrSelfTestOptions): Promise<OfflineAsrSelfTestResult>;
  getActiveBackend(): OnnxBackend | null;
  getLastBackend(): OnnxBackend | null;
  getRuntimeInfo?(): OnnxWasmRuntimeInfo;
  resetObservedBackend?(): void;
  release(): Promise<void>;
}

export interface OfflineAsrEngineRegistry {
  register(engine: OfflineAsrEngine): void;
  get(id: string): OfflineAsrEngine | null;
  getByModelId(modelId: string): OfflineAsrEngine | null;
  list(): readonly OfflineAsrEngine[];
  releaseAll(): Promise<void>;
}

export function createOfflineAsrEngineRegistry(
  initialEngines: readonly OfflineAsrEngine[] = []
): OfflineAsrEngineRegistry {
  const byId = new Map<string, OfflineAsrEngine>();
  const byModelId = new Map<string, OfflineAsrEngine>();

  function register(engine: OfflineAsrEngine): void {
    byId.set(engine.id, engine);
    byModelId.set(engine.modelId, engine);
  }

  for (const engine of initialEngines) {
    register(engine);
  }

  return {
    register,
    get(id: string): OfflineAsrEngine | null {
      return byId.get(id) ?? null;
    },
    getByModelId(modelId: string): OfflineAsrEngine | null {
      return byModelId.get(modelId) ?? null;
    },
    list(): readonly OfflineAsrEngine[] {
      return Array.from(byId.values());
    },
    async releaseAll(): Promise<void> {
      await Promise.all(Array.from(byId.values()).map((engine) => engine.release()));
    }
  };
}
