import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const input = join(root, "eval/audio/aishell-1");
const model = process.argv[2];
const compare = process.argv[3] === "--compare";
if (!model || process.argv.length !== (compare ? 4 : 3)) {
  throw new Error("请传入 SenseVoice 模型目录，末尾可加 --compare，详见 eval/asr/README.md。");
}
const reference = readFileSync(join(input, "reference.json"));
const pcm = readFileSync(join(input, "speech.pcm"));
const dataset = createHash("sha256").update(reference).update(pcm).digest("hex");
if (dataset !== "7a62634db2db77470f5937822f8a975c29a47a265109dae3151a2f04c656d70d") {
  throw new Error("AISHELL-1 标注或音频与基线不符，请检查 eval/audio/aishell-1 并重新准备语料。");
}

const bundle = buildSync({
  stdin: {
    resolveDir: join(root, "apps/extension/src"),
    contents: `
      export { createAsrDecodeSession } from "./entry/offscreen-asr-session.ts";
      export { createOffscreenOfflineAsrRuntime } from "./asr/offscreen-offline-asr-runtime.ts";
      export { createOnnxRuntimeManager } from "./asr/onnx-runtime-manager.ts";
      export { createSileroVadRunner } from "./asr/silero-vad.ts";
      export { buildChunkPlan } from "@biliscript/core/asr/chunker";
      export { streamAsrAudioChunks } from "@biliscript/core/asr/vad-pipeline";
      export { SENSEVOICE_SMALL_INT8_SPEC } from "./asr/offline-model-registry.ts";
      export { normalizeAsrProviderFields } from "@biliscript/core/asr/asr-provider-normalize";
      export { mergeChunkResults } from "@biliscript/core/asr/pipeline";
    `
  },
  bundle: true, write: false, platform: "node", format: "esm"
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const spec = api.SENSEVOICE_SMALL_INT8_SPEC;
const files = new Map();
for (const { name, sha256 } of spec.files) {
  const bytes = readFileSync(join(model, name));
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`模型文件 ${name} 校验失败，请使用扩展登记的模型。`);
  }
  files.set(name, bytes);
}

const fromExtension = createRequire(join(root, "apps/extension/package.json"));
const ort = fromExtension("onnxruntime-web/wasm");
const wasm = new URL(".", pathToFileURL(fromExtension.resolve("onnxruntime-web/wasm")));
const manager = api.createOnnxRuntimeManager({ ortLoader: async () => ort, getWasmPaths: () => wasm.href });
const runtime = api.createOffscreenOfflineAsrRuntime({
  runtimeManager: manager,
  withTask: run => run(),
  store: {
    getStatus: async () => ({ modelId: spec.id, installed: true, installedBytes: spec.totalBytes, totalBytes: spec.totalBytes }),
    readFileBytes: async (_, name) => files.get(name),
    readFileText: async (_, name) => files.get(name).toString("utf8")
  }
});
const provider = { id: spec.id, ...api.normalizeAsrProviderFields({ type: "builtin-offline" }) };
const engine = runtime.resolveEngine(spec.id);
const decodePcm = async bytes =>
  Float32Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2), n => n / 32768);

function characters(text) {
  return Array.from(text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
}

function distance(reference, hypothesis) {
  const row = Array.from({ length: hypothesis.length + 1 }, (_, i) => i);
  for (let i = 1; i <= reference.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= hypothesis.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + Number(reference[i - 1] !== hypothesis[j - 1]));
      diagonal = above;
    }
  }
  return row.at(-1);
}

async function decodeSession(clips) {
  const records = [];
  let done, error;
  const decode = api.createAsrDecodeSession({
    loadRuntimeConfig: async () => ({ providers: [provider], activeAsrProviderId: provider.id }),
    loadOfflineRuntime: async () => runtime,
    async *openAudioSource() {
      for (const clip of clips) yield { segment: clip.bytes };
    },
    createAudioDecoder: () => ({
      decode: decodePcm,
      close() {}
    }),
    onTaskTerminal() {}
  });
  await decode({ sourceMode: "stream", trigger: "manual" }, {
    onDisconnect: { addListener() {}, removeListener() {} },
    postMessage(message) {
      if (message.type === "chunk-result") records.push(message);
      if (message.type === "done") done = message;
      if (message.type === "error") error = message.error;
    }
  });
  if (error || !done || done.failedChunks || done.skippedSegments || records.length !== done.totalChunks) {
    throw new Error(`${clips[0].id} 转写不完整：${error || JSON.stringify(done)}`);
  }
  return records;
}

async function decodeSlices(clips, slicing) {
  const records = [];
  const stream = await api.streamAsrAudioChunks(clips.map(c => c.bytes), {
    ...slicing, skipWavEncode: true, decodeSegment: decodePcm,
    async onChunk({ index, startSec, durationSec, overlapLeadSec, pcm16k }) {
      const { text, segments } = await engine.transcribeChunk(pcm16k, { language: "auto" });
      records.push({
        index, startSec, durationSec, overlapLeadSec,
        result: { text, segments: segments.map(({ from, to, content }) => ({ start: from, end: to, text: content })) }
      });
    }
  });
  if (stream.skippedSegments || stream.totalChunks !== records.length ||
      (slicing.mode === "vad" && stream.vadBackend !== "silero")) {
    throw new Error(`语音切片异常：${JSON.stringify(stream)}`);
  }
  return records;
}

