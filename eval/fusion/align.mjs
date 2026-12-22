import { characters, distance } from "../asr/common.mjs";

export const text = lines => lines.map(line => line.content).join("").trim();
export const norm = value => characters(value).join("");
const han = value => (value.match(/\p{Script=Han}/gu) ?? []).length;

function comparable(value) {
  const count = han(value);
  return count >= 2 && count * 2 >= characters(value).length;
}

// ASR 一句可能横跨多个画面字幕。仅在本句附近找连续的 CTC 片段，保留原始词元下标。
function matchLine(line, tokens) {
  const target = characters(line.content);
  if (!comparable(line.content)) return null;
  let best = null;
  for (let first = 0; first < tokens.length; first++) {
    const start = tokens[first];
    if (start.from > line.from + 0.65) break;
    if (start.from < line.from - 0.65 || !start.chars.length) continue;
    const actual = [];
    for (let last = first; last < tokens.length; last++) {
      const end = tokens[last];
      if (end.from > line.to + 0.5) break;
      if (!end.chars.length) continue;
      actual.push(...end.chars);
      if (actual.length > target.length * 1.5) break;
      if (actual.length < target.length * 0.6) continue;
      const edits = distance(target, actual);
      const similarity = 1 - edits / Math.max(target.length, actual.length);
      if (similarity < 0.6) continue;
      const timing = Math.abs(start.from - line.from) + Math.abs(end.to - line.to);
      const cost = edits + timing + 0.5 * (Number(actual[0] !== target[0]) + Number(actual.at(-1) !== target.at(-1)));
      if (best && best.cost <= cost) continue;
      const content = text(tokens.slice(first, last + 1));
      if (comparable(content)) best = { first, last, content, edits, similarity, cost };
    }
  }
  return best;
}

function protectedTerms(value) {
  return value.normalize("NFKC").toLowerCase()
    .match(/[\p{N}.%+\-/]+|[a-z]+|[不没无未非否别勿莫]|[零〇一二两三四五六七八九十百千万亿]+/gu)?.join("|") ?? "";
}

function review(line, match) {
  if (!match) return "unaligned";
  if (!match.edits) return "same";
  if (protectedTerms(line.content) !== protectedTerms(match.content)) return "protected";
  if (line.ocrUncertain) return "uncertain";
  if (match.similarity >= 0.75 && characters(line.content).length === characters(match.content).length) {
    return "substitution";
  }
  return "different";
}

function supplement(from, to, parts) {
  const first = parts.findIndex(p => norm(p.content));
  const last = parts.findLastIndex(p => norm(p.content));
  if (first < 0) return null;
  const content = text(parts.slice(first, last + 1));
  const start = Math.max(from, parts[first].from);
  const end = Math.min(to, parts[last].to);
  if (start >= end || !comparable(content)) return null;
  return { from: start, to: end, content, source: "asr" };
}

export function shiftAudio(clip, seconds) {
  const move = t => ({ ...t, from: t.from + seconds, to: t.to + seconds });
  return { ...clip, tokens: clip.tokens.map(move), asr: clip.asr.map(move) };
}

function offsets({ ocr, tokens }) {
  const letters = tokens.flatMap(t => characters(t.content).map(char => ({ char, from: t.from })));
  return ocr.map(line => {
    const target = characters(line.content);
    if (target.length < 4 || !comparable(line.content)) return null;
    const hits = letters.filter(({ from }, i) => Math.abs(from - line.from) <= 1.2 &&
      target.every((char, j) => letters[i + j]?.char === char));
    return hits.length === 1 ? line.from - hits[0].from : null;
  });
}

export function calibrate(clip) {
  const samples = offsets(clip);
  const cache = new Map();
  return (index, size) => {
    const visible = samples.filter((s, i) => s !== null && (i < index || i >= index + size)).sort((a, b) => a - b);
    const delta = visible.length >= 3 ? visible[Math.floor(visible.length / 2)] : 0;
    if (!cache.has(delta)) cache.set(delta, prepare(shiftAudio(clip, delta)));
    return { delta, plan: cache.get(delta) };
  };
}

export function prepare({ ocr, asr, tokens, duration }) {
  const pieces = tokens.map(t => ({ ...t, chars: characters(t.content) }));
  const rows = ocr.map(line => ({ line, match: matchLine(line, pieces) }));
  for (const [i, row] of rows.entries()) {
    const overlap = row.match && (row.match.first <= rows[i - 1]?.match?.last || row.match.last >= rows[i + 1]?.match?.first);
    row.reason = overlap ? "overlap" : review(row.line, row.match);
  }

  function gap(left, right) {
    const from = left?.line.to ?? 0;
    const to = right?.line.from ?? duration;
    if (to - from < 0.25) return {};
    const whole = supplement(from, to, asr.filter(l => l.from >= from && l.to <= to));
    const timed = supplement(from, to, tokens.filter(t => t.from >= from && t.from < to));
    if (!left?.match && !right?.match) return { whole, timed };
    const first = left?.match ? left.match.last + 1 : 0;
    const stop = right?.match ? right.match.first : tokens.length;
    const startTime = left?.match ? from - 0.5 : from;
    const stopTime = right?.match ? to + 0.5 : to;
    const residual = tokens.slice(first, stop).filter(t => t.from >= startTime && t.from < stopTime);
    const candidate = supplement(from, to, residual);
    const aligned = (left && !left.match) || (right && !right.match) ? null : candidate;
    const hybrid = to - from >= 0.5 ? candidate : null;
    return { whole, timed, aligned, hybrid };
  }

  const gaps = Array.from({ length: rows.length + 1 }, (_, i) => gap(rows[i - 1], rows[i]));
  const screen = [];
  const speech = [];
  const spoken = tokens.map(t => ({ ...t, source: "asr" }));
  let next = 0;
  for (const [i, row] of rows.entries()) {
    const { line, match, reason } = row;
    if (gaps[i].hybrid) screen.push(gaps[i].hybrid);
    screen.push({ ...line, source: "ocr" });
    if (reason !== "substitution" || match.first < next) continue;
    speech.push(...spoken.slice(next, match.first), {
      from: tokens[match.first].from, to: tokens[match.last].to, content: line.content, source: "ocr"
    });
    next = match.last + 1;
  }
  if (gaps.at(-1).hybrid) screen.push(gaps.at(-1).hybrid);
  speech.push(...spoken.slice(next));
  return { rows, gaps, screen, speech, gap, duration };
}
