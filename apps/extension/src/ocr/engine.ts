import type { OnnxRuntimeManager } from "../asr/onnx-runtime-manager.js";
import type { OcrTarget } from "./protocol.js";
import { assemble, joinWindow, SAMPLE_SECONDS, type OcrLine } from "@biliscript/core/subtitle/ocr-lines";
import { createRecognizer, type OcrModel } from "./engine-recognizer.js";
import { createOcrWorkers } from "./workers.js";
import { learnLatinRows, probe, readRegion } from "./engine-region.js";
import {
  IMAGE_HEIGHT, IMAGE_WIDTH, canInherit, locate, manualRegion, matchesRegion,
  type Box, type Reading, type Region, type RegionChange
} from "@biliscript/core/subtitle/ocr-region";

interface ScanOptions {
  runtime: OnnxRuntimeManager;
  model: OcrModel;
  duration: number;
  signal: AbortSignal;
  read: (times: number[], visit: (frame: VideoFrame, time: number) => Promise<void>) => Promise<void>;
  choose: (from: number, to: number, times: number[], emptySelection: boolean) => Promise<Box | null>;
  preview: (lines: OcrLine[]) => void;
  progress: (seconds: number) => void;
  onHeavyResourceLoaded?: (kind: string) => void;
  target: OcrTarget;
}

export type FrameReader = (
  frame: VideoFrame, area: Region | null, change: boolean, receive: (lines: Reading[]) => void
) => Promise<void>;

function limitedRangeLuma709(red: number, green: number, blue: number) {
  return 16 + ((47 * red + 157 * green + 16 * blue + 128) >> 8);
}

function createCropReader() {
  let context: OffscreenCanvasRenderingContext2D | null = null;
  return (frame: VideoFrame, visible: DOMRectReadOnly, { x, y, width, height }: Box) => {
    if (visible.x || visible.y || visible.width !== frame.displayWidth || visible.height !== frame.displayHeight ||
        ("rotation" in frame && frame.rotation) || ("flip" in frame && frame.flip)) return null;
    if (!context || context.canvas.width !== width || context.canvas.height !== height) {
      context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    }
    if (!context) return null;
    context.drawImage(frame, -x, -y);
    return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
  };
}

interface EdgeBuffers {
  readCrop: ReturnType<typeof createCropReader> | undefined;
  pixels: Uint8Array;
  mask: Uint8Array | undefined;
}

async function edges(frame: VideoFrame, focus: Box, buffers: EdgeBuffers) {
  const visible = frame.visibleRect;
  const format = frame.format;
  const bgr = format === "BGRX" || format === "BGRA";
  const rgb = format === "RGBX" || format === "RGBA";
  if (!visible || (!bgr && !rgb && format !== "I420" && format !== "NV12")) {
    throw new Error("当前视频的像素格式不支持 OCR，请改用语音转写");
  }
  const sx = visible.width / IMAGE_WIDTH;
  const sy = visible.height / IMAGE_HEIGHT;
  const rect = {
    x: (visible.x + focus.x * sx) & ~1,
    y: (visible.y + focus.y * sy) & ~1,
    width: (focus.width * sx) & ~1,
    height: (focus.height * sy) & ~1
  };
  const step = Math.max(1, Math.round(sx));
  if (rect.width <= 2 * step || rect.height <= 2 * step) throw new Error("OCR 字幕框过小，请扩大选区后重试");
  const rgba = format === "BGRX" ? buffers.readCrop?.(frame, visible, rect) : null;
  if (!rgba) {
    const size = frame.allocationSize({ rect });
    if (buffers.pixels.length < size) buffers.pixels = new Uint8Array(size);
  }
  const pixels = rgba ?? buffers.pixels;
  const layout = rgba ? { offset: 0, stride: rect.width * 4 } : (await frame.copyTo(pixels, { rect }))[0];
  if (!layout) throw new Error("读取视频亮度失败，请更换清晰度后重试");
  let { offset, stride } = layout;
  if (bgr || rgb) {
    const red = bgr && !rgba ? 2 : 0;
    const blue = 2 - red;
    for (let y = 0; y < rect.height; y += step) {
      for (let x = 0; x < rect.width; x += step) {
        const p = offset + y * stride + 4 * x;
        pixels[y * rect.width + x] = limitedRangeLuma709(
          Number(pixels[p + red]), Number(pixels[p + 1]), Number(pixels[p + blue])
        );
      }
    }
    offset = 0;
    stride = rect.width;
  }
  const length = Math.ceil(rect.width / step) * Math.ceil(rect.height / step);
  if (buffers.mask?.length !== length) buffers.mask = new Uint8Array(length);
  const mask = buffers.mask;
  let j = 0;
  for (let r = step; r < rect.height - step; r += step) {
    for (let c = step; c < rect.width - step; c += step) {
      const i = offset + r * stride + c;
      const dy = step * stride;
      mask[j++] = Number(Math.abs(Number(pixels[i - step]) - Number(pixels[i + step])) > 70 ||
        Math.abs(Number(pixels[i - dy]) - Number(pixels[i + dy])) > 70);
    }
  }
  mask.fill(0, j);
  return mask;
}

