import type { AsrPreviewSessionSnapshot } from "@biliscript/core/asr/preview-session";
import { assemble, joinWindow, SAMPLE_SECONDS, type OcrLine } from "@biliscript/core/subtitle/ocr-lines";
import {
  han, locate, recognitionBounds, selectBox, type Reading, type Region
} from "@biliscript/core/subtitle/ocr-region";

export class OcrNotice extends Error {}

export interface OcrScanChunk {
  ticks: Reading[][];
  done: boolean;
}

type OcrPreview = Pick<AsrPreviewSessionSnapshot, "islands" | "completedChunkIndices" | "totalChunks" | "coveredDurationSec">;

export interface OcrProgress {
  message: string;
  fraction: number;
  preview?: OcrPreview;
}

export interface OcrScanStep {
  progress: OcrProgress;
  done: boolean;
}

export interface OcrScanSession {
  push(chunk: OcrScanChunk): OcrScanStep;
  finish(): OcrLine[];
}

export interface OcrScanSessionOptions {
  duration: number;
  windowSeconds?: number;
}

function scanWindow(ticks: Reading[][], from: number, to: number, previous: Region | undefined) {
  const stride = Math.max(1, Math.floor(ticks.length / 24));
  const offset = Math.floor(stride / 2);
  const samples = ticks.filter((_, index) => index % stride === offset);
  const area = locate(samples);
  function read(region: Region, start: number, stop: number) {
    const bounds = recognitionBounds(region);
    const lines = ticks.slice(start, stop).map(frame =>
      frame.filter(line => han(line.text).length >= 2 && selectBox(line.box, bounds, false)));
    return assemble(lines, region, from + start * SAMPLE_SECONDS, Math.min(to, from + stop * SAMPLE_SECONDS));
  }
  if (typeof area === "string") {
    if (previous && ticks.length < 10 / SAMPLE_SECONDS) {
      return { lines: read(previous, 0, ticks.length), region: previous };
    }
    return { lines: [], region: undefined };
  }
  if (area.kind !== "change") return { lines: read(area, 0, ticks.length), region: area };
  const split = offset + Math.round((area.lastBefore + area.firstAfter) * stride / 2);
  const before = read(area.before, 0, split);
  const after = read(area.after, split, ticks.length);
  const tail = before.pop();
  return { lines: [...before, ...joinWindow(tail, after)], region: area.after };
}

export function createOcrScanSession({ duration, windowSeconds = 30 }: OcrScanSessionOptions): OcrScanSession {
  const items: OcrLine[] = [];
  const completedChunkIndices: number[] = [];
  let pending: OcrLine | undefined;
  let previous: Region | undefined;
  let ticks: Reading[][] = [];
  let from = 0;

  return {
    push(chunk) {
      ticks.push(...chunk.ticks);
      const end = from + ticks.length * SAMPLE_SECONDS;
      if (chunk.done && end < duration - 2) throw new OcrNotice("视频读取提前结束，请检查网络后重新识别。");
      const fraction = chunk.done ? 1 : Math.min(end / duration, 0.99);
      const message = `已识别 ${Math.floor(end)} 秒画面`;
      if (!chunk.done && ticks.length * SAMPLE_SECONDS < windowSeconds) {
        return { progress: { message, fraction }, done: false };
      }
      if (!ticks.length) {
        if (pending) items.push(pending);
        return { progress: { message, fraction }, done: true };
      }
      const window = scanWindow(ticks, from, end, previous);
      previous = window.region;
      const complete = joinWindow(pending, window.lines);
      pending = !chunk.done && complete.at(-1)?.to === end ? complete.pop() : undefined;
      items.push(...complete);
      const index = completedChunkIndices.length;
      completedChunkIndices.push(index);
      const preview: OcrPreview = {
        islands: [{
          startChunkIndex: 0, endChunkIndex: index, startSec: 0, endSec: end,
          items: [...items], itemStartOffset: 0, itemEndOffset: items.length
        }],
        completedChunkIndices: [...completedChunkIndices],
        totalChunks: chunk.done ? index + 1 : null,
        coveredDurationSec: end
      };
      const progress: OcrProgress = { message, fraction, preview };
      if (chunk.done) return { progress, done: true };
      ticks = [];
      from = end;
      return { progress, done: false };
    },
    finish() {
      if (!items.length) throw new OcrNotice("未定位到稳定的中文画面字幕，可尝试语音转写。");
      return items;
    }
  };
}
