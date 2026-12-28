import { isHtmlElement, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import type { ChatStreamRendererDeps } from "@biliscript/reader/chat/chat-stream-render";
import { supportsTtsSpeech } from "../shared/runtime-capabilities.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { trackDiagnostic } from "../shared/diagnostics.js";
import { READING_SPEAKER_ICON, READING_STOP_ICON } from "@biliscript/reader/ui/reading-icons";
import {
  CHAT_SPEECH_PORT_NAME,
  TTS_UNSUPPORTED_ERROR,
  type ChatSpeechEvent,
  type ChatSpeechPortMessage,
  type ChatSpeechRequest,
  type ChatSpeechVoice
} from "./protocol.js";

export type { ChatSpeechEvent, ChatSpeechVoice };

const DEFAULT_MAX_CHUNK_CHARS = 16000;
const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT",
  "FIGCAPTION", "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6",
  "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TR", "UL"
]);

export interface ChatSpeechSpeakOptions {
  voiceName?: string;
  rate?: number;
  lang?: string;
  volume?: number;
  onEvent?: (event: ChatSpeechEvent) => void;
}

export interface ChatSpeechEngine {
  getVoices(): Promise<ChatSpeechVoice[]>;
  speak(text: string, options: ChatSpeechSpeakOptions): void | Promise<void>;
  stop(): void;
  dispose?(): void;
}

export interface CreateChatSpeechControllerDeps {
  engine?: ChatSpeechEngine;
  getBrowserLanguage?: () => string;
  getVolume?: () => number | undefined;
  onError?: (message: string) => void;
}

export interface ChatSpeechController {
  actions: Pick<ChatStreamRendererDeps, "onSpeak">;
  toggle(button: HTMLButtonElement, source: HTMLElement | string, options?: { messageId?: string; maxChunkChars?: number; volume?: number }): Promise<void>;
  stop(): void;
}

function isChatSpeechVoice(value: unknown): value is ChatSpeechVoice {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const hasValidName = !("voiceName" in value) || value.voiceName === undefined || typeof value.voiceName === "string";
  const hasValidLang = !("lang" in value) || value.lang === undefined || typeof value.lang === "string";
  const hasValidRemote = !("remote" in value) || value.remote === undefined || typeof value.remote === "boolean";
  return hasValidName && hasValidLang && hasValidRemote;
}

function parseChatSpeechEvent(value: unknown): ChatSpeechEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const type = "type" in value ? value.type : undefined;
  if (typeof type !== "string") {
    return null;
  }
  const errorMessage = "errorMessage" in value && typeof value.errorMessage === "string" ? value.errorMessage : undefined;
  return errorMessage !== undefined ? { type, errorMessage } : { type };
}

function parseChatSpeechPortMessage(value: unknown): ChatSpeechPortMessage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const type = "type" in value ? value.type : undefined;
  const requestId = "requestId" in value ? value.requestId : undefined;
  if (typeof requestId !== "number") {
    return null;
  }
  if (type === "voices") {
    const voices = "voices" in value && Array.isArray(value.voices) ? value.voices.filter(isChatSpeechVoice) : null;
    if (!voices) {
      return null;
    }
    return { type: "voices", requestId, voices };
  }
  if (type === "error") {
    const message = "message" in value && typeof value.message === "string" ? value.message : undefined;
    if (message === undefined) {
      return null;
    }
    return { type: "error", requestId, message };
  }
  if (type === "event") {
    const event = "event" in value ? parseChatSpeechEvent(value.event) : null;
    if (!event) {
      return null;
    }
    return { type: "event", requestId, event };
  }
  return null;
}

