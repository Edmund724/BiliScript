import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import { LIVE_CAPTION_PORT, MAX_PENDING_CAPTION_PACKETS } from "../asr/live-caption-protocol.js";
import { OFFLINE_ASR_MODEL_PORT_NAME, isOfflineAsrModelPortEvent } from "../asr/offline-model-protocol.js";
import { SENSEVOICE_SMALL_INT8_SPEC, getOfflineModelSourcePermissionOrigins } from "../asr/offline-model-registry.js";
import {
  getHostPermissionGateStatus,
  requestProviderOriginsViaBackground
} from "../core/host-permissions.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  OffscreenPortClientError,
  openOffscreenPort,
  type OffscreenPortConnection,
  type OpenOffscreenPortOptions,
  type OffscreenPortCloseReason
} from "../core/offscreen-port-client.js";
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

interface BufferedOffscreenConnection {
  readonly connection: OffscreenPortConnection;
  subscribe(
    onMessage: (message: unknown) => void,
    onDisconnect: (reason: OffscreenPortCloseReason) => void
  ): () => void;
  close(): void;
}

async function openBufferedConnection(
  options: Omit<OpenOffscreenPortOptions, "onMessage" | "onDisconnect">
): Promise<BufferedOffscreenConnection> {
  const pendingMessages: unknown[] = [];
  let pendingDisconnect: OffscreenPortCloseReason | null = null;
  let messageListener: ((message: unknown) => void) | null = null;
  let disconnectListener: ((reason: OffscreenPortCloseReason) => void) | null = null;
  const connection = await openOffscreenPort({
    ...options,
    onMessage: (message) => {
      if (messageListener) messageListener(message);
      else pendingMessages.push(message);
    },
    onDisconnect: (reason) => {
      if (reason === "closed") return;
      if (disconnectListener) disconnectListener(reason);
      else pendingDisconnect = reason;
    }
  });
  let subscribed = false;
  return {
    connection,
    subscribe(onMessage, onDisconnect) {
      if (subscribed) return () => {};
      subscribed = true;
      messageListener = onMessage;
      disconnectListener = onDisconnect;
      const reason = pendingDisconnect;
      pendingDisconnect = null;
      if (reason) {
        onDisconnect(reason);
      }
      for (const message of pendingMessages.splice(0)) {
        onMessage(message);
      }
      return () => {
        messageListener = null;
        disconnectListener = null;
      };
    },
    close() {
      connection.close();
    }
  };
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
  let buffered: BufferedOffscreenConnection;
  try {
    buffered = await openBufferedConnection({
      name: OFFLINE_ASR_MODEL_PORT_NAME,
      policy: "idempotent",
      signal
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let unsubscribe = (): void => {};
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        unsubscribe();
        action();
      };
      unsubscribe = buffered.subscribe(
        (event: unknown) => {
          if (!isOfflineAsrModelPortEvent(event) || event.status.modelId !== model.id) return;
          const status = event.status;
          const phase = status.phase;
          switch (phase) {
            case "ready": finish(resolve); break;
            case "downloading": onStatus("下载模型 " + Math.floor(status.progress * 100) + "%"); break;
            case "verifying": onStatus("正在校验语音模型"); break;
            case "error":
            case "not-installed":
              finish(() => reject(new Error(status.error || "语音模型下载已中止，请重试。")));
              break;
            default: {
              const unexpected: never = phase;
              finish(() => reject(new Error("无法识别语音模型下载状态：" + unexpected)));
            }
          }
        },
        (reason) => {
          if (reason === "aborted") {
            finish(() => reject(signal.reason));
            return;
          }
          finish(() =>
            reject(new Error("下载进度连接中断，请在语音转写设置中检查模型状态。"))
          );
        }
      );
    });
  } finally {
    buffered.close();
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
  let port: BufferedOffscreenConnection | undefined;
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
    const current = port;
    port = undefined;
    current?.close();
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
      if (!port.connection.postMessage({ kind: "audio", data: bytesToBase64(bytes), sentAt: Date.now() })) {
        throw new Error("port closed");
      }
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
    const [opened] = await Promise.all([
      openBufferedConnection({
        name: LIVE_CAPTION_PORT,
        policy: "stateful",
        ensure: { origin: LIVE_ROOM_ORIGIN_PATTERN },
        signal: session.signal
      }),
      context.resume()
    ]);
    if (session.signal.aborted) {
      opened.close();
      return;
    }
    port = opened;
    opened.subscribe(
      (message: unknown) => {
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
      },
      (reason) => {
        if (reason === "aborted" || session.signal.aborted) return;
        fail("字幕识别连接已中断，请重新开启字幕。");
      }
    );
  } catch (error) {
    if (session.signal.aborted) return;
    if (error instanceof OffscreenPortClientError) {
      fail(error.message);
      return;
    }
    const gateStatus = getHostPermissionGateStatus(error);
    if (gateStatus) {
      fail(
        gateStatus === "denied" || gateStatus === "invalid-origin"
          ? "直播间权限不可用，请在扩展设置中授权后刷新直播间。"
          : "无法启动本地识别，请刷新直播间后重试。"
      );
      return;
    }
    fail("无法启动直播字幕，请刷新直播间后重试。");
  }
}
