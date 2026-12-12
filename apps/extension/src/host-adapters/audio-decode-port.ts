import type {
  AudioDecodeOptions,
  AudioDecodePort,
  AudioDecoderSession,
  AudioSourceChunk,
  AudioSourceDescriptor
} from "@biliscript/core/ports/audio-decode";
import type { HttpStreamPort, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import { createFmp4AdtsStream, isFragmentedMp4 } from "@biliscript/core/asr/adts";
import {
  ASR_DECODE_TIMEOUT_MS,
  ASR_DOWNLOAD_LIMIT_MESSAGE,
  ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES,
  MAX_AUDIO_BYTES
} from "@biliscript/core/asr/protocol";
import { extractMediaHost } from "@biliscript/core/bilibili/media-cdn";
import { getErrorMessage, withTimeout } from "@biliscript/core/shared/error-helpers";
import { createExtensionHttpStreamPort } from "./http-stream-port.js";

export const DEFAULT_AUDIO_TARGET_SAMPLE_RATE = 16_000;
export const DEFAULT_AUDIO_TARGET_CHANNELS = 1;

const HEAD_PROBE_TIMEOUT_MS = 5_000;
const MAX_DOWNLOAD_FAILURE_REASONS = 4;
const DEFAULT_STREAM_MOOFS_PER_SEGMENT = 2;

export type DecodeAudioSegmentFn = (
  bytes: Uint8Array,
  options: {
    readonly targetSampleRate: number;
    readonly targetChannels: number;
    readonly signal?: AbortSignal;
  }
) => Promise<Float32Array>;

export interface AudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioContextLike {
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBufferLike>;
  close(): void | Promise<void>;
}

export interface OfflineAudioContextLike {
  readonly destination: unknown;
  createBufferSource(): {
    buffer: AudioBufferLike | null;
    connect(destination: unknown): void;
    start(when?: number): void;
  };
  startRendering(): Promise<AudioBufferLike>;
}

export type AudioContextConstructorLike = new () => AudioContextLike;
export type OfflineAudioContextConstructorLike = new (
  numberOfChannels: number,
  length: number,
  sampleRate: number
) => OfflineAudioContextLike;

export interface ExtensionAudioDecodePortOptions {
  readonly targetSampleRate?: number;
  readonly targetChannels?: number;
  readonly http?: HttpStreamPort;
  readonly decodeBytes?: DecodeAudioSegmentFn;
  readonly createDecoder?: (
    options?: AudioDecodeOptions
  ) => AudioDecoderSession | Promise<AudioDecoderSession>;
  readonly audioContextCtor?: AudioContextConstructorLike;
  readonly offlineAudioContextCtor?: OfflineAudioContextConstructorLike;
  readonly maxAudioBytes?: number;
  readonly downloadCapBytes?: number;
  readonly decodeTimeoutMs?: number;
  readonly headProbeTimeoutMs?: number;
  readonly extractFmp4Adts?: boolean;
  readonly moofsPerSegment?: number;
}

function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error("音频解码已中止");
  error.name = "AbortError";
  return error;
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function isAudioContextCtor(value: unknown): value is AudioContextConstructorLike {
  return typeof value === "function";
}

function isOfflineAudioContextCtor(value: unknown): value is OfflineAudioContextConstructorLike {
  return typeof value === "function";
}

function resolveGlobalAudioContextCtor(): AudioContextConstructorLike | null {
  if (typeof AudioContext === "function") {
    return AudioContext;
  }
  const webkitCtor: unknown = Reflect.get(globalThis, "webkitAudioContext");
  return isAudioContextCtor(webkitCtor) ? webkitCtor : null;
}

function resolveGlobalOfflineAudioContextCtor(): OfflineAudioContextConstructorLike | null {
  if (typeof OfflineAudioContext === "function") {
    return OfflineAudioContext;
  }
  const webkitCtor: unknown = Reflect.get(globalThis, "webkitOfflineAudioContext");
  return isOfflineAudioContextCtor(webkitCtor) ? webkitCtor : null;
}

function formatDownloadAttemptFailure(url: string, detail: string): string {
  const host = extractMediaHost(url);
  const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 60) || "请求失败";
  return host ? `${host}: ${cleanDetail}` : cleanDetail;
}

