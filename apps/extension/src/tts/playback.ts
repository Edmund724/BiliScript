import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { ttsPlaybackRate, type TtsVoice } from "@biliscript/core/shared/tts";
import {
  TTS_PORT, parseTtsReply, playbackId, readTtsSettings, type TtsCommand, type TtsDraft, type TtsState, type TtsUpdate
} from "./protocol.js";

export async function getTtsPlayback() {
  const { activeId, providers, voice, rate } = await readTtsSettings();
  const provider = providers.find(p => p.id === activeId);
  return provider
    ? { rate, voice, cloud: true as const, provider, providerId: playbackId(provider) }
    : { rate, voice, cloud: false as const, providerId: "" };
}

const CONNECTION_ERROR = "语音服务连接已断开，请重新点击朗读。";

export async function ttsSettingsRequest(command: TtsUpdate | { action: "read" }): Promise<TtsState> {
  const port = chrome.runtime.connect({ name: TTS_PORT });
  try {
    return await new Promise<TtsState>((resolve, reject) => {
      port.onDisconnect.addListener(() => reject(new Error(CONNECTION_ERROR)));
      port.onMessage.addListener((message) => {
        const reply = parseTtsReply(message);
        if (!reply) return reject(new Error(CONNECTION_ERROR));
        if (reply.type === "state") resolve(reply.state);
        else reject(new Error(reply.type === "error" ? reply.error : CONNECTION_ERROR));
      });
      port.postMessage(command);
    });
  } finally {
    port.disconnect();
  }
}

export async function fetchTtsVoices(draft: TtsDraft, signal?: AbortSignal): Promise<TtsVoice[]> {
  signal?.throwIfAborted();
  const port = chrome.runtime.connect({ name: TTS_PORT });
  let abort: () => void = () => {};
  try {
    return await new Promise<TtsVoice[]>((resolve, reject) => {
      abort = () => {
        port.disconnect();
        reject(new DOMException("已取消", "AbortError"));
      };
      signal?.addEventListener("abort", abort, { once: true });
      port.onDisconnect.addListener(() => reject(new Error(CONNECTION_ERROR)));
      port.onMessage.addListener((message) => {
        const reply = parseTtsReply(message);
        if (!reply) return reject(new Error(CONNECTION_ERROR));
        if (reply.type === "voices") resolve(reply.voices);
        else reject(new Error(reply.type === "error" ? reply.error : CONNECTION_ERROR));
      });
      port.postMessage({ action: "voices", draft });
    });
  } finally {
    signal?.removeEventListener("abort", abort);
    port.disconnect();
  }
}

interface PlaybackOptions {
  volume?: number;
  signal: AbortSignal;
  onStart: () => void;
}

async function play(command: Extract<TtsCommand, { action: "speak" | "sample" }>, options: PlaybackOptions) {
  const { signal, volume = 1, onStart } = options;
  signal.throwIfAborted();
  const context = new AudioContext();
  let started = false;
  let closed = false;
  let playToken = 0;
  let currentSource: AudioBufferSourceNode | undefined;
  async function playChunk(token: number, data: string, rate: number, speedApplied: boolean, seq?: number) {
    const source = context.createBufferSource();
    source.buffer = await context.decodeAudioData(base64ToBytes(data).buffer);
    if (closed || context.state === "closed" || token !== playToken) return;
    if (currentSource) {
      const previous = currentSource;
      currentSource = undefined;
      try { previous.stop(); } catch {}
    }
    const gain = context.createGain();
    gain.gain.value = Math.min(1, Math.max(0, volume));
    source.connect(gain).connect(context.destination);
    source.playbackRate.value = ttsPlaybackRate(rate, speedApplied);
    currentSource = source;
    await new Promise<void>(resolve => {
      source.onended = () => {
        if (currentSource === source) currentSource = undefined;
        resolve();
      };
      source.start();
      if (!started) {
        started = true;
        onStart();
      }
    });
    if (token === playToken && !closed) {
      port.postMessage(seq === undefined ? { action: "next" } : { action: "next", seq });
    }
  }
  const port = chrome.runtime.connect({ name: TTS_PORT });
  let abort: () => void = () => {};
  const keepAlive = setInterval(() => port.postMessage({ action: "playing" }), 20_000);
  try {
    if (context.state === "suspended") void context.resume().catch(() => {});
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(new DOMException("朗读已停止", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      port.onDisconnect.addListener(() => reject(new Error(CONNECTION_ERROR)));
      port.onMessage.addListener((message) => {
        const reply = parseTtsReply(message);
        if (!reply) return reject(new Error(CONNECTION_ERROR));
        if (reply.type === "cancel") return abort();
        if (reply.type === "error") return reject(new Error(reply.error));
        if (reply.type === "end") return resolve();
        if (reply.type !== "audio") return;
        if (context.state === "suspended") {
          reject(new Error("浏览器阻止播放语音，请允许当前页面播放音频后重试。"));
          return;
        }
        const token = ++playToken;
        void playChunk(token, reply.data, reply.rate, reply.speedApplied, reply.seq)
          .catch(() => {
            if (token === playToken && !closed) {
              reject(new Error("无法播放合成音频，请检查平台的音频格式后重试。"));
            }
          });
      });
      port.postMessage(command);
    });
  } finally {
    closed = true;
    playToken += 1;
    currentSource = undefined;
    clearInterval(keepAlive);
    signal.removeEventListener("abort", abort);
    port.disconnect();
    await context.close();
  }
}

export function speakCloud(text: string, options: PlaybackOptions & { providerId: string }): Promise<void> {
  return play({ action: "speak", text, providerId: options.providerId }, options);
}

export function previewCloud(draft: TtsDraft, rate: number, options: PlaybackOptions): Promise<void> {
  return play({ action: "sample", draft, rate }, options);
}
