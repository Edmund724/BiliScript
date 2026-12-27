import { build } from "esbuild";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const data = resolve(import.meta.dirname, "sample");
await mkdir(data, { recursive: true });
await copyFile(resolve(root, "assets/store/logo-300.png"), resolve(data, "logo.png"));
const android = resolve(root, "apps/android");
await copyFile(
  resolve(android, "native/app/src/main/resources/META-INF/provider_icons_license.txt"),
  resolve(data, "provider_icons_license.txt")
);
const worker = (await build({
  absWorkingDir: android, bundle: true,
  stdin: {
    resolveDir: android,
    contents: `
      import "./src/core-worker/index.ts";
      import { encodeWavBytes } from "@biliscript/core/asr/wav-encode";
      globalThis.__encodeWav = (bytes, rate) =>
        encodeWavBytes(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), rate);
    `
  },
  platform: "neutral", format: "iife", target: "es2022", write: false
})).outputFiles[0];
await writeFile(resolve(data, "biliscript-core.js"), worker.contents);
for (const name of ["meta.json", "bundles.json", "bodies.json", "search-expectations.json"]) {
  await copyFile(resolve(root, "tests/fixtures/bilibili/bilingual-walkthrough", name), resolve(data, name));
}
