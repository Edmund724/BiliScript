import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { loadAishell, loadModelFiles } from "../common.mjs";

const root = resolve(import.meta.dirname, "../../..");
const model = process.argv[2];
if (!model) throw new Error("请传入扩展 SenseVoice 模型目录。");
const dir = join(root, "eval/out/android-asr/assets");
const { reference, pcm, dataset } = loadAishell();
const registry = buildSync({
  entryPoints: [join(root, "apps/extension/src/asr/offline-model-registry.ts")],
  bundle: true, write: false, platform: "node", format: "esm"
});
const { SENSEVOICE_SMALL_INT8_SPEC: spec } = await import("data:text/javascript;base64," +
  Buffer.from(registry.outputFiles[0].contents).toString("base64"));
mkdirSync(dir, { recursive: true });
for (const [name, bytes] of loadModelFiles(model, spec)) writeFileSync(join(dir, name), bytes);
writeFileSync(join(dir, "speech.pcm"), pcm);
const clips = JSON.parse(reference);
const sizes = clips.map(clip => clip.samples);
const continuous = [...Map.groupBy(clips, clip => clip.speaker).values()]
  .map(group => group.reduce((n, clip) => n + clip.samples, 0));
writeFileSync(join(dir, "groups.json"), JSON.stringify({
  dataset, model: spec.files.find(file => file.name === "model_quant.onnx").sha256, single: sizes, continuous
}));
buildSync({
  entryPoints: [join(import.meta.dirname, "worker.mjs")],
  bundle: true, platform: "neutral", format: "iife", target: "es2022",
  outfile: join(dir, "evaluate.js")
});
console.log({ dataset, samples: pcm.length / 2, clips: sizes.length, speakers: continuous.length });
