import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import { LIVE_CAPTION_PORT, MAX_PENDING_CAPTION_PACKETS } from "../asr/live-caption-protocol.js";
import { OFFLINE_ASR_MODEL_PORT_NAME, isOfflineAsrModelPortEvent } from "../asr/offline-model-protocol.js";
import { SENSEVOICE_SMALL_INT8_SPEC, getOfflineModelSourcePermissionOrigins } from "../asr/offline-model-registry.js";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import { LIVE_ROOM_ORIGIN_PATTERN } from "./live-room-script-registration.js";
import { capturePlayerStream } from "./player-audio-stream.js";
import {
  createPcm16kFrameChunker, PCM_CAPTURE_PROCESSOR_NAME, PCM_WORKLET_BATCH_BYTES, PCM_CAPTURE_WORKLET_REL_PATH,
  type PcmCaptureWorkletToMainMessage
} from "./pcm-capture-core.js";

export interface CaptionSource {
  kind: "local" | "streaming";
  label: string;
  providerId?: string;
}

export interface CaptionErrorOptions {
  retryable?: boolean;
  canSwitch?: boolean;
}

interface CaptionHandlers {
  onReady(source: CaptionSource): void;
  onStatus?(text: string): void;
  onCaption(text: string, final: boolean, id?: string): void;
  onMissing(): void;
  onRevoked(): void;
  onError(message: string, options?: CaptionErrorOptions): void;
}

function readCaptionSource(value: unknown): CaptionSource {
  if (isRecord(value) && (value.kind === "local" || value.kind === "streaming") && typeof value.label === "string") {
    return {
      kind: value.kind,
      label: value.label || (value.kind === "local" ? "本地 SenseVoice" : "流式识别"),
      ...(typeof value.providerId === "string" && value.providerId ? { providerId: value.providerId } : {})
    };
  }
  return { kind: "local", label: "本地 SenseVoice" };
}

export async function downloadCaptionModel(signal: AbortSignal, onStatus: (message: string) => void): Promise<void> {
  signal.throwIfAborted();
  const model = SENSEVOICE_SMALL_INT8_SPEC;
  const sourceId = model.defaultSource;
  const permission = await requestProviderOriginsViaBackground([...getOfflineModelSourcePermissionOrigins(model, sourceId)]);
  signal.throwIfAborted();
  if (!permission.ok) throw new Error(permission.error || "未获模型下载权限，请重新授权。");
  const response = await sendRuntimeMessage({
    type: "offline-asr-model", op: "download", modelId: model.id, sourceId, allowFallback: true
  });
  signal.throwIfAborted();
  if (!response.ok) throw new Error(response.error || "语音模型下载失败，请检查网络后重试。");
  const port = chrome.runtime.connect({ name: OFFLINE_ASR_MODEL_PORT_NAME });
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        reject(new Error("下载进度连接中断，请在语音转写设置中检查模型状态。"));
      });
      port.onMessage.addListener((event: unknown) => {
        if (!isOfflineAsrModelPortEvent(event) || event.status.modelId !== model.id) return;
        const status = event.status;
        const phase = status.phase;
        switch (phase) {
          case "ready": resolve(); break;
          case "downloading": onStatus("下载模型 " + Math.floor(status.progress * 100) + "%"); break;
          case "verifying": onStatus("正在校验语音模型"); break;
          case "error":
          case "not-installed": reject(new Error(status.error || "语音模型下载已中止，请重试。")); break;
          default: {
            const unexpected: never = phase;
            throw new Error("无法识别语音模型下载状态：" + unexpected);
          }
        }
      });
    });
  } finally {
    port.disconnect();
  }
}

async function connectPlayerAudio(
  context: AudioContext, stream: MediaStream, signal: AbortSignal,
  send: (bytes: Uint8Array) => void, fail: (message: string) => void
): Promise<void> {
  const source = context.createMediaStreamSource(stream);
  const silent = context.createGain();
  silent.gain.value = 0;
  silent.connect(context.destination);
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    const node = context.createScriptProcessor(2048, 1, 1);
    const chunker = createPcm16kFrameChunker(send, 2048);
    node.onaudioprocess = ({ inputBuffer }) => chunker.push(inputBuffer.getChannelData(0), inputBuffer.sampleRate);
    source.connect(node);
    node.connect(silent);
    signal.addEventListener("abort", () => { node.onaudioprocess = null; }, { once: true });
    return;
  }
  await context.audioWorklet.addModule(chrome.runtime.getURL(PCM_CAPTURE_WORKLET_REL_PATH));
  signal.throwIfAborted();
  const node = new AudioWorkletNode(context, PCM_CAPTURE_PROCESSOR_NAME, {
    numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { mixVideo: true }
  });
  const batch = new Uint8Array(3 * PCM_WORKLET_BATCH_BYTES);
  let offset = 0;
  node.port.onmessage = ({ data }: MessageEvent<PcmCaptureWorkletToMainMessage>) => {
    if (data.type !== "pcm") return;
    batch.set(new Uint8Array(data.pcmBuffer), offset);
    offset += data.pcmBuffer.byteLength;
    if (offset === batch.length) {
      offset = 0;
      send(batch);
    }
  };
  node.onprocessorerror = () => fail("直播音频处理已中断，请重新开启字幕。");
  signal.addEventListener("abort", () => {
    node.port.postMessage({ type: "stop" });
    node.port.close();
  }, { once: true });
  source.connect(node, 0, 1);
  node.connect(silent);
}

