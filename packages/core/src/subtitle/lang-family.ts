import {
  LIVE_INTERPRET_TARGET_BCP47,
  LIVE_INTERPRET_TARGET_LANG_VALUES,
  type LiveInterpretTargetLang
} from "./interpret-subtitle-values.js";

const LANG_FAMILY_ALIASES: Record<string, string> = {
  zh: "zh",
  zho: "zh",
  chi: "zh",
  cmn: "zh",
  yue: "zh",
  wuu: "zh",
  nan: "zh",
  hak: "zh",
  en: "en",
  eng: "en",
  ja: "ja",
  jp: "ja",
  jpn: "ja",
  ko: "ko",
  kr: "ko",
  kor: "ko",
  de: "de",
  deu: "de",
  ger: "de",
  fr: "fr",
  fra: "fr",
  fre: "fr",
  es: "es",
  spa: "es",
  ru: "ru",
  rus: "ru",
  it: "it",
  ita: "it",
  pt: "pt",
  por: "pt",
  tr: "tr",
  tur: "tr",
  el: "el",
  ell: "el",
  gre: "el",
  id: "id",
  ind: "id",
  in: "id",
  ms: "ms",
  msa: "ms",
  may: "ms"
};

const MAX_INFER_TEXT_CHARS = 2400;
const MAX_INFER_ITEMS = 60;
const CJK_CHAR_WEIGHT = 3;
const LATIN_TOKEN_SCORE_CAP = 6;
const MIN_CJK_SCRIPT_CHARS = 2;
const MIN_ALPHA_SCRIPT_CHARS = 3;
const MIN_JA_KANA_CHARS = 2;
const MIN_JA_KANA_RATIO = 0.12;

const URL_TOKEN_RE = /https?:\/\/\S+/gi;
const NON_SPEECH_TAG_RE = /\[[^\]\r\n]{1,40}\]|（[^）\r\n]{1,40}）|[♪♫♩♬]/gu;
const NON_SPEECH_BRACKET_RE = /^(?:>>\s*)?(?:(?:\[[^\]\r\n]+\]|（[^）\r\n]+）)\s*)+$/u;
const NON_SPEECH_MUSIC_NOTE_RE = /^(?:>>\s*)?[♪♫♩♬](?:[^\r\n]*[♪♫♩♬])?$/u;
const BCP47_LANG_TAG_RE = /^([a-z]{2,3})(?:-[a-z0-9]{1,8})*$/;
const RESERVED_NON_LANG_SUBTAGS = new Set(["auto", "unknown", "und", "asr", "ai"]);
const HAN_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u31f0-\u31ff]/;
const HANGUL_CHAR_RE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const CYRILLIC_CHAR_RE = /[\u0400-\u052f]/;
const GREEK_CHAR_RE = /[\u0370-\u03ff\u1f00-\u1fff]/;
const LATIN_WORD_RE = /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]+/g;

const TURKISH_DIACRITIC_RE = /[ğĞşŞıİ]/;
const GERMAN_DIACRITIC_RE = /[ßäÄöÖüÜ]/;
const FRENCH_DIACRITIC_RE = /[œŒçÇàÀèÈêÊîÎôÔûÛéÉ]/;
const SPANISH_DIACRITIC_RE = /[ñÑ¿¡]/;
const PORTUGUESE_DIACRITIC_RE = /[ãÃõÕ]/;

const LATIN_STOPWORDS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  [
    "en",
    new Set([
      "the",
      "and",
      "that",
      "this",
      "with",
      "for",
      "you",
      "are",
      "not",
      "have",
      "from",
      "they",
      "was",
      "but",
      "what",
      "just",
      "like",
      "about",
      "here",
      "we",
      "is",
      "to",
      "of",
      "in",
      "it",
      "my",
      "your",
      "all",
      "will",
      "can",
      "welcome",
      "today",
      "video"
    ])
  ],
  [
    "de",
    new Set([
      "und",
      "der",
      "die",
      "das",
      "nicht",
      "ist",
      "ich",
      "ein",
      "eine",
      "mit",
      "wir",
      "sie",
      "auf",
      "für",
      "auch",
      "aber",
      "von",
      "zu",
      "heute",
      "über"
    ])
  ],
  [
    "fr",
    new Set([
      "le",
      "la",
      "les",
      "des",
      "est",
      "que",
      "dans",
      "pour",
      "pas",
      "une",
      "avec",
      "vous",
      "nous",
      "qui",
      "sur",
      "mais",
      "très",
      "cette",
      "bonjour",
      "tout"
    ])
  ],
  [
    "es",
    new Set([
      "que",
      "los",
      "las",
      "una",
      "por",
      "para",
      "con",
      "del",
      "pero",
      "como",
      "más",
      "está",
      "este",
      "muy",
      "todo",
      "también",
      "hola",
      "hoy",
      "vamos",
      "gracias"
    ])
  ],
  [
    "pt",
    new Set([
      "não",
      "uma",
      "com",
      "para",
      "por",
      "dos",
      "das",
      "como",
      "mais",
      "está",
      "isso",
      "você",
      "são",
      "também",
      "muito",
      "olá",
      "hoje",
      "obrigado"
    ])
  ],
  [
    "it",
    new Set([
      "che",
      "non",
      "per",
      "una",
      "con",
      "sono",
      "della",
      "delle",
      "questo",
      "anche",
      "tutto",
      "più",
      "nel",
      "molto",
      "ciao",
      "grazie"
    ])
  ],
  [
    "tr",
    new Set([
      "bir",
      "ve",
      "bu",
      "için",
      "ile",
      "değil",
      "olarak",
      "çok",
      "ama",
      "ben",
      "sen",
      "merhaba",
      "bugün"
    ])
  ],
  [
    "id",
    new Set([
      "yang",
      "dan",
      "tidak",
      "ini",
      "untuk",
      "dengan",
      "dari",
      "adalah",
      "akan",
      "juga",
      "pada",
      "kita",
      "bisa"
    ])
  ]
];

