import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { characters, distance } from "../asr/common.mjs";
import { calibrate, norm, prepare, shiftAudio, text } from "./align.mjs";

const [input, transcript] = process.argv.slice(2);
if (!input) throw Error("请传入采集结果目录，详见 eval/fusion/README.md。");
const root = resolve(import.meta.dirname, "../out");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const edits = (a, b) => distance(characters(a), characters(b));
const spoken = transcript && read(transcript);

function labels(folder) {
  const dir = join(root, "ocr", folder);
  const times = read(join(dir, "boundaries.json"));
  const rows = readFileSync(join(dir, "truth.tsv"), "utf8").trim().split(/\r?\n/).map(s => s.split("\t"));
  return Object.fromEntries(Object.entries(times).map(([key, spans]) => {
    const lines = rows.filter(([id]) => id === key);
    assert.equal(lines.length, spans.length, key);
    return [key, spans.map(([from, to], i) => ({ from, to, content: lines[i][3].replaceAll("|", "\n") }))];
  }));
}
const windows = { ...labels("baseline"), ...labels("validation") };
function reference(keys) {
  const result = [];
  for (const [i, key] of [...keys].entries()) {
    const offset = [0, 32, 62, 92, 122][i];
    for (const { from, to, content } of windows[key]) {
      const last = result.at(-1);
      if (!from && last?.to === offset && norm(last.content) === norm(content)) last.to = offset + to;
      else result.push({ from: offset + from, to: offset + to, content });
    }
  }
  return result;
}

const methods = ["whole", "timed", "aligned", "hybrid", "calibrated"];
function maskCases(plan, correct, truth, size) {
  const cases = [];
  for (let i = 0; i + size <= truth.length; i++) {
    const expected = text(truth.slice(i, i + size));
    // 边界只取仍可见的左右两句。每句的匹配独立计算，遮掉的行不参与选词。
    const gap = plan.gap(plan.rows[i - 1], plan.rows[i + size]);
    const { plan: adjusted, delta } = correct(i, size);
    gap.calibrated = adjusted.gap(adjusted.rows[i - 1], adjusted.rows[i + size]).hybrid;
    const candidates = {};
    for (const method of methods) {
      const value = gap[method]?.content ?? "";
      candidates[method] = { value, edits: edits(expected, value) };
    }
    const from = plan.rows[i - 1]?.line.to ?? 0;
    const to = plan.rows[i + size]?.line.from ?? plan.duration;
    cases.push({ index: i, size, expected, candidates, delta, seconds: to - from });
  }
  return cases;
}

function summarize(cases) {
  const totals = {};
  for (const method of methods) {
    const results = cases.map(row => row.candidates[method]);
    totals[method] = {
      filled: results.filter(r => r.value).length, exact: results.filter(r => !r.edits).length,
      edits: results.reduce((n, row) => n + row.edits, 0),
      worseThanEmpty: cases.filter(row => row.candidates[method].edits > characters(row.expected).length).length
    };
  }
  return { count: cases.length, chars: cases.reduce((n, r) => n + characters(r.expected).length, 0), ...totals };
}

function partialRuns(clip) {
  return clip.partial.map(({ minimum, runs }) => {
    const tokens = runs.flatMap(r => r.tokens);
    const asr = runs.flatMap(r => r.asr);
    assert.equal(norm(text(tokens)), norm(text(asr)), "分段 CTC 接缝与语音轨不符。");
    const { delta, plan } = calibrate({ ...clip, tokens, asr })(0, 0);
    const body = [];
    for (const [i, gap] of plan.gaps.entries()) {
      const from = clip.ocr[i - 1]?.to ?? 0;
      const to = clip.ocr[i]?.from ?? clip.duration;
      if (to - from >= minimum && gap.hybrid) body.push(gap.hybrid);
      if (clip.ocr[i]) body.push({ ...clip.ocr[i], source: "ocr" });
    }
    const seconds = runs.flatMap(r => r.chunks).reduce((sum, chunk) => sum + chunk.durationSec, 0);
    return { minimum, seconds, windows: runs.length, delta, body };
  });
}