async function measure(clips, slicing) {
  const start = performance.now();
  const records = slicing ? await decodeSlices(clips, slicing) : await decodeSession(clips);
  const lines = api.mergeChunkResults(records);
  const ms = performance.now() - start;
  const expected = clips.map(c => c.text).join("");
  const actual = lines.map(line => line.content).join("");
  const chars = characters(expected);
  let samples = 0;
  const emptyClips = [];
  let startsInSilence = 0;
  let punctuationInSilence = 0;
  for (const clip of clips) {
    const from = samples / 16000;
    samples += clip.samples;
    const to = samples / 16000;
    if (clip.id) {
      if (!lines.some(l => l.to > from && l.from < to && characters(l.content).length)) emptyClips.push(clip.id);
      continue;
    }
    const inGap = lines.filter(l => l.from >= from && l.from < to);
    startsInSilence += inGap.length;
    punctuationInSilence += inGap.filter(l => !characters(l.content).length).length;
  }
  return {
    ids: clips.filter(c => c.id).map(c => c.id), seconds: samples / 16000, ms, expected, actual,
    inputSeconds: records.reduce((sum, r) => sum + r.durationSec, 0), emptyClips, startsInSilence, punctuationInSilence,
    chars: chars.length, errors: distance(chars, characters(actual)),
    chunks: records.map(({ startSec, durationSec, overlapLeadSec }) => ({ startSec, durationSec, overlapLeadSec })),
    lines
  };
}

function summarize(results) {
  const sum = key => results.reduce((total, r) => total + r[key], 0);
  const summary = {
    count: results.length, exact: results.filter(r => !r.errors).length,
    chars: sum("chars"), errors: sum("errors"), cer: sum("errors") / sum("chars"),
    chunks: results.reduce((n, r) => n + r.chunks.length, 0),
    inputSeconds: sum("inputSeconds"), startsInSilence: sum("startsInSilence"), punctuationInSilence: sum("punctuationInSilence"),
    emptyClips: results.reduce((n, r) => n + r.emptyClips.length, 0),
    seconds: sum("seconds"), ms: sum("ms"), rtf: sum("ms") / (1000 * sum("seconds"))
  };
  return { summary, results };
}

async function evaluate(groups) {
  const results = [];
  for (const group of groups) results.push(await measure(group));
  return summarize(results);
}

async function compareSlicing(groups, runner) {
  const fixed = { mode: "fixed", plan: api.buildChunkPlan(provider.type) };
  const silero = { mode: "vad", createScorer: () => runner.createScorer(), mergeShortChunks: true };
  const rows = { fixed: [], silero: [] };
  for (const group of groups) {
    const order = rows.fixed.length % 2 ? { silero, fixed } : { fixed, silero };
    for (const [key, slicing] of Object.entries(order)) rows[key].push(await measure(group, slicing));
  }
  return { fixed: summarize(rows.fixed), silero: summarize(rows.silero) };
}

let offset = 0;
const clips = JSON.parse(reference).map(label => {
  const bytes = pcm.subarray(offset, offset + label.samples * 2);
  offset += bytes.length;
  return { ...label, bytes };
});
const speakers = Map.groupBy(clips, clip => clip.speaker);
const report = {
  dataset, model: spec.id, files: spec.files, node: process.version, ort: ort.env.versions.web,
  ...manager.getWasmRuntimeInfo()
};
try {
  const start = performance.now();
  await engine.warmUp();
  report.loadMs = performance.now() - start;
  await measure([clips[0]]);
  const single = clips.map(clip => [clip]);
  if (compare) {
    const vad = readFileSync(join(root, "vendor/silero_vad.onnx"));
    report.sileroSha256 = createHash("sha256").update(vad).digest("hex");
    const runner = api.createSileroVadRunner({ runtimeManager: manager, loadModelBytes: async () => vad });
    const begin = performance.now();
    const scorer = await runner.createScorer();
    await scorer.dispose();
    report.vadLoadMs = performance.now() - begin;
    await compareSlicing([single[0]], runner);
    report.gapSeconds = 5;
    const samples = report.gapSeconds * 16000;
    const gap = { bytes: Buffer.alloc(samples * 2), samples, text: "" };
    const continuous = [...speakers.values()];
    const spaced = continuous.map(group => group.flatMap((clip, i) => i ? [gap, clip] : [clip]));
    for (const [key, groups] of Object.entries({ single, continuous, spaced })) {
      const pair = await compareSlicing(groups, runner);
      report[key] = pair;
      console.log(key, { fixed: pair.fixed.summary, silero: pair.silero.summary });
    }
  } else {
    report.single = await evaluate(single);
    report.continuous = await evaluate(speakers.values());
    console.log({ single: report.single.summary, continuous: report.continuous.summary });
  }
} finally {
  await manager.releaseAll();
}
const out = join(root, "eval/out/asr");
mkdirSync(out, { recursive: true });
const target = join(out, new Date().toISOString().replaceAll(":", "-") + ".json");
writeFileSync(target, JSON.stringify(report, null, 2), { flag: "wx" });
console.log({ target, loadMs: report.loadMs, vadLoadMs: report.vadLoadMs });