function createChromeSpeechEngine(): ChatSpeechEngine {
  let port: chrome.runtime.Port | null = null;
  let nextRequestId = 1;
  const voiceRequests = new Map<number, {
    resolve: (voices: ChatSpeechVoice[]) => void;
    reject: (error: Error) => void;
  }>();
  const eventListeners = new Map<number, ((event: ChatSpeechEvent) => void) | undefined>();

  function resetPort(reason: string, shouldDisconnect = false, notifyListeners = true): void {
    const active = port;
    if (!active) {
      return;
    }
    port = null;
    if (shouldDisconnect) {
      try {
        active.disconnect();
      } catch {}
    }
    const error = new Error(reason);
    voiceRequests.forEach((pending) => pending.reject(error));
    voiceRequests.clear();
    const listeners = Array.from(eventListeners.values());
    eventListeners.clear();
    if (notifyListeners) {
      listeners.forEach((listener) => listener?.({ type: "error", errorMessage: error.message }));
    }
  }

  const onPageHide = (): void => {
    resetPort("Speech port disconnected", true);
  };
  let pageHideBound = false;

  function ensurePageHideListener(): void {
    if (pageHideBound || typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    window.addEventListener("pagehide", onPageHide);
    pageHideBound = true;
  }

  function removePageHideListener(): void {
    if (!pageHideBound || typeof window === "undefined" || typeof window.removeEventListener !== "function") {
      return;
    }
    window.removeEventListener("pagehide", onPageHide);
    pageHideBound = false;
  }

  function ensurePort(): chrome.runtime.Port {
    if (port) {
      return port;
    }
    ensurePageHideListener();
    const connected = chrome.runtime.connect({ name: CHAT_SPEECH_PORT_NAME });
    port = connected;
    connected.onMessage.addListener((value: unknown) => {
      const message = parseChatSpeechPortMessage(value);
      if (!message) {
        return;
      }
      switch (message.type) {
        case "voices": {
          const pending = voiceRequests.get(message.requestId);
          voiceRequests.delete(message.requestId);
          pending?.resolve(message.voices);
          return;
        }
        case "error": {
          const pending = voiceRequests.get(message.requestId);
          if (pending) {
            voiceRequests.delete(message.requestId);
            pending.reject(new Error(message.message));
            return;
          }
          const listener = eventListeners.get(message.requestId);
          eventListeners.delete(message.requestId);
          listener?.({ type: "error", errorMessage: message.message });
          return;
        }
        case "event": {
          const listener = eventListeners.get(message.requestId);
          if (["end", "error", "interrupted", "cancelled"].includes(message.event.type)) {
            eventListeners.delete(message.requestId);
          }
          listener?.(message.event);
          return;
        }
        default: {
          const _exhaustive: never = message;
          void _exhaustive;
        }
      }
    });
    connected.onDisconnect.addListener(() => {
      const reason = consumeRuntimeLastError() || "Speech port disconnected";
      if (port !== connected) {
        return;
      }
      resetPort(reason);
    });
    return connected;
  }

  function send(request: ChatSpeechRequest): void {
    ensurePort().postMessage(request);
  }

  return {
    getVoices: () => new Promise<ChatSpeechVoice[]>((resolve, reject) => {
      const requestId = nextRequestId++;
      voiceRequests.set(requestId, { resolve, reject });
      try {
        send({ type: "get-voices", requestId });
      } catch (error) {
        voiceRequests.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }),
    speak: (text, options) => {
      const requestId = nextRequestId++;
      eventListeners.set(requestId, options.onEvent);
      try {
        send({
          type: "speak",
          requestId,
          text,
          ...(options.voiceName !== undefined ? { voiceName: options.voiceName } : {}),
          ...(options.lang !== undefined ? { lang: options.lang } : {}),
          ...(options.rate !== undefined ? { rate: options.rate } : {}),
          ...(options.volume !== undefined ? { volume: options.volume } : {})
        });
      } catch (error) {
        eventListeners.delete(requestId);
        throw error;
      }
    },
    stop: () => {
      eventListeners.clear();
      if (!port) {
        return;
      }
      try {
        port.postMessage({ type: "stop" } satisfies ChatSpeechRequest);
      } catch {}
    },
    dispose: () => {
      removePageHideListener();
      resetPort("Speech engine disposed", true, false);
    }
  };
}

interface WebSpeechTurnAdapter {
  speak(
    buildUtterance: () => SpeechSynthesisUtterance,
    onEvent?: (event: ChatSpeechEvent) => void
  ): void;
  cancel(): void;
}

function normalizeWebSpeechErrorEvent(event: unknown): ChatSpeechEvent {
  const code =
    typeof event === "object" && event !== null && "error" in event
      ? String(event.error || "")
      : "";
  if (code === "interrupted") {
    return { type: "interrupted" };
  }
  if (code === "canceled" || code === "cancelled") {
    return { type: "cancelled" };
  }
  return { type: "error", errorMessage: code || "Speech synthesis failed" };
}

function detachUtteranceHandlers(utterance: SpeechSynthesisUtterance): void {
  utterance.onstart = null;
  utterance.onboundary = null;
  utterance.onend = null;
  utterance.onerror = null;
}

function createWebSpeechTurnAdapter(synth: SpeechSynthesis | undefined): WebSpeechTurnAdapter {
  let activeUtterance: SpeechSynthesisUtterance | null = null;

  function release(target?: SpeechSynthesisUtterance): boolean {
    if (target !== undefined && activeUtterance !== target) {
      return false;
    }
    const previous = activeUtterance;
    activeUtterance = null;
    if (previous) {
      detachUtteranceHandlers(previous);
    }
    return true;
  }

  function cancel(): void {
    release();
    try {
      synth?.cancel();
    } catch {}
  }

  function speak(
    buildUtterance: () => SpeechSynthesisUtterance,
    onEvent?: (event: ChatSpeechEvent) => void
  ): void {
    if (!synth || typeof synth.speak !== "function") {
      onEvent?.({ type: "error", errorMessage: "Web Speech API unavailable" });
      return;
    }
    cancel();
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = buildUtterance();
    } catch (error) {
      onEvent?.({
        type: "error",
        errorMessage: error instanceof Error ? error.message : String(error || "Web Speech API unavailable")
      });
      return;
    }
    activeUtterance = utterance;
    utterance.onstart = () => {
      if (activeUtterance === utterance) {
        onEvent?.({ type: "start" });
      }
    };
    utterance.onboundary = () => {
      if (activeUtterance === utterance) {
        onEvent?.({ type: "word" });
      }
    };
    utterance.onend = () => {
      if (release(utterance)) {
        onEvent?.({ type: "end" });
      }
    };
    utterance.onerror = (event) => {
      if (release(utterance)) {
        onEvent?.(normalizeWebSpeechErrorEvent(event));
      }
    };
    try {
      synth.speak(utterance);
    } catch (error) {
      if (release(utterance)) {
        onEvent?.({
          type: "error",
          errorMessage: error instanceof Error ? error.message : String(error || "Speech synthesis failed")
        });
      }
    }
  }

  return { speak, cancel };
}

export function createWebSpeechEngine(
  synth: SpeechSynthesis | undefined = typeof window !== "undefined" ? window.speechSynthesis : undefined,
  createUtterance: (text: string) => SpeechSynthesisUtterance = (text) => new SpeechSynthesisUtterance(text)
): ChatSpeechEngine {
  const turnAdapter = createWebSpeechTurnAdapter(synth);
  let cachedNativeVoices: SpeechSynthesisVoice[] = [];
  const pendingVoiceWaiters = new Set<() => void>();

  let pageHideBound = false;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", turnAdapter.cancel);
    pageHideBound = true;
  }

  function dispose(): void {
    if (pageHideBound && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pagehide", turnAdapter.cancel);
      pageHideBound = false;
    }
    for (const finishWaiter of [...pendingVoiceWaiters]) {
      finishWaiter();
    }
    pendingVoiceWaiters.clear();
    turnAdapter.cancel();
  }

  function mapVoices(list: SpeechSynthesisVoice[]): ChatSpeechVoice[] {
    cachedNativeVoices = list;
    return list.map((voice) => ({
      voiceName: voice.name,
      lang: voice.lang,
      remote: !voice.localService
    }));
  }

  return {
    async getVoices(): Promise<ChatSpeechVoice[]> {
      if (!synth || typeof synth.getVoices !== "function") {
        return [];
      }
      const immediate = synth.getVoices();
      if (Array.isArray(immediate) && immediate.length > 0) {
        return mapVoices(immediate);
      }
      return new Promise<ChatSpeechVoice[]>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          pendingVoiceWaiters.delete(finish);
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          synth.removeEventListener?.("voiceschanged", finish);
          const voices = synth.getVoices();
          resolve(mapVoices(Array.isArray(voices) ? voices : []));
        };
        pendingVoiceWaiters.add(finish);
        timer = setTimeout(finish, 800);
        if (typeof synth.addEventListener === "function") {
          synth.addEventListener("voiceschanged", finish, { once: true });
        } else {
          finish();
        }
      });
    },
    speak(text: string, options: ChatSpeechSpeakOptions): void {
      turnAdapter.speak(() => {
        const utterance = createUtterance(text);
        const nativeVoices = cachedNativeVoices.length ? cachedNativeVoices : (synth?.getVoices() || []);
        const matched = options.voiceName
          ? nativeVoices.find((voice) => voice.name === options.voiceName)
          : undefined;
        if (matched) {
          utterance.voice = matched;
        }
        if (options.lang) {
          utterance.lang = options.lang;
        }
        if (typeof options.volume === "number" && Number.isFinite(options.volume)) {
          utterance.volume = Math.max(0, Math.min(1, options.volume));
        }
        if (options.rate !== undefined) utterance.rate = options.rate;
        return utterance;
      }, options.onEvent);
    },
    stop: turnAdapter.cancel,
    dispose
  };
}

