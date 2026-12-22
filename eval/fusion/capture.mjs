import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { REPO_ROOT, attachPage, waitFor, withBrowser } from "../../scripts/browser-harness/harness.mjs";
import { loadModelFiles } from "../asr/common.mjs";

const model = process.argv[2];
if (!model) throw new Error("请传入 SenseVoice 模型目录，详见 eval/fusion/README.md。");
const data = join(REPO_ROOT, "eval/out/ocr");
const out = join(REPO_ROOT, "eval/out/fusion", new Date().toISOString().replaceAll(":", "-"));
const extra = process.argv[3] === "--extra";
const dialogue = process.argv[3] === "--dialogue";
const windows = process.argv[3] === "--windows";
const labels = windows && JSON.parse(await readFile(process.argv[4], "utf8"));
const extraClips = [
  ["office", "BV1WZ421y7Lk-64", 60], ["sales", "BV1iZ4y1V7oY-16", 60],
  ["news", "BV17E411D75i-64", 60], ["game", "BV164XRYtEAA-64", 42],
  ["interview", "BV1aX4y1H7Ev-64", 60], ["short", "BV13Q4y1c7k5-64", 16],
  ["physics", "BV1eN4y1w7SS-64", 60], ["cooking", "BV1Rs411V7i9-80", 30],
  ["english", "BV1jV4y177US-16", 60], ["comedy", "BV1hs411s7GU-64", 60]
];
const dialogueClips = [
  ...extraClips.filter(([key]) => ["news", "game", "office", "physics", "cooking"].includes(key))
    .map(clip => [...clip, "../fusion/extra"]),
  ["street", "BV1E4411p7aR-64", 45], ["sports", "BV1aNameoEea-64", 28],
  ["players", "BV1eN4y1Z7Ts-64", 60], ["diving", "BV1VTp2eNE5d-64", 60],
  ["host", "BV1nM411h7xG-16", 60], ["studio", "BV1Mp4y1S7bE-16", 60],
  ["economy", "BV1Za411r7wJ-64", 60], ["panel", "BV1X4411u7iC-64", 22],
  ["roundtable", "BV1kx411673q-64", 43], ["team", "BV1KEpceFEtS-64", 60],
  ["anchors", "BV1vV41187ny-16", 60], ["officeTour", "BV1ZCX6YnE2X-64", 60],
  ["party", "BV1VQ4y1P79p-16", 60], ["escape", "BV1mzVD6REjV-64", 60],
  ["match", "BV1gh411M7gV-64", 42], ["rng", "BV1nx411g7Ps-64", 38],
  ["chat", "BV1uL411H7jA-64", 60], ["trio", "BV151cFz1Eeo-64", 60],
  ["backstage", "BV1nF411a7US-16", 60], ["guest", "BV1234y1K7PB-64", 45],
  ["rocket", "BV1wM8J6eEFr-64", 60], ["reporter", "BV1tU4y1g7pc-16", 60],
  ["friends", "BV1pf4y1p7Bt-64", 40], ["city", "BV1SK411M7ts-16", 60]
];
const clips = windows ? Object.keys(labels).map(key => [key]) : dialogue ? dialogueClips : extra ? extraClips : [
  ["A", "BV1FyHn6JE86-64", 30], ["B", "BV1mAam6tEL8-64", 152],
  ["C", "BV1sPqDBVEeq-64", 152], ["D", "BV1yf4y1k7mN-16", 32],
  ["a360", "BV1FyHn6JE86-16", 30], ["b360", "BV1mAam6tEL8-16", 152]
];
async function bundle(contents) {
  const result = await build({
    stdin: { contents, resolveDir: join(REPO_ROOT, "apps/extension/src") },
    bundle: true, format: "esm", write: false, target: "chrome120"
  });
  return result.outputFiles[0].contents;
}
const registry = await bundle('export * from "./asr/offline-model-registry.ts";');
const { SENSEVOICE_SMALL_INT8_SPEC, OCR_MODEL_SPEC } = await import(
  "data:text/javascript;base64," + Buffer.from(registry).toString("base64")
);
const files = new Map([
  ["", "<!doctype html><title>Fusion</title>"],
  ["scan.mjs", await bundle(`
    export { AudioBufferSink, BufferSource, Input, MP4, VideoSampleSink } from "mediabunny";
    export { scanOcr } from "./ocr/engine.ts";
    export { createOnnxRuntimeManager } from "./asr/onnx-runtime-manager.ts";
    export { createSenseVoiceEngine } from "./asr/sensevoice-engine.ts";
    export { createSileroVadRunner } from "./asr/silero-vad.ts";
    export { VAD_FRAME_SEC } from "@biliscript/core/asr/vad-segmenter";
    export { reviewWindows } from "@biliscript/core/subtitle/speech-review";
    export { buildChunkPlan } from "@biliscript/core/asr/chunker";
    export { streamAsrAudioChunks } from "@biliscript/core/asr/vad-pipeline";
    export { mergeChunkResults } from "@biliscript/core/asr/pipeline";
  `)],
  ["alphabet", await readFile(join(data, "baseline/tiny.json"))],
  ...loadModelFiles(join(data, "input"), OCR_MODEL_SPEC),
  ...loadModelFiles(model, SENSEVOICE_SMALL_INT8_SPEC)
]);
for (const name of ["ort.wasm.bundle.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  files.set(name, await readFile(join(REPO_ROOT, "dist/entry/ort", name)));
}

if (dialogue || windows) files.set("silero", await readFile(join(REPO_ROOT, "vendor/silero_vad.onnx")));

function createTranscriber(api, runtime, pcm, bytes) {
  const engine = api.createSenseVoiceEngine({
    store: {
      getStatus: async () => ({ installed: true }),
      readFileBytes: (_, name) => bytes(name),
      readFileText: async (_, name) => (await fetch(name)).text()
    },
    runtimeManager: runtime
  });
  return async function transcribe(fromSec, toSec, slicing = {
    mode: "fixed", plan: api.buildChunkPlan("builtin-offline"), allowSilentWindow: true
  }) {
    const records = [];
    const tokens = [];
    const stream = await api.streamAsrAudioChunks([pcm.subarray(fromSec * 16000, toSec * 16000)], {
      ...slicing, skipWavEncode: true, decodeSegment: async data => data,
      async onChunk({ index, startSec, durationSec, overlapLeadSec, pcm16k }) {
        startSec += fromSec;
        const { text, segments, tokens: decoded } = await engine.transcribeChunk(pcm16k, { language: "auto" });
        records.push({
          index, startSec, durationSec, overlapLeadSec,
          result: { text, segments: segments.map(({ from, to, content }) => ({ start: from, end: to, text: content })) }
        });
        const seam = startSec + overlapLeadSec / 2;
        while (tokens.length && tokens.at(-1).from >= seam) tokens.pop();
        for (const token of decoded) {
          const from = startSec + token.startSec;
          if (from >= seam && from < toSec) tokens.push({
            from, to: Math.min(startSec + token.endSec, toSec),
            content: (token.hasLeadingBoundary ? " " : "") + token.text
          });
        }
      }
    });
    if (stream.skippedSegments || records.length !== stream.totalChunks ||
        (slicing.mode === "vad" && stream.vadBackend !== "silero") ||
        Math.abs(stream.totalDurationSec - (toSec - fromSec)) > 0.001) {
      throw Error("切片未覆盖音轨，请检查转写记录。");
    }
    return {
      fromSec, toSec, asr: api.mergeChunkResults(records), tokens, chunks: records.map(({ result, ...chunk }) => chunk)
    };
  };
}

async function maskedWindows(api, runtime, bytes, createTranscriber) {
  const { duration, ocr, indices } = await (await fetch("/intervals")).json();
  const pcm = new Float32Array((await bytes("/pcm")).buffer);
  if (pcm.length !== duration * 16000) throw Error("原始 PCM 长度不符");
  const transcribe = createTranscriber(api, runtime, pcm, bytes);
  const runner = api.createSileroVadRunner({ runtimeManager: runtime, loadModelBytes: () => bytes("/silero") });
  const plan = { mode: "vad", mergeShortChunks: true, createScorer: () => runner.createScorer() };
  const results = {};
  const pool = [];
  const lookup = new Map();
  for (const index of indices) {
    const ranges = api.reviewWindows(ocr.filter((_, i) => i !== index), duration, "gaps");
    const ids = [];
    for (const { from, to } of ranges) {
      const key = from + "-" + to;
      if (!lookup.has(key)) {
        const fixed = await transcribe(from, to);
        const sliced = await transcribe(from, to, plan);
        lookup.set(key, pool.length);
        pool.push({ from, to, fixed: fixed.tokens, sliced: sliced.tokens });
      }
      ids.push(lookup.get(key));
    }
    results[index] = ids;
  }
  await runner.release();
  return { results, pool };
}

async function scan(duration, extra, dialogue, createTranscriber, masked) {
  const api = await import("/scan.mjs");
  const bytes = async name => new Uint8Array(await (await fetch(name)).arrayBuffer());
  const runtime = api.createOnnxRuntimeManager({
    ortLoader: () => import("/ort.wasm.bundle.min.mjs"), getWasmPaths: () => location.origin + "/"
  });
  const input = masked ? null : new api.Input({ source: new api.BufferSource(await bytes("/video")), formats: [api.MP4] });
  try {
    if (masked) return await masked(api, runtime, bytes, createTranscriber);
    const track = await input.getPrimaryVideoTrack();
    const first = await track.getFirstTimestamp();
    const video = new api.VideoSampleSink(track);
    const audio = new api.AudioBufferSink(await input.getPrimaryAudioTrack());
    const context = new OfflineAudioContext(1, 16000 * duration, 16000);
    let end = 0;
    for await (const { buffer, timestamp } of audio.buffers(0, duration)) {
      if (Math.abs(timestamp - end) > (end === 0 ? 0.1 : 0.001)) throw Error("音轨时间不连续，请检查样片。");
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(timestamp);
      end = timestamp + buffer.duration;
    }
    if (end < duration - 0.001) throw Error("音轨未覆盖评测区间，请检查样片。");
    const pcm = (await context.startRendering()).getChannelData(0);
    if (dialogue) globalThis.audio16k = pcm;
    const choices = [];
    const ocr = await api.scanOcr({
      runtime, duration, target: "detect", signal: new AbortController().signal,
      model: {
        detector: await bytes("/det.onnx"), recognizer: await bytes("/tiny.onnx"),
        alphabet: await (await fetch("/alphabet")).json()
      },
      async read(times, visit) {
        let i = 0;
        for await (const sample of video.samplesAtTimestamps(times.map(t => Math.max(first, t)))) {
          if (!sample) throw Error("视频未覆盖评测区间，请检查样片。");
          const frame = sample.toVideoFrame();
          try {
            await visit(frame, times[i++]);
          } finally {
            frame.close();
            sample.close();
          }
        }
      },
      async choose(from, to) { choices.push({ from, to }); return null; },
      preview() {}, progress() {}
    });

    const transcribe = createTranscriber(api, runtime, pcm, bytes);

    const started = performance.now();
    const full = await transcribe(0, duration);
    const fixedMs = performance.now() - started;
    let vad;
    if (dialogue) {
      const runner = api.createSileroVadRunner({ runtimeManager: runtime, loadModelBytes: () => bytes("/silero") });
      const scores = [];
      const before = performance.now();
      const sliced = await transcribe(0, duration, {
        mode: "vad", mergeShortChunks: true,
        async createScorer() {
          const scorer = await runner.createScorer();
          return {
            ...scorer,
            async scoreFrame(frame) {
              const value = await scorer.scoreFrame(frame);
              scores.push(value);
              return value;
            }
          };
        }
      });
      if (scores.length !== Math.ceil(duration / api.VAD_FRAME_SEC)) throw Error("VAD 帧数与时长不符");
      vad = { ...sliced, scores, step: api.VAD_FRAME_SEC, ms: performance.now() - before, fixedMs };
      await runner.release();
    }
    const partial = [];
    if (ocr?.length && !extra && !dialogue) {
      for (const minimum of [0.5, 1.5, 2.5]) {
        const windows = [];
        for (let i = 0; i <= ocr.length; i++) {
          const from = ocr[i - 1]?.to ?? 0;
          const to = ocr[i]?.from ?? duration;
          if (to - from < minimum) continue;
          const start = Math.max(0, from - 3);
          const end = Math.min(duration, to + 3);
          const last = windows.at(-1);
          if (last && last.to >= start) last.to = end;
          else windows.push({ from: start, to: end });
        }
        const runs = [];
        for (const window of windows) runs.push(await transcribe(window.from, window.to));
        partial.push({ minimum, runs });
      }
    }
    const gaps = [];
    for (const window of api.reviewWindows(ocr ?? [], duration, "gaps")) {
      gaps.push(await transcribe(window.from, window.to));
    }
    return { duration, runtime: runtime.getWasmRuntimeInfo(), choices, ocr: ocr ?? [], ...full, partial, gaps, vad };
  } finally {
    input?.dispose();
    await runtime.releaseAll();
  }
}

await mkdir(out, { recursive: true });
console.log(out);
const server = createServer((req, res) => {
  const body = files.get(req.url.slice(1));
  if (!body) return res.writeHead(404).end();
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  if (req.url.endsWith(".mjs")) res.setHeader("Content-Type", "text/javascript");
  if (req.url.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
  res.end(body);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  await withBrowser({ headless: true, loadExtension: false }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    await cdp.send("Page.navigate", { url: "http://127.0.0.1:" + server.address().port });
    await waitFor("评测页", () => cdp.evaluate('document.title === "Fusion"'));
    for (const [key, source, duration, folder] of clips) {
      if (windows) {
        if (!dialogueClips.some(([name]) => key === name)) throw Error("未知样片 " + key);
        const dir = process.argv.slice(5).find(d => existsSync(join(d, key + ".f32")));
        if (!dir) throw Error("缺少 " + key + ".f32");
        const record = JSON.parse(await readFile(join(dir, key + ".json"), "utf8"));
        const { duration, ocr, sha256 } = record;
        const { truth } = labels[key];
        if (key !== record.key || sha256 !== labels[key].sha256 || truth.length !== ocr.length) throw Error("标注不匹配 " + key);
        const indices = ocr.flatMap((l, i) => truth[i] && l.to - l.from <= 1.5 ? [i] : []);
        files.set("pcm", await readFile(join(dir, key + ".f32")));
        files.set("intervals", Buffer.from(JSON.stringify({ duration, ocr, indices })));
        const rerun = await cdp.evaluate(`(${scan})(${duration},false,false,${createTranscriber},${maskedWindows})`, { timeoutMs: 300000 });
        await writeFile(join(out, key + ".json"), JSON.stringify({ ...record, rerun }), { flag: "wx" });
        console.log(key, indices.length, rerun.pool.length);
        continue;
      }
      if (dialogue && process.argv[4] && !process.argv.slice(4).includes(key)) continue;
      const video = await readFile(join(data, folder ?? (dialogue ? "../fusion/dialogue" : extra ? "../fusion/extra" : "input"), source + ".mp4"));
      files.set("video", video);
      const sha256 = createHash("sha256").update(video).digest("hex");
      const result = await cdp.evaluate(`(${scan})(${duration},${extra},${dialogue},${createTranscriber})`, { timeoutMs: 180000 });
      if (dialogue) {
        const pcm = await cdp.evaluate(`new Uint8Array(audio16k.buffer).toBase64()`);
        await writeFile(join(out, key + ".f32"), Buffer.from(pcm, "base64"), { flag: "wx" });
      }
      const record = { key, source, sha256, browser: ctx.browser.version.Browser, ...result };
      await writeFile(join(out, key + ".json"), JSON.stringify(record, null, 2), { flag: "wx" });
      console.log(key, { ocr: result.ocr.length, asr: result.asr.length, tokens: result.tokens.length, choices: result.choices });
    }
  });
} finally {
  server.close();
  server.closeAllConnections();
}
