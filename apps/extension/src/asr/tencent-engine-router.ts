import {
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_FREE_ENGINES,
  type TencentAsrFreeEngine
} from "@biliscript/core/settings/presets";
import { makeAsrTranscriptionError, type AsrVideoMetadata } from "./protocol.js";

export type TencentFreeEngine = TencentAsrFreeEngine;

const TENCENT_FREE_ENGINE_SET: ReadonlySet<string> = new Set<string>(TENCENT_ASR_FREE_ENGINES);
const URL_TOKEN_RE = /(?:https?:\/\/|www\.)\S+/gi;
const LETTER_RE = /\p{Letter}/gu;
const HIRAGANA_KATAKANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HIRAGANA_NO_CHAR = "\u306e";
const HANGUL_RE = /\p{Script=Hangul}/gu;
const HAN_RE = /\p{Script=Han}/gu;
const LATIN_RE = /\p{Script=Latin}/gu;

const KANA_MIN_COUNT = 2;
const KANA_MIN_RATIO = 0.15;
const HANGUL_MIN_COUNT = 2;
const HANGUL_MIN_RATIO = 0.15;
const LATIN_MIN_COUNT = 3;
const LATIN_MIN_RATIO = 0.85;

export function isTencentFreeEngine(value: string): value is TencentFreeEngine {
  return TENCENT_FREE_ENGINE_SET.has(value);
}

function countMatches(text: string, re: RegExp): number {
  const matched = text.match(re);
  return matched ? matched.length : 0;
}

function classifyScriptSignal(rawText: string | null | undefined): TencentFreeEngine | null {
  if (typeof rawText !== "string") {
    return null;
  }
  const cleaned = rawText.replace(URL_TOKEN_RE, " ").trim();
  if (!cleaned) {
    return null;
  }

  const totalLetters = countMatches(cleaned, LETTER_RE);
  if (totalLetters === 0) {
    return null;
  }

  const kanaMatches = cleaned.match(HIRAGANA_KATAKANA_RE);
  const kanaCount = kanaMatches ? kanaMatches.length : 0;
  let nonNoKanaCount = 0;
  if (kanaMatches) {
    for (const ch of kanaMatches) {
      if (ch !== HIRAGANA_NO_CHAR) {
        nonNoKanaCount += 1;
      }
    }
  }
  const hangulCount = countMatches(cleaned, HANGUL_RE);
  const hanCount = countMatches(cleaned, HAN_RE);
  const latinCount = countMatches(cleaned, LATIN_RE);

  if (
    hanCount === 0 &&
    kanaCount === 0 &&
    hangulCount === 0 &&
    latinCount < LATIN_MIN_COUNT &&
    totalLetters < LATIN_MIN_COUNT
  ) {
    return null;
  }

  if (hanCount === 0 && hangulCount === 0 && kanaCount === 1 && nonNoKanaCount === 0 && totalLetters === 1) {
    return null;
  }

  const kanaRatio = kanaCount / totalLetters;
  const hangulRatio = hangulCount / totalLetters;
  const latinRatio = latinCount / totalLetters;

  const isJapanese =
    kanaCount >= KANA_MIN_COUNT && nonNoKanaCount >= 1 && kanaRatio >= KANA_MIN_RATIO;
  const isKorean = hangulCount >= HANGUL_MIN_COUNT && hangulRatio >= HANGUL_MIN_RATIO;

  if (isJapanese && isKorean) {
    return kanaCount >= hangulCount ? "16k_ja" : "16k_ko";
  }
  if (isJapanese) {
    return "16k_ja";
  }
  if (isKorean) {
    return "16k_ko";
  }
  if (hanCount === 0 && latinCount >= LATIN_MIN_COUNT && latinRatio >= LATIN_MIN_RATIO) {
    return "16k_en";
  }
  return "16k_zh";
}

export function inferTencentEngineFromMetadata(
  videoMeta?: AsrVideoMetadata | null
): TencentFreeEngine {
  const titleSignal = classifyScriptSignal(videoMeta?.title);
  if (titleSignal !== null) {
    return titleSignal;
  }
  const descriptionSignal = classifyScriptSignal(videoMeta?.description);
  if (descriptionSignal !== null) {
    return descriptionSignal;
  }
  return "16k_zh";
}

export function resolveTencentFreeEngine(
  model: string | null | undefined,
  videoMeta?: AsrVideoMetadata | null
): TencentFreeEngine {
  const trimmed = String(model || "").trim();
  if (!trimmed || trimmed === TENCENT_ASR_AUTO_ENGINE) {
    return inferTencentEngineFromMetadata(videoMeta);
  }
  if (isTencentFreeEngine(trimmed)) {
    return trimmed;
  }
  throw makeAsrTranscriptionError(
    `腾讯云 ASR 仅支持免费通用引擎（16k 通用 20 语种），已拦截非免费引擎：${trimmed}`,
    {
      detail: trimmed,
      kind: "no-asr-config"
    }
  );
}
