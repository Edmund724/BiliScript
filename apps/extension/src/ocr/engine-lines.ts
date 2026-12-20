import { CONFIDENCE, han, type Reading } from "./engine-recognizer.js";
import type { Region } from "./engine-region.js";

export const SAMPLE_SECONDS = 0.125;

export interface OcrLine {
  from: number;
  to: number;
  content: string;
  ocrUncertain?: boolean;
}

interface Vote {
  text: string;
  key: string;
  normalized: string;
  confidence: number;
  stable: boolean;
}

interface Group {
  start: number;
  end: number;
  votes: Vote[];
  last: Vote;
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s/gu, "").replaceAll("−", "-")
    .replace(/(?<!\d)\.|\.(?!\d)|[^\p{L}\p{N}.%+-]/gu, "");
}

function matchesFragments(whole: string, parts: string[]) {
  const [a, b] = parts;
  if (parts.length !== 2 || !a || !b) return false;
  return a + b === whole || b + a === whole;
}

function distinctReadings(lines: Reading[]) {
  if (lines.length < 2) return lines;
  const best = new Map<string, Reading>();
  for (const line of lines) {
    const key = normalize(line.text);
    const previous = best.get(key);
    if (!previous || line.score > previous.score) best.set(key, line);
  }
  if (best.size !== 3) return [...best.values()];
  const keys = [...best.keys()];
  for (const [whole, line] of best) {
    if (matchesFragments(whole, keys.filter(key => key !== whole))) return [line];
  }
  return [...best.values()];
}

function editDistance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = Number(row[j]);
      row[j] = Math.min(above + 1, Number(row[j - 1]) + 1, diagonal + Number(a[i - 1] !== b[j - 1]));
      diagonal = above;
    }
  }
  return Number(row[b.length]);
}

function hasSignificantChange(a: string, b: string) {
  const tokens = /[\p{N}.%+-]+|[a-z]+|[不没无未非否别勿莫]/gu;
  if (a.match(tokens)?.join("|") !== b.match(tokens)?.join("|")) return true;
  const numerals = /[零〇一二两三四五六七八九十百千万亿]+/gu;
  const left = a.match(numerals);
  const right = b.match(numerals);
  return left !== null && right !== null && left.join("|") !== right.join("|");
}

function isLatinNoise(a: string, b: string) {
  if (a.replaceAll("l", "i") === b.replaceAll("l", "i")) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.length === short.length + 1 && long.startsWith(short) && /\p{Script=Han}[a-z]$/u.test(long);
}

function sameLine(group: Group, next: Group) {
  const gap = next.start - group.end;
  if (gap > 2) return false;
  const previous = chooseVote(group);
  const vote = chooseVote(next);
  if (previous.normalized === vote.normalized) return true;
  const a = group.last.key;
  const b = next.last.key;
  const stable = group.last.stable && next.last.stable;
  if (!stable && a !== b && (previous.normalized.startsWith(vote.normalized) ||
      vote.normalized.startsWith(previous.normalized))) return true;
  const confirmed = group.votes.length > 1 && next.votes.length > 1;
  const clear = previous.stable && vote.stable && Math.min(previous.confidence, vote.confidence) >= CONFIDENCE;
  if ((confirmed || clear) && hasSignificantChange(previous.normalized, vote.normalized)) {
    const isolated = (group.votes.length === 1) !== (next.votes.length === 1);
    return isolated && isLatinNoise(previous.normalized, vote.normalized);
  }
  const edits = editDistance(a, b);
  if (edits <= 0.25 * Math.max(a.length, b.length)) return true;
  if (stable) return false;
  return a.startsWith(b) || b.startsWith(a) || (gap === 1 && Math.min(a.length, b.length) >= 6 && edits <= 2);
}

