const NON_SPEECH_BRACKET_RE = /^(?:>>\s*)?(?:(?:\[[^\]\r\n]+\]|（[^）\r\n]+）)\s*)+$/u;

const NON_SPEECH_MUSIC_NOTE_RE = /^(?:>>\s*)?[♪♫♩♬](?:[^\r\n]*[♪♫♩♬])?$/u;

const NO_SPACE_LANG_CODES = new Set([
  "zh",
  "yue",
  "wuu",
  "nan",
  "cmn",
  "ja",
  "jp",
  "ko",
  "kr",
  "th",
  "lo",
  "km",
  "my",
  "bo"
]);

const LANG_CODE_RE = /^(?:ai-)?([a-z]{2,3})(?:-[a-z0-9]{2,8})*$/i;

const NO_SPACE_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;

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

export function isNonSpeechSegment(text: string): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return false;
  }
  if (NON_SPEECH_BRACKET_RE.test(trimmed) || NON_SPEECH_MUSIC_NOTE_RE.test(trimmed)) {
    return true;
  }
  if (trimmed.includes("\n")) {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return (
      lines.length > 0 &&
      lines.every((line) => NON_SPEECH_BRACKET_RE.test(line) || NON_SPEECH_MUSIC_NOTE_RE.test(line))
    );
  }
  return false;
}

export function isNoSpaceLanguage(langOrText?: string): boolean {
  const trimmed = String(langOrText ?? "").trim();
  if (!trimmed) {
    return false;
  }
  const normalized = trimmed.replace(/_/g, "-");
  const codeMatch = LANG_CODE_RE.exec(normalized);
  if (codeMatch?.[1]) {
    return NO_SPACE_LANG_CODES.has(codeMatch[1].toLowerCase());
  }
  return NO_SPACE_SCRIPT_RE.test(trimmed);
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

  if (LEADING_NO_SPACE_PUNCT_RE.test(b) || TRAILING_NO_SPACE_PUNCT_RE.test(a)) {
    return `${a}${b}`;
  }

  const lastChar = a.charAt(a.length - 1);
  const firstChar = b.charAt(0);

  if (NO_SPACE_SCRIPT_RE.test(lastChar) || NO_SPACE_SCRIPT_RE.test(firstChar)) {
    return `${a}${b}`;
  }

  const normalizedLang = String(lang ?? "").trim().toLowerCase();
  if (normalizedLang && normalizedLang !== "auto" && isNoSpaceLanguage(normalizedLang)) {
    if (LATIN_TAIL_RE.test(lastChar) && LATIN_HEAD_RE.test(firstChar)) {
      return `${a} ${b}`;
    }
    return `${a}${b}`;
  }

  return `${a} ${b}`;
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
