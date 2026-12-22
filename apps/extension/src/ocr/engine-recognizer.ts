import type { OnnxRuntimeManager, OnnxTensorLike } from "../asr/onnx-runtime-manager.js";
import { OCR_DETECTOR_ID, OCR_RECOGNIZER_ID } from "../asr/offline-model-registry.js";

export const IMAGE_WIDTH = 640;
export const IMAGE_HEIGHT = 352;
export const CONFIDENCE = 0.9;
const LINE_HEIGHT = 48;
const MAX_LINE_WIDTH = 3200;
const MAX_INPUT_SHAPES = 16;
const MAX_CACHED_LINES = 12;
const MIN_CACHE_SCORE = 0.95;
const BLOCK_BYTES = 32 * 4;
const MAX_CHANNEL_DELTA = 36;
const MAX_BLOCK_MEAN_DELTA = 5;

export interface OcrModel {
  detector: Uint8Array;
  recognizer: Uint8Array;
  alphabet: readonly string[];
}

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

function context(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("无法创建 OCR 画布，请更新浏览器后重试");
  return ctx;
}

function channel(mean: number, std: number) {
  return Float32Array.from({ length: 256 }, (_, byte) => (byte / 255 - mean) / std);
}

const detectorChannels = [channel(0.485, 0.229), channel(0.456, 0.224), channel(0.406, 0.225)] as const;
const glyph = channel(0.5, 0.5);

function writePixels(values: Float32Array, { data, width, height: rows }: ImageData, stride: number, detect: boolean) {
  const [blue, green, red] = detect ? detectorChannels : [glyph, glyph, glyph] as const;
  const plane = stride * rows;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const j = y * stride + x;
      values[j] = Number(blue[Number(data[i + 2])]);
      values[j + plane] = Number(green[Number(data[i + 1])]);
      values[j + 2 * plane] = Number(red[Number(data[i])]);
    }
    if (width < stride) {
      const end = (y + 1) * stride;
      const start = y * stride + width;
      values.fill(0, start, end);
      values.fill(0, plane + start, plane + end);
      values.fill(0, 2 * plane + start, 2 * plane + end);
    }
  }
}

function components(probability: Float32Array, top: number, rows: number, bounds: Box | null, queue: Int32Array) {
  if (probability.length !== IMAGE_WIDTH * rows) throw new Error("OCR 检测结果尺寸异常，请重新下载模型");
  const boxes: Box[] = [];
  let hasSignal = false;
  for (let i = 0; i < probability.length; i++) {
    let sum = Number(probability[i]);
    if (sum <= 0.2) continue;
    let left = IMAGE_WIDTH;
    let right = 0;
    let start = rows;
    let end = 0;
    let count = 1;
    probability[i] = 0;
    queue[0] = i;
    for (let j = 0; j < count; j++) {
      const index = Number(queue[j]);
      const x = index % IMAGE_WIDTH;
      const y = Math.floor(index / IMAGE_WIDTH);
      left = Math.min(x, left);
      right = Math.max(x, right);
      start = Math.min(y, start);
      end = Math.max(y, end);
      for (let r = Math.max(0, y - 1); r <= Math.min(rows - 1, y + 1); r++) {
        const offset = r * IMAGE_WIDTH;
        for (let k = offset + Math.max(0, x - 1); k <= offset + Math.min(IMAGE_WIDTH - 1, x + 1); k++) {
          const p = Number(probability[k]);
          if (p <= 0.2) continue;
          sum += p;
          probability[k] = 0;
          queue[count++] = k;
        }
      }
    }
    if (bounds && right >= bounds.x && left <= bounds.x + bounds.width &&
      top + end >= bounds.y && top + start <= bounds.y + bounds.height) hasSignal = true;
    const w = right - left + 1;
    const h = end - start + 1;
    if (sum / count < 0.4 || h < 8 || h > 28) continue;
    if (bounds ? w < 18 || w < 1.2 * h : w < 38 || w < 2.5 * h) continue;
    const pad = Math.round(0.7 * w * h / (w + h));
    boxes.push({ x: left - pad, y: top + start - pad, width: w + 2 * pad, height: h + 2 * pad });
  }
  boxes.sort((a, b) => a.y + a.height / 2 - b.y - b.height / 2);
  return { boxes, hasSignal };
}

function decodeText(data: Float32Array, dims: readonly number[], alphabet: readonly string[]) {
  const [, length, classes] = dims;
  if (!length || !classes || classes !== alphabet.length || data.length !== length * classes) {
    throw new Error("OCR 字典与识别模型不匹配，请重新下载模型");
  }
  let previous = -1;
  let text = "";
  let sum = 0;
  let count = 0;
  for (let start = 0; start < data.length; start += classes) {
    let id = 0;
    let best = Number(data[start]);
    for (let j = 1; j < classes; j++) {
      const score = Number(data[start + j]);
      if (score > best) {
        id = j;
        best = score;
      }
    }
    const character = alphabet[id];
    if (previous !== id && character) {
      text += character;
      sum += best;
      count++;
    }
    previous = id;
  }
  return { text, score: count ? sum / count : 0 };
}