export async function startLiveCaptionSession(
  video: HTMLVideoElement, signal: AbortSignal, handlers: CaptionHandlers
): Promise<void> {
  if (signal.aborted) return;
  const session = new AbortController();
  let context: AudioContext | undefined;
  let stream: MediaStream | null = null;
  let port: chrome.runtime.Port | undefined;
  let pending = 0;
  let active = false;
  let timer = 0;
  let source: CaptionSource = { kind: "local", label: "本地 SenseVoice" };
  const stop = () => {
    if (session.signal.aborted) return;
    session.abort();
    signal.removeEventListener("abort", stop);
    window.clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
    port?.disconnect();
  };
  function fail(message: string, options: CaptionErrorOptions = { retryable: true, canSwitch: true }): void {
    if (session.signal.aborted) return;
    stop();
    handlers.onError(message, options);
  }
  function send(bytes: Uint8Array): void {
    if (session.signal.aborted || !port) return;
    if (pending >= MAX_PENDING_CAPTION_PACKETS) {
      fail("直播字幕识别跟不上直播，请关闭其他识别任务后重试。");
      return;
    }
    try {
      pending++;
      port.postMessage({ kind: "audio", data: bytesToBase64(bytes), sentAt: Date.now() });
    } catch {
      fail("字幕识别连接已中断，请重新开启字幕。");
    }
  }
  async function begin(): Promise<void> {
    if (!context || active || session.signal.aborted) return;
    active = true;
    stream = capturePlayerStream(video);
    const audio = stream?.getAudioTracks().find((track) => track.readyState === "live");
    if (!stream || !audio) throw new Error("no audio");
    stream.getVideoTracks().forEach((track) => track.stop());
    audio.addEventListener("ended", () => fail("直播音轨已结束，请在恢复播放后重新开启字幕。"), { signal: session.signal });
    await connectPlayerAudio(context, stream, session.signal, send, fail);
    if (session.signal.aborted) return;
    window.clearTimeout(timer);
    handlers.onReady(source);
  }
  signal.addEventListener("abort", stop, { once: true });
  timer = window.setTimeout(() => fail("直播字幕启动超时，请刷新直播间后重试。"), 30000);
  try {
    context = new AudioContext();
    const [ready] = await Promise.all([
      sendRuntimeMessage({ type: "ensure-offscreen-chat", origin: LIVE_ROOM_ORIGIN_PATTERN }),
      context.resume()
    ]);
    if (session.signal.aborted) return;
    if (!ready.ok || !ready.ensured) {
      fail(!ready.ok && ready.granted === false
        ? "直播间权限不可用，请在扩展设置中授权后刷新直播间。"
        : "无法启动本地识别，请刷新直播间后重试。");
      return;
    }
    port = chrome.runtime.connect({ name: LIVE_CAPTION_PORT });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      fail("字幕识别连接已中断，请重新开启字幕。");
    });
    port.onMessage.addListener((message: unknown) => {
      if (session.signal.aborted || !isRecord(message)) return;
      switch (message.kind) {
        case "ready":
          source = readCaptionSource(message.source);
          void begin().catch(() => fail("无法读取直播音轨，请确认直播正在播放后重试。"));
          break;
        case "status":
          if (typeof message.text === "string" && message.text) {
            handlers.onStatus?.(message.text);
          }
          break;
        case "revoked":
          handlers.onRevoked();
          break;
        case "missing":
          stop();
          handlers.onMissing();
          break;
        case "ack":
          pending = Math.max(0, pending - 1);
          break;
        case "caption":
          if (typeof message.text === "string" && typeof message.final === "boolean") {
            const id =
              typeof message.id === "string" || typeof message.id === "number"
                ? String(message.id)
                : undefined;
            handlers.onCaption(message.text, message.final, id);
          }
          break;
        case "failed":
          fail(
            typeof message.message === "string" && message.message
              ? message.message
              : "字幕识别失败，请重新开启字幕。",
            {
              retryable: message.retryable === true,
              canSwitch: message.canSwitch === true
            }
          );
      }
    });
  } catch {
    fail("无法启动直播字幕，请刷新直播间后重试。");
  }
}
