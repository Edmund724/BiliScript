export const IMAGE_WIDTH = 640;
export const IMAGE_HEIGHT = 352;
export const CONFIDENCE = 0.9;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Reading {
  box: Box;
  text: string;
  score: number;
}

export function han(text: string): string {
  return text.replace(/[^\u3400-\u9fff]/g, "");
}

export interface LatinRow {
  y: number;
  height: number;
  chineseY: number[];
}

export interface Region {
  kind: "automatic" | "manual";
  focus: Box;
  center: number;
  centerY: number;
  height: number;
  top: number;
  rows: number;
  collectRows?: true;
  latinRows?: LatinRow[];
}

export interface RegionChange {
  kind: "change";
  before: Region;
  after: Region;
  lastBefore: number;
  firstAfter: number;
}

type Location = Region | RegionChange | "miss" | "uncertain";

export function median(numbers: number[]) {
  numbers.sort((a, b) => a - b);
  const mid = Math.floor(numbers.length / 2);
  return (Number(numbers[mid]) + Number(numbers[numbers.length - 1 - mid])) / 2;
}

function aligned(min: number, max: number) {
  const top = Math.max(0, Math.floor(min / 32) * 32);
  return { top, rows: Math.min(IMAGE_HEIGHT, Math.ceil(max / 32) * 32) - top };
}

export function manualRegion(box: Box): Region {
  const { x, y, width, height } = box;
  const focus = { x: x * IMAGE_WIDTH, y: y * IMAGE_HEIGHT, width: width * IMAGE_WIDTH, height: height * IMAGE_HEIGHT };
  return {
    kind: "manual",
    focus,
    center: focus.x + focus.width / 2,
    centerY: focus.y + focus.height / 2,
    height: focus.height,
    ...aligned(focus.y - focus.height, focus.y + 2 * focus.height)
  };
}

function candidatesFor(samples: Reading[][]) {
  const seen = samples.flatMap((lines, index) => lines.map(({ box, text }) => ({
    index, text: han(text), x: box.x + box.width / 2, y: box.y + box.height / 2,
    h: box.height, w: box.width
  }))).filter(a => a.text.length >= 3);
  const votes = seen.filter(a => seen.filter(b =>
    a.text === b.text && Math.abs(a.x - b.x) < a.h && Math.abs(a.y - b.y) < a.h / 2
  ).length < samples.length / 2);
  return votes.map(seed => {
    const near = votes.filter(a =>
      Math.abs(a.y - seed.y) <= seed.h * 1.6 && Math.abs(a.x - seed.x) <= seed.h * 2.5 &&
      a.h >= seed.h * 0.6 && a.h <= seed.h * 1.65);
    const frames = new Map<number, string>();
    for (const { index, text } of near) frames.set(index, (frames.get(index) ?? "") + text);
    const distinct = new Set(frames.values()).size;
    const first = Math.min(...frames.keys());
    const last = Math.max(...frames.keys());
    const span = last - first;
    const score = distinct + Math.min(frames.size, distinct * 2) / 3 + span / samples.length;
    return {
      near, score, first, last, span, distinct,
      height: median(near.map(a => a.h)),
      center: median(near.map(a => a.x)),
      centerY: median(near.map(a => a.y))
    };
  }).sort((a, b) => b.score - a.score);
}

type Candidate = ReturnType<typeof candidatesFor>[number];

function automaticRegion({ near, height, center, centerY: y }: Candidate): Region {
  const ys = near.map(a => a.y);
  const { top, rows } = aligned(y - 2.5 * height, y + 2.5 * height);
  const left = Math.max(0, Math.round(center - median(near.map(a => a.w)) * 0.65));
  const right = Math.min(IMAGE_WIDTH, Math.round(2 * center - left));
  const start = Math.max(top, Math.floor(Math.min(...ys) - 0.55 * height));
  const stop = Math.min(top + rows, Math.ceil(Math.max(...ys) + 0.55 * height));
  const focus = { x: left, y: start, width: right - left, height: stop - start };
  return { kind: "automatic", focus, center, centerY: y, height, top, rows };
}

function separate(a: Candidate, b: Candidate) {
  const h = Math.max(a.height, b.height);
  return Math.abs(a.centerY - b.centerY) > 2.5 * h || Math.abs(a.center - b.center) > 3.5 * h;
}

export function matchesRegion(current: Pick<Region, "center" | "centerY" | "height">, previous: Region) {
  const { focus } = previous;
  return Math.abs(current.center - previous.center) <= Math.min(focus.width / 2, current.height) &&
    Math.abs(current.centerY - previous.centerY) <= Math.min(focus.height / 2, current.height / 2) &&
    (previous.kind === "manual" || Math.abs(current.height - previous.height) <= previous.height * 0.3);
}

export function canInherit(samples: Reading[][], previous: Region): boolean {
  const candidates = candidatesFor(samples.map(lines => lines.filter(line => line.score >= CONFIDENCE)));
  const best = candidates[0];
  if (!best || best.distinct < 3 || best.first > 1 || best.last < samples.length - 2) return false;
  return matchesRegion(best, previous) &&
    !candidates.some(c => c.distinct >= 3 && separate(best, c));
}

export function locate(samples: Reading[][]): Location {
  const candidates = candidatesFor(samples);
  const best = candidates[0];
  if (!best) return samples.some(lines => lines.some(line => han(line.text))) ? "uncertain" : "miss";
  if (best.distinct < 3) return "uncertain";
  const rivals = candidates.filter(c => c.distinct >= 3 && separate(best, c));
  const other = rivals.find(c => c.last < best.first || best.last < c.first);
  if (!other) {
    if (best.span < samples.length / 4 || rivals.some(c => c.score >= best.score * 0.85)) return "uncertain";
    return automaticRegion(best);
  }
  const [before, after] = best.first < other.first ? [best, other] : [other, best];
  if (Math.min(before.height, after.height) < Math.max(before.height, after.height) * 0.7 ||
      rivals.some(c => separate(other, c) || (c.first <= best.last && c.last >= best.first))) {
    return "uncertain";
  }
  return {
    kind: "change", before: automaticRegion(before), after: automaticRegion(after),
    lastBefore: before.last, firstAfter: after.first
  };
}

export function recognitionBounds(area: Region): Box {
  if (area.kind === "manual") return area.focus;
  const width = 7 * area.height;
  const height = 3.8 * area.height;
  return { x: area.center - width / 2, y: area.centerY - height / 2, width, height };
}

export function selectBox(box: Box, focus: Box, manual: boolean): Box | null {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (y < focus.y || y > focus.y + focus.height || x < focus.x || x > focus.x + focus.width) return null;
  if (!manual) return box;
  const left = Math.max(focus.x, box.x);
  const top = Math.max(focus.y, box.y);
  return {
    x: left,
    y: top,
    width: Math.min(focus.x + focus.width, box.x + box.width) - left,
    height: Math.min(focus.y + focus.height, box.y + box.height) - top
  };
}