export interface DefaultSpeechEngineDeps {
  chromeEngine?: ChatSpeechEngine;
  createChromeEngine?: () => ChatSpeechEngine;
  createWebEngine?: () => ChatSpeechEngine;
}

export function createDefaultSpeechEngine(deps: DefaultSpeechEngineDeps = {}): ChatSpeechEngine {
  const createChromeEngine = deps.createChromeEngine ?? (() => createChromeSpeechEngine());
  const createWebEngine = deps.createWebEngine ?? (() => createWebSpeechEngine());
  let primaryEngine: ChatSpeechEngine | null = deps.chromeEngine ?? null;
  let fallbackWebEngine: ChatSpeechEngine | null = null;
  let useWebFallback = false;
  let webPort: chrome.runtime.Port | null = null;

  function releaseWebPort(): void {
    const port = webPort;
    webPort = null;
    port?.disconnect();
  }

  function speakWeb(text: string, options: ChatSpeechSpeakOptions): void | Promise<void> {
    const web = activateWebFallback();
    if (deps.createWebEngine || typeof chrome === "undefined" || !chrome.runtime?.connect) {
      return web.speak(text, options);
    }
    releaseWebPort();
    const port = chrome.runtime.connect({ name: CHAT_SPEECH_PORT_NAME });
    webPort = port;
    const interrupt = () => {
      if (webPort !== port) return;
      releaseWebPort();
      web.stop();
      options.onEvent?.({ type: "interrupted" });
    };
    port.onMessage.addListener(interrupt);
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      interrupt();
    });
    port.postMessage({ type: "web-speak", requestId: 1 } satisfies ChatSpeechRequest);
    return web.speak(text, { ...options, onEvent(event) {
      if (webPort !== port) return;
      if (["end", "error", "interrupted", "cancelled"].includes(event.type)) releaseWebPort();
      options.onEvent?.(event);
    } });
  }

  const canConnectPort = (): boolean => (
    Boolean(deps.chromeEngine)
    || (typeof chrome !== "undefined" && typeof chrome.runtime?.connect === "function")
  );
  const getPrimaryEngine = (): ChatSpeechEngine => (primaryEngine ??= createChromeEngine());
  const isUnsupportedError = (message: string): boolean => message.includes(TTS_UNSUPPORTED_ERROR);

  function activateWebFallback(): ChatSpeechEngine {
    if (!useWebFallback) {
      useWebFallback = true;
      if (primaryEngine) {
        const previous = primaryEngine;
        primaryEngine = null;
        try {
          previous.dispose?.();
        } catch {}
      }
    }
    return (fallbackWebEngine ??= createWebEngine());
  }

  return {
    async getVoices(): Promise<ChatSpeechVoice[]> {
      if (useWebFallback || !canConnectPort()) {
        return activateWebFallback().getVoices();
      }
      try {
        return await getPrimaryEngine().getVoices();
      } catch (error) {
        if (error instanceof Error && isUnsupportedError(error.message)) {
          return activateWebFallback().getVoices();
        }
        throw error;
      }
    },
    speak(text: string, options: ChatSpeechSpeakOptions): void | Promise<void> {
      if (useWebFallback || !canConnectPort()) {
        return speakWeb(text, options);
      }
      return getPrimaryEngine().speak(text, {
        ...options,
        onEvent: (event) => {
          if (!useWebFallback && event.type === "error" && isUnsupportedError(String(event.errorMessage || ""))) {
            void speakWeb(text, options);
            return;
          }
          options.onEvent?.(event);
        }
      });
    },
    stop(): void {
      if (useWebFallback) {
        releaseWebPort();
        fallbackWebEngine?.stop();
      } else {
        primaryEngine?.stop();
      }
    },
    dispose(): void {
      releaseWebPort();
      const primary = primaryEngine;
      const fallback = fallbackWebEngine;
      primaryEngine = null;
      fallbackWebEngine = null;
      try {
        primary?.dispose?.();
      } catch {}
      try {
        fallback?.dispose?.();
      } catch {}
    }
  };
}