function changed(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return true;
  let delta = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    delta += x ^ y;
    total += x + y;
  }
  return delta / Math.max(total, a.length * 0.04) >= 0.18;
}

async function readAll(options: ScanOptions, times: number[], visit: Parameters<ScanOptions["read"]>[1]) {
  let index = 0;
  options.signal.throwIfAborted();
  await options.read(times, async (frame, time) => {
    options.signal.throwIfAborted();
    if (time !== times[index++]) throw new Error("OCR 视频采样顺序异常，请重新识别");
    await visit(frame, time);
  });
  options.signal.throwIfAborted();
  if (index !== times.length) throw new Error("OCR 视频采样不完整，请重新识别");
}

function trackRegion(reader: FrameReader, area: Region, from: number, to: number) {
  const ticks: (Reading[] | null)[] = [];
  const readCrop = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? createCropReader() : undefined;
  const buffers: EdgeBuffers = { readCrop, pixels: new Uint8Array(0), mask: undefined };
  let anchor: Uint8Array | undefined;
  let last = from;
  let confirm = false;
  async function visit(frame: VideoFrame, time: number) {
    if (time < from || time >= to) return;
    const mask = await edges(frame, area.focus, buffers);
    const change = !anchor || changed(mask, anchor);
    const delay = time - last;
    if (change) {
      confirm = true;
    } else if (confirm && delay >= 0.22) {
      confirm = false;
    } else if (delay < 0.95 && time + SAMPLE_SECONDS < to) {
      ticks.push(null);
      return;
    }
    buffers.mask = anchor;
    anchor = mask;
    last = time;
    const index = ticks.push(null) - 1;
    await reader(frame, area, change, lines => { ticks[index] = lines; });
  }
  return { visit, finish: () => assemble(ticks, area, from, to) };
}

async function scanWindow(
  options: ScanOptions, reader: FrameReader, from: number, to: number, area: Region | RegionChange, probes: number[]
) {
  const times = Array.from({ length: Math.ceil((to - from) / SAMPLE_SECONDS) }, (_, i) => from + i * SAMPLE_SECONDS);
  const first = area.kind === "change"
    ? trackRegion(reader, area.before, from, Number(probes[area.firstAfter]) + SAMPLE_SECONDS)
    : trackRegion(reader, area, from, to);
  const second = area.kind === "change" ? trackRegion(reader, area.after, Number(probes[area.lastBefore]), to) : null;
  await readAll(options, times, async (frame, time) => {
    if (Number.isInteger(time - from)) options.progress(time);
    await first.visit(frame, time);
    await second?.visit(frame, time);
  });
  const lines = first.finish();
  if (!second) return lines;
  const tail = lines.pop();
  const next = second.finish();
  if (!tail || !next[0] || tail.to > next[0].from) return [];
  return [...lines, ...joinWindow(tail, next)];
}

interface WindowResult {
  lines: OcrLine[];
  region?: Region;
}

async function sampleRegions(options: ScanOptions, reader: FrameReader, times: number[], area: Region | null) {
  const samples: Reading[][] = [];
  await readAll(options, times, frame => {
    const index = samples.push([]) - 1;
    return reader(frame, area, false, lines => { samples[index] = lines; });
  });
  return samples;
}

