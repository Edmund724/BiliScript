import { bytesToBase64, concatByteArrays } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import {
  MOSS_VOICES_MAX_PAGES, buildTtsRequest, decodeTtsAudio, mergeMossVoices, mossVoicesPageUrl,
  normalizeTtsSettings, parseMossVoicesResponse, splitTtsText, ttsError, type TtsRequest, type TtsVoice
} from "@biliscript/core/shared/tts";
import { interruptSystemSpeech, registerCloudInterrupt } from "../chat/speech-focus.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { requestSambert } from "./sambert.js";
import {
  TTS_PORT, TTS_SETTINGS, TTS_ACTIVE, TTS_SAMPLE, isTtsCommand, playbackId, readTtsSettings, type TtsCommand, type TtsReply
} from "./protocol.js";
import { getTtsState, releaseUnusedOrigins, resolveTtsKey, TTS_KEYS, updateTtsSettings } from "./store.js";

interface ActiveSpeech {
  controller: AbortController;
  backendSpeed: boolean;
  onRateChange?: (rate: number) => void;
}

let active: ActiveSpeech | undefined;

export function interruptCloudSpeech(): void {
  active?.controller.abort();
}

function keyEntrySignature(raw: unknown, id: string): string {
  if (!isRecord(raw)) return "";
  const entry = raw[id];
  return isRecord(entry) && typeof entry.endpoint === "string" && typeof entry.key === "string"
    ? JSON.stringify([entry.endpoint, entry.key])
    : "";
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

async function fetchMossVoiceScope(
  key: string,
  scope: "public" | "private",
  signal: AbortSignal
): Promise<{ ok: true; voices: TtsVoice[] } | { ok: false; status: number; error: string }> {
  const headers = { Accept: "application/json", Authorization: "Bearer " + key };
  const collected: TtsVoice[] = [];
  let cursor = "";
  for (let page = 0; page < MOSS_VOICES_MAX_PAGES; page += 1) {
    let response: Response;
    try {
      response = await fetch(mossVoicesPageUrl(scope, cursor), {
        method: "GET", headers, credentials: "omit", redirect: "error", signal
      });
    } catch (error) {
      if (signal.aborted) return { ok: false, status: 0, error: "拉取音色超时，请检查网络后重试。" };
      if (error instanceof TypeError) return { ok: false, status: 0, error: "语音平台连接失败，请检查网络。" };
      return { ok: false, status: 0, error: error instanceof Error ? error.message : "拉取音色失败。" };
    }
    if (!response.ok) return { ok: false, status: response.status, error: ttsError(response.status) };
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return { ok: false, status: 500, error: "音色列表返回内容无效，请重试。" };
    }
    const result = parseMossVoicesResponse(parsed, scope);
    collected.push(...result.voices);
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return { ok: true, voices: collected };
}

async function listMossVoices(key: string, signal: AbortSignal): Promise<TtsVoice[]> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 30_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const [priv, pub] = await Promise.all([
      fetchMossVoiceScope(key, "private", controller.signal),
      fetchMossVoiceScope(key, "public", controller.signal)
    ]);
    if (signal.aborted) throw signal.reason ?? new DOMException("已取消", "AbortError");
    if (!priv.ok && !pub.ok) throw new Error(priv.error || pub.error);
    if ((!priv.ok && (priv.status === 401 || priv.status === 403)) ||
        (!pub.ok && (pub.status === 401 || pub.status === 403))) {
      throw new Error(ttsError(401));
    }
    return mergeMossVoices([priv.ok ? priv.voices : [], pub.ok ? pub.voices : []]);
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
  let activeSeq: number | undefined;
  let nextSeq = 0;
  function send(message: TtsReply) {
    if (connected) port.postMessage(message);
  }
  port.onDisconnect.addListener(() => {
    connected = false;
    controller.abort();
  });

  async function run(command: TtsCommand) {
    if (command.action === "read") return send({ type: "state", state: await getTtsState() });
    if (command.action === "voices") {
      if (command.draft.provider.kind !== "moss") {
        throw new Error("仅 MOSS 平台支持拉取音色列表。");
      }
      try {
        const key = await resolveTtsKey(command.draft, undefined, { requireVoice: false });
        signal.throwIfAborted();
        const voices = await listMossVoices(key, signal);
        return send({ type: "voices", voices });
      } finally {
        const settings = await readTtsSettings();
        if (!active) await releaseUnusedOrigins(command.draft.provider, settings);
      }
    }
    if (command.action === "save" || command.action === "settings" || command.action === "delete") {
      const rateOnly = command.action === "settings" &&
        command.activeId === undefined && command.voice === undefined &&
        typeof command.rate === "number";
      const restartTarget = rateOnly && active?.backendSpeed ? active : undefined;
      if (!restartTarget) {
        interruptCloudSpeech();
        interruptSystemSpeech();
      }
      const state = await updateTtsSettings(command);
      if (restartTarget && active === restartTarget) {
        restartTarget.onRateChange?.(state.settings.rate);
      }
      return send({ type: "state", state });
    }
    interruptCloudSpeech();
    interruptSystemSpeech();
    const session: ActiveSpeech = { controller, backendSpeed: false };
    active = session;
    let unwatch: (() => void) | undefined;
    let chunkController: AbortController | undefined;
    const cancel = () => {
      chunkController?.abort();
      next?.();
      send({ type: "cancel" });
    };
    signal.addEventListener("abort", cancel);
    try {
      const settings = await readTtsSettings();
      signal.throwIfAborted();
      const provider = command.action === "sample"
        ? command.draft.provider
        : settings.providers.find(p => p.id === settings.activeId && playbackId(p) === command.providerId);
      if (!provider) throw new Error("朗读平台已变更，请重新点击朗读。");
      const isBackendSpeed = command.action === "speak" && provider.kind === "openai";
      const expectedPlaybackId = playbackId(provider);
      const initialVoice = settings.voice;
      const key = await resolveTtsKey(command.action === "sample" ? command.draft : { provider, apiKey: "" });
      signal.throwIfAborted();
      const savedKeySig = isBackendSpeed
        ? keyEntrySignature((await globalThis.chrome?.storage?.local?.get?.([TTS_KEYS]))?.[TTS_KEYS], provider.id)
        : "";
      signal.throwIfAborted();
      let currentRate = command.action === "sample" ? command.rate : settings.rate;
      let restartPending = false;
      const applyRateChange = (nextRate: number) => {
        if (signal.aborted || nextRate === currentRate) return;
        currentRate = nextRate;
        restartPending = true;
        chunkController?.abort();
        next?.();
      };
      session.backendSpeed = isBackendSpeed;
      if (isBackendSpeed) session.onRateChange = applyRateChange;
      unwatch = watchStorageKeys((changes, area) => {
        if (signal.aborted) return;
        if (!isBackendSpeed) {
          controller.abort();
          return;
        }
        if (area === "local") {
          if (Object.prototype.hasOwnProperty.call(changes, TTS_ACTIVE) &&
              changes[TTS_ACTIVE]?.newValue !== expectedPlaybackId) {
            controller.abort();
            return;
          }
          if (Object.prototype.hasOwnProperty.call(changes, TTS_KEYS) &&
              keyEntrySignature(changes[TTS_KEYS]?.newValue, provider.id) !== savedKeySig) {
            controller.abort();
          }
          return;
        }
        if (area === "sync" && Object.prototype.hasOwnProperty.call(changes, TTS_SETTINGS)) {
          const nextSettings = normalizeTtsSettings(changes[TTS_SETTINGS]?.newValue);
          const nextProvider = nextSettings.providers.find(p => p.id === provider.id);
          if (!nextProvider || playbackId(nextProvider) !== expectedPlaybackId || nextSettings.voice !== initialVoice) {
            controller.abort();
            return;
          }
          applyRateChange(nextSettings.rate);
        }
      }, { sync: [TTS_SETTINGS], local: [TTS_KEYS, TTS_ACTIVE] });
      const text = command.action === "sample" ? TTS_SAMPLE : command.text;
      const chunks = splitTtsText(text, provider.kind, { normalizeNumbers: provider.normalizeNumbers === true });
      let chunkIndex = 0;
      while (chunkIndex < chunks.length) {
        signal.throwIfAborted();
        const part = chunks[chunkIndex];
        if (part === undefined) break;
        restartPending = false;
        const attemptController = new AbortController();
        const onParentAbort = () => attemptController.abort();
        signal.addEventListener("abort", onParentAbort, { once: true });
        chunkController = attemptController;
        const attemptRate = currentRate;
        const request = buildTtsRequest(provider, key, part, crypto.randomUUID(), attemptRate);
        let audio: Uint8Array;
        try {
          audio = await synthesize(request, attemptController.signal);
        } catch (error) {
          if (signal.aborted) break;
          if (restartPending) continue;
          throw error;
        } finally {
          signal.removeEventListener("abort", onParentAbort);
          if (chunkController === attemptController) chunkController = undefined;
        }
        if (signal.aborted) break;
        if (restartPending) continue;
        const seq = ++nextSeq;
        await new Promise<void>(resolve => {
          activeSeq = seq;
          next = resolve;
          send({
            type: "audio",
            rate: attemptRate,
            speedApplied: request.speedApplied,
            data: bytesToBase64(audio),
            seq
          });
        });
        next = undefined;
        activeSeq = undefined;
        if (signal.aborted) break;
        if (restartPending) continue;
        chunkIndex += 1;
      }
      if (!signal.aborted) send({ type: "end" });
    } finally {
      signal.removeEventListener("abort", cancel);
      unwatch?.();
      if (active === session) active = undefined;
      if (command.action === "sample") {
        const settings = await readTtsSettings();
        if (!active) await releaseUnusedOrigins(command.draft.provider, settings);
      }
    }
  }

  port.onMessage.addListener((raw) => {
    if (!raw || typeof raw !== "object" || !("action" in raw)) return;
    if (raw.action === "next") {
      if (!("seq" in raw) || raw.seq === activeSeq) next?.();
      return;
    }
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