function chooseVote({ votes, last }: Group): Vote {
  const stable = votes.filter(v => v.stable);
  const choices = stable.length ? stable : votes;
  const count = new Map<string, number>();
  const support = new Map<string, number>();
  for (const { key } of votes) support.set(key, (support.get(key) ?? 0) + 1);
  for (const { normalized } of choices) count.set(normalized, (count.get(normalized) ?? 0) + 1);
  const winner = choices.reduce((a, b) => {
    const diff = Number(count.get(b.normalized)) - Number(count.get(a.normalized)) ||
      Number(support.get(b.key)) - Number(support.get(a.key)) || b.confidence - a.confidence;
    return diff > 0 ? b : a;
  }, choices[0] ?? last);
  const best = choices.reduce((a, b) => b.key === winner.key && b.confidence > a.confidence ? b : a, winner);
  return best.confidence > winner.confidence + 0.03 && winner.normalized.startsWith(best.normalized) ? best : winner;
}

function appendLine(lines: OcrLine[], line: OcrLine, whole: string) {
  const parts: string[] = [];
  let from = line.from;
  for (let i = lines.length - 1; i >= 0 && parts.length <= 2; i--) {
    const previous = lines[i];
    if (!previous || previous.to !== from) break;
    const text = normalize(previous.content);
    if (text === whole && matchesFragments(whole, parts)) {
      const best = line.ocrUncertain ? previous : line;
      lines.splice(i, lines.length - i, { ...best, from: previous.from, to: line.to });
      return;
    }
    if (!parts.length && whole.length >= 6 && text.length === 2 * whole.length && text.startsWith(whole) &&
        (whole + whole).includes(text.slice(whole.length))) {
      lines[i] = { ...line, from: previous.from };
      return;
    }
    if (text.length > whole.length || parts.length === 2) break;
    parts.push(...previous.content.split("\n").map(normalize));
    from = previous.from;
  }
  lines.push(line);
}

export function assemble(ticks: (Reading[] | null)[], area: Region, from: number, to: number): OcrLine[] {
  const runs: Group[] = [];
  ticks.forEach((readings, i) => {
    const group = runs.at(-1);
    if (readings === null) {
      if (group && group.end === i - 1) group.end = i;
      return;
    }
    if (!readings.length) return;
    const lines = distinctReadings(readings);
    const text = lines.map(a => a.text).join("\n");
    const vote: Vote = {
      text,
      key: han(text),
      normalized: normalize(text),
      confidence: lines.reduce((sum, a) => sum + a.score, 0) / lines.length,
      stable: lines.every(({ box }) =>
        Math.abs(box.height - area.height) <= 0.3 * area.height &&
        Math.abs(box.x + box.width / 2 - area.center) < 0.7 * area.height)
    };
    if (!group || i - group.end > 2 || group.last.normalized !== vote.normalized) {
      runs.push({ start: i, end: i, votes: [vote], last: vote });
      return;
    }
    group.end = i;
    group.votes.push(vote);
    group.last = vote;
  });

  const groups: Group[] = [];
  for (const run of runs) {
    const group = groups.at(-1);
    if (!group || !sameLine(group, run)) {
      groups.push(run);
      continue;
    }
    group.end = run.end;
    group.votes.push(...run.votes);
    group.last = run.last;
  }

  const boundary = (i: number) => i === 0 ? from : i >= ticks.length ? to : from + (i - 0.5) * SAMPLE_SECONDS;
  const lines: OcrLine[] = [];
  for (const group of groups) {
    const vote = chooseVote(group);
    const line: OcrLine = { from: boundary(group.start), to: boundary(group.end + 1), content: vote.text };
    if (vote.confidence < CONFIDENCE) line.ocrUncertain = true;
    appendLine(lines, line, vote.normalized);
  }
  return lines;
}

export function joinWindow(previous: OcrLine | undefined, lines: OcrLine[]): OcrLine[] {
  if (!previous) return lines;
  const [next, ...rest] = lines;
  if (!next || previous.to !== next.from || normalize(previous.content) !== normalize(next.content)) {
    return [previous, ...lines];
  }
  const merged: OcrLine = { ...previous, to: next.to };
  if (next.ocrUncertain) merged.ocrUncertain = true;
  return [merged, ...rest];
}