async function inspectWindow(
  options: ScanOptions, reader: FrameReader, from: number, to: number, previous: Region | undefined
): Promise<WindowResult | null> {
  const times = Array.from({ length: 12 }, (_, i) => {
    const offset = (i + 0.5) * (to - from) / 12;
    return from + (to - from < 3 ? offset : Math.floor(offset * 4) / 4);
  });
  if (from > 0 || options.target !== "choose") {
    if (previous && to - from >= 3) {
      const check = times.filter((_, i) => Math.min(i, times.length - 1 - i) % 2 === 0);
      const local = await sampleRegions(options, reader, check, { ...previous, collectRows: true });
      if (canInherit(local, previous)) {
        const area = { ...previous, latinRows: learnLatinRows(previous, local) };
        const lines = await scanWindow(options, reader, from, to, area, times);
        if (lines.length) return { lines, region: previous };
      }
    }
    const samples = await sampleRegions(options, reader, times, null);
    let area = locate(samples);
    if (area === "miss" && to - from >= 3) return null;
    if (area === "uncertain" && previous && to - from >= 3) {
      const extra = times.map(t => t + (to - from) * 0.4 / times.length);
      const additional = await sampleRegions(options, reader, extra, null);
      const confirmed = locate(samples.flatMap((lines, i) => [lines, additional[i] ?? []]));
      if (typeof confirmed !== "string" && confirmed.kind === "automatic" && matchesRegion(confirmed, previous)) {
        area = previous;
      }
    }
    if (typeof area !== "string" && (area.kind !== "change" || to - from >= 3)) {
      const scanArea = area.kind === "automatic" ? { ...area, latinRows: learnLatinRows(area, samples) } : area;
      const lines = await scanWindow(options, reader, from, to, scanArea, times);
      if (lines.length) return { lines, region: area.kind === "change" ? area.after : area };
    }
    const candidate = samples.findIndex(lines => lines.some(line => line.text.length >= 2));
    if (candidate > 0) times.push(...times.splice(0, candidate));
  }
  return scanSelection(options, reader, from, to, times);
}

async function scanSelection(
  options: ScanOptions, reader: FrameReader, from: number, to: number, times: number[]
): Promise<WindowResult> {
  let emptySelection = false;
  for (;;) {
    const box = await options.choose(from, to, times, emptySelection);
    options.signal.throwIfAborted();
    if (!box) return { lines: [] };
    const region = manualRegion(box);
    const lines = await scanWindow(options, reader, from, to, region, times);
    if (lines.length) return { lines, region };
    emptySelection = true;
  }
}

export async function scanOcr(options: ScanOptions): Promise<OcrLine[] | null> {
  const { duration, signal } = options;
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("视频时长无效，请刷新页面后重新识别");
  let local: ReturnType<typeof createRecognizer> | undefined;
  const serial: FrameReader = async (frame, area, change, receive) => {
    local ??= createRecognizer(options.runtime, options.model, signal);
    receive(area ? await readRegion(local, frame, area, change) : await probe(local, frame));
  };
  const pool = typeof __BILISCRIPT_TARGET__ === "string"
    ? createOcrWorkers(options.model, signal, serial, () => options.onHeavyResourceLoaded?.("ocr-worker"))
    : undefined;
  try {
    if (!pool) return await scan(options, serial);
    return await scan({
      ...options,
      async read(times, visit) {
        await options.read(times, visit);
        await pool.flush();
      }
    }, pool.submit);
  } finally {
    pool?.dispose();
    local?.dispose();
  }
}

async function scan(options: ScanOptions, reader: FrameReader): Promise<OcrLine[] | null> {
  const { duration, signal } = options;
  if (typeof options.target === "object") {
    const { from, to } = options.target;
    if (from >= duration || to > duration + SAMPLE_SECONDS) throw new Error("视频时间轴已改变，请重新识别画面字幕");
    const times = [0.5, 0.25, 0.75].map(ratio => from + (Math.min(to, duration) - from) * ratio);
    return (await scanSelection(options, reader, from, Math.min(to, duration), times)).lines;
  }
  const result: OcrLine[] = [];
  let pending: OcrLine | undefined;
  let previous: Region | undefined;
  let allMissed = true;
  for (let from = 0; from < duration;) {
    const to = duration - from < 33 ? duration : from + 30;
    const scanned = await inspectWindow(options, reader, from, to, previous);
    previous = scanned?.region;
    const lines = scanned?.lines ?? null;
    signal.throwIfAborted();
    if (from === 0 && lines === null && duration >= 60) {
      const times = Array.from({ length: 12 }, (_, i) => to + (duration - to) * (i + 0.5) / 12);
      const samples = await sampleRegions(options, reader, times, null);
      if (locate(samples) === "miss") return null;
    }
    if (lines !== null) allMissed = false;
    const complete = joinWindow(pending, lines ?? []);
    pending = to < duration && complete.at(-1)?.to === to ? complete.pop() : undefined;
    if (complete.length) {
      result.push(...complete);
      options.preview(complete);
    }
    options.progress(to);
    from = to;
  }
  return allMissed ? null : result;
}
