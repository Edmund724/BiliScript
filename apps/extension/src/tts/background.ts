import { bytesToBase64, concatByteArrays } from "@biliscript/core/shared/bytes";
import {
  buildTtsRequest, decodeTtsAudio, splitTtsText, ttsError, type TtsRequest
} from "@biliscript/core/shared/tts";
import { interruptSystemSpeech, registerCloudInterrupt } from "../chat/speech-focus.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { requestSambert } from "./sambert.js";
import {
  TTS_PORT, TTS_SETTINGS, TTS_ACTIVE, TTS_SAMPLE, isTtsCommand, playbackId, readTtsSettings, type TtsCommand, type TtsReply
} from "./protocol.js";
import { getTtsState, releaseUnusedOrigins, resolveTtsKey, TTS_KEYS, updateTtsSettings } from "./store.js";

let active: AbortController | undefined;

export function interruptCloudSpeech(): void {
  active?.abort();
}

async function synthesize(request: TtsRequest, signal: AbortSignal): Promise<Uint8Array> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 60_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (request.format === "sambert") return await requestSambert(request, controller.signal);
    const response = await fetch(request.url, {
      method: "POST", headers: request.headers, body: request.body,
      credentials: "omit", redirect: "error", signal: controller.signal
    });
    if (!response.ok) throw new Error(ttsError(response.status));
    const reader = response.body?.getReader();
    if (!reader) throw new Error("语音平台没有返回音频，请检查模型和音色。");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 12 * 1024 * 1024) {
        void reader.cancel();
        throw new Error("平台返回的单段音频过大，请缩短朗读内容或更换平台。");
      }
      chunks.push(value);
    }
    return decodeTtsAudio(request.format, concatByteArrays(chunks));
  } catch (error) {
    if (controller.signal.aborted) throw new Error("语音合成超时，请检查网络后重试。");
    if (error instanceof TypeError) throw new Error("语音平台连接失败，请检查接口地址与网络。");
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export function attachTtsPort(port: chrome.runtime.Port): boolean {
  if (port.name !== TTS_PORT) return false;
  registerCloudInterrupt(interruptCloudSpeech);
  const controller = new AbortController();
  const { signal } = controller;
  let connected = true;
  let started = false;
  let next: (() => void) | undefined;
  function send(message: TtsReply) {
    if (connected) port.postMessage(message);
  }
  port.onDisconnect.addListener(() => {
    connected = false;
    controller.abort();
  });

  async function run(command: TtsCommand) {
    if (command.action === "read") return send({ type: "state", state: await getTtsState() });
    if (command.action === "save" || command.action === "settings" || command.action === "delete") {
      interruptCloudSpeech();
      interruptSystemSpeech();
      return send({ type: "state", state: await updateTtsSettings(command) });
    }
    interruptCloudSpeech();
    interruptSystemSpeech();
    active = controller;
    const unwatch = watchStorageKeys(() => controller.abort(), { sync: [TTS_SETTINGS], local: [TTS_KEYS, TTS_ACTIVE] });
    const cancel = () => {
      next?.();
      send({ type: "cancel" });
    };
    signal.addEventListener("abort", cancel);
    try {
      const settings = await readTtsSettings();
      const provider = command.action === "sample"
        ? command.draft.provider
        : settings.providers.find(p => p.id === settings.activeId && playbackId(p) === command.providerId);
      if (!provider) throw new Error("朗读平台已变更，请重新点击朗读。");
      const key = await resolveTtsKey(command.action === "sample" ? command.draft : { provider, apiKey: "" });
      const rate = command.action === "sample" ? command.rate : settings.rate;
      const text = command.action === "sample" ? TTS_SAMPLE : command.text;
      for (const part of splitTtsText(text, provider.kind, { normalizeNumbers: provider.normalizeNumbers === true })) {
        signal.throwIfAborted();
        const request = buildTtsRequest(provider, key, part, crypto.randomUUID());
        const audio = await synthesize(request, signal);
        signal.throwIfAborted();
        await new Promise<void>(resolve => {
          next = resolve;
          send({ type: "audio", rate, data: bytesToBase64(audio) });
        });
        next = undefined;
      }
      if (!signal.aborted) send({ type: "end" });
    } finally {
      signal.removeEventListener("abort", cancel);
      unwatch();
      if (active === controller) active = undefined;
      if (command.action === "sample") {
        const settings = await readTtsSettings();
        if (!active) await releaseUnusedOrigins(command.draft.provider, settings);
      }
    }
  }

  port.onMessage.addListener((raw) => {
    if (!raw || typeof raw !== "object" || !("action" in raw)) return;
    if (raw.action === "next") return next?.();
    if (started) return;
    if (!isTtsCommand(raw)) return send({ type: "error", error: "朗读请求无效，请重新打开设置后重试。" });
    started = true;
    void run(raw).catch(error => {
      if (signal.aborted) return;
      send({ type: "error", error: error instanceof Error ? error.message : "语音合成失败，请检查平台设置。" });
    });
  });
  return true;
}