function replay(key, labels, count, duration) {
  const clip = read(join(input, key + ".json"));
  assert.equal(clip.key, key);
  assert.equal(clip.duration, duration);
  assert.equal(clip.sha256, hash(join(root, "ocr/input", clip.source + ".mp4")));
  const { ocr, asr, tokens } = clip;
  assert.ok(Array.isArray(clip.partial), "记录缺少分段推理，请重跑 capture.mjs。");
  if (ocr.length) assert.ok(clip.partial.length);
  assert.ok(asr.length && tokens.length);
  assert.equal(norm(text(asr)), norm(text(tokens)), "CTC 拼接与转写结果不一致，请检查切片接缝。");
  const plan = prepare(clip);
  const correct = calibrate(clip);
  const { delta, plan: adjusted } = correct(0, 0);
  const { rows, gaps, screen, speech } = plan;
  const truth = reference(labels);
  assert.equal(truth.length, count);
  const partial = partialRuns(clip);
  const record = {
    key, source: clip.source, sha256: clip.sha256, truth, rows, gaps, screen, speech, partial,
    delta, calibrated: adjusted.screen, fullSeconds: clip.chunks.reduce((n, c) => n + c.durationSec, 0)
  };
  for (const body of [screen, adjusted.screen, ...partial.map(r => r.body)]) {
    assert.deepEqual(body.filter(r => r.source === "ocr").map(({ source, ...r }) => r), ocr);
    assert.ok(body.every((r, i) => r.from >= (body[i - 1]?.to ?? 0) && r.from < r.to && r.to <= duration));
    if (key === "C" || key === "D") assert.equal(text(body), text(ocr));
  }
  if (key === "D") {
    assert.equal(ocr.length, 0);
    assert.equal(screen.length, 0);
    assert.equal(text(speech), text(tokens));
    return record;
  }
  if (key === "C") {
    assert.ok(ocr.length && asr.some(l => /[A-Za-z]/.test(l.content)));
    assert.equal(text(speech), text(tokens));
    const leaveOne = ocr.map((_, i) => plan.gap(rows[i - 1], rows[i + 1]).hybrid);
    assert.ok(leaveOne.every(value => !value), "英文口播混入了画面译文。");
    return record;
  }
  assert.equal(ocr.length, count);
  assert.ok(ocr.every((line, i) => Math.abs(line.from - truth[i].from) <= 0.25), "画面行与标注未逐一配对。");
  const variants = {
    ocr: text(ocr), asr: text(asr), screen: text(screen), calibrated: text(adjusted.screen), speech: text(speech),
    replace: rows.map(r => r.reason === "substitution" ? r.match.content : r.line.content).join("")
  };
  for (const run of partial) variants["gap" + run.minimum] = text(run.body);
  const targets = { visual: text(truth) };
  if (spoken) {
    const lines = spoken[labels[0]];
    assert.ok(Array.isArray(lines) && lines.length && lines.every(s => typeof s === "string" && norm(s)));
    targets.spoken = lines.join("");
  }
  const scores = {};
  for (const [name, target] of Object.entries(targets)) {
    scores[name] = { chars: characters(target).length };
    for (const [variant, content] of Object.entries(variants)) scores[name][variant] = edits(target, content);
  }
  const corrections = rows.flatMap(({ line, match, reason }, i) => {
    if (reason !== "substitution") return [];
    const before = edits(truth[i].content, line.content);
    const after = edits(truth[i].content, match.content);
    return [{ index: i, before, after }];
  });
  const shifts = {};
  for (const shift of [-0.6, -0.3, 0.3, 0.6]) {
    const shifted = shiftAudio(clip, shift);
    const { hybrid, calibrated } = summarize(maskCases(prepare(shifted), calibrate(shifted), truth, 1));
    shifts[shift] = { hybrid, calibrated };
  }
  return {
    ...record, scores, corrections, shifts,
    single: maskCases(plan, correct, truth, 1), triple: maskCases(plan, correct, truth, 3)
  };
}

const clips = [
  replay("A", "A", 14, 30), replay("B", "BEGPU", 73, 152),
  replay("a360", "A", 14, 30), replay("b360", "BEGPU", 73, 152),
  replay("C", "CFHQV", 52, 152), replay("D", "", 0, 32)
];

