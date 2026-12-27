import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const project = import.meta.dirname;
const root = resolve(project, "../..");
const source = resolve(root, "tests/fixtures/bilibili/bilingual-walkthrough");
const out = resolve(project, "build/generated/bilingual");
const core = resolve(project, "build/tmp/sample-segmentation.mjs");

await build({
  stdin: {
    resolveDir: resolve(root, "packages/core"),
    contents: `export { segmentSubtitles } from "@biliscript/core/subtitle/segmentation";
export { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";`
  },
  platform: "node", format: "esm", bundle: true, outfile: core
});
const { segmentSubtitles, DEFAULT_SETTINGS } = await import(pathToFileURL(core));

async function asset(file) {
  return JSON.parse(await readFile(resolve(source, file), "utf8"));
}

const { sampleBvid, sampleCid } = await asset("meta.json");
const tracks = (await asset("bundles.json"))[sampleBvid].data.subtitle.subtitles;
const bodies = await asset("bodies.json");
const search = (await asset("search-expectations.json")).find(item => item.id === "off-zh");
const expected = search.hits.find(hit => hit.token === "AI");

function readTrack(language) {
  const track = tracks.find(({ lan }) => lan === language);
  const id = new URL(track.subtitle_url).pathname.split("/").at(-1).replace(/\.json$/, "");
  return segmentSubtitles(bodies[id].body, {
    strategy: DEFAULT_SETTINGS.subtitleSegmentationStrategy,
    selectedSubtitleId: track.id_str,
    selectedSubtitleLang: track.lan,
    trackLan: track.lan
  });
}

const zh = readTrack("ai-zh");
const en = readTrack("ai-en");
const matches = zh.filter(cue => cue.content.includes(expected.token)).length;
if (zh.length !== 69 || en.length !== 51 || matches !== expected.main ||
    Math.floor(en[1].from) !== 9 || !en[1].content.includes("EN-5")) {
  throw new Error(`双语字幕样本与移动端回归不符，中文 ${zh.length} 段，英文 ${en.length} 段，${expected.token} 命中 ${matches} 段。`);
}

function render(cues) {
  return cues.map(({ from, content }) => {
    const time = Number.isInteger(from) ? `${from}.0` : String(from);
    const line = JSON.stringify(content).replaceAll("$", "\\$");
    return `    SampleCue(${time}, ${line})`;
  }).join(",\n");
}

await mkdir(out, { recursive: true });
await writeFile(resolve(out, "BilingualSample.kt"), `package com.biliscript.harmony

import com.biliscript.mobile.reader.ReaderCue

private data class SampleCue(override val from: Double, override val content: String) : ReaderCue

internal const val sampleClip = "bilibili|${sampleBvid}|${sampleCid}"
internal val chinese: List<ReaderCue> = listOf(
${render(zh)}
)
internal val english: List<ReaderCue> = listOf(
${render(en)}
)
`);
