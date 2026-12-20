import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const input = join(root, "eval/audio/aishell-1");
const model = process.argv[2];
if (!model) throw new Error("请传入 SenseVoice 模型目录，详见 eval/asr/README.md。");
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

async function measure(clips) {
  const records = [];
  let done, error;
  const decode = api.createAsrDecodeSession({
    loadRuntimeConfig: async () => ({ providers: [provider], activeAsrProviderId: provider.id }),
    loadOfflineRuntime: async () => runtime,
    async *openAudioSource() {
      for (const clip of clips) yield { segment: clip.bytes };
    },
    createAudioDecoder: () => ({
      decode: async bytes => Float32Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2), n => n / 32768),
      close() {}
    }),
    onTaskTerminal() {}
  });
  const start = performance.now();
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
  const lines = api.mergeChunkResults(records);
  const ms = performance.now() - start;
  const expected = clips.map(c => c.text).join("");
  const actual = lines.map(line => line.content).join("");
  const chars = characters(expected);
  const seconds = clips.reduce((sum, c) => sum + c.samples, 0) / 16000;
  return {
    ids: clips.map(c => c.id), seconds, ms, expected, actual,
    chars: chars.length, errors: distance(chars, characters(actual)),
    chunks: records.map(({ startSec, durationSec, overlapLeadSec }) => ({ startSec, durationSec, overlapLeadSec })),
    lines
  };
}

async function evaluate(groups) {
  const results = [];
  for (const group of groups) results.push(await measure(group));
  const sum = key => results.reduce((total, r) => total + r[key], 0);
  const summary = {
    count: results.length, exact: results.filter(r => !r.errors).length,
    chars: sum("chars"), errors: sum("errors"), cer: sum("errors") / sum("chars"),
    chunks: results.reduce((n, r) => n + r.chunks.length, 0),
    seconds: sum("seconds"), ms: sum("ms"), rtf: sum("ms") / (1000 * sum("seconds"))
  };
  return { summary, results };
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
  await runtime.resolveEngine(spec.id).warmUp();
  report.loadMs = performance.now() - start;
  await measure([clips[0]]);
  report.single = await evaluate(clips.map(clip => [clip]));
  report.continuous = await evaluate(speakers.values());
} finally {
  await manager.releaseAll();
}
const out = join(root, "eval/out/asr");
mkdirSync(out, { recursive: true });
const target = join(out, new Date().toISOString().replaceAll(":", "-") + ".json");
writeFileSync(target, JSON.stringify(report, null, 2), { flag: "wx" });
console.log({ target, loadMs: report.loadMs, single: report.single.summary, continuous: report.continuous.summary });
