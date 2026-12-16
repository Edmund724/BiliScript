import { getLangFamily, isNonSpeechSegment } from "./lang-family.js";

export { isNonSpeechSegment };

const NO_SPACE_LANG_FAMILIES = new Set([
  "zh",
  "ja",
  "ko",
  "th",
  "lo",
  "km",
  "my",
  "bo"
]);

const LANG_CODE_RE = /^(?:(?:ai|asr)[-_])?[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i;

const NO_SPACE_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;

const SENTENCE_END_PUNCT_RE = /[。！？.!?…]["'”’」』）\])]*$/u;

const LEADING_NO_SPACE_PUNCT_RE = /^[.,!?;:)\]}”’」』）】。，！？；：、]/;
const TRAILING_NO_SPACE_PUNCT_RE = /[(（\[「『【“‘。，！？；：、]$/;
const LATIN_TAIL_RE = /[a-zA-Z0-9.!?,;:'")\]]$/;
const LATIN_HEAD_RE = /^[a-zA-Z0-9"'(\[]/;
const EFFECTIVE_CHAR_RE = /[\p{L}\p{N}]/gu;
const SENTENCE_TERMINATOR_CHAR_RE = /[。！？.!?…]/u;
const CLOSING_QUOTE_OR_BRACKET_RE = /["'”’」』）\])】》]/u;
const ASCII_INLINE_NEXT_RE = /[A-Za-z0-9_/-]/;
const LOWERCASE_LETTER_RE = /[a-z]/;
const ENGLISH_ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "eg",
  "ie",
  "e.g",
  "i.e",
  "u.s",
  "u.k",
  "a.m",
  "p.m",
  "no",
  "fig",
  "vol",
  "inc",
  "ltd",
  "corp",
  "dept",
  "est",
  "approx"
]);

export function hasNoSpaceScript(text: string): boolean {
  return NO_SPACE_SCRIPT_RE.test(String(text ?? ""));
}

export function endsWithSentencePunctuation(text: string): boolean {
  return SENTENCE_END_PUNCT_RE.test(String(text ?? "").trim());
}

export function isNoSpaceLanguage(langOrText?: string): boolean {
  const trimmed = String(langOrText ?? "").trim();
  if (!trimmed) {
    return false;
  }
  if (LANG_CODE_RE.test(trimmed)) {
    const family = getLangFamily(trimmed);
    return family.length > 0 && NO_SPACE_LANG_FAMILIES.has(family);
  }
  return NO_SPACE_SCRIPT_RE.test(trimmed);
}

export function mergePunctuationIntoWordList<T>(
  list: T[],
  baseWord: string,
  punctuation: string,
  getText: (item: T) => string,
  setText: (item: T, next: string) => void
): string | null {
  const word = String(baseWord ?? "").trim();
  const punct = String(punctuation ?? "").trim();
  if (!word) {
    if (punct && list.length > 0) {
      const prev = list[list.length - 1];
      if (prev !== undefined) {
        const prevText = getText(prev);
        if (!prevText.endsWith(punct)) {
          setText(prev, `${prevText}${punct}`);
        }
      }
    }
    return null;
  }
  return punct && !word.endsWith(punct) ? `${word}${punct}` : word;
}

export function joinSubtitleText(prev: string, next: string, lang?: string): string {
  const a = String(prev ?? "").trim();
  const b = String(next ?? "").trim();
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }

  return needsSubtitleSpace(a, b, lang) ? `${a} ${b}` : `${a}${b}`;
}

export function needsSubtitleSpace(a: string, b: string, lang?: string): boolean {
  if (LEADING_NO_SPACE_PUNCT_RE.test(b) || TRAILING_NO_SPACE_PUNCT_RE.test(a)) {
    return false;
  }

  const lastChar = a.charAt(a.length - 1);
  const firstChar = b.charAt(0);

  if (NO_SPACE_SCRIPT_RE.test(lastChar) || NO_SPACE_SCRIPT_RE.test(firstChar)) {
    return false;
  }

  const normalizedLang = String(lang ?? "").trim().toLowerCase();
  if (normalizedLang && normalizedLang !== "auto" && isNoSpaceLanguage(normalizedLang)) {
    return LATIN_TAIL_RE.test(lastChar) && LATIN_HEAD_RE.test(firstChar);
  }

  return true;
}

export function countEffectiveChars(text: string): number {
  const matches = String(text ?? "").match(EFFECTIVE_CHAR_RE);
  return matches ? matches.length : 0;
}

function extractLeadingAsciiTokenBefore(text: string, dotIndex: number): string {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z0-9.]/.test(text.charAt(start))) {
    start -= 1;
  }
  return text.slice(start + 1, dotIndex);
}

