import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildSync } from "esbuild";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { characters, distance, loadAishell } from "../common.mjs";

const [baselinePath, logPath] = process.argv.slice(2);
if (!baselinePath || !logPath) throw new Error("请传入扩展基线 JSON 和 Android 仪器日志文件。");
const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const root = resolve(import.meta.dirname, "../../..");
const assets = join(root, "eval/out/android-asr/assets");
const frontend = buildSync({
  entryPoints: [join(root, "apps/extension/src/asr/sensevoice-frontend.ts")],
  bundle: true, write: false, platform: "node", format: "esm"
});
const { extractSenseVoiceFeatures, parseSenseVoiceAmMvn } =
  await import("data:text/javascript;base64," + Buffer.from(frontend.outputFiles[0].contents).toString("base64"));
const mvn = parseSenseVoiceAmMvn(readFileSync(join(assets, "am.mvn"), "utf8"));
const { pcm: speech, dataset } = loadAishell();
assert.equal(baseline.dataset, dataset);
const pcm = new Int16Array(speech.buffer, speech.byteOffset, speech.byteLength / 2);
const log = readFileSync(logPath, "utf8");
assert.match(log, /SUMMARY .*passed=1 failed=0 skipped=0/);
const prefix = "INSTRUMENTATION_STATUS: asrEval=";
const rows = log.split(/\r?\n/).filter(s => s.startsWith(prefix)).map(s => JSON.parse(s.slice(prefix.length)));
const [load, warmup] = rows;
const closed = rows.at(-1);
assert.equal(load.mode, "load");
assert.equal(warmup.mode, "warmup");
assert.equal(closed.mode, "closed");
assert.equal(load.dataset, baseline.dataset);
assert.equal(load.model, baseline.files.find(f => f.name === "model_quant.onnx").sha256);
assert.equal(rows.length, 3 + baseline.single.results.length + baseline.continuous.results.length);

function summarize(mode) {
  const sessions = rows.filter(row => row.mode === mode);
  const reference = baseline[mode].results;
  assert.equal(sessions.length, reference.length);
  const diffs = [];
  let offset = 0;
  const totals = { ms: 0, featuresMs: 0, runMs: 0, argmaxMs: 0, hashMs: 0, seconds: 0, chunks: 0,
    differentFeatures: 0, chars: 0, errors: 0, exact: 0 };
  for (const [i, row] of sessions.entries()) {
    const target = reference[i];
    assert.equal(row.index, i);
    assert.deepEqual(row.chunks, target.chunks);
    assert.equal(row.timings.length, row.chunks.length);
    assert.ok(row.ms > 0 && row.lines.length);
    const actual = row.lines.map(line => line.content).join("");
    assert.ok(characters(actual).length);
    for (const line of row.lines) {
      assert.ok(line.from >= 0 && line.from < line.to && line.to <= target.seconds + 0.001);
    }
    const chars = characters(target.expected);
    const errors = distance(chars, characters(actual));
    if (JSON.stringify(row.lines) !== JSON.stringify(target.lines)) {
      const times = lines => lines.map(l => [l.from, l.to]);
      diffs.push({ ids: target.ids, sameText: actual === target.actual,
        sameNormalized: characters(actual).join("") === characters(target.actual).join(""),
        sameTimes: JSON.stringify(times(row.lines)) === JSON.stringify(times(target.lines)),
        android: actual, extension: target.actual, reference: target.expected });
    }
    totals.ms += row.ms;
    totals.seconds += target.seconds;
    totals.chunks += row.chunks.length;
    totals.chars += chars.length;
    totals.errors += errors;
    totals.exact += Number(errors === 0);
    for (const [index, t] of row.timings.entries()) {
      const { startSec, durationSec } = row.chunks[index];
      const start = offset + Math.round(startSec * 16000);
      const samples = pcm.subarray(start, start + Math.round(durationSec * 16000));
      const feature = extractSenseVoiceFeatures(Float32Array.from(samples, n => n / 32768), mvn);
      assert.equal(t.frames, feature.numFrames + 4);
      t.matchesFeatures = createHash("sha256").update(feature.data).digest("hex") === t.featureHash;
      totals.differentFeatures += Number(!t.matchesFeatures);
      for (const key of ["featuresMs", "runMs", "argmaxMs", "hashMs"]) {
        assert.ok(Number.isFinite(t[key]) && t[key] >= 0);
        totals[key] += t[key];
      }
    }
    offset += Math.round(target.seconds * 16000);
    row.ids = target.ids;
    row.errors = errors;
  }
  assert.equal(offset, pcm.length);
  totals.ms -= totals.hashMs;
  return {
    summary: { ...totals, sessions: sessions.length, cer: totals.errors / totals.chars,
      rtf: totals.ms / 1000 / totals.seconds, changedText: diffs.filter(d => !d.sameText).length,
      changedNormalized: diffs.filter(d => !d.sameNormalized).length,
      changedTimes: diffs.filter(d => !d.sameTimes).length },
    diffs, sessions
  };
}

const report = { load, warmup, single: summarize("single"), continuous: summarize("continuous"), closed };
const target = join(root, "eval/out/android-asr", new Date().toISOString().replaceAll(":", "-") + ".json");
writeFileSync(target, JSON.stringify(report, null, 2), { flag: "wx" });
console.log({ target, load, warmupMs: warmup.ms, single: report.single.summary, continuous: report.continuous.summary, closed });
