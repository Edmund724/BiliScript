import { build } from "esbuild";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { buildRichMedia } from "../android/scripts/build-rich-media.mjs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const data = resolve(import.meta.dirname, "sample");
await mkdir(data, { recursive: true });
await copyFile(resolve(root, "assets/store/logo-300.png"), resolve(data, "logo.png"));
const android = resolve(root, "apps/android");
for (const name of ["provider_icons_license.txt", "compose_latex_license.txt"]) {
  await copyFile(resolve(android, "native/app/src/main/resources/META-INF", name), resolve(data, name));
}
const { result } = await buildRichMedia({ write: false });
const styles = await readFile(resolve(android, "src/rich-media/styles.css"), "utf8");
const page = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${styles}</style></head><body><main id="stage" aria-live="off"></main></body></html>`;
await writeFile(resolve(data, "rich-media.html"), page);
await writeFile(resolve(data, "rich-media.js"), result.outputFiles[0].contents);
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
