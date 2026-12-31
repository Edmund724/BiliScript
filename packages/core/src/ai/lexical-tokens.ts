import { getSharedZhWordSegmenter } from "../shared/text-primitives.js";
import { STOP_WORDS } from "./stop-words.js";

export const WORD_TOKEN_WEIGHT = 1.0;
export const CHAR_BIGRAM_WEIGHT = 0.45;

const CJK_RUN_RE = /[\u4e00-\u9fff]{2,}/g;
const BIGRAM_KEY_PREFIX = "bg:";

const ZH_EXTRA_STOP_WORDS: ReadonlySet<string> = new Set([
  "我们", "你们", "他们", "她们", "它们", "大家", "自己",
  "这里", "那里", "哪里", "这样", "那样", "这么", "那么",
  "一种", "一个", "一些", "首先", "其次", "另外", "如果"
]);

const EN_STOP_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
  "can", "could", "did", "do", "does", "doing", "done", "for", "from", "had",
  "has", "have", "having", "he", "her", "here", "hers", "him", "his", "how",
  "i", "if", "in", "into", "is", "it", "its", "just", "may", "me", "might",
  "more", "most", "my", "no", "not", "of", "on", "or", "our", "out", "over",
  "she", "should", "so", "some", "such", "than", "that", "the", "their",
  "them", "then", "there", "these", "they", "this", "those", "through", "to",
  "too", "under", "up", "very", "was", "we", "were", "what", "when", "where",
  "which", "while", "who", "why", "will", "with", "would", "you", "your",
  "it's", "that's", "there's", "what's", "don't", "doesn't", "didn't",
  "can't", "won't", "i'm", "you're", "we're", "they're"
]);

const ZH_STOP_WORDS: ReadonlySet<string> = new Set([...STOP_WORDS, ...ZH_EXTRA_STOP_WORDS]);
const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function isStopWord(token: string): boolean {
  return ZH_STOP_WORDS.has(token) || EN_STOP_WORDS.has(token);
}

export function tokenizeLexicalText(text: unknown): string[] {
  const raw = String(text ?? "").trim();
  if (!raw) {
    return [];
  }

  const wordSegmenter = getSharedZhWordSegmenter();
  const tokens: string[] = [];
  if (wordSegmenter) {
    for (const seg of wordSegmenter.segment(raw)) {
      if (!seg.isWordLike) {
        continue;
      }
      const normalized = seg.segment.trim().toLowerCase();
      if (!normalized || !HAS_WORD_CHAR_RE.test(normalized) || isStopWord(normalized)) {
        continue;
      }
      tokens.push(normalized);
    }
    return tokens;
  }

  const fallbackMatches = raw.toLowerCase().match(/[a-z0-9]+(?:[._-][a-z0-9]+)*|\p{L}|\p{N}/gu);
  if (!fallbackMatches) {
    return [];
  }
  for (const part of fallbackMatches) {
    if (!part || isStopWord(part)) {
      continue;
    }
    tokens.push(part);
  }
  return tokens;
}

export interface DualGranularityToken {
  key: string;
  term: string;
  weight: number;
  isBigram: boolean;
}

export function tokenizeDualGranularity(text: unknown): DualGranularityToken[] {
  const raw = String(text ?? "").trim();
  if (!raw) {
    return [];
  }
  const out: DualGranularityToken[] = [];
  const words = tokenizeLexicalText(raw);
  for (const word of words) {
    out.push({
      key: word,
      term: word,
      weight: WORD_TOKEN_WEIGHT,
      isBigram: false
    });
  }
  CJK_RUN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CJK_RUN_RE.exec(raw)) !== null) {
    const run = match[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (isStopWord(bigram)) {
        continue;
      }
      out.push({
        key: `${BIGRAM_KEY_PREFIX}${bigram}`,
        term: bigram,
        weight: CHAR_BIGRAM_WEIGHT,
        isBigram: true
      });
    }
  }
  return out;
}
