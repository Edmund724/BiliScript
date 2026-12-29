import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { build } from "esbuild";
import { buildReplayScenario, buildReplayWorker } from "../../packages/mobile-core/scripts/prepare-replay.mjs";
import { prepareJsvmRegex } from "./replay/unicode-regex.mjs";

const worker = await prepareJsvmRegex((await buildReplayWorker()).text);
const scenario = await buildReplayScenario(worker);
const network = await build({
  absWorkingDir: import.meta.dirname, entryPoints: ["replay/network.mjs"],
  platform: "neutral", target: "es2022", format: "iife", bundle: true, write: false
});
const out = resolve(import.meta.dirname, "arkui/entry/src/main/resources/rawfile");
await mkdir(out, { recursive: true });
for (const [filename, source] of [["biliscript-core.js", worker], ["replay.js", scenario], ["network.js", network.outputFiles[0].text]]) {
  new Script(source, { filename });
  await writeFile(resolve(out, filename), source);
}
