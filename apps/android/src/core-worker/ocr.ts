import type { AiContext } from "@biliscript/core/ai/types";
import type { AsrPreviewSessionSnapshot } from "@biliscript/core/asr/preview-session";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { OCR_MODEL_FILES } from "@biliscript/core/settings/ocr-model";
import { assemble, joinWindow, SAMPLE_SECONDS, type OcrLine } from "@biliscript/core/subtitle/ocr-lines";
import {
  han, locate, recognitionBounds, selectBox, type Reading, type Region
} from "@biliscript/core/subtitle/ocr-region";
import { getMediaUrls } from "./media-source";

declare function __ocrPrepare(files: string): Promise<void>;
declare function __ocrOpen(urls: string): Promise<void>;
declare function __ocrRead(): Promise<void>;
declare function __ocrTake(): string;
declare function __subtitleProgress(json: string): void;

export class OcrNotice extends Error {}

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

export async function runAndroidOcr(clip: AiContext, http: HttpStreamPort) {
  const duration = clip.videoDuration ?? 0;
  if (!Number.isFinite(duration) || duration <= 0) throw new OcrNotice("视频时长无效，请重新打开视频。");
  const signal = new AbortController().signal;
  __subtitleProgress(JSON.stringify({ message: "正在获取 B 站视频轨", fraction: 0 }));
  const urls = await getMediaUrls(clip, http, signal, "video");
  __subtitleProgress(JSON.stringify({ message: "正在准备画面字幕模型", fraction: 0 }));
  try {
    await __ocrPrepare(JSON.stringify(OCR_MODEL_FILES));
  } catch {
    throw new OcrNotice("画面字幕模型下载、校验或加载失败，请检查网络和存储空间后重试。");
  }
  try {
    await __ocrOpen(JSON.stringify(urls));
  } catch {
    throw new OcrNotice("无法分段读取或解码视频，请检查网络和播放权限，或尝试语音转写。");
  }

  const windowSeconds = 30;
  const items: OcrLine[] = [];
  const completedChunkIndices: number[] = [];
  let pending: OcrLine | undefined;
  let previous: Region | undefined;
  let ticks: Reading[][] = [];
  let from = 0;
  for (;;) {
    await __ocrRead();
    const chunk = JSON.parse(__ocrTake()) as { ticks: Reading[][]; done: boolean };
    ticks.push(...chunk.ticks);
    const end = from + ticks.length * SAMPLE_SECONDS;
    if (chunk.done && end < duration - 2) throw new OcrNotice("视频读取提前结束，请检查网络后重新识别。");
    const fraction = chunk.done ? 1 : Math.min(end / duration, 0.99);
    const message = `已识别 ${Math.floor(end)} 秒画面`;
    if (!chunk.done && ticks.length * SAMPLE_SECONDS < windowSeconds) {
      __subtitleProgress(JSON.stringify({ message, fraction }));
      continue;
    }
    if (!ticks.length) {
      if (pending) items.push(pending);
      break;
    }
    const window = scanWindow(ticks, from, end, previous);
    previous = window.region;
    const complete = joinWindow(pending, window.lines);
    pending = !chunk.done && complete.at(-1)?.to === end ? complete.pop() : undefined;
    items.push(...complete);
    const index = completedChunkIndices.length;
    completedChunkIndices.push(index);
    const preview = {
      islands: [{
        startChunkIndex: 0, endChunkIndex: index, startSec: 0, endSec: end,
        items, itemStartOffset: 0, itemEndOffset: items.length
      }],
      completedChunkIndices, totalChunks: chunk.done ? index + 1 : null, coveredDurationSec: end
    } satisfies Pick<AsrPreviewSessionSnapshot, "islands" | "completedChunkIndices" | "totalChunks" | "coveredDurationSec">;
    __subtitleProgress(JSON.stringify({ message, fraction, preview }));
    if (chunk.done) break;
    ticks = [];
    from = end;
  }
  if (!items.length) throw new OcrNotice("未定位到稳定的中文画面字幕，可尝试语音转写。");
  return items;
}
