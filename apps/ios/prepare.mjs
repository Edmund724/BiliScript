import { build } from "esbuild";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const data = resolve(import.meta.dirname, "sample");
await mkdir(data, { recursive: true });
await copyFile(resolve(root, "assets/store/logo-300.png"), resolve(data, "logo.png"));
const android = resolve(root, "apps/android");
const worker = (await build({
  absWorkingDir: android, entryPoints: ["src/core-worker/index.ts"], bundle: true,
  platform: "neutral", format: "iife", target: "es2022", write: false
})).outputFiles[0];
await writeFile(resolve(data, "biliscript-core.js"), worker.contents);
for (const name of ["meta.json", "bundles.json", "bodies.json", "search-expectations.json"]) {
  await copyFile(resolve(root, "tests/fixtures/bilibili/bilingual-walkthrough", name), resolve(data, name));
}
