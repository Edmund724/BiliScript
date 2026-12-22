import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { build } from "esbuild";
import { characters, distance } from "../asr/common.mjs";
import { calibrate, text } from "./align.mjs";

const [report, extra, labels] = process.argv.slice(2);
if (!report || !extra) throw Error("请传入回放 report.json 和新增样本目录，详见 eval/fusion/README.md。");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const verified = labels ? read(labels) : {};
const base = read(report).clips;
const compiled = await build({
  entryPoints: [join(import.meta.dirname, "../../packages/core/src/subtitle/speech-review.ts")],
  bundle: true, write: false, format: "esm"
});
const { reviewPictureSubtitles, reviewWindows } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64")
);
const edits = (a, b) => distance(characters(a), characters(b));
const sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
const negative = new Set(["C", "D", "comedy", "english", "sales", "short", "interview"]);
const added = ["office", "sales", "news", "game", "interview", "short", "physics", "cooking", "english", "comedy"];

function evaluate(clip, reference) {
  const { key, duration, ocr, tokens, sha256 } = clip;
  const review = (lines, mode) => reviewPictureSubtitles(lines, tokens, duration, mode, "token");
  const output = review(ocr, "proofread");
  const original = output.filter(l => !l.speechReview || l.speechReview.picture);
  const additions = output.filter(l => l.speechReview && !l.speechReview.picture);
  assert.deepEqual(original.map(({speechReview, ...line}) => line), ocr);
  assert.ok(output.every((l, i) => l.from >= (output[i - 1]?.to ?? 0) && l.to > l.from && l.to <= duration), key);
  if (negative.has(key)) assert.deepEqual(output, ocr, key);
  const windows = reviewWindows(ocr, duration, "gaps");
  let partial;
  if (clip.gaps) {
    assert.deepEqual(clip.gaps.map(w => ({from: w.fromSec, to: w.toSec})), windows);
    const lines = reviewPictureSubtitles(ocr, clip.gaps.flatMap(w => w.tokens), duration, "gaps", "token");
    partial = lines.filter(l => l.speechReview);
    if (negative.has(key)) assert.deepEqual(lines, ocr, key);
  }
  const result = { key, sha256, duration, lines: ocr.length, additions, partial,
    seconds: windows.reduce((n, w) => n + w.to - w.from, 0), cases: [], corrections: [] };
  if (!reference) return result;
  assert.equal(reference.sha256, sha256);
  assert.equal(reference.truth.length, ocr.length);
  const calibrator = calibrate(clip);
  for (const [i, line] of original.entries()) {
    const truth = reference.truth[i];
    if (!truth) continue;
    const before = edits(truth, line.content);
    const candidate = line.speechReview?.speech;
    const old = calibrator(0, 0).plan.rows[i];
    const previous = old.reason === "substitution" ? old.match.content : null;
    if (candidate || previous || before) result.corrections.push({ i, truth, picture: line.content, candidate, previous,
      before, after: edits(truth, candidate ?? line.content), baseline: edits(truth, previous ?? line.content) });
    const visible = ocr.filter((_, j) => i !== j);
    const from = ocr[i - 1]?.to ?? 0, to = ocr[i + 1]?.from ?? duration;
    const inside = review(visible, "gaps").filter(l => l.from >= from && l.to <= to);
    const value = text(inside);
    const { plan } = calibrator(i, 1);
    const legacy = plan.gap(plan.rows[i - 1], plan.rows[i + 1]).hybrid?.content ?? "";
    result.cases.push({ i, seconds: line.to - line.from, gap: to - from, truth, chars: characters(truth).length,
      value, legacy, current: edits(truth, value), baseline: edits(truth, legacy),
      conservative: edits(truth, to - from >= 1.5 ? legacy : "") });
  }
  return result;
}

const clips = [
  ...base.map(({key, sha256, truth}) => evaluate(read(join(dirname(dirname(report)), key + ".json")),
    negative.has(key) ? null : { sha256, truth: truth.map(l => l.content) })),
  ...added.map(key => evaluate(read(join(extra, key + ".json")), verified[key]))
];
const summary = {};
for (const [name, group] of Object.entries({
  primary: clips.filter(c => ["A","B"].includes(c.key)), low: clips.filter(c => c.key.endsWith("360")),
  extra: clips.filter(c => added.includes(c.key))
})) {
  const cases = group.flatMap(c => c.cases);
  const corrections = group.flatMap(c => c.corrections);
  const metric = (rows, key) => ({ exact: rows.filter(r => !r[key]).length, edits: sum(rows, key),
    worse: rows.filter(r => r[key] > r.chars).length });
  const counts = rows => ({ count: rows.length, chars: sum(rows, "chars"),
    conservative: metric(rows, "conservative"), baseline: metric(rows, "baseline"), current: metric(rows, "current") });
  const changes = (field, key) => ({ offered: corrections.filter(c => c[field]).length,
    better: corrections.filter(c => c[key] < c.before).length, worse: corrections.filter(c => c[key] > c.before).length });
  summary[name] = { all: counts(cases), short: counts(cases.filter(r => r.seconds <= 1.5)),
    previous: changes("previous", "baseline"), current: changes("candidate", "after") };
}
const path = join(extra, "review-" + new Date().toISOString().replaceAll(":", "-") + ".json");
writeFileSync(path, JSON.stringify({summary, clips}, null, 2));
console.log(path);
console.log(JSON.stringify(summary));
for (const c of clips) console.log(c.key, { ocr: c.lines, seconds: Math.round(c.seconds), additions: c.additions.length,
  partial: c.partial?.length, suggestions: c.corrections.filter(r => r.candidate).length });
