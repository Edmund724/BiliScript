import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Script, createContext } from "node:vm";
import { buildReplayWorker } from "../../packages/mobile-core/scripts/prepare-replay.mjs";
import { prepareJsvmRegex } from "./replay/unicode-regex.mjs";

const [host, worker] = await Promise.all([
  build({
    absWorkingDir: import.meta.dirname, entryPoints: ["replay/scenario.mjs"],
    platform: "neutral", target: "es2022", format: "iife", bundle: true, write: false
  }),
  buildReplayWorker()
]);
const program = await prepareJsvmRegex(host.outputFiles[0].text + "\n" + worker.text);
const batch = createHash("sha256").update(program).digest("hex").slice(0, 16);
const source = `globalThis.__replayBatch = "${batch}";\n` + program;

const script = new Script(source);
function start(kind, round) {
  const context = createContext({
    __winterSegments(input, locale, granularity) {
      const parts = new Intl.Segmenter(locale, { granularity }).segment(input);
      const boundaries = [];
      for (const { index, segment, isWordLike } of parts) boundaries.push(index + segment.length, !!isWordLike);
      return JSON.stringify(boundaries);
    }
  }, { microtaskMode: "afterEvaluate" });
  const run = code => new Script(code).runInContext(context, { timeout: 10000 });
  run("globalThis.__nativeEcho = bytes => bytes.slice()");
  script.runInContext(context, { timeout: 10000 });
  run("startReplay('" + kind + "', " + round + ")");
  return { id: kind + "-" + round, run };
}
for (const { id, run } of [start("video", 1), start("general", 1), start("video", 2)]) {
  let status = "pending";
  for (let i = 0; i < 100 && status === "pending"; i++) status = run("replayStatus()");
  if (!status.startsWith("ok id=" + id + " ")) throw new Error(id + " 回放失败，" + status);
  console.log("Node " + status);
}

const out = resolve(import.meta.dirname, "arkui/entry/src/main/resources/rawfile");
await mkdir(out, { recursive: true });
await writeFile(resolve(out, "replay.js"), source);
