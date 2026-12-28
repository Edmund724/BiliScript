import { build } from "esbuild";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { buildRichMedia } from "../android/scripts/build-rich-media.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");
const data = resolve(import.meta.dirname, "sample");
await mkdir(data, { recursive: true });
await copyFile(resolve(root, "assets/store/logo-300.png"), resolve(data, "logo.png"));
await copyFile(resolve(root, "packages/core/src/shared/reading-font.json"), resolve(data, "reading-font.json"));
for (const name of ["MiSans-LICENSE.pdf", "sample-15.webp", "sample-20.webp"]) {
  await copyFile(resolve(root, "packages/reader/assets/reading-font", name), resolve(data, name));
}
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
const aboutModule = resolve(import.meta.dirname, "build/about.mjs");
await build({
  absWorkingDir: android, entryPoints: ["@biliscript/core/shared/about"], outfile: aboutModule,
  platform: "node", format: "esm", bundle: true
});
const { getAboutPayload } = await import(pathToFileURL(aboutModule).href);
await writeFile(resolve(data, "about.json"), JSON.stringify(getAboutPayload("ios")));

const search = JSON.parse(await readFile(resolve(root, "packages/core/src/settings/search-index.json"), "utf8"));
const subtitleExportEntries = new Map([
  ["subtitle.exportIncludeDate", { section: "subtitle" }],
  ["subtitle.includeTimestamp", { section: "subtitle", title: "纯文本字幕保留时间戳" }]
]);
const anchoredSettingIds = new Set([
  "ai.addProvider", "ai.costGuard", "asr.addProvider", "asr.defaultProvider", "asr.language",
  "appearance.theme", "appearance.palette", "appearance.fontSizeScale",
  "appearance.readingFont", "tts.platform", "tts.voice", "tts.rate", "tts.volume", "tts.preview", "tts.addProvider",
  "overview.videoOpenMode", "overview.summaryMode", "overview.autoGenerate", "overview.includeComments", "overview.includeDanmaku",
  "chat.autoGenerateQuestions", "chat.followUpMode", "chat.sendOnEnter",
  "search.enabled", "search.defaultProvider", "search.allowPaid", "search.addProvider",
  "subtitle.translateSource", "subtitle.translateModel", "subtitle.targetLang", "subtitle.exportFormat",
  ...subtitleExportEntries.keys(),
  "storage.cacheMax", "storage.chatHistoryMax", "storage.clearCache",
  "backup.share", "backup.saveLocal", "backup.import", "transfer.receive", "about.copyVersion", "about.license"
]);
const items = search.items.filter(item => anchoredSettingIds.has(item.id)).map(({ platforms, ...item }) => {
  const meta = subtitleExportEntries.get(item.id) ?? platforms.android;
  if (!meta?.section || meta.capability) throw new Error(`请核对 iOS 设置入口 ${item.id}`);
  const ios = item.id === "storage.chatHistoryMax" ? { ...meta, title: "普通对话保留上限" } : meta;
  return { ...item, platforms: { ios } };
});
if (items.length !== anchoredSettingIds.size) throw new Error("iOS 设置索引缺少条目");
await writeFile(resolve(data, "settings-search-index.json"), JSON.stringify({ version: search.version, items }));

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
