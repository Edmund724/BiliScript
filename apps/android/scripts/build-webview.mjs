import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { build } from "esbuild";
import config from "../capacitor.config.ts";
import { checkWebView } from "./check-webview.mjs";

const root = resolve(import.meta.dirname, "..");
const outdir = resolve(root, config.webDir);
const assets = dirname(outdir);
const html = await readFile(resolve(root, "index.html"), "utf8");
const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts"],
  tsconfig: "tsconfig.webview.json",
  outdir,
  bundle: true,
  format: "esm",
  splitting: true,
  target: "es2022",
  minify: true,
  metafile: true,
  write: false
});

checkWebView(result, html);
await mkdir(outdir, { recursive: true });
const files = new Map(result.outputFiles.map(file => [file.path, file.contents]));
files.set(resolve(outdir, "index.html"), html);
files.set(resolve(outdir, "cordova.js"), "");
files.set(resolve(outdir, "cordova_plugins.js"), "");
files.set(resolve(assets, "capacitor.config.json"), JSON.stringify(config));
files.set(resolve(assets, "capacitor.plugins.json"), "[]");

for (const name of await readdir(outdir)) {
  const path = resolve(outdir, name);
  if (/-[A-Z0-9]{8}\.js$/.test(name) && !files.has(path)) await unlink(path);
}
await Promise.all([...files].map(([path, data]) => writeFile(path, data)));
console.log(`WebView 已检查 ${Object.keys(result.metafile.inputs).length} 个输入模块、${result.outputFiles.length} 个打包产物。`);
