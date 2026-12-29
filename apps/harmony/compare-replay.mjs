import { readFileSync } from "node:fs";

const [desktop, emulator] = process.argv.slice(2);
if (!desktop || !emulator) throw new Error("请传入 QuickJS 的 engine-replay.txt 和鸿蒙模拟器的 summary.json。");

const reference = readFileSync(desktop, "utf8").trim().split(/\r?\n/);
const { replay } = JSON.parse(readFileSync(emulator, "utf8"));
if (reference.length !== 2 || replay.map(run => run.rounds).join(",") !== "2,10,50") {
  throw new Error("需要 QuickJS 两轮和 JSVM 三次冷启动的完整报告。");
}

const quickBatch = / batch=([a-f0-9]{16}) /.exec(reference[0])?.[1];
if (!quickBatch) throw new Error("缺少 QuickJS 回放指纹，请重新执行 WorkerReplayTest。");
for (const { batch, rounds, samples } of replay) {
  if (samples.length !== rounds || batch !== replay[0].batch) throw new Error("JSVM 轮数或批次不一致。");
  for (const [index, { round, sessions }] of samples.entries()) {
    const expected = reference[round === 2 ? 1 : 0]
      .replaceAll(" batch=" + quickBatch + " ", " batch=" + batch + " ")
      .replace(/id=(video|general)-\d+ /g, "id=$1-" + round + " ");
    if (round !== index + 1 || expected !== sessions) {
      throw new Error(`冷启动 ${rounds} 轮中的第 ${round} 轮与 QuickJS 不一致，请核对两个会话的事件和错误。`);
    }
  }
  console.log(`QuickJS ${quickBatch} 与 JSVM ${batch} 的 ${rounds} 轮双会话结果一致。`);
}