let defaultSpeechEngine: ChatSpeechEngine | null = null;
let currentReading: { button: HTMLButtonElement; stop(): void } | null = null;

export function stopReadingSpeech(scope?: HTMLElement): void {
  if (!scope || scope.contains(currentReading?.button ?? null)) currentReading?.stop();
}

const TIMESTAMP_TOKEN = "\\b\\d{1,3}[:：]\\d{2}(?:[:：]\\d{2})?\\b";
const RANGE_CONNECTOR = "\\s*(?:[-–—~～至到]|\\.{2,3}|…)\\s*";
const TIME_ITEM = `(?:${TIMESTAMP_TOKEN}(?:${RANGE_CONNECTOR}${TIMESTAMP_TOKEN})?)`;
const PREFIX = "(?:(?:详见|参见|参考|见|时间戳[:：]?|at|see)\\s*)?";

const BRACKETED_TIMESTAMP_PATTERN = new RegExp(
  `(?:[\\[【(（])\\s*${PREFIX}${TIME_ITEM}\\s*(?:[\\]】)）])(?:\\s*[:：\\-–—~～]\\s*|\\s+)?`,
  "giu"
);

const BARE_TIMESTAMP_PATTERN = new RegExp(
  `(?:^|(?<=[\\s\\p{P}\\p{S}]))${TIME_ITEM}(?:\\s*[:：\\-–—~～]\\s*|\\s+)?`,
  "gu"
);

