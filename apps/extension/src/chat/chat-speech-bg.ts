import { consumeRuntimeLastError } from "../shared/messaging.js";
import { claimSystemSpeech } from "./speech-focus.js";
import {
  CHAT_SPEECH_PORT_NAME,
  TTS_UNSUPPORTED_ERROR,
  type ChatSpeechEvent,
  type ChatSpeechPortMessage,
  type ChatSpeechRequest
} from "./protocol.js";

export { TTS_UNSUPPORTED_ERROR };

const TERMINAL_EVENTS = new Set(["end", "error", "interrupted", "cancelled"]);

let activePort: chrome.runtime.Port | null = null;
let activeRequestId: number | null = null;

function post(port: chrome.runtime.Port, message: ChatSpeechPortMessage): void {
  try {
    port.postMessage(message);
  } catch {}
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "Speech request failed");
}

function emitError(port: chrome.runtime.Port, requestId: number, error: unknown): void {
  const event: ChatSpeechEvent = { type: "error", errorMessage: errorMessage(error) };
  post(port, { type: "event", requestId, event });
  if (activePort === port && activeRequestId === requestId) {
    activePort = null;
    activeRequestId = null;
  }
}

function getChromeTts(): typeof chrome.tts | undefined {
  return typeof chrome !== "undefined" && typeof chrome.tts !== "undefined"
    ? chrome.tts
    : undefined;
}

function getAvailableChromeTts(): typeof chrome.tts | null {
  const tts = getChromeTts();
  return tts && typeof tts.speak === "function" && typeof tts.getVoices === "function"
    ? tts
    : null;
}

function stopChromeTts(): void {
  const tts = getChromeTts();
  if (!tts || typeof tts.stop !== "function") {
    return;
  }
  try {
    tts.stop();
  } catch {}
}

function parseChatSpeechRequest(value: unknown): ChatSpeechRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const type = "type" in value ? value.type : undefined;
  if (type === "stop") {
    return { type: "stop" };
  }
  const requestId = "requestId" in value ? value.requestId : undefined;
  if (typeof requestId !== "number") {
    return null;
  }
  if (type === "get-voices") {
    return { type: "get-voices", requestId };
  }
  if (type === "web-speak") return { type, requestId };
  if (type === "speak") {
    const text = "text" in value ? value.text : undefined;
    if (typeof text !== "string") {
      return null;
    }
    const voiceName = "voiceName" in value && typeof value.voiceName === "string" ? value.voiceName : undefined;
    const lang = "lang" in value && typeof value.lang === "string" ? value.lang : undefined;
    const volume = "volume" in value && typeof value.volume === "number" ? value.volume : undefined;
    const rate = "rate" in value && typeof value.rate === "number" && Number.isFinite(value.rate) ? value.rate : undefined;
    return {
      type: "speak",
      requestId,
      text,
      ...(voiceName !== undefined ? { voiceName } : {}),
      ...(lang !== undefined ? { lang } : {}),
      ...(rate !== undefined ? { rate } : {}),
      ...(volume !== undefined ? { volume } : {})
    };
  }
  return null;
}

function interrupt(): void {
  if (!activePort || activeRequestId === null) return;
  post(activePort, { type: "event", requestId: activeRequestId, event: { type: "interrupted" } });
  activePort = null;
  activeRequestId = null;
  stopChromeTts();
}

function speak(port: chrome.runtime.Port, request: Extract<ChatSpeechRequest, { type: "speak" | "web-speak" }>): void {
  const tts = getAvailableChromeTts();
  if (!tts && request.type === "speak") {
    post(port, { type: "error", requestId: request.requestId, message: TTS_UNSUPPORTED_ERROR });
    return;
  }
  claimSystemSpeech(interrupt);
  activePort = port;
  activeRequestId = request.requestId;
  if (request.type === "web-speak" || !tts) return;
  try {
    const clampedVolume =
      typeof request.volume === "number" && Number.isFinite(request.volume)
        ? Math.max(0, Math.min(1, request.volume))
        : undefined;
    const result = tts.speak(request.text, {
      ...(request.voiceName !== undefined ? { voiceName: request.voiceName } : {}),
      ...(request.lang !== undefined ? { lang: request.lang } : {}),
      ...(request.rate !== undefined ? { rate: request.rate } : {}),
      ...(clampedVolume !== undefined ? { volume: clampedVolume } : {}),
      onEvent: (event) => {
        if (activePort !== port || activeRequestId !== request.requestId) {
          return;
        }
        post(port, { type: "event", requestId: request.requestId, event });
        if (TERMINAL_EVENTS.has(event.type)) {
          activePort = null;
          activeRequestId = null;
        }
      }
    });
    void Promise.resolve(result).catch((error) => {
      if (activePort === port && activeRequestId === request.requestId) {
        emitError(port, request.requestId, error);
      }
    });
  } catch (error) {
    emitError(port, request.requestId, error);
  }
}

export function attachChatSpeechPort(port: chrome.runtime.Port): boolean {
  if (port.name !== CHAT_SPEECH_PORT_NAME) {
    return false;
  }
  port.onMessage.addListener((value: unknown) => {
    const request = parseChatSpeechRequest(value);
    if (!request) {
      return;
    }
    switch (request.type) {
      case "stop":
        if (activePort === port) {
          activePort = null;
          activeRequestId = null;
          stopChromeTts();
        }
        return;
      case "get-voices": {
        const tts = getAvailableChromeTts();
        if (!tts) {
          post(port, { type: "error", requestId: request.requestId, message: TTS_UNSUPPORTED_ERROR });
          return;
        }
        void Promise.resolve()
          .then(() => tts.getVoices())
          .then((voices) => post(port, { type: "voices", requestId: request.requestId, voices: Array.isArray(voices) ? voices : [] }))
          .catch((error: unknown) => post(port, { type: "error", requestId: request.requestId, message: errorMessage(error) }));
        return;
      }
      case "web-speak":
      case "speak":
        speak(port, request);
        return;
      default: {
        const _exhaustive: never = request;
        void _exhaustive;
      }
    }
  });
  port.onDisconnect.addListener(() => {
    consumeRuntimeLastError();
    if (activePort !== port) {
      return;
    }
    activePort = null;
    activeRequestId = null;
    stopChromeTts();
  });
  return true;
}
