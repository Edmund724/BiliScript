import "./wintercg";
import { captionClose, captionMessage, openLiveCaption, sendCaptionAudio } from "./live-captions";
import { prepareSpeech, previewSpeechDraft, speechSettings, synthesizeSpeech } from "./tts";
import { buildAnkiExport, parseNativeWidgetBlock, type NativeWidgetKind } from "@biliscript/core/ai/native-widget-schema";
import { renderSubtitleBatch, subtitleFileName } from "@biliscript/core/subtitle/export";
import { decodeUtf8TextAttachment, TextAttachmentRejectError } from "@biliscript/core/shared/text-attachment-reader";
import { abortGeneration, generate } from "./ai";
import { loadCommunity } from "./ai-tools";
import { translate } from "./translation";
import type { AiContext } from "@biliscript/core/ai/types";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import { withActiveClipEvictionLock } from "@biliscript/core/settings/cache-lru";
import { AsrNotice, confirmDictation, prepareDictation, runAndroidAsr, transcribeDictation } from "./asr";
import { createAboutService } from "./about";
import { createBiliAuthService } from "./auth";
import { GENERAL_CHAT_CONTEXT_KEY } from "./history";
import { createHttpPort } from "./http";
import { createSettings, generationConfig } from "./settings";
import { createPublicReader, resolvePlayback, saveAsr, saveOcr, type PlaybackLookup } from "./public-reader";
import { MediaNotice } from "./media-source";
import { OcrNotice, runAndroidOcr } from "./ocr";
import { OCR_MODEL_FILES, OCR_MODEL_ID, OCR_MODEL_NAME } from "@biliscript/core/settings/ocr-model";
import { createStoragePort } from "./storage";

declare function __winterUnbase64(data: string): Uint8Array;
declare function __subtitleBeginSave(): boolean;

let http: ReturnType<typeof createHttpPort> | undefined;
let storage: ReturnType<typeof createStoragePort> | undefined;
let settings: ReturnType<typeof createSettings> | undefined;
let auth: ReturnType<typeof createBiliAuthService> | undefined;
let about: ReturnType<typeof createAboutService> | undefined;
let reader: ReturnType<typeof createPublicReader> | undefined;

const biliscriptCore = {
  GENERAL_CHAT_CONTEXT_KEY,
  parseBiliTargetInput,
  renderSubtitleBatch,
  subtitleFileName,
  buildAnkiExport,
  ocrModelSpec() {
    return { id: OCR_MODEL_ID, name: OCR_MODEL_NAME, files: OCR_MODEL_FILES };
  },
  parseNativeWidgetBlock(kind: NativeWidgetKind, source: string) {
    const result = parseNativeWidgetBlock(kind, source);
    return result.ok ? { kind: result.kind, data: result.data } : { kind: "invalid", lines: result.lines };
  },
  readTextAttachment(name: string, mime: string, base64: string, existingCount: number) {
    try {
      return decodeUtf8TextAttachment(name, mime, __winterUnbase64(base64), existingCount);
    } catch (error) {
      if (error instanceof TextAttachmentRejectError) return { error: error.message };
      throw error;
    }
  },
  translate,
  generate,
  generationConfig,
  get settings() {
    return settings ??= createSettings(this.storage, this.http);
  },
  abortGeneration,
  loadCommunity,
  speechSettings(edit: Parameters<typeof speechSettings>[1]) {
    return speechSettings(this.storage, edit);
  },
  prepareSpeech(text: string) {
    return prepareSpeech(this.storage, text);
  },
  synthesizeSpeech(id: string, text: string) {
    return synthesizeSpeech(this.storage, this.http, id, text);
  },
  previewSpeechDraft(draft: Parameters<typeof previewSpeechDraft>[2], text: string) {
    return previewSpeechDraft(this.storage, this.http, draft, text);
  },
  openLiveCaption(id: string, mode: "stream" | "probe") {
    return openLiveCaption(this.storage, id, mode);
  },
  captionClose,
  captionMessage,
  sendCaptionAudio,
  prepareDictation() {
    return prepareDictation(this.storage);
  },
  confirmDictation(key: string) {
    return confirmDictation(this.storage, key);
  },
  transcribeDictation(key: string, pcmBase64: string) {
    return transcribeDictation(this.storage, this.http, key, __winterUnbase64(pcmBase64));
  },
  runSubtitleTask(task: Parameters<typeof runAndroidAsr>[0] & { kind: "asr" | "ocr" }, clip: AiContext, signal?: AbortSignal) {
    return withActiveClipEvictionLock(this.storage, task.clipKey, async () => {
      if (task.kind === "ocr") {
        const lines = await runAndroidOcr(clip, this.http);
        if (!__subtitleBeginSave()) throw new Error("画面识别已取消。");
        return saveOcr(this.storage, task.clipKey, clip, lines);
      }
      const result = await runAndroidAsr(task, clip, this.http, this.storage, signal);
      signal?.throwIfAborted();
      if (!__subtitleBeginSave()) throw new Error("语音转写已取消。");
      return saveAsr(this.storage, task.clipKey, clip, result);
    }).catch((error: unknown) => {
      if (error instanceof AsrNotice || error instanceof MediaNotice || error instanceof OcrNotice) return { error: error.message };
      throw error;
    });
  },
  get http() {
    return http ??= createHttpPort();
  },
  get storage() {
    return storage ??= createStoragePort();
  },
  get auth() {
    return auth ??= createBiliAuthService(this.http);
  },
  get about() {
    return about ??= createAboutService(this.http);
  },
  get collections() {
    return {
      query: (rawInput?: Record<string, unknown>) => this.auth.queryPersonalLibrary(rawInput)
    };
  },
  get watchHistory() {
    return {
      query: (rawInput?: Record<string, unknown>) => this.auth.queryWatchHistory(rawInput)
    };
  },
  resolvePlayback(input: PlaybackLookup) {
    return resolvePlayback(this.http, input);
  },
  get reader() {
    return reader ??= createPublicReader(this.http, this.storage, url => this.auth.signUrl(url));
  }
};

Object.assign(globalThis, { biliscriptCore });
