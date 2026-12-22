import { CONFIDENCE, IMAGE_HEIGHT, IMAGE_WIDTH, han, type Box, type Reading, type Recognizer } from "./engine-recognizer.js";

interface LatinRow {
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

function median(numbers: number[]) {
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

function recognitionBounds(area: Region): Box {
  if (area.kind === "manual") return area.focus;
  const width = 7 * area.height;
  const height = 3.8 * area.height;
  return { x: area.center - width / 2, y: area.centerY - height / 2, width, height };
}

function selectBox(box: Box, focus: Box, manual: boolean): Box | null {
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

function centerY(box: Box) {
  return box.y + box.height / 2;
}

function isAnchor({ box, text, score }: Reading, area: Region) {
  return score >= CONFIDENCE && han(text).length >= 2 && Math.abs(box.x + box.width / 2 - area.center) <= area.height &&
    box.height >= area.height * 0.9 && box.height <= area.height * 1.3;
}

function smallerRow(box: Box, area: Region) {
  return Math.abs(box.x + box.width / 2 - area.center) <= area.height && box.height < area.height * 0.9;
}

export function learnLatinRows(area: Region, samples: Reading[][]): LatinRow[] {
  if (area.kind === "manual") return [];
  const { height } = area;
  const bounds = recognitionBounds(area);
  const frames = samples.map(lines => lines.filter(({ box }) => selectBox(box, bounds, false)));
  const chinese = frames.flat().filter(line => han(line.text));
  const pairs = frames.flatMap((lines, frame) => {
    const anchors = lines.filter(line => isAnchor(line, area));
    if (!anchors.length) return [];
    return lines.filter(({ box, text, score }) =>
      smallerRow(box, area) && score >= CONFIDENCE && !han(text) && /[a-z]{3}/i.test(text)
    ).map(({ box, text }) => ({ y: centerY(box), height: box.height, text, frame, anchors }));
  });
  const rows: LatinRow[] = [];
  const tolerance = height * 0.2;
  for (const { y } of pairs) {
    if (rows.some(row => Math.abs(row.y - y) <= tolerance)) continue;
    const near = pairs.filter(pair => Math.abs(pair.y - y) <= tolerance);
    if (new Set(near.map(pair => pair.frame)).size < 3 || new Set(near.map(pair => pair.text)).size < 3) continue;
    const middle = median(near.map(pair => pair.y));
    if (chinese.some(line => Math.abs(centerY(line.box) - middle) <= tolerance)) continue;
    const chineseY = near.flatMap(pair => pair.anchors.map(line => centerY(line.box)));
    rows.push({ y: middle, height: median(near.map(pair => pair.height)), chineseY: [...new Set(chineseY)] });
  }
  return rows;
}

export function planRows(area: Region, boxes: Box[]) {
  const tolerance = area.height * 0.2;
  const primary: Box[] = [];
  const deferred: { box: Box; row: LatinRow }[] = [];
  for (const box of boxes) {
    const row = smallerRow(box, area) && area.latinRows?.find(candidate =>
      Math.abs(centerY(box) - candidate.y) <= tolerance && Math.abs(box.height - candidate.height) <= tolerance);
    if (row) deferred.push({ box, row });
    else primary.push(box);
  }
  function remaining(lines: Reading[]) {
    const anchors = lines.filter(line => isAnchor(line, area));
    return deferred.filter(({ row }) => !anchors.some(({ box }) =>
      row.chineseY.some(y => Math.abs(centerY(box) - y) <= tolerance))).map(item => item.box);
  }
  return { primary, remaining };
}

async function review(reader: Recognizer, area: Region, line: Reading) {
  const { box, text } = line;
  const { center, height } = area;
  if (area.kind === "manual" || Math.abs(box.x + box.width / 2 - center) <= height ||
      han(text).length < 3 || !/[a-z]{3}/i.test(text)) return line;
  const radius = Math.min(center - box.x, box.x + box.width - center) + 0.2 * height;
  if (radius <= 1.5 * height) return line;
  const check = await reader.recognize({ ...box, x: Math.round(center - radius), width: Math.round(2 * radius) });
  return han(check.text) === han(text) && check.score >= CONFIDENCE && check.text.length < text.length ? check : line;
}

export async function probe(reader: Recognizer, frame: VideoFrame): Promise<Reading[]> {
  const { boxes } = await reader.detect(frame, 0, IMAGE_HEIGHT, null);
  const readings: Reading[] = [];
  for (const box of boxes) readings.push(await reader.recognize(box));
  return readings;
}

export async function readRegion(reader: Recognizer, frame: VideoFrame, area: Region, changed: boolean) {
  const manual = area.kind === "manual";
  const bounds = recognitionBounds(area);
  async function read(boxes: Box[], local: boolean) {
    const lines: Reading[] = [];
    const extra: Reading[] = [];
    async function recognize(candidate: Box) {
      const box = selectBox(candidate, bounds, manual);
      if (!box) return;
      const line = await reader.recognize(box);
      if (han(line.text).length >= 2) lines.push(await review(reader, area, line));
      else if (area.collectRows) extra.push(line);
    }
    const plan = local && area.latinRows?.length ? planRows(area, boxes) : null;
    for (const box of plan?.primary ?? boxes) await recognize(box);
    const remaining = plan?.remaining(lines) ?? [];
    for (const box of remaining) await recognize(box);
    if (remaining.length) lines.sort((a, b) => centerY(a.box) - centerY(b.box));
    return { lines, extra };
  }
  const local = await reader.detect(frame, area.top, area.rows, bounds);
  let hits = await read(local.boxes, true);
  const missed = !hits.lines.length && changed && (manual || local.hasSignal);
  if (area.rows !== IMAGE_HEIGHT && (missed || hits.lines.some(a => a.score < CONFIDENCE))) {
    const full = await reader.detect(frame, 0, IMAGE_HEIGHT, bounds);
    const retry = await read(full.boxes, false);
    if (retry.lines.length >= hits.lines.length && retry.lines.every(a => a.score >= CONFIDENCE)) hits = retry;
  }
  return hits.extra.length ? [...hits.lines, ...hits.extra] : hits.lines;
}
