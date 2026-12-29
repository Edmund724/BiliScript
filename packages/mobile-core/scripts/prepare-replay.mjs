import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildCoreWorker } from "./build-core-worker.mjs";

const root = resolve(import.meta.dirname, "../../..");

export async function buildReplayWorker() {
  return (await buildCoreWorker({
    write: false,
    extraContents: `
      import { encodeWavBytes } from "@biliscript/core/asr/wav-encode";
      globalThis.__encodeWav = (bytes, rate) =>
        encodeWavBytes(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), rate);
    `
  })).outputFiles[0];
}

export async function prepareReplay(data) {
  await mkdir(data, { recursive: true });
  await copyFile(resolve(root, "assets/store/logo-300.png"), resolve(data, "logo.png"));
  const worker = await buildReplayWorker();
  await writeFile(resolve(data, "biliscript-core.js"), worker.contents);
  for (const name of ["meta.json", "bundles.json", "bodies.json", "search-expectations.json"]) {
    await copyFile(resolve(root, "tests/fixtures/bilibili/bilingual-walkthrough", name), resolve(data, name));
  }
}
