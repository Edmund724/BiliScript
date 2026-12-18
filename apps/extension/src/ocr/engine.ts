import type { OnnxRuntimeManager } from "../asr/onnx-runtime-manager.js";
import type { OcrTarget } from "./protocol.js";
import { assemble, joinWindow, SAMPLE_SECONDS, type OcrLine } from "./engine-lines.js";
import { createRecognizer, IMAGE_HEIGHT, IMAGE_WIDTH, type Box, type OcrModel, type Reading, type Recognizer } from "./engine-recognizer.js";
import { locate, manualRegion, probe, readRegion, type Region } from "./engine-region.js";

interface ScanOptions {
  runtime: OnnxRuntimeManager;
  model: OcrModel;
  duration: number;
  signal: AbortSignal;
  read: (times: number[], visit: (frame: VideoFrame, time: number) => Promise<void>) => Promise<void>;
  choose: (from: number, to: number, times: number[], emptySelection: boolean) => Promise<Box | null>;
  preview: (lines: OcrLine[]) => void;
  progress: (seconds: number) => void;
  target: OcrTarget;
}

async function edges(frame: VideoFrame, focus: Box) {
  const visible = frame.visibleRect;
  if (!visible || (frame.format !== "I420" && frame.format !== "NV12")) {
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
  const pixels = new Uint8Array(frame.allocationSize({ rect }));
  const [luma] = await frame.copyTo(pixels, { rect });
  if (!luma) throw new Error("读取视频亮度失败，请更换清晰度后重试");
  const mask = new Uint8Array(Math.ceil(rect.width / step) * Math.ceil(rect.height / step));
  let j = 0;
  for (let r = step; r < rect.height - step; r += step) {
    for (let c = step; c < rect.width - step; c += step) {
      const i = luma.offset + r * luma.stride + c;
      const dy = step * luma.stride;
      mask[j++] = Number(Math.abs(Number(pixels[i - step]) - Number(pixels[i + step])) > 70 ||
        Math.abs(Number(pixels[i - dy]) - Number(pixels[i + dy])) > 70);
    }
  }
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

async function scanWindow(options: ScanOptions, reader: Recognizer, from: number, to: number, area: Region) {
  const times = Array.from({ length: Math.ceil((to - from) / SAMPLE_SECONDS) }, (_, i) => from + i * SAMPLE_SECONDS);
  const ticks: (Reading[] | null)[] = [];
  let anchor: Uint8Array | undefined;
  let last = from;
  let confirm = false;
  await readAll(options, times, async (frame, time) => {
    if (ticks.length % 8 === 0) options.progress(time);
    const mask = await edges(frame, area.focus);
    const change = !anchor || changed(mask, anchor);
    const delay = time - last;
    if (change) {
      confirm = true;
    } else if (confirm && delay >= 0.22) {
      confirm = false;
    } else if (delay < 0.95 && time !== times.at(-1)) {
      ticks.push(null);
      return;
    }
    anchor = mask;
    last = time;
    ticks.push(await readRegion(reader, frame, area, change));
  });
  return assemble(ticks, area, from, to);
}

async function inspectWindow(options: ScanOptions, reader: Recognizer, from: number, to: number) {
  const times = Array.from({ length: 12 }, (_, i) => {
    const offset = (i + 0.5) * (to - from) / 12;
    return from + (to - from < 3 ? offset : Math.floor(offset * 4) / 4);
  });
  if (from > 0 || options.target !== "choose") {
    const samples: Reading[][] = [];
    await readAll(options, times, async frame => {
      samples.push(await probe(reader, frame));
    });
    const area = locate(samples);
    if (area === "miss" && to - from >= 3) return null;
    if (typeof area !== "string") {
      const lines = await scanWindow(options, reader, from, to, area);
      if (lines.length) return lines;
    }
    const candidate = samples.findIndex(lines => lines.some(line => line.text.length >= 2));
    if (candidate > 0) times.push(...times.splice(0, candidate));
  }
  return scanSelection(options, reader, from, to, times);
}

async function scanSelection(options: ScanOptions, reader: Recognizer, from: number, to: number, times: number[]) {
  let emptySelection = false;
  for (;;) {
    const box = await options.choose(from, to, times, emptySelection);
    options.signal.throwIfAborted();
    if (!box) return [];
    const lines = await scanWindow(options, reader, from, to, manualRegion(box));
    if (lines.length) return lines;
    emptySelection = true;
  }
}

export async function scanOcr(options: ScanOptions): Promise<OcrLine[] | null> {
  const { duration, signal } = options;
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("视频时长无效，请刷新页面后重新识别");
  const reader = createRecognizer(options.runtime, options.model, signal);
  if (typeof options.target === "object") {
    const { from, to } = options.target;
    if (from >= duration || to > duration + SAMPLE_SECONDS) throw new Error("视频时间轴已改变，请重新识别画面字幕");
    const times = [0.5, 0.25, 0.75].map(ratio => from + (Math.min(to, duration) - from) * ratio);
    return scanSelection(options, reader, from, Math.min(to, duration), times);
  }
  const result: OcrLine[] = [];
  let pending: OcrLine | undefined;
  let allMissed = true;
  for (let from = 0; from < duration;) {
    const to = duration - from < 33 ? duration : from + 30;
    const lines = await inspectWindow(options, reader, from, to);
    signal.throwIfAborted();
    if (from === 0 && lines === null && duration >= 60) {
      const times = Array.from({ length: 12 }, (_, i) => to + (duration - to) * (i + 0.5) / 12);
      const samples: Reading[][] = [];
      await readAll(options, times, async frame => {
        samples.push(await probe(reader, frame));
      });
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