function isNonRetryableAudioError(error: unknown): boolean {
  const message = getErrorMessage(error);
  return (
    message === ASR_DOWNLOAD_LIMIT_MESSAGE ||
    message === "视频过长" ||
    message.startsWith("音频解码失败")
  );
}

function isMp4MimeType(mimeType: string | undefined): boolean {
  if (!mimeType) {
    return false;
  }
  const lower = mimeType.toLowerCase();
  return lower.includes("mp4") || lower.includes("m4a");
}

function isExplicitNonMp4MimeType(mimeType: string | undefined): boolean {
  if (!mimeType) {
    return false;
  }
  const lower = mimeType.toLowerCase();
  if (isMp4MimeType(lower)) {
    return false;
  }
  return (
    lower.includes("wav") ||
    lower.includes("mpeg") ||
    lower.includes("mp3") ||
    lower.includes("ogg") ||
    lower.includes("webm") ||
    lower.includes("flac") ||
    lower.includes("aac") ||
    lower.includes("pcm")
  );
}

async function probeAudioContentLength(
  http: HttpStreamPort,
  url: string,
  headers: Readonly<Record<string, string>> | undefined,
  maxAudioBytes: number,
  timeoutMs: number,
  signal: AbortSignal
): Promise<boolean> {
  let response: HttpStreamResponse;
  try {
    response = await http.request({
      url,
      method: "HEAD",
      ...(headers !== undefined ? { headers } : {}),
      timeoutMs,
      signal
    });
  } catch {
    return false;
  }
  try {
    if (!response.ok) {
      return false;
    }
    const rawLength = response.headers["content-length"];
    const length = Number(rawLength);
    if (Number.isFinite(length) && length > 0 && length > maxAudioBytes) {
      throw new Error("视频过长");
    }
    return true;
  } finally {
    await cancelResponseQuietly(response);
  }
}

async function cancelResponseQuietly(response: HttpStreamResponse): Promise<void> {
  try {
    await response.cancel("aborted");
  } catch {
  }
}

