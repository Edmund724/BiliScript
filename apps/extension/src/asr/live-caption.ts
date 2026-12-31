import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { computeCenteredFrameRms, createEnergyVadScorer, type VadFrameScorer } from "@biliscript/core/asr/energy-vad";
import {
  DEFAULT_VAD_NEG_THRESHOLD, DEFAULT_VAD_SPEECH_THRESHOLD,
  VAD_FRAME_SAMPLES, VAD_SAMPLE_RATE, findLowestProbabilityValleyFrame
} from "@biliscript/core/asr/vad-segmenter";
import { normalizeLiveCaptionPlatformId } from "@biliscript/core/settings/validators";
import { BUILTIN_OFFLINE_ASR_MODEL_ID, BUILTIN_OFFLINE_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { trackDiagnostic } from "../shared/diagnostics.js";
import { resolveAsrPermissionOrigins } from "./asr-origins.js";
import { checkHostPermissionFromOffscreen } from "../core/host-permissions.js";
import { getProviderStore, getSettingsSnapshot } from "../core/settings-snapshot.js";
import { MAX_PENDING_CAPTION_PACKETS, type LiveCaptionGate } from "./live-caption-protocol.js";
import type { OffscreenPortContext } from "../core/offscreen-port-protocol.js";
import type { OfflineAsrEngine } from "./offline-asr-engine.js";
import type { OffscreenOfflineAsrRuntime } from "./offscreen-offline-asr-runtime.js";
import type { SileroVadRunner } from "./silero-vad.js";
import { createStreamingAttempt, type StreamingAttempt, type StreamingConnection, type StreamingFailure } from "./streaming-client.js";
import { createDriverForStreamingTarget, resolveLiveCaptionTarget, type StreamingTarget } from "./streaming-target.js";
import {
  LIVE_CAPTION_STREAMING_WS_RULE_ID,
  clearStreamingWsAuthRule,
  setStreamingWsAuthRule
} from "./streaming-auth-rule.js";

const MAX_WINDOW = 8 * VAD_SAMPLE_RATE;
const PRE_ROLL = 4 * VAD_FRAME_SAMPLES;
const VALLEY_SEARCH = 2 * VAD_SAMPLE_RATE;
const FIRST_DRAFT = 12 * VAD_FRAME_SAMPLES;
const DRAFT_INTERVAL = 15 * VAD_FRAME_SAMPLES;
const FINAL_SILENCE = 15 * VAD_FRAME_SAMPLES;
const MAX_DRAFT_LAG_MS = 96;
const MAX_PACKET = 8192;

interface AudioPacket {
  readonly pcm: Int16Array;
  readonly sentAt: number;
}

function quietCut(window: Float32Array): number {
  const step = VAD_SAMPLE_RATE / 100;
  const start = MAX_WINDOW - VALLEY_SEARCH;
  const valley = findLowestProbabilityValleyFrame(i => {
    const from = start + i * step;
    return computeCenteredFrameRms(window.subarray(from, from + step));
  }, 0, VALLEY_SEARCH / step - 1);
  return start + valley * step + step / 2;
}

function decodePacket(message: unknown): AudioPacket {
  if (!message || typeof message !== "object" || !("kind" in message) || message.kind !== "audio" ||
      !("sentAt" in message) || typeof message.sentAt !== "number" || !Number.isFinite(message.sentAt) ||
      !("data" in message) || typeof message.data !== "string" || !message.data ||
      message.data.length > Math.ceil(MAX_PACKET * 2 / 3) * 4) {
    throw new Error("无效的直播音频包");
  }
  const pcm = new Int16Array(base64ToBytes(message.data).buffer);
  if (!pcm.length || pcm.length > MAX_PACKET) throw new Error("直播音频包长度异常");
  return { pcm, sentAt: message.sentAt };
}

function isLiveCaptionGate(value: unknown): value is LiveCaptionGate {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "url") === "string" &&
    typeof Reflect.get(value, "roomId") === "string" &&
    Boolean(Reflect.get(value, "roomId"))
  );
}