function isProtectedAsciiPeriod(text: string, clauseStart: number, dotIndex: number): boolean {
  const nextChar = text.charAt(dotIndex + 1);
  if (nextChar && ASCII_INLINE_NEXT_RE.test(nextChar)) {
    return true;
  }

  const tokenBefore = extractLeadingAsciiTokenBefore(text, dotIndex);
  if (!tokenBefore) {
    return false;
  }

  const lower = tokenBefore.toLowerCase();
  if (ENGLISH_ABBREVIATIONS.has(lower)) {
    return true;
  }

  if (/^[A-Z]$/.test(tokenBefore)) {
    let lookahead = dotIndex + 1;
    while (lookahead < text.length && /\s/.test(text.charAt(lookahead))) {
      lookahead += 1;
    }
    if (lookahead < text.length && /[A-Z]/.test(text.charAt(lookahead))) {
      return true;
    }
  }

  if (/^\d{1,3}$/.test(tokenBefore)) {
    const beforeToken = text.slice(clauseStart, dotIndex - tokenBefore.length).trim();
    if (!beforeToken && dotIndex + 1 < text.length) {
      return true;
    }
  }

  return false;
}

export function splitTextIntoSentences(text: string): string[] {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return [];
  }

  const sentences: string[] = [];
  let clauseStart = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    if (!SENTENCE_TERMINATOR_CHAR_RE.test(trimmed.charAt(i))) {
      continue;
    }

    const punctStart = i;
    let punctEnd = i;
    while (
      punctEnd + 1 < trimmed.length &&
      SENTENCE_TERMINATOR_CHAR_RE.test(trimmed.charAt(punctEnd + 1))
    ) {
      punctEnd += 1;
    }

    const punctRun = trimmed.slice(punctStart, punctEnd + 1);
    if (punctRun === "." && isProtectedAsciiPeriod(trimmed, clauseStart, punctStart)) {
      i = punctEnd;
      continue;
    }

    if (/^\.{2,}$/.test(punctRun)) {
      let lookahead = punctEnd + 1;
      while (lookahead < trimmed.length && /\s/.test(trimmed.charAt(lookahead))) {
        lookahead += 1;
      }
      if (lookahead < trimmed.length && LOWERCASE_LETTER_RE.test(trimmed.charAt(lookahead))) {
        i = punctEnd;
        continue;
      }
    }

    let endIdx = punctEnd;
    while (
      endIdx + 1 < trimmed.length &&
      CLOSING_QUOTE_OR_BRACKET_RE.test(trimmed.charAt(endIdx + 1))
    ) {
      endIdx += 1;
    }

    const part = trimmed.slice(clauseStart, endIdx + 1).trim();
    if (part) {
      if (countEffectiveChars(part) === 0 && sentences.length > 0) {
        sentences[sentences.length - 1] = `${sentences[sentences.length - 1]}${part}`;
      } else {
        sentences.push(part);
      }
    }

    let nextStart = endIdx + 1;
    while (nextStart < trimmed.length && /\s/.test(trimmed.charAt(nextStart))) {
      nextStart += 1;
    }
    clauseStart = nextStart;
    i = endIdx;
  }

  if (clauseStart < trimmed.length) {
    const tail = trimmed.slice(clauseStart).trim();
    if (tail) {
      if (countEffectiveChars(tail) === 0 && sentences.length > 0) {
        sentences[sentences.length - 1] = `${sentences[sentences.length - 1]}${tail}`;
      } else {
        sentences.push(tail);
      }
    }
  }

  return sentences;
}