function similarLinePixels(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length;) {
    const end = Math.min(i + BLOCK_BYTES, a.length);
    const limit = (end - i) * MAX_BLOCK_MEAN_DELTA;
    let sum = 0;
    for (; i < end; i++) {
      const delta = Math.abs(Number(a[i]) - Number(b[i]));
      if (delta > MAX_CHANNEL_DELTA) return false;
      sum += delta;
    }
    if (sum > limit) return false;
  }
  return true;
}

export function createRecognizer(runtime: OnnxRuntimeManager, model: OcrModel, signal: AbortSignal) {
  const screen = context(IMAGE_WIDTH, IMAGE_HEIGHT);
  const line = context(MAX_LINE_WIDTH, LINE_HEIGHT);
  const surface = context(1, 1);
  const { canvas } = surface;
  const queue = new Int32Array(IMAGE_WIDTH * IMAGE_HEIGHT);
  const inputBuffer = new Float32Array(3 * Math.max(IMAGE_WIDTH * IMAGE_HEIGHT, MAX_LINE_WIDTH * LINE_HEIGHT));
  const inputs: OnnxTensorLike[] = [];
  const recent: (Reading & { data: Uint8ClampedArray })[] = [];
  let drawn: VideoFrame | undefined;

  async function infer<T>(
    kind: "detector" | "recognizer",
    image: ImageData,
    stride: number,
    unpack: (data: Float32Array, dims: readonly number[]) => T
  ) {
    signal.throwIfAborted();
    const detecting = kind === "detector";
    const session = await runtime.acquireSession({
      modelId: detecting ? OCR_DETECTOR_ID : OCR_RECOGNIZER_ID,
      modelSource: model[kind]
    });
    signal.throwIfAborted();
    const { height } = image;
    let input = inputs.find(t => t.dims[2] === height && t.dims[3] === stride);
    if (!input) {
      const view = inputBuffer.subarray(0, 3 * height * stride);
      input = await runtime.createTensor("float32", view, [1, 3, height, stride]);
      if (inputs.length === MAX_INPUT_SHAPES) inputs.shift()?.dispose();
      inputs.push(input);
    }
    writePixels(inputBuffer, image, stride, detecting);
    const outputs = await session.run({ x: input });
    try {
      signal.throwIfAborted();
      const [output] = Object.values(outputs);
      if (!(output?.data instanceof Float32Array)) throw new Error("OCR 模型输出异常，请重新下载模型");
      return unpack(output.data, output.dims);
    } finally {
      for (const output of Object.values(outputs)) output.dispose();
    }
  }

  async function detect(frame: VideoFrame, top: number, rows: number, bounds: Box | null) {
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }
    if (drawn !== frame) {
      surface.drawImage(frame, 0, 0);
      screen.drawImage(canvas, 0, 0, IMAGE_WIDTH, IMAGE_HEIGHT);
      drawn = frame;
    }
    return infer("detector", screen.getImageData(0, top, IMAGE_WIDTH, rows), IMAGE_WIDTH,
      data => components(data, top, rows, bounds, queue));
  }

  async function recognize(box: Box): Promise<Reading> {
    signal.throwIfAborted();
    const sx = canvas.width / IMAGE_WIDTH;
    const sy = canvas.height / IMAGE_HEIGHT;
    const x = Math.max(0, Math.round(box.x * sx));
    const y = Math.max(0, Math.round(box.y * sy));
    const w = Math.min(canvas.width - x, Math.round(box.width * sx));
    const h = Math.min(canvas.height - y, Math.round(box.height * sy));
    const scaled = LINE_HEIGHT * w / h;
    const stride = Math.max(320, Math.min(MAX_LINE_WIDTH, Math.floor(scaled)));
    const real = Math.min(Math.ceil(scaled), stride);
    line.drawImage(canvas, x, y, w, h, 0, 0, real, LINE_HEIGHT);
    const image = line.getImageData(0, 0, real, LINE_HEIGHT);
    const cached = recent.find(({ box: prev, data }) => prev.x === box.x && prev.y === box.y &&
      prev.width === box.width && prev.height === box.height && similarLinePixels(image.data, data));
    if (cached) return { box, text: cached.text, score: cached.score };
    const result = await infer("recognizer", image, stride, (data, dims) => decodeText(data, dims, model.alphabet));
    if (result.score >= MIN_CACHE_SCORE) {
      recent.unshift({ box, data: image.data, ...result });
      if (recent.length > MAX_CACHED_LINES) recent.pop();
    }
    return { box, ...result };
  }

  function dispose() {
    for (const input of inputs) input.dispose();
    inputs.length = 0;
  }

  return { detect, recognize, dispose };
}

export type Recognizer = ReturnType<typeof createRecognizer>;
