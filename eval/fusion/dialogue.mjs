import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { characters, distance } from "../asr/common.mjs";

const [labels, ...folders] = process.argv.slice(2);
if (!folders.length) throw Error("请传入标注文件和采集目录，详见 eval/fusion/README.md");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const sources = read(labels);
const root = resolve(import.meta.dirname, "../..");
const file = "packages/core/src/subtitle/speech-review.ts";
const historical = execFileSync("git", ["show", "b453744e:" + file], { cwd: root, encoding: "utf8" });

async function load(contents) {
  const result = await build({
    stdin: { contents, loader: "ts", resolveDir: dirname(join(root, file)) }, bundle: true, format: "esm", write: false
  });
  const url = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return import("data:text/javascript;base64," + url);
}
const { reviewPictureSubtitles: previous } = await load(historical);
const { reviewPictureSubtitles: current, reviewWindows } = await load(readFileSync(join(root, file), "utf8"));
const norm = value => characters(value).join("");
const joinText = items => items.map(l => l.content).join("");
const edit = (truth, value) => distance(characters(truth), characters(value));
const additions = items => items.filter(l => l.speechReview && !l.speechReview.picture);

function compare(clip, reference) {
  const { key, duration, ocr, tokens, vad, sha256 } = clip;
  const { scores, step } = vad;
  assert.equal(sha256, reference.sha256);
  assert.equal(ocr.length, reference.truth.length);
  assert.equal(scores.length, Math.ceil(duration / step));
  function voiced(from, to) {
    const values = scores.slice(Math.max(0, Math.floor(from / step)), Math.ceil(to / step));
    return values.filter(x => x >= 0.5).length / Math.max(1, values.length);
  }
  const trim = speech => speech.filter(t => voiced(t.from - 0.096, t.to + 0.096) > 0);
  const gate = items => items.filter(l => voiced(l.from, l.to) >= 0.5);
  const trimmed = trim(tokens);
  const run = (fn, lines, speech) => {
    const result = fn(lines, speech, duration, "gaps", "token");
    assert.deepEqual(result.filter(l => !l.speechReview || l.speechReview.picture).map(({ speechReview, ...l }) => l), lines);
    assert.ok(result.every((line, i) => line.from >= (result[i - 1]?.to ?? 0) && line.to > line.from && line.to <= duration));
    return additions(result);
  };
  function predict(lines, from, to) {
    const inside = items => items.filter(l => l.from >= from && l.to <= to);
    const base = inside(run(previous, lines, tokens));
    const sliced = inside(run(previous, lines, vad.tokens));
    const revised = inside(run(current, lines, tokens));
    const second = revised.length ? revised : inside(run(current, lines, vad.tokens));
    return { base, gate: gate(base), trim: inside(run(previous, lines, trimmed)), sliced,
      rescue: base.length ? base : sliced, current: revised, second, selective: base.length ? revised : second };
  }
  const natural = predict(ocr, 0, duration);
  const cases = [];
  for (const [i, line] of ocr.entries()) {
    const truth = reference.truth[i];
    if (!truth || line.to - line.from > 1.5) continue;
    const visible = ocr.filter((_, j) => j !== i);
    const from = ocr[i - 1]?.to ?? 0;
    const to = ocr[i + 1]?.from ?? duration;
    const results = predict(visible, from, to);
    if (clip.rerun) {
      const windows = clip.rerun.results[i].map(id => clip.rerun.pool[id]);
      assert.deepEqual(windows.map(({ from, to }) => ({ from, to })), reviewWindows(visible, duration, "gaps"));
      const within = (fn, speech) => run(fn, visible, speech)
        .filter(l => l.from >= from && l.to <= to);
      const fixed = windows.flatMap(w => w.fixed);
      const sliced = windows.flatMap(w => w.sliced);
      const localBase = within(previous, fixed);
      const localCurrent = within(current, fixed);
      const localVad = within(current, sliced);
      const localSecond = localCurrent.length ? localCurrent : localVad;
      Object.assign(results, {
        localBase, localSliced: within(previous, sliced), localCurrent, localGate: gate(localCurrent),
        localTrim: within(current, trim(fixed)), localVad, localSecond,
        localSelective: localBase.length ? localCurrent : localSecond,
        localAgreement: norm(joinText(localCurrent)) === norm(joinText(localVad)) ? localCurrent : []
      });
    }
    const gapTruth = reference.gapTruth?.[i];
    const methods = {};
    for (const [name, items] of Object.entries(results)) {
      const text = joinText(items);
      methods[name] = { text, edits: edit(truth, text), gapEdits: gapTruth && edit(gapTruth, text) };
    }
    cases.push({ key, i, from, to, start: line.from, end: line.to, truth, chars: characters(truth).length,
      gapTruth, gapChars: gapTruth && characters(gapTruth).length, voiced: voiced(line.from, line.to), methods });
  }
  const partial = clip.gaps.flatMap(w => w.tokens);
  return { key, sha256, duration, natural, cases,
    originalWindows: run(previous, ocr, partial), windows: run(current, ocr, partial) };
}

const clips = [];
for (const [key, reference] of Object.entries(sources)) {
  const paths = folders.map(dir => join(dir, key + ".json"));
  const path = paths.find(existsSync);
  assert.ok(path, key);
  const clip = read(path);
  assert.equal(clip.key, key);
  clips.push(compare(clip, reference));
}
const cases = clips.flatMap(c => c.cases);
const summary = {};
const methods = Object.keys(cases[0]?.methods ?? {});
for (const c of cases) assert.deepEqual(Object.keys(c.methods), methods, "请为所有计分样片提供相同的推理模式");
for (const method of methods) {
  const rows = cases.map(c => ({ ...c.methods[method], chars: c.chars }));
  const exact = rows.filter(r => !r.edits).length;
  const worse = rows.filter(r => r.edits > r.chars).length;
  const better = rows.filter(r => r.edits < r.chars).length;
  const edits = rows.reduce((n, r) => n + r.edits, 0);
  const filled = rows.filter(r => norm(r.text)).length;
  const base = method.startsWith("local") ? "localBase" : "base";
  const lost = cases.filter(c => !c.methods[base].edits && c.methods[method].edits).length;
  summary[method] = { count: cases.length, filled, exact, better, worse, edits, lost };
}
const path = join(folders[0], "report-" + new Date().toISOString().replaceAll(":", "-") + ".json");
writeFileSync(path, JSON.stringify({ summary, clips }, null, 2));
console.log(path);
console.table(summary);
