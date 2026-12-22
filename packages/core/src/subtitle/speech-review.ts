import type { SubtitleBodyItem } from "../shared/video-dto.js";
import { editDistance, hasSignificantChange } from "./ocr-lines.js";

export type ReviewMode = "gaps" | "proofread";
type Line = Pick<SubtitleBodyItem, "from" | "to" | "content" | "ocrUncertain">;
type Interval = Pick<Line, "from" | "to">;

export const MIN_REVIEW_GAP = 0.25;
const CONTEXT = 3;

export function reviewWindows(lines: readonly Line[], duration: number, mode: ReviewMode): Interval[] {
  if (!lines.length) return [];
  if (mode === "proofread") return [{ from: 0, to: duration }];
  const ranges: Interval[] = [];
  function append(start: number, end: number, context: number) {
    const from = Math.max(0, start - context);
    const to = Math.min(duration, end + context);
    const previous = ranges.at(-1);
    if (previous && previous.to >= from) previous.to = Math.max(previous.to, to);
    else ranges.push({ from, to });
  }
  let end = 0;
  for (const line of lines) {
    const gap = line.from - end;
    if (gap >= MIN_REVIEW_GAP) append(end, line.from, gap < 0.5 ? 1.5 : CONTEXT);
    if (line.ocrUncertain) append(line.from, line.to, CONTEXT);
    end = line.to;
  }
  if (duration - end >= MIN_REVIEW_GAP) append(end, duration, CONTEXT);
  return ranges;
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function chinese(text: string) {
  const count = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return count >= 2 && count * 2 >= text.length;
}

interface Piece extends Line { key: string }

function lowerBound(pieces: readonly Piece[], time: number) {
  let low = 0, high = pieces.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (Number(pieces[mid]?.from) < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

function timeOffset(lines: readonly Piece[], speech: readonly Piece[]) {
  const offsets: number[] = [];
  for (const line of lines) {
    if (line.key.length < 4 || !chinese(line.key)) continue;
    const match = align(line, speech, true);
    const token = match && speech[match.first];
    if (token) offsets.push(line.from - token.from);
  }
  offsets.sort((a, b) => a - b);
  return offsets.length >= 3 ? offsets[Math.floor(offsets.length / 2)] ?? 0 : 0;
}

interface Match {
  first: number;
  last: number;
  cost: number;
  key: string;
  edits: number;
}

function align(line: Piece, speech: readonly Piece[], exact: boolean): Match | undefined {
  const target = line.key;
  if (target.length > 64 || !/\p{Script=Han}/u.test(target)) return;
  let best: Match | undefined;
  const radius = exact ? 1.2 : 0.65;
  const stop = lowerBound(speech, line.from + radius);
  for (let first = lowerBound(speech, line.from - radius); first < stop; first++) {
    const start = speech[first];
    if (!start?.key) continue;
    let key = "";
    for (let last = first; last < speech.length; last++) {
      const end = speech[last];
      if (!end || end.from > line.to + radius) break;
      if (!end.key) continue;
      key += end.key;
      if (exact) {
        if (!target.startsWith(key)) break;
        if (key !== target) continue;
        if (best) return;
        best = { first, last, key, edits: 0, cost: 0 };
        break;
      }
      if (key.length > target.length * 1.5) break;
      if (key.length < target.length * 0.6) continue;
      const edits = editDistance(target, key);
      if (edits > 0.4 * Math.max(target.length, key.length) || (edits ? !chinese(key) || !chinese(target) : target.length < 2)) continue;
      const edge = Number(key[0] !== target[0]) + Number(key.at(-1) !== target.at(-1));
      const cost = edits + Math.abs(start.from - line.from) + Math.abs(end.to - line.to) + edge * 0.5;
      if (!best || cost < best.cost) best = { first, last, key, edits, cost };
    }
  }
  return best;
}

function join(parts: readonly Piece[]) {
  return parts.map(p => p.content).join("").trim();
}

function phraseCounts(lines: readonly Piece[]) {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const pairs = new Set<string>();
    for (let i = 1; i < line.key.length; i++) pairs.add(line.key.slice(i - 1, i + 1));
    for (const pair of pairs) counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

function correction(line: Piece, match: Match, speech: readonly Piece[], counts: ReadonlyMap<string, number>) {
  const { key, edits } = match;
  if (edits !== 1 || key.length !== line.key.length || key.length < 3 || hasSignificantChange(line.key, key)) return;
  const diff = Array.from(key).findIndex((ch, i) => ch !== line.key[i]);
  const pair = (line.key[diff] ?? "") + (key[diff] ?? "");
  if (!/^\p{Script=Han}{2}$/u.test(pair) || /^[他她它]{2}$|^[的地得]{2}$|[零〇一二两三四五六七八九十百千万亿]/u.test(pair)) return;
  const support = (value: string) => Math.max(
    counts.get(value.slice(diff - 1, diff + 1)) ?? 0, counts.get(value.slice(diff, diff + 2)) ?? 0
  );
  if (!line.ocrUncertain && (support(key) < 1 || support(line.key) > 1)) return;
  return join(speech.slice(match.first, match.last + 1));
}

function spoken(from: number, to: number, content: string): SubtitleBodyItem {
  return { from, to, content, speechReview: { speech: content } };
}

function fillGap(from: number, to: number, left: Match | undefined, right: Match | undefined, speech: readonly Piece[]) {
  const short = to - from < 1.5;
  const result: SubtitleBodyItem[] = [];
  const parts: Piece[] = [];
  function flush() {
    let last = parts.length - 1;
    while (last >= 0 && !parts[last]?.key) last--;
    const lead = parts[0], trailing = parts[last];
    if (!lead || !trailing) return;
    const separator = parts[1];
    const filler = last > 3 && separator && trailing.to - separator.to <= 1.5 && /^[呃嗯]$/.test(lead.key);
    const first = last > 2 && !separator?.key && (lead.from < from || filler) ? 2 : 0;
    const overhang = trailing.to > to || (trailing.to > to - 0.2 && !hasSignificantChange(trailing.key, ""));
    if (last > first + 2 && !parts[last - 1]?.key && overhang) last -= 2;
    const head = parts[first];
    const tail = parts[last];
    if (!head || !tail) return;
    const start = Math.max(from, head.from, result.at(-1)?.to ?? 0);
    const end = Math.min(to, tail.to);
    const content = join(parts.slice(first, last + 1));
    const key = normalize(content);
    if (end <= start || !chinese(key.replace(/\d+/g, "0"))) return;
    if (to - from < 1 && left?.edits && right?.edits && (key.length < 4 || /^(.{3,})\1$/u.test(key))) return;
    if (short && (!left || !right) && end - start < 0.14) return;
    if (short && (left?.key.endsWith(key) || right?.key.startsWith(key)) && end - start < 0.2) return;
    result.push(spoken(start, end, content));
  }
  for (const token of speech) {
    const head = parts[0], tail = parts.at(-1);
    const pause = to - token.from > 1.5 || /\d/.test(token.key) ? 0.9 : 0.4;
    if (head && tail && (token.from - tail.to > pause ||
      token.from - head.from >= 7 || /[。！？!?]/u.test(tail.content))) {
      flush();
      parts.length = 0;
    }
    if (parts.length || token.key) parts.push(token);
  }
  flush();
  for (const [i, item] of result.entries()) {
    const limit = result[i + 1]?.from ?? to;
    item.to = Math.min(limit, Math.max(item.to, item.from + 0.5));
    item.from = Math.max(result[i - 1]?.to ?? from, Math.min(item.from, item.to - 0.5));
  }
  return result;
}

export function reviewPictureSubtitles(
  lines: readonly Line[], tokens: readonly Line[], duration: number, mode: ReviewMode, timing: "sentence" | "token"
): SubtitleBodyItem[] {
  const picture = lines.map(line => ({ ...line, key: normalize(line.content) }));
  const speech = tokens.map(token => ({ ...token, key: normalize(token.content) }));
  const offset = timing === "token" ? timeOffset(picture, speech) : 0;
  for (const piece of speech) {
    piece.from += offset;
    piece.to += offset;
  }
  const matches = picture.map(line => {
    const match = align(line, speech, false);
    if (!match || timing === "token") return match;
    const sentence = speech[match.first];
    return match.first === match.last && sentence && Math.abs(sentence.to - line.to) < 0.65 ? match : undefined;
  });
  const counts = phraseCounts(picture);
  const result: SubtitleBodyItem[] = [];
  function supplement(from: number, to: number, left: Match | undefined, right: Match | undefined) {
    if (to - from < MIN_REVIEW_GAP || (!left && !right)) return;
    const timed = timing === "token";
    const start = timed ? from - (left ? 0.5 : 0.12) : from;
    const end = timed && right ? to + 0.5 : to;
    const first = Math.max(lowerBound(speech, start), left ? left.last + 1 : 0);
    const stop = Math.min(lowerBound(speech, end), right?.first ?? speech.length);
    const gap = speech.slice(first, stop);
    if (timed) {
      result.push(...fillGap(from, to, left, right, gap));
      return;
    }
    for (const sentence of gap) {
      if (sentence.to <= to && chinese(sentence.key)) result.push(spoken(sentence.from, sentence.to, sentence.content));
    }
  }
  let end = 0;
  for (const [i, line] of picture.entries()) {
    const left = matches[i - 1], match = matches[i], right = matches[i + 1];
    supplement(end, line.from, left, match);
    const original = lines[i];
    if (!original) continue;
    const compare = match && (!left || left.last < match.first) && (!right || match.last < right.first) &&
      (mode === "proofread" || line.ocrUncertain);
    const candidate = compare ? correction(line, match, speech, counts) : undefined;
    result.push(candidate ? { ...original, speechReview: { picture: line.content, speech: candidate } } : original);
    end = line.to;
  }
  supplement(end, duration, matches.at(-1), undefined);
  return result;
}
