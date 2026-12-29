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

const { sampleBvid, sampleCid, sampleAid, sampleDuration } = await asset("meta.json");
const tracks = (await asset("bundles.json"))[sampleBvid].data.subtitle.subtitles
  .filter(track => track.lan === "ai-zh" || track.lan === "ai-en");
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

const pages = ["双语样本", "第二集", "无字幕", "请求失败"].map((part, index) => ({
  cid: sampleCid + index, page: index + 1, part, duration: sampleDuration
}));
const responses = {
  "/x/web-interface/view": { code: 0, data: {
    aid: sampleAid, bvid: sampleBvid, title: "AI 与幻觉的讨论", owner: { name: "BiliScript" },
    duration: sampleDuration * pages.length, pages
  } },
  "/x/web-interface/nav": { code: 0, data: { wbi_img: {
    img_url: "https://i0.hdslb.com/bfs/wbi/" + "a".repeat(32) + ".png",
    sub_url: "https://i0.hdslb.com/bfs/wbi/" + "b".repeat(32) + ".png"
  } } },
  [`summary/${sampleCid + 1}`]: { code: 0, data: { model_result: {
    summary: "官方摘要样本", outline: [{ timestamp: 9, title: "核实来源" }]
  } } },
  "/x/article/view": { code: 0, data: { redirect_url: "https://www.bilibili.com/opus/1123456789012345678" } },
  "/x/polymer/web-dynamic/v1/opus/detail": { code: 0, data: { item: {
    basic: { comment_type: 11, comment_id_str: "1123456789012345678" },
    modules: [
      { module_title: { text: "图文示例" } },
      { module_top: { display: { album: { pics: [{ url: "https://i0.hdslb.com/bfs/new_dyn/test.jpg" }] } } } },
      { module_content: { paragraphs: [{ text: { nodes: [{ word: { words: "图文阅读样本" } }] } }] } }
    ]
  } } },
  "comments/3": { code: 0, data: { top: { upper: { rpid: 1, content: { message: "置顶说明" } } } } },
  "comments/2": { code: 0, data: { replies: [{ rpid: 2, ctime: 1700172800, content: { message: "新版勘误" } }] } },
  "/x/tag/archive/tags": { code: 0, data: [] },
  [`player/${sampleCid}`]: { code: 0, data: { login_mid: 0, subtitle: { subtitles: [] } } },
  [`player/${sampleCid + 1}`]: { code: 0, data: { subtitle: { subtitles: tracks } } },
  [`player/${sampleCid + 2}`]: { code: 0, data: { subtitle: { subtitles: [] } } },
  [`player/${sampleCid + 3}`]: { code: -400 },
  "/pgc/view/web/season": { code: 0, result: {
    title: "试看", episodes: [{ id: 1, aid: sampleAid, bvid: sampleBvid, cid: sampleCid + 2, is_preview: 1 }]
  } }
};
const anonymous = tracks.map((track, index) => {
  const original = new URL(track.subtitle_url).pathname;
  const path = "/bfs/subtitle/" + String(index + 1).padStart(40, "0") + ".json";
  const body = bodies[original.split("/").at(-1).replace(/\.json$/, "")];
  responses[original] = responses[path] = body;
  return { ...track, subtitle_url: "https://aisubtitle.hdslb.com" + path };
});
responses["/x/v2/dm/view"] = { code: 0, data: { subtitle: { subtitles: anonymous } } };

await mkdir(out, { recursive: true });
await writeFile(resolve(out, "BilingualSample.kt"), `package com.biliscript.harmony

import com.biliscript.mobile.reader.ReaderCue

private data class SampleCue(override val from: Double, override val content: String) : ReaderCue

internal const val sampleClip = "bilibili|${sampleBvid}|${sampleCid}"
internal val readingResponses by lazy { mapOf(
${Object.entries(responses).map(([key, value]) => `    "${key}" to ${JSON.stringify(JSON.stringify(value)).replaceAll("$", "\\$")}`).join(",\n")}
) }
internal val chinese: List<ReaderCue> = listOf(
${render(zh)}
)
internal val english: List<ReaderCue> = listOf(
${render(en)}
)
`);
