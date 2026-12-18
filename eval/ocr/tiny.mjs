import * as ort from "./ort.wasm.bundle.min.mjs";

const width = 640;
const height = 352;
const context = (w, h) =>
  new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
const screen = context(width, height);
const line = context(3200, 48);
const surface = context(1, 1);

export function raster(frame) {
  if (surface.canvas.width !== frame.displayWidth || surface.canvas.height !== frame.displayHeight) {
    surface.canvas.width = frame.displayWidth;
    surface.canvas.height = frame.displayHeight;
  }
  surface.drawImage(frame, 0, 0);
  return surface.canvas;
}

export const threads = crossOriginIsolated ? Math.min(navigator.hardwareConcurrency, 8) : 1;
Object.assign(ort.env.wasm, { numThreads: threads, wasmPaths: location.origin + "/" });
ort.env.logLevel = "error";

async function load(file) {
  const response = await fetch(file);
  if (!response.ok) throw new Error(file + " " + response.status);
  return response;
}

async function session(file) {
  const buffer = await (await load(file)).arrayBuffer();
  return ort.InferenceSession.create(new Uint8Array(buffer), { executionProviders: ["wasm"] });
}

const detector = await session("det.onnx");
const reader = await session("tiny.onnx");
const alphabet = await (await load("tiny.json")).json();

export async function video(key) {
  const info = await (await load(key + ".json")).json();
  const stream = new Uint8Array(await (await load(key + ".h264pack")).arrayBuffer());
  if (info.packets.reduce((sum, packet) => sum + packet[2], 0) !== stream.length) {
    throw new Error("视频包不完整 " + key);
  }
  return { info, stream };
}

// Decode in presentation order and limit live frame references even when OCR is slow.
export async function decode({ info, stream }, targets, visit) {
  const queue = [];
  let index = 0;
  let failure;
  const decoder = new VideoDecoder({
    error(error) { failure = error; },
    output(frame) {
      if (index < targets.length && frame.timestamp + 10 >= targets[index]) {
        queue.push([frame, index++]);
      } else {
        frame.close();
      }
    }
  });
  async function drain() {
    while (queue.length) {
      const [frame, i] = queue.shift();
      try {
        if (frame.timestamp - targets[i] > 50000) throw new Error("视频帧时间不连续");
        await visit(frame, i);
      } finally {
        frame.close();
      }
    }
    if (failure) throw failure;
  }
  try {
    decoder.configure({
      codec: info.codec, description: Uint8Array.from(info.desc),
      codedWidth: info.width, codedHeight: info.height
    });
    let offset = 0;
    for (const [timestamp, key, size] of info.packets) {
      decoder.decode(new EncodedVideoChunk({
        timestamp, type: key ? "key" : "delta", data: stream.subarray(offset, offset + size)
      }));
      offset += size;
      if (decoder.decodeQueueSize > 16) {
        await new Promise(resolve => decoder.addEventListener("dequeue", resolve, { once: true }));
      }
      if (queue.length || failure) await drain();
    }
    await decoder.flush();
    await drain();
    if (index !== targets.length) throw new Error("缺少采样帧");
  } finally {
    if (decoder.state !== "closed") decoder.close();
    for (const [frame] of queue) frame.close();
  }
}

function tensor(ctx, w, h, stride, detect) {
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const plane = stride * h;
  const values = new Float32Array(3 * plane);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, j = y * stride + x;
      values[j] = detect ? (rgba[i+2]/255-.485)/.229 : rgba[i+2]/127.5-1;
      values[j+plane] = detect ? (rgba[i+1]/255-.456)/.224 : rgba[i+1]/127.5-1;
      values[j+2*plane] = detect ? (rgba[i]/255-.406)/.225 : rgba[i]/127.5-1;
    }
  }
  return new ort.Tensor("float32", values, [1, 3, h, stride]);
}

async function infer(model, x, unpack) {
  try {
    const outputs = await model.run({x});
    try {
      return unpack(outputs[model.outputNames[0]]);
    } finally {
      for (const output of Object.values(outputs)) output.dispose();
    }
  } finally {
    x.dispose();
  }
}

function components(p, top, rows, legacy, shortLines) {
  const boxes = [], queue = new Int32Array(p.length);
  for (let i = 0; i < p.length; i++) {
    if (p[i] <= .2) continue;
    let x0 = width, x1 = 0, y0 = rows, y1 = 0, sum = p[i], count = 1;
    p[i] = 0;
    queue[0] = i;
    for (let j = 0; j < count; j++) {
      const n = queue[j], x = n % width, y = Math.floor(n / width);
      x0 = Math.min(x, x0);
      x1 = Math.max(x, x1);
      y0 = Math.min(y, y0);
      y1 = Math.max(y, y1);
      for (let r = Math.max(0,y-1); r <= Math.min(rows-1,y+1); r++) {
        for (let a = r*width+Math.max(0,x-1); a <= r*width+Math.min(width-1,x+1); a++) {
          if (p[a] <= .2) continue;
          sum += p[a];
          p[a] = 0;
          queue[count++] = a;
        }
      }
    }
    const w = x1-x0+1, h = y1-y0+1, cy = top+y0+h/2;
    if (sum/count < .4 || h < 8 || h > 28) continue;
    if (shortLines ? w < 18 || w < 1.2*h : w < 38 || w < 2.5*h) continue;
    if (legacy && (Math.abs(x0+w/2-320) > 80 || (cy > 108 && cy < 244))) continue;
    const pad = Math.round(1.4*w*h/(2*(w+h)));
    boxes.push({x:x0-pad, y:top+y0-pad, w:w+2*pad, h:h+2*pad, cy});
  }
  return boxes.sort((a,b) => a.cy-b.cy);
}

export async function detect(frame, top, rows, legacy, shortLines) {
  screen.drawImage(frame, 0, -top, width, height);
  const input = tensor(screen, width, rows, width, true);
  return infer(detector, input, output => components(output.data, top, rows, legacy, shortLines));
}

export async function recognize(frame, box) {
  const sx = frame.width / width, sy = frame.height / height;
  const x = Math.max(0, Math.round(box.x*sx)), y = Math.max(0, Math.round(box.y*sy));
  const w = Math.min(frame.width-x, Math.round(box.w*sx));
  const h = Math.min(frame.height-y, Math.round(box.h*sy));
  const stride = Math.max(320, Math.min(3200, Math.floor(48*w/h)));
  const real = Math.min(Math.ceil(48*w/h), stride);
  line.drawImage(frame, x, y, w, h, 0, 0, real, 48);
  return infer(reader, tensor(line,real,48,stride,false), output => {
    const [, length, classes] = output.dims, p = output.data;
    if (classes !== alphabet.length) throw new Error("tiny 字典与模型不匹配");
    let prev = -1, text = "", sum = 0, count = 0;
    for (let t = 0; t < length; t++) {
      const start = t*classes;
      let id = 0;
      for (let j = 1; j < classes; j++) if (p[start+j] > p[start+id]) id = j;
      if (id !== prev && alphabet[id]) {
        text += alphabet[id];
        sum += p[start+id];
        count++;
      }
      prev = id;
    }
    return {text, score: count ? sum/count : 0};
  });
}