export function stripSpeechTimestamps(text: string): string {
  return String(text || "")
    .replace(BRACKETED_TIMESTAMP_PATTERN, "")
    .replace(BARE_TIMESTAMP_PATTERN, "")
    .replace(/ +([，。！？；：,.!?;:])/g, "$1")
    .replace(/[\u00a0\t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function speechTextFromElement(root: HTMLElement): string {
  const doc = resolveNodeDocument(root);
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.biliscript-md-svg[data-biliscript-svg="done"] .biliscript-md-svg-src, .biliscript-md-widget[data-biliscript-widget="done"] .biliscript-md-widget-src, .biliscript-md-widget[data-biliscript-widget="loading"] .biliscript-md-widget-src, .biliscript-md-native[data-biliscript-native-widget="done"] .biliscript-md-native-src, .biliscript-md-native[data-biliscript-native-widget="fallback"] .biliscript-md-native-src, .biliscript-nw-actions, .biliscript-nw-footer, .biliscript-nw-quiz-controls, .biliscript-nw-clip-loop, .biliscript-md-graphic-tools, .biliscript-md-graphic-skeleton, .biliscript-md-svg-fallback, .biliscript-md-widget-fallback, iframe').forEach((element) => element.remove());
  clone.querySelectorAll("pre").forEach((block) => {
    block.replaceWith(doc.createTextNode("代码块，已跳过。"));
  });
  clone.querySelectorAll("img").forEach((image) => {
    image.replaceWith(doc.createTextNode(image.getAttribute("alt") || ""));
  });
  clone.querySelectorAll("script, style, svg, .katex-mathml, annotation, .chat-cite, .biliscript-md-code-bar, .biliscript-md-mermaid-fallback, .biliscript-md-table-cell-label, .biliscript-md-table-tools").forEach((element) => element.remove());

  function readNode(node: Node): string {
    if (node.nodeType === 3) {
      return node.nodeValue || "";
    }
    if (!isHtmlElement(node)) {
      return Array.from(node.childNodes).map(readNode).join("");
    }
    if (node.tagName === "BR") {
      return "\n";
    }
    const body = Array.from(node.childNodes).map(readNode).join("");
    const suffix = node.tagName === "TD" || node.tagName === "TH" ? " " : "";
    return BLOCK_TAGS.has(node.tagName) ? `\n${body}\n` : `${body}${suffix}`;
  }

  return stripSpeechTimestamps(readNode(clone));
}

export function splitSpeechText(text: string, maxChunkChars = DEFAULT_MAX_CHUNK_CHARS): string[] {
  const limit = Math.max(1, Math.floor(maxChunkChars));
  let remaining = text.trim();
  const chunks: string[] = [];
  while (remaining.length > limit) {
    let cut = -1;
    for (const separator of ["\n\n", "\n", "。", "！", "？", "! ", "? ", "；", "; ", ". "]) {
      const index = remaining.lastIndexOf(separator, limit - 1);
      if (index >= 0) {
        cut = Math.max(cut, index + separator.length);
      }
    }
    if (cut < Math.floor(limit / 2)) {
      cut = limit;
    }
    const chunk = remaining.slice(0, cut).trim();
    if (chunk) {
      chunks.push(chunk);
    }
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

function normalizeLanguage(lang: string | undefined): string {
  return String(lang || "").replace(/_/g, "-").toLowerCase();
}

function detectLanguage(text: string): "zh-CN" | "en-US" | "" {
  const hanCount = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g)?.length || 0;
  const latinCount = text.match(/[a-z]/gi)?.length || 0;
  if (!hanCount && !latinCount) {
    return "";
  }
  return hanCount > latinCount ? "zh-CN" : "en-US";
}

function isNaturalVoice(voice: ChatSpeechVoice): boolean {
  return /natural/i.test(voice.voiceName || "");
}

function matchLanguageVoices(voices: ChatSpeechVoice[], lang: string): ChatSpeechVoice[] {
  const target = normalizeLanguage(lang);
  if (!target) {
    return [];
  }
  const exact = voices.filter((voice) => normalizeLanguage(voice.lang) === target);
  if (exact.length) {
    return exact;
  }
  const prefix = target.split("-")[0];
  return voices.filter((voice) => normalizeLanguage(voice.lang).split("-")[0] === prefix);
}

function matchVoice(voices: ChatSpeechVoice[], lang: string): ChatSpeechVoice | undefined {
  const matched = matchLanguageVoices(voices, lang);
  if (!matched.length) {
    return undefined;
  }
  return matched.find(isNaturalVoice)
    || matched.find((voice) => voice.remote === true)
    || matched.find((voice) => voice.remote === false)
    || matched[0];
}

type SpeechButtonState = "idle" | "loading" | "speaking";

function setButtonSpeaking(button: HTMLButtonElement, state: SpeechButtonState): void {
  const active = state !== "idle";
  const label = active ? "停止朗读" : button.dataset.speechLabel || "朗读回答";
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  button.setAttribute("aria-pressed", String(active));
  button.classList.toggle("is-loading", state === "loading");
  button.classList.toggle("is-speaking", state === "speaking");
  if (state === "loading") {
    button.setAttribute("aria-busy", "true");
  } else {
    button.removeAttribute("aria-busy");
  }
  button.innerHTML = active ? READING_STOP_ICON : READING_SPEAKER_ICON;
}

export function createChatSpeechController(deps: CreateChatSpeechControllerDeps = {}): ChatSpeechController {
  const engine = deps.engine || (defaultSpeechEngine ??= createDefaultSpeechEngine());
  const getBrowserLanguage = deps.getBrowserLanguage || (() => navigator.language || "zh-CN");
  const onError = deps.onError || (() => {});
  let generation = 0;
  let active: {
    generation: number;
    messageId: string | HTMLButtonElement;
    button: HTMLButtonElement;
    controller: AbortController;
    diagnostic: ReturnType<typeof trackDiagnostic>;
    played: boolean;
  } | null = null;

  function isActive(token: number): boolean {
    return active?.generation === token;
  }

  function stop(): void {
    generation += 1;
    const current = active;
    active = null;
    if (current) {
      if (currentReading?.stop === stop) currentReading = null;
      current.controller.abort();
      setButtonSpeaking(current.button, "idle");
      try {
        engine.stop();
      } catch {}
    }
  }

  function finish(token: number): void {
    if (!isActive(token)) {
      return;
    }
    const current = active;
    active = null;
    generation += 1;
    if (current) {
      if (currentReading?.stop === stop) currentReading = null;
      current.controller.abort();
      setButtonSpeaking(current.button, "idle");
    }
  }

  function fail(token: number, message = "当前设备无法朗读"): void {
    if (!isActive(token)) {
      return;
    }
    active?.diagnostic.finish(active.played ? "partial" : "failed", message);
    stop();
    onError(message);
  }

  function speakChunk(
    token: number,
    chunks: string[],
    index: number,
    voice: ChatSpeechVoice,
    lang: string,
    fallbackVoice?: ChatSpeechVoice,
    options: { rate?: number; volume?: number } = {}
  ): void {
    if (!isActive(token)) {
      return;
    }
    const handleChunkError = () => {
      if (!isActive(token)) {
        return;
      }
      if (fallbackVoice && fallbackVoice !== voice) {
        active?.diagnostic.onRetry("media");
        speakChunk(token, chunks, index, fallbackVoice, lang, undefined, options);
        return;
      }
      fail(token);
    };
    try {
      const rawVolume = typeof options.volume === "number" && Number.isFinite(options.volume)
        ? options.volume
        : deps.getVolume?.();
      const volume = typeof rawVolume === "number" && Number.isFinite(rawVolume)
        ? Math.max(0, Math.min(1, rawVolume))
        : undefined;
      const chunkText = chunks[index];
      if (chunkText === undefined) {
        stop();
        return;
      }
      const result = engine.speak(chunkText, {
        ...(voice.voiceName !== undefined ? { voiceName: voice.voiceName } : {}),
        lang: voice.lang || lang,
        ...(volume !== undefined ? { volume } : {}),
        ...(options.rate !== undefined ? { rate: options.rate } : {}),
        onEvent: (event) => {
          if (!isActive(token)) {
            return;
          }
          if (event.type === "start" || event.type === "word" || event.type === "sentence") {
            if (active) {
              active.played = true;
              setButtonSpeaking(active.button, "speaking");
            }
          } else if (event.type === "error") {
            handleChunkError();
          } else if (event.type === "interrupted" || event.type === "cancelled") {
            stop();
          } else if (event.type === "end") {
            if (index + 1 < chunks.length) {
              speakChunk(token, chunks, index + 1, voice, lang, fallbackVoice, options);
            } else {
              active?.diagnostic.finish("done");
              finish(token);
            }
          }
        }
      });
      if (result && typeof result.then === "function") {
        void result.catch(handleChunkError);
      }
    } catch {
      handleChunkError();
    }
  }

  async function toggle(button: HTMLButtonElement, source: HTMLElement | string, options: { messageId?: string; maxChunkChars?: number; volume?: number } = {}): Promise<void> {
    const messageId = options.messageId ?? button;
    if (active?.messageId === messageId) {
      stop();
      return;
    }
    stop();
    const cleanText = (typeof source === "string" ? stripSpeechTimestamps(source) : speechTextFromElement(source)).trim();
    if (!cleanText) {
      onError("没有可朗读的文字，请选择其他内容。");
      return;
    }
    if (button.ownerDocument.querySelector('.chat-input-card:is([data-dictating="preparing"], [data-dictating="recording"])')) {
      onError("正在使用麦克风，请先结束语音输入再朗读。");
      return;
    }
    if (!deps.engine) {
      stopReadingSpeech();
      currentReading = { button, stop };
    }
    const token = generation;
    const controller = new (button.ownerDocument.defaultView?.AbortController ?? AbortController)();
    const diagnostic = trackDiagnostic("speech", "playback");
    active = { generation: token, messageId, button, controller, diagnostic, played: false };
    button.ownerDocument.defaultView?.addEventListener("pagehide", stop, { signal: controller.signal });
    setButtonSpeaking(button, "loading");
    try {
      const tts = deps.engine ? null : await import("../tts/playback.js");
      const playback = tts ? await tts.getTtsPlayback() : null;
      if (!isActive(token)) return;
      if (tts && playback?.cloud) {
        const { kind, baseUrl, model } = playback.provider;
        diagnostic.setStage("synthesis");
        diagnostic.useProvider({ presetId: "tts-" + kind, baseUrl, model });
        const volume = options.volume ?? deps.getVolume?.();
        try {
          await tts.speakCloud(cleanText, {
            providerId: playback.providerId,
            signal: controller.signal,
            ...(volume !== undefined ? { volume } : {}),
            onStart: () => {
              if (isActive(token) && active) {
                diagnostic.setStage("playback");
                active.played = true;
                setButtonSpeaking(button, "speaking");
              }
            }
          });
          finish(token);
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") finish(token);
          else fail(token, (error instanceof Error ? error.message : "语音合成失败。") + "可在语音合成设置中切回系统语音。");
        }
        return;
      }
      const voices = await engine.getVoices();
      if (!isActive(token)) {
        return;
      }
      const browserLanguage = getBrowserLanguage();
      const detectedLanguage = detectLanguage(cleanText);
      const requestedLanguage = detectedLanguage || browserLanguage;
      const localVoices = voices.filter((item) => item.remote === false);
      const voice = (playback?.voice ? voices.find(v => v.voiceName === playback.voice) : undefined)
        || matchVoice(voices, requestedLanguage)
        || matchVoice(voices, browserLanguage);
      if (!voice) {
        fail(token, "当前设备未找到可用朗读语音，请安装系统音色或在语音合成设置中选择云端平台。");
        return;
      }
      const fallbackVoice = voice.remote === true
        ? (matchVoice(localVoices, requestedLanguage) || matchVoice(localVoices, browserLanguage))
        : undefined;
      const chunks = splitSpeechText(cleanText, options.maxChunkChars);
      if (!chunks.length) {
        finish(token);
        return;
      }
      speakChunk(token, chunks, 0, voice, requestedLanguage, fallbackVoice,
        playback ? { ...options, rate: playback.rate } : options);
    } catch {
      fail(token);
    }
  }

  const actions: ChatSpeechController["actions"] = supportsTtsSpeech()
    ? { onSpeak: (messageId, button, text) => toggle(button, text, { messageId }) }
    : {};
  return { toggle, stop, actions };
}
