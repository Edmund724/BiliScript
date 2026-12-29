import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [hap, log, device] = process.argv.slice(2);
if (!hap || !log || !device) {
  throw new Error("请传入实际安装的 HAP、导出的 HiLog 文本、设备来源和型号（不含序列号）。");
}

function replayBatch() {
  using temp = mkdtempDisposableSync(join(tmpdir(), "biliscript-replay-"));
  const raw = "resources/rawfile/replay.js";
  const worker = "resources/rawfile/biliscript-core.js";
  execFileSync("jar", ["xf", resolve(hap), raw, worker], { cwd: temp.path });
  const source = readFileSync(join(temp.path, raw));
  return createHash("sha256").update(readFileSync(join(temp.path, worker)))
    .update(source.subarray(source.indexOf(10) + 1)).digest("hex").slice(0, 16);
}

const batch = replayBatch();
const { expected, response } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../tests/fixtures/mobile-replay/stream.json"), "utf8"));
function trace(changed) {
  const retry = expected.retry.slice();
  if (changed) retry[1] = "delta:" + response.alternateDelta;
  return " late=1 retry=1 inflight=0 events=" + expected.cancelled.join(",") + "|" + retry.join(",") +
    " timers=0 errors=replay-error,host-error";
}
const messages = readFileSync(log, "utf8").split(/\r?\n/)
  .filter(line => line.includes("BiliScript") && line.includes("JSVM "))
  .map(line => line.slice(line.indexOf("JSVM ")).trim());
const begin = messages.findLastIndex(line => line.startsWith("JSVM begin "));
const match = /^JSVM begin rounds=(2|10|50) api=(\d+)$/.exec(messages[begin]);
if (!match || +match[2] < 17) throw new Error("缺少本轮启动日志或设备 API 低于 17，请导出完整 HiLog。");
const rounds = +match[1];
const run = messages.slice(begin + 1);
const failure = run.find(line => /^JSVM (?:round=\d+ failed: |failed )/.test(line));
if (failure) throw new Error(failure.replace(/^JSVM failed JSVM /, "JSVM "));
const protocols = /^JSVM protocols ok (.+)$/.exec(run.shift())?.[1];
if (!protocols) throw new Error("缺少本次 Kotlin 协议回放结果，请核对应用版本和启动日志。");
const end = /^JSVM end ok rounds=(\d+) live=0 late_dropped=(\d+) abi=(arm64-v8a|x86_64)$/.exec(run.pop());
if (!end || +end[1] !== rounds || +end[2] !== 2 * rounds || run.length !== rounds) {
  throw new Error("本轮未正常结束或日志条数不符，请检查 JSVM failed、会话释放和日志截断。");
}
const samples = run.map((line, index) => {
  const n = index + 1;
  const row = /^JSVM round=(\d+) elapsed_us=(\d+) rss_kib=(\d+) live=0 late_dropped=2 video=\[(.+)\] general=\[(.+)\]$/.exec(line);
  if (!row || +row[1] !== n || !+row[2] || !+row[3] ||
      row[4] !== "ok id=video-" + n + " batch=" + batch + " zh=69 en=51 ai=20 changed=" + Number(n === 2) + trace(n === 2) ||
      row[5] !== "ok id=general-" + n + " batch=" + batch + " changed=0" + trace(false)) {
    throw new Error("第 " + n + " 轮校验失败，请核对安装包、会话标识、回放内容和资源计数。");
  }
  return { round: n, elapsedUs: +row[2], rssKiB: +row[3], sessions: line.slice(line.indexOf("late_dropped=")) };
});
const sha256 = createHash("sha256").update(readFileSync(hap)).digest("hex");
console.log(JSON.stringify({ device, api: +match[2], abi: end[3], sha256, batch, protocols, rounds, samples }, null, 2));