function recheck(low, high) {
  assert.equal(low.source.split("-")[0], high.source.split("-")[0]);
  const accepted = [];
  for (const change of low.corrections) {
    const { line, match } = low.rows[change.index];
    const nearby = high.rows.filter(r => Math.abs(r.line.from - line.from) <= 0.25);
    if (nearby.length !== 1 || nearby[0].line.ocrUncertain) continue;
    if (norm(nearby[0].line.content) === norm(match.content)) accepted.push(change);
  }
  return accepted;
}
clips[2].confirmed = recheck(clips[2], clips[0]);
clips[3].confirmed = recheck(clips[3], clips[1]);

const summary = {};
for (const [name, group] of [["720p", clips.slice(0, 2)], ["360p", clips.slice(2, 4)]]) {
  const totals = {};
  for (const target of Object.keys(group[0].scores)) {
    totals[target] = {};
    for (const clip of group) {
      for (const [key, count] of Object.entries(clip.scores[target])) {
        totals[target][key] = (totals[target][key] ?? 0) + count;
      }
    }
  }
  const changes = group.flatMap(c => c.corrections);
  const confirmed = group.flatMap(c => c.confirmed ?? []);
  const single = group.flatMap(c => c.single);
  const eligible = Object.fromEntries(group[0].partial.map(({ minimum }) =>
    [minimum, single.filter(test => test.seconds >= minimum).length]));
  const shiftEdits = {};
  for (const shift of Object.keys(group[0].shifts)) {
    const sum = method => group.reduce((n, c) => n + c.shifts[shift][method].edits, 0);
    shiftEdits[shift] = { hybrid: sum("hybrid"), calibrated: sum("calibrated") };
  }
  summary[name] = {
    ...totals,
    seconds: {
      full: group.reduce((n, c) => n + c.fullSeconds, 0),
      ...Object.fromEntries(group[0].partial.map(({ minimum }, i) =>
        ["gap" + minimum, group.reduce((n, c) => n + c.partial[i].seconds, 0)]))
    },
    shiftEdits,
    corrections: {
      proposed: changes.length, improved: changes.filter(c => c.after < c.before).length,
      degraded: changes.filter(c => c.after > c.before).length,
      confirmed: confirmed.length, confirmedImproved: confirmed.filter(c => c.after < c.before).length
    },
    single: { ...summarize(single), eligible }, triple: summarize(group.flatMap(c => c.triple))
  };
}

const out = join(input, new Date().toISOString().replaceAll(":", "-"));
mkdirSync(out);
const report = { transcriptHash: transcript && hash(transcript), summary, clips };
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
const notes = ["# 画面与口播逐句核对", "", "时间单位为秒。语音栏为局部匹配片段，空白表示没有可靠匹配。所有改字仅供对照。"];
const reasons = {
  same: "一致", unaligned: "未对齐", protected: "数字、字母或否定词", uncertain: "画面存疑",
  substitution: "等长差异", different: "其他差异", overlap: "跨句冲突"
};
for (const clip of clips.filter(c => c.scores)) {
  notes.push("", "## " + clip.source, "", "| 语音输入 | 推理秒数 | 补充内容 |", "|---|---:|---|");
  for (const row of [{ seconds: clip.fullSeconds, body: clip.calibrated }, ...clip.partial]) {
    const additions = row.body.filter(l => l.source === "asr").map(l => l.from.toFixed(2) + " " + l.content);
    notes.push(`| ${row.minimum ? "空缺 ≥ " + row.minimum + " 秒" : "全片"} | ${row.seconds.toFixed(2)} | ${additions.join(" / ") || "无"} |`);
  }
  notes.push("", "| 起点 | 画面标注 | OCR | ASR | 对照 | 遮掉本句后的补文 |", "|---:|---|---|---|---|---|");
  for (const [i, { line, match, reason }] of clip.rows.entries()) {
    const label = clip.confirmed?.some(c => c.index === i) ? "720p 复核一致" : reasons[reason];
    const fields = [line.from.toFixed(2), clip.truth[i].content, line.content, match?.content ?? "", label,
      clip.single[i].candidates.calibrated.value];
    notes.push("| " + fields.map(s => s.replaceAll("|", "｜").replaceAll("\n", " ")).join(" | ") + " |");
  }
}
writeFileSync(join(out, "review.md"), notes.join("\n") + "\n");
console.log(out);
console.log(JSON.stringify(summary, null, 2));