function createStream(
  engine: OfflineAsrEngine,
  scorer: VadFrameScorer,
  signal: AbortSignal,
  ctx: OffscreenPortContext<unknown>
) {
  const window = new Float32Array(MAX_WINDOW + VAD_FRAME_SAMPLES);
  const frame = new Float32Array(VAD_FRAME_SAMPLES);
  let buffered = 0;
  let end = 0;
  let speaking = false;
  let silence = 0;
  let next = 0;
  let draft = "";

  async function recognize(count: number, final: boolean) {
    const result = await engine.transcribeChunk(window.subarray(0, count), { language: "zh", signal });
    signal.throwIfAborted();
    const text = result.text.trim();
    if (!final && (!text || text === draft)) return;
    if (text || draft) ctx.post({ kind: "caption", text, final });
    draft = final ? "" : text;
  }

  async function processFrame(sentAt: number) {
    const probability = await scorer.scoreFrame(frame);
    signal.throwIfAborted();
    window.set(frame, end);
    end += frame.length;
    if (!speaking) {
      if (probability < DEFAULT_VAD_SPEECH_THRESHOLD) {
        if (end > PRE_ROLL) {
          window.copyWithin(0, end - PRE_ROLL, end);
          end = PRE_ROLL;
        }
        return;
      }
      speaking = true;
      silence = 0;
      next = end + FIRST_DRAFT;
    }

    silence = probability < DEFAULT_VAD_NEG_THRESHOLD ? silence + frame.length : 0;
    if (silence >= FINAL_SILENCE || (end >= MAX_WINDOW - VALLEY_SEARCH && silence >= 3 * VAD_FRAME_SAMPLES)) {
      await recognize(end, true);
      speaking = false;
      end = 0;
      return;
    }
    if (end >= MAX_WINDOW) {
      const cut = quietCut(window);
      await recognize(cut, true);
      window.copyWithin(0, cut, end);
      end -= cut;
      next = FIRST_DRAFT;
      return;
    }
    if (end >= next && Date.now() - sentAt <= MAX_DRAFT_LAG_MS) {
      await recognize(end, false);
      next = end + DRAFT_INTERVAL;
    }
  }

  return async ({ pcm, sentAt }: AudioPacket) => {
    for (const sample of pcm) {
      frame[buffered++] = sample / 32768;
      if (buffered !== frame.length) continue;
      buffered = 0;
      await processFrame(sentAt);
    }
  };
}

async function listen(
  ctx: OffscreenPortContext<unknown>, accept: ReturnType<typeof createStream>
): Promise<void> {
  const { port, signal } = ctx;
  const queue: AudioPacket[] = [];
  let wake: (() => void) | undefined;
  let failed = false;
  function receive(message: unknown) {
    try {
      if (queue.length >= MAX_PENDING_CAPTION_PACKETS) throw new Error("直播音频积压");
      queue.push(decodePacket(message));
    } catch {
      failed = true;
    }
    wake?.();
  }
  const stop = () => wake?.();
  signal.addEventListener("abort", stop);
  port.onMessage.addListener(receive);
  try {
    ctx.post({ kind: "ready", source: { kind: "local", label: "本地 SenseVoice" } });
    while (!signal.aborted) {
      if (failed) throw new Error("直播音频流中断");
      const packet = queue.shift();
      if (!packet) {
        await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
        continue;
      }
      await accept(packet);
      signal.throwIfAborted();
      ctx.post({ kind: "ack" });
    }
  } finally {
    port.onMessage.removeListener(receive);
    signal.removeEventListener("abort", stop);
  }
}

const MAX_STREAMING_RECONNECTS = 2;
const STREAMING_RECONNECT_DELAYS_MS = [400, 1000] as const;

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitFailureOrAbort(
  failed: Promise<StreamingFailure>,
  signal: AbortSignal
): Promise<StreamingFailure | null> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    void failed.then((failure) => {
      signal.removeEventListener("abort", onAbort);
      resolve(signal.aborted ? null : failure);
    });
  });
}