function inferLatinLang(rawText: string, tokens: readonly string[]): string {
  const scores: Record<string, number> = {
    en: 0,
    de: 0,
    fr: 0,
    es: 0,
    pt: 0,
    it: 0,
    tr: 0,
    id: 0
  };

  for (const token of tokens) {
    const lower = token.toLowerCase();
    for (const [lang, words] of LATIN_STOPWORDS) {
      if (words.has(lower)) {
        scores[lang] = (scores[lang] ?? 0) + 1;
      }
    }
    if (TURKISH_DIACRITIC_RE.test(token)) {
      scores.tr = (scores.tr ?? 0) + 2;
    }
    if (GERMAN_DIACRITIC_RE.test(token)) {
      scores.de = (scores.de ?? 0) + 2;
    }
    if (FRENCH_DIACRITIC_RE.test(token)) {
      scores.fr = (scores.fr ?? 0) + 1;
    }
    if (SPANISH_DIACRITIC_RE.test(token)) {
      scores.es = (scores.es ?? 0) + 2;
    }
    if (PORTUGUESE_DIACRITIC_RE.test(token)) {
      scores.pt = (scores.pt ?? 0) + 2;
    }
  }

  if (SPANISH_DIACRITIC_RE.test(rawText)) {
    scores.es = (scores.es ?? 0) + 1;
  }

  const enScore = scores.en ?? 0;
  let bestForeign = "";
  let bestForeignScore = 0;
  for (const [lang, score] of Object.entries(scores)) {
    if (lang === "en") continue;
    if (score > bestForeignScore) {
      bestForeign = lang;
      bestForeignScore = score;
    }
  }

  if (bestForeign && bestForeignScore >= 3 && bestForeignScore >= enScore + 2) {
    return bestForeign;
  }
  return "en";
}

export function isNonSpeechSegment(text: string): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return false;
  }
  if (NON_SPEECH_BRACKET_RE.test(trimmed) || NON_SPEECH_MUSIC_NOTE_RE.test(trimmed)) {
    return true;
  }
  if (trimmed.includes("\n")) {
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return (
      lines.length > 0 &&
      lines.every((line) => NON_SPEECH_BRACKET_RE.test(line) || NON_SPEECH_MUSIC_NOTE_RE.test(line))
    );
  }
  return false;
}

