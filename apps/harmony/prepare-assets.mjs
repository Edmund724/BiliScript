import { copyFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { prepareSettingsAssets } from "../../packages/mobile-core/scripts/prepare-assets.mjs";

const raw = resolve(import.meta.dirname, "arkui/entry/src/main/resources/rawfile");
const packages = resolve(import.meta.dirname, "../../packages");
await prepareSettingsAssets("harmony", raw);
await copyFile(resolve(packages, "core/src/shared/reading-font.json"), resolve(raw, "reading-font.json"));
for (const name of ["sample-15.webp", "sample-20.webp"]) {
  await copyFile(resolve(packages, "reader/assets/reading-font", name), resolve(raw, name));
}

const anchors = new Set([
  "ai.addProvider", "ai.costGuard", "asr.addProvider", "asr.defaultProvider", "asr.language",
  "tts.platform", "tts.voice", "tts.rate", "tts.volume", "tts.preview", "tts.addProvider",
  "appearance.theme", "appearance.palette", "appearance.fontSizeScale", "appearance.readingFont",
  "overview.videoOpenMode", "subtitle.exportFormat", "subtitle.exportIncludeDate", "subtitle.includeTimestamp",
  "backup.share", "backup.saveLocal", "transfer.receive"
]);
const source = JSON.parse(await readFile(resolve(packages, "core/src/settings/search-index.json"), "utf8"));
const items = source.items.filter(item => anchors.has(item.id)).map(({ platforms, ...item }) => {
  const android = platforms.android;
  if (!anchors.delete(item.id) || !android?.section || android.capability) {
    throw new Error(`请核对鸿蒙设置入口 ${item.id} 的唯一性、分区和能力限制。`);
  }
  return { ...item, platforms: { android } };
});
if (anchors.size) throw new Error(`鸿蒙设置入口缺少 ${[...anchors].join("、")}，请核对共享设置索引。`);
await writeFile(resolve(raw, "settings-search-index.json"), JSON.stringify({ version: source.version, items }));