export function createExtensionAudioDecodePort(
  options: ExtensionAudioDecodePortOptions = {}
): AudioDecodePort {
  const defaultTargetSampleRate = normalizePositiveInt(
    options.targetSampleRate,
    DEFAULT_AUDIO_TARGET_SAMPLE_RATE
  );
  const defaultTargetChannels = normalizePositiveInt(
    options.targetChannels,
    DEFAULT_AUDIO_TARGET_CHANNELS
  );
  const maxAudioBytes = normalizePositiveInt(options.maxAudioBytes, MAX_AUDIO_BYTES);
  const downloadCapBytes = normalizePositiveInt(
    options.downloadCapBytes,
    ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES
  );
  const decodeTimeoutMs = normalizePositiveInt(options.decodeTimeoutMs, ASR_DECODE_TIMEOUT_MS);
  const headProbeTimeoutMs = normalizePositiveInt(
    options.headProbeTimeoutMs,
    HEAD_PROBE_TIMEOUT_MS
  );
  const http = options.http ?? createExtensionHttpStreamPort();

  async function* openUrlSource(
    source: Extract<AudioSourceDescriptor, { kind: "url" }>,
    isAborted: () => boolean
  ): AsyncIterableIterator<AudioSourceChunk> {
    const urls = source.urls.map((item) => item.trim()).filter(Boolean);
    if (urls.length === 0) {
      throw new Error("音频源 URL 列表为空");
    }

    const controller = new AbortController();
    const sourceSignal = source.signal;
    const onSourceAbort = (): void => {
      if (!controller.signal.aborted) {
        controller.abort(sourceSignal?.reason);
      }
    };
    if (sourceSignal) {
      if (sourceSignal.aborted) {
        controller.abort(sourceSignal.reason);
      } else {
        sourceSignal.addEventListener("abort", onSourceAbort, { once: true });
      }
    }

    const shouldAbort = (): boolean => isAborted() || controller.signal.aborted;
    const abortInflight = (): void => {
      if (!controller.signal.aborted) {
        controller.abort();
      }
    };

    let completed = false;
    let headDone = false;
    let totalBytes = 0;
    let yieldedIndex = 0;
    const failures: string[] = [];
    const recordFailure = (url: string, detail: string): void => {
      if (failures.length < MAX_DOWNLOAD_FAILURE_REASONS) {
        failures.push(formatDownloadAttemptFailure(url, detail));
      }
    };

    try {
      for (const url of urls) {
        if (shouldAbort()) {
          abortInflight();
          return;
        }
        if (!headDone) {
          headDone = await probeAudioContentLength(
            http,
            url,
            source.headers,
            maxAudioBytes,
            headProbeTimeoutMs,
            controller.signal
          );
        }
        if (shouldAbort()) {
          abortInflight();
          return;
        }

        let response: HttpStreamResponse;
        try {
          response = await http.request({
            url,
            method: "GET",
            ...(source.headers !== undefined ? { headers: source.headers } : {}),
            signal: controller.signal
          });
        } catch (error) {
          if (shouldAbort()) {
            abortInflight();
            return;
          }
          recordFailure(url, getErrorMessage(error));
          continue;
        }

        if (!response.ok) {
          const status = Number(response.status);
          recordFailure(url, Number.isFinite(status) && status > 0 ? `HTTP ${status}` : "HTTP error");
          await cancelResponseQuietly(response);
          continue;
        }

        const contentType = response.headers["content-type"] ?? source.mimeType;
        const forceExtract = options.extractFmp4Adts === true;
        const forcePassthrough =
          options.extractFmp4Adts === false ||
          (!forceExtract && isExplicitNonMp4MimeType(contentType));
        const preferExtractFromMime = !forcePassthrough && isMp4MimeType(contentType);

        let fmp4Stream =
          forceExtract || preferExtractFromMime
            ? createFmp4AdtsStream({
                maxBytes: Math.max(0, downloadCapBytes - totalBytes),
                requireFmp4Header: forceExtract,
                ...(options.moofsPerSegment !== undefined
                  ? { moofsPerSegment: options.moofsPerSegment }
                  : {})
              })
            : null;
        let autoDetectedMode: "pending" | "fmp4" | "passthrough" = fmp4Stream
          ? "fmp4"
          : forcePassthrough
            ? "passthrough"
            : "pending";
        let yieldedAny = false;
        let receivedBytes = 0;
        let streamCompleted = false;

        try {
          for await (const chunk of response.stream) {
            if (shouldAbort()) {
              abortInflight();
              await cancelResponseQuietly(response);
              return;
            }
            if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) {
              continue;
            }
            receivedBytes += chunk.byteLength;
            totalBytes += chunk.byteLength;
            if (totalBytes > downloadCapBytes) {
              throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
            }

            if (autoDetectedMode === "pending") {
              if (isFragmentedMp4(chunk)) {
                autoDetectedMode = "fmp4";
                fmp4Stream = createFmp4AdtsStream({
                  maxBytes: Math.max(0, downloadCapBytes - (totalBytes - chunk.byteLength)),
                  requireFmp4Header: false,
                  headProbeBytes: 0,
                  ...(options.moofsPerSegment !== undefined
                    ? { moofsPerSegment: options.moofsPerSegment }
                    : {})
                });
              } else {
                autoDetectedMode = "passthrough";
              }
            }

            if (fmp4Stream) {
              for (const segment of fmp4Stream.push(chunk)) {
                if (shouldAbort()) {
                  abortInflight();
                  await cancelResponseQuietly(response);
                  return;
                }
                yieldedAny = true;
                yield { segment, index: yieldedIndex };
                yieldedIndex += 1;
              }
            } else {
              yieldedAny = true;
              yield { segment: chunk, index: yieldedIndex };
              yieldedIndex += 1;
            }
          }
          streamCompleted = true;

          if (receivedBytes === 0) {
            recordFailure(url, "空响应");
            continue;
          }

          if (fmp4Stream) {
            for (const segment of fmp4Stream.flush()) {
              if (shouldAbort()) {
                abortInflight();
                return;
              }
              yieldedAny = true;
              yield { segment, index: yieldedIndex };
              yieldedIndex += 1;
            }
          }
          completed = true;
          return;
        } catch (error) {
          await cancelResponseQuietly(response);
          if (shouldAbort()) {
            abortInflight();
            return;
          }
          if (yieldedAny || isNonRetryableAudioError(error)) {
            throw error;
          }
          recordFailure(url, getErrorMessage(error));
          continue;
        } finally {
          if (!streamCompleted) {
            await cancelResponseQuietly(response);
          }
        }
      }

      throw new Error(
        failures.length > 0 ? `音频下载失败（${failures.join("；")}）` : "音频下载失败"
      );
    } finally {
      if (!completed || shouldAbort()) {
        abortInflight();
      }
      if (sourceSignal) {
        sourceSignal.removeEventListener("abort", onSourceAbort);
      }
    }
  }

  async function* openChunksSource(
    source: Extract<AudioSourceDescriptor, { kind: "chunks" }>,
    isAborted: () => boolean
  ): AsyncIterableIterator<AudioSourceChunk> {
    const shouldExtract =
      options.extractFmp4Adts === true ||
      (options.extractFmp4Adts !== false && isMp4MimeType(source.mimeType));
    const fmp4Stream = shouldExtract
      ? createFmp4AdtsStream({
          maxBytes: downloadCapBytes,
          moofsPerSegment: options.moofsPerSegment ?? DEFAULT_STREAM_MOOFS_PER_SEGMENT,
          requireFmp4Header: options.extractFmp4Adts === true,
          headProbeBytes: 0
        })
      : null;

    let totalBytes = 0;
    let yieldedIndex = 0;
    let receivedAny = false;

    for await (const chunk of source.stream) {
      if (isAborted()) {
        return;
      }
      if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) {
        continue;
      }
      receivedAny = true;
      totalBytes += chunk.byteLength;
      if (totalBytes > downloadCapBytes) {
        throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
      }
      if (fmp4Stream) {
        for (const segment of fmp4Stream.push(chunk)) {
          if (isAborted()) {
            return;
          }
          yield { segment, index: yieldedIndex };
          yieldedIndex += 1;
        }
      } else {
        yield { segment: chunk, index: yieldedIndex };
        yieldedIndex += 1;
      }
    }

    if (fmp4Stream && receivedAny && !isAborted()) {
      for (const segment of fmp4Stream.flush()) {
        if (isAborted()) {
          return;
        }
        yield { segment, index: yieldedIndex };
        yieldedIndex += 1;
      }
    }
  }

  function openAudioSource(
    source: AudioSourceDescriptor,
    isAborted: () => boolean
  ): AsyncIterableIterator<AudioSourceChunk> {
    switch (source.kind) {
      case "url":
        return openUrlSource(source, isAborted);
      case "chunks":
        return openChunksSource(source, isAborted);
      default: {
        const _exhaustive: never = source;
        return _exhaustive;
      }
    }
  }

  async function createWebAudioDecoderSession(
    targetSampleRate: number,
    targetChannels: number,
    signal?: AbortSignal
  ): Promise<AudioDecoderSession> {
    const AudioCtor = options.audioContextCtor ?? resolveGlobalAudioContextCtor();
    if (!AudioCtor) {
      throw new Error("当前环境没有 AudioContext，无法解码");
    }
    const OfflineCtor =
      options.offlineAudioContextCtor ?? resolveGlobalOfflineAudioContextCtor();
    const audioCtx = new AudioCtor();
    let closed = false;

    return {
      async decode(bytes: Uint8Array): Promise<Float32Array> {
        if (closed) {
          throw new Error("音频解码器已关闭");
        }
        if (signal?.aborted) {
          throw createAbortError(signal);
        }
        if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
          throw new Error("音频解码失败：输入音频数据为空");
        }

        const decodeWork = (async (): Promise<Float32Array> => {
          const decoded = await withTimeout(
            audioCtx.decodeAudioData(bytesToArrayBuffer(bytes)),
            decodeTimeoutMs,
            new Error("音频解码超时")
          );
          if (!decoded) {
            throw new Error("音频解码失败：无法解码音频数据");
          }
          if (
            !OfflineCtor &&
            decoded.sampleRate === targetSampleRate &&
            decoded.numberOfChannels === targetChannels
          ) {
            const direct = new Float32Array(decoded.getChannelData(0));
            if (!(direct.length > 0)) {
              throw new Error("音频解码失败：解码结果为空采样");
            }
            return direct;
          }
          if (!OfflineCtor) {
            throw new Error("当前环境没有 OfflineAudioContext，无法重采样");
          }
          const outLength = Math.max(1, Math.round(decoded.duration * targetSampleRate));
          const offline = new OfflineCtor(targetChannels, outLength, targetSampleRate);
          const sourceNode = offline.createBufferSource();
          sourceNode.buffer = decoded;
          sourceNode.connect(offline.destination);
          sourceNode.start(0);
          const rendered = await withTimeout(
            offline.startRendering(),
            decodeTimeoutMs,
            new Error("音频解码超时")
          );
          const mono = rendered.getChannelData(0);
          if (!(mono.length > 0)) {
            throw new Error("音频解码失败：解码结果为空采样");
          }
          return mono;
        })();

        return raceWithSignal(decodeWork, signal);
      },
      async close(): Promise<void> {
        if (closed) {
          return;
        }
        closed = true;
        try {
          await audioCtx.close();
        } catch {
        }
      }
    };
  }

  function createAudioDecoder(
    decodeOptions?: AudioDecodeOptions
  ): AudioDecoderSession | Promise<AudioDecoderSession> {
    const targetSampleRate = normalizePositiveInt(
      decodeOptions?.targetSampleRate,
      defaultTargetSampleRate
    );
    const targetChannels = normalizePositiveInt(
      decodeOptions?.targetChannels,
      defaultTargetChannels
    );
    const signal = decodeOptions?.signal;

    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }

    if (options.createDecoder) {
      return options.createDecoder({
        targetSampleRate,
        targetChannels,
        ...(signal !== undefined ? { signal } : {})
      });
    }

    if (options.decodeBytes) {
      const decodeBytes = options.decodeBytes;
      let closed = false;
      return {
        async decode(bytes: Uint8Array): Promise<Float32Array> {
          if (closed) {
            throw new Error("音频解码器已关闭");
          }
          if (signal?.aborted) {
            throw createAbortError(signal);
          }
          if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
            throw new Error("音频解码失败：输入音频数据为空");
          }
          const run = withTimeout(
            decodeBytes(bytes, {
              targetSampleRate,
              targetChannels,
              ...(signal !== undefined ? { signal } : {})
            }),
            decodeTimeoutMs,
            new Error("音频解码超时")
          );
          return raceWithSignal(run, signal);
        },
        close(): void {
          closed = true;
        }
      };
    }

    return createWebAudioDecoderSession(targetSampleRate, targetChannels, signal);
  }

  return {
    targetSampleRate: defaultTargetSampleRate,
    openAudioSource,
    createAudioDecoder
  };
}