export function inferSubtitleLangFromText(text: unknown): string {
  const raw = String(text ?? "");
  if (!raw.trim()) {
    return "";
  }
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isNonSpeechSegment(line));
  if (lines.length === 0) {
    return "";
  }
  const cleaned = lines
    .join(" ")
    .replace(URL_TOKEN_RE, " ")
    .replace(NON_SPEECH_TAG_RE, " ")
    .slice(0, MAX_INFER_TEXT_CHARS);

  let han = 0;
  let kana = 0;
  let hangul = 0;
  let cyrillic = 0;
  let greek = 0;

  for (const char of cleaned) {
    if (HAN_CHAR_RE.test(char)) {
      han += 1;
    } else if (KANA_CHAR_RE.test(char)) {
      kana += 1;
    } else if (HANGUL_CHAR_RE.test(char)) {
      hangul += 1;
    } else if (CYRILLIC_CHAR_RE.test(char)) {
      cyrillic += 1;
    } else if (GREEK_CHAR_RE.test(char)) {
      greek += 1;
    }
  }

  const latinTokens: string[] = [];
  let latinChars = 0;
  let latinScore = 0;
  LATIN_WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LATIN_WORD_RE.exec(cleaned)) !== null) {
    const token = match[0];
    if (!token) continue;
    latinTokens.push(token);
    latinChars += token.length;
    latinScore += Math.min(token.length, LATIN_TOKEN_SCORE_CAP);
  }

  const cjkCount = han + kana;
  const cjkScore = cjkCount * CJK_CHAR_WEIGHT;
  const hangulScore = hangul * CJK_CHAR_WEIGHT;
  const cyrillicScore = cyrillic;
  const greekScore = greek;

  const maxScore = Math.max(cjkScore, hangulScore, latinScore, cyrillicScore, greekScore);
  if (maxScore <= 0) {
    return "";
  }

  if (hangulScore === maxScore) {
    return hangul >= MIN_CJK_SCRIPT_CHARS ? "ko" : "";
  }
  if (cjkScore === maxScore) {
    if (cjkCount < MIN_CJK_SCRIPT_CHARS) {
      return "";
    }
    if (kana >= MIN_JA_KANA_CHARS && kana / cjkCount >= MIN_JA_KANA_RATIO) {
      return "ja";
    }
    if (han >= MIN_CJK_SCRIPT_CHARS) {
      return "zh";
    }
    return kana >= MIN_JA_KANA_CHARS ? "ja" : "";
  }
  if (cyrillicScore === maxScore) {
    return cyrillic >= MIN_ALPHA_SCRIPT_CHARS ? "ru" : "";
  }
  if (greekScore === maxScore) {
    return greek >= MIN_ALPHA_SCRIPT_CHARS ? "el" : "";
  }
  if (latinChars < MIN_ALPHA_SCRIPT_CHARS) {
    return "";
  }
  return inferLatinLang(cleaned, latinTokens);
}

export function inferSubtitleLangFromItems(
  items: readonly { content?: unknown }[] | null | undefined
): string {
  if (!Array.isArray(items) || items.length === 0) {
    return "";
  }
  const chunks: string[] = [];
  let totalChars = 0;
  for (const item of items) {
    if (chunks.length >= MAX_INFER_ITEMS || totalChars >= MAX_INFER_TEXT_CHARS) {
      break;
    }
    const line = String(item?.content ?? "").trim();
    if (!line || isNonSpeechSegment(line)) {
      continue;
    }
    chunks.push(line);
    totalChars += line.length + 1;
  }
  if (chunks.length === 0) {
    return "";
  }
  return inferSubtitleLangFromText(chunks.join("\n"));
}

export function toAsrTrackLan(language: unknown): string {
  const family = getLangFamily(language);
  return family ? `asr-${family}` : "asr-auto";
}

export function resolveAsrTrackLan(options: {
  configuredLanguage?: unknown;
  trackLan?: unknown;
  items?: readonly { content?: unknown }[] | null;
}): string {
  const configuredFamily = getLangFamily(options.configuredLanguage);
  if (configuredFamily) {
    return `asr-${configuredFamily}`;
  }
  const inferred = inferSubtitleLangFromItems(options.items);
  if (inferred) {
    return `asr-${inferred}`;
  }
  const trackFamily = getLangFamily(options.trackLan);
  if (trackFamily) {
    return `asr-${trackFamily}`;
  }
  return "asr-auto";
}

export function getLangFamily(lan: unknown): string {
  const cleaned = String(lan || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/^(?:ai|asr)-/, "");
  if (!cleaned || RESERVED_NON_LANG_SUBTAGS.has(cleaned)) {
    return "";
  }
  const match = BCP47_LANG_TAG_RE.exec(cleaned);
  if (!match) {
    return "";
  }
  const primary = match[1] || "";
  if (!primary || RESERVED_NON_LANG_SUBTAGS.has(primary)) {
    return "";
  }
  return Object.prototype.hasOwnProperty.call(LANG_FAMILY_ALIASES, primary)
    ? (LANG_FAMILY_ALIASES[primary] ?? primary)
    : primary;
}

export function isSameLangFamily(lanA: unknown, lanB: unknown): boolean {
  const familyA = getLangFamily(lanA);
  const familyB = getLangFamily(lanB);
  return Boolean(familyA && familyB && familyA === familyB);
}

export function parseInterpretTargetLang(value: unknown): LiveInterpretTargetLang | null {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return null;
  }
  const exact = LIVE_INTERPRET_TARGET_LANG_VALUES.find(
    (option) => option === raw.toLowerCase()
  );
  if (exact) {
    return exact;
  }
  const family = getLangFamily(raw);
  if (!family) {
    return null;
  }
  return LIVE_INTERPRET_TARGET_LANG_VALUES.find((option) => option === family) ?? null;
}

export function toCanonicalTargetLangBcp47(targetLang: unknown): string {
  const parsed = parseInterpretTargetLang(targetLang);
  if (parsed) {
    return LIVE_INTERPRET_TARGET_BCP47[parsed];
  }
  return String(targetLang ?? "").trim() || "zh-CN";
}

export function subtitlePrimaryLangTag(lan: unknown): string {
  return getLangFamily(lan);
}