function waitReadyOrAbort(ready: Promise<void>, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void ready.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(!signal.aborted);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function normalizeStreamingFailure(error: unknown): StreamingFailure {
  if (error && typeof error === "object") {
    const message =
      "message" in error && typeof error.message === "string" && error.message
        ? error.message
        : "实时识别连接失败";
    const retryable =
      "retryable" in error && typeof error.retryable === "boolean" ? error.retryable : false;
    return { message, retryable };
  }
  return { message: String(error || "实时识别连接失败"), retryable: false };
}

async function runStreamingLiveCaption(
  ctx: OffscreenPortContext<unknown>,
  target: StreamingTarget,
  sourceLabel: string
): Promise<void> {
  const { port, signal } = ctx;
  const queue: AudioPacket[] = [];
  let wake: (() => void) | undefined;
  let audioFailed = false;
  const startDiagnostic = () => {
    const diagnostic = trackDiagnostic("live", "connect");
    diagnostic.useProvider({ presetId: target.presetId, baseUrl: target.streamingUrl, model: target.streamingModel });
    return diagnostic;
  };
  let diagnostic = startDiagnostic();
  const connectionRef: { current: StreamingConnection | null } = { current: null };
  let ruleInstalled = false;
  const lifetime = new AbortController();
  const onOuterAbort = () => lifetime.abort();
  signal.addEventListener("abort", onOuterAbort, { once: true });

  const clearRule = async (): Promise<void> => {
    if (!ruleInstalled) return;
    ruleInstalled = false;
    await clearStreamingWsAuthRule(LIVE_CAPTION_STREAMING_WS_RULE_ID).catch(() => {});
  };

  function receive(message: unknown) {
    try {
      if (queue.length >= MAX_PENDING_CAPTION_PACKETS) throw new Error("直播音频积压");
      queue.push(decodePacket(message));
    } catch {
      audioFailed = true;
    }
    wake?.();
  }
  const stopWake = () => wake?.();

  const pump = (async () => {
    try {
      while (!lifetime.signal.aborted) {
        if (audioFailed) throw new Error("直播音频流中断");
        const packet = queue.shift();
        if (!packet) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        if (connectionRef.current) {
          const bytes = new Uint8Array(packet.pcm.buffer, packet.pcm.byteOffset, packet.pcm.byteLength);
          connectionRef.current.sendAudio(bytes);
        }
        ctx.post({ kind: "ack" });
      }
    } catch {
      if (!lifetime.signal.aborted) {
        lifetime.abort();
        diagnostic.finish("failed", "media");
        ctx.post({ kind: "failed", message: "直播音频流中断", retryable: true, canSwitch: true });
      }
    }
  })();

  port.onMessage.addListener(receive);
  lifetime.signal.addEventListener("abort", stopWake);
  try {
    if (!signal.aborted) {
      ctx.post({ kind: "status", text: `正在连接 ${sourceLabel}…` });
    }
    let retries = 0;
    let sentReady = false;
    while (!lifetime.signal.aborted) {
      let attempt: StreamingAttempt | null = null;
      if (retries > 0) {
        ctx.post({
          kind: "status",
          text: `连接已断开，正在重连（${retries}/${MAX_STREAMING_RECONNECTS}）…`
        });
        const delayIndex = Math.min(retries - 1, STREAMING_RECONNECT_DELAYS_MS.length - 1);
        await delayWithAbort(STREAMING_RECONNECT_DELAYS_MS[delayIndex] ?? 1000, lifetime.signal);
        if (lifetime.signal.aborted) break;
        diagnostic.onRetry("network");
      }
      try {
        const driver = await createDriverForStreamingTarget(target);
        if (driver.authHeaderValue && driver.authHeaderName === "Authorization") {
          await setStreamingWsAuthRule(LIVE_CAPTION_STREAMING_WS_RULE_ID, driver.url, driver.authHeaderValue);
          ruleInstalled = true;
        }
        attempt = createStreamingAttempt(driver, {
          onCaption: (text, final, id) => {
            if (!lifetime.signal.aborted) {
              ctx.post({
                kind: "caption",
                text,
                final,
                ...(id ? { id } : {})
              });
            }
          },
          onStatus: (text) => {
            if (!lifetime.signal.aborted) ctx.post({ kind: "status", text });
          }
        });
        connectionRef.current = attempt.connection;
        const isReady = await waitReadyOrAbort(attempt.ready, lifetime.signal);
        if (!isReady || lifetime.signal.aborted) break;
        if (retries > 0) {
          diagnostic.finish("done");
          diagnostic = startDiagnostic();
        }
        if (!sentReady) {
          sentReady = true;
          ctx.post({
            kind: "ready",
            source: { kind: "streaming", label: sourceLabel, providerId: target.providerId }
          });
        } else {
          ctx.post({ kind: "status", text: "已重新连接" });
        }
        const failure = await waitFailureOrAbort(attempt.failed, lifetime.signal);
        if (lifetime.signal.aborted || !failure) break;
        connectionRef.current = null;
        attempt.connection.close();
        attempt = null;
        await clearRule();
        if (!failure.retryable || retries >= MAX_STREAMING_RECONNECTS) diagnostic.finish("failed", failure.message);
        if (!failure.retryable) {
          ctx.post({ kind: "failed", message: failure.message, retryable: false, canSwitch: true });
          return;
        }
        if (retries >= MAX_STREAMING_RECONNECTS) {
          ctx.post({
            kind: "failed",
            message: `${failure.message}（已自动重试 ${MAX_STREAMING_RECONNECTS} 次）`,
            retryable: true,
            canSwitch: true
          });
          return;
        }
        retries += 1;
      } catch (error) {
        if (lifetime.signal.aborted) break;
        const failure = normalizeStreamingFailure(error);
        if (attempt) {
          connectionRef.current = null;
          attempt.connection.close();
        }
        connectionRef.current = null;
        await clearRule();
        if (!failure.retryable || retries >= MAX_STREAMING_RECONNECTS) diagnostic.finish("failed", error);
        if (!failure.retryable) {
          ctx.post({ kind: "failed", message: failure.message, retryable: false, canSwitch: true });
          return;
        }
        if (retries >= MAX_STREAMING_RECONNECTS) {
          ctx.post({
            kind: "failed",
            message: `${failure.message}（已自动重试 ${MAX_STREAMING_RECONNECTS} 次）`,
            retryable: true,
            canSwitch: true
          });
          return;
        }
        retries += 1;
      }
    }
  } finally {
    connectionRef.current?.close();
    await clearRule();
    lifetime.abort();
    port.onMessage.removeListener(receive);
    lifetime.signal.removeEventListener("abort", stopWake);
    signal.removeEventListener("abort", onOuterAbort);
    await pump.catch(() => {});
  }
}

async function runLocalLiveCaption(
  ctx: OffscreenPortContext<unknown>,
  loadRuntime: () => Promise<OffscreenOfflineAsrRuntime>,
  loadVad: () => Promise<SileroVadRunner>
): Promise<void> {
  const { signal } = ctx;
  const runtime = await loadRuntime();
  const engine = runtime.resolveEngine();
  if (!engine || !await engine.isModelInstalled()) {
    if (!signal.aborted) ctx.post({ kind: "missing" });
    return;
  }
  signal.throwIfAborted();
  await engine.warmUp?.({ signal });
  signal.throwIfAborted();
  const scorer = await loadVad().then(vad => vad.createScorer({ signal })).catch(() => {
    signal.throwIfAborted();
    return createEnergyVadScorer();
  });
  try {
    signal.throwIfAborted();
    await listen(ctx, createStream(engine, scorer, signal, ctx));
  } finally {
    await scorer.dispose();
  }
}

export async function runLiveCaption(
  ctx: OffscreenPortContext<unknown>,
  loadRuntime: () => Promise<OffscreenOfflineAsrRuntime>,
  loadVad: () => Promise<SileroVadRunner>
): Promise<void> {
  const { signal } = ctx;
  if (!isLiveCaptionGate(ctx.gate)) {
    throw new Error("直播间来源无效");
  }
  const settings = await getSettingsSnapshot();
  const platformId = normalizeLiveCaptionPlatformId(settings.liveCaptionPlatformId);
  const runLocal = async () => {
    try {
      await runLocalLiveCaption(ctx, loadRuntime, loadVad);
    } catch (error) {
      if (!signal.aborted) {
        const diagnostic = trackDiagnostic("live");
        diagnostic.useProvider({ presetId: BUILTIN_OFFLINE_ASR_PRESET_ID, baseUrl: "", model: BUILTIN_OFFLINE_ASR_MODEL_ID });
        diagnostic.finish("failed", "media");
      }
      throw error;
    }
  };
  if (platformId === "local-sensevoice") {
    return runLocal();
  }
  const { providers, keys } = await getProviderStore("asr");
  const resolved = resolveLiveCaptionTarget({
    platformId,
    providers,
    keys,
    cloudConfirmedProviderId: settings.liveCaptionCloudConfirmedProviderId
  });
  if (resolved.kind === "local") {
    return runLocal();
  }
  if (resolved.kind === "failed") {
    if (!signal.aborted) {
      trackDiagnostic("live").finish("failed", "config");
      ctx.post({
        kind: "failed",
        message: resolved.message,
        retryable: resolved.retryable === true,
        canSwitch: resolved.canSwitch
      });
    }
    return;
  }
  const origins = resolveAsrPermissionOrigins({
    type: resolved.target.type,
    streamingUrl: resolved.target.streamingUrl
  });
  for (const origin of origins) {
    const permission = await checkHostPermissionFromOffscreen(origin);
    if (signal.aborted) return;
    if (!permission.granted) {
      trackDiagnostic("live").finish("failed", "config");
      ctx.post({
        kind: "failed",
        message: "缺少访问实时识别服务的域名权限，请在语音识别设置中重新选择该平台以授权。",
        retryable: false,
        canSwitch: true
      });
      return;
    }
  }
  await runStreamingLiveCaption(ctx, resolved.target, resolved.sourceLabel);
}
