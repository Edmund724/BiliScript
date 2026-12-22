import { CONFIDENCE, IMAGE_HEIGHT, han, median, recognitionBounds, selectBox, type Box, type LatinRow, type Reading, type Region } from "@biliscript/core/subtitle/ocr-region";
import type { Recognizer } from "./engine-recognizer.js";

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
