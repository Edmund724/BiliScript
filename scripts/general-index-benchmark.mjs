import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile, rename, stat, mkdtemp, unlink, rmdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { cpus } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, version } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 8 << 20 }).trimEnd();
const revision = ref => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");

async function load(ref, full = false) {
  const result = await build({
    stdin: { contents: 'export * from "./general-index.js";export * from "./general-recall.js";', sourcefile: "benchmark.js" },
    write: false, bundle: true, format: "esm", platform: "node",
    plugins: [{
      name: "git-snapshot",
      setup(builder) {
        builder.onResolve({ filter: /^\./ }, args => ({
          path: path.posix.join(args.namespace === "snapshot" ? path.posix.dirname(args.importer) : "packages/core/src/ai",
            args.path.replace(/\.js$/, ".ts")), namespace: "snapshot"
        }));
        builder.onLoad({ filter: /.*/, namespace: "snapshot" }, args => {
          let contents = git("show", ref + ":" + args.path);
          if (full && args.path === "packages/core/src/ai/general-index.ts") {
            assert.match(contents, /const PAGE_LIMIT = 4;/);
            contents = contents.replace("const PAGE_LIMIT = 4;", "const PAGE_LIMIT = Infinity;");
          }
          return { contents, loader: "ts" };
        });
      }
    }]
  });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
}

const topics = [
  "用 SQLite WAL 模式合并历史记录，确认导出后的条目顺序。",
  "Android 离线播放器在分屏状态下切换字幕轨，检查时间轴是否跟随。",
  "对比 Vite 构建结果与 npm 包的版本，列出浏览器兼容性约束。",
  "查阅 Rust 异步运行时的资料，判断跨线程取消如何传给调用方。",
  "把上次会议里关于预算与季度排期的结论整理成 Markdown 表格。",
  "Compare the original English transcript with the Chinese notes and highlight missing numbers.",
  "网页正文里有多个标题和表格，需排除侧栏并保留来源链接。",
  "在 Firefox 重新打开长视频，观察字幕加载进度和本地缓存命中率。"
];


const [requested = "HEAD", output = ".scratch/p13-results"] = process.argv.slice(2);
const target = revision(requested);
const baseline = revision("1562917e0a349c32b0de6685d913c7bf5f4ec857");
const sizes = [10000, 50000, 100000];
const warmups = 2;
const samples = 9;
const groups = {
  common: ["字幕", "Firefox", "浏览器", "预算", "版本", "SQLite"],
  mixed: ["字幕 SQLite", "Firefox 预算", "浏览器 Android", "Rust Vite", "导出 版本", "WAL npm"],
  domain: ["时间轴", "Android", "SQLite", "Vite", "Markdown", "字幕"],
  rare: ["Tokio", "BV1tQCjz9EE8", "parseCueTimes", "v1.7.2", "target_method", "stream-restore"]
};
const probes = Object.entries(groups).flatMap(([kind, terms], group) =>
  terms.map((query, i) => ({
    kind, query, targetId: "m" + (20 * (group * terms.length + i)),
    ...(kind === "domain" ? { domain: "notes" + i + ".example.org" } : {})
  }))
);
const early = new Map(probes.map(p => [p.targetId, p]));

function row(i) {
  const id = "m" + i;
  const target = early.get(id);
  const content = target
    ? "初始约定 " + target.query + "。复核 " + target.query + "。"
    : (i % 2 ? "答复：" : "请处理：") + topics[i % topics.length] + " 编号 P-" + i + "。" +
      topics[(Math.floor(i / topics.length) + 3) % topics.length] + "本周核对第 " + (i % 37 + 1) + " 个样本。";
  const message = {
    id, segmentId: "seg" + Math.floor(i / 20), role: i % 2 ? "assistant" : "user",
    createdAt: 1700000000000 + i * 1000, content
  };
  const domain = early.get("m" + (i - i % 20))?.domain;
  return {
    id, message, seq: i + 1, segmentPosition: i % 20, ...(domain ? { pageOrigin: "https://" + domain } : {})
  };
}

function memory(count) {
  const kv = new Map();
  const rows = Array.from({ length: count }, (_, i) => row(i));
  let stats;
  const source = {
    async read(keys) {
      const values = Object.create(null);
      stats.readKeys += keys.length;
      for (const key of keys) {
        const value = kv.get(key);
        if (value === undefined) continue;
        values[key] = value;
        stats.readBytes += Buffer.byteLength(value);
      }
      return values;
    },
    async write(changes) {
      for (const [key, value] of Object.entries(changes)) {
        stats.writtenKeys++;
        if (value === null) kv.delete(key);
        else {
          kv.set(key, value);
          stats.writtenBytes += Buffer.byteLength(value);
        }
      }
    },
    async messages(q) {
      if (q.dirty) return [];
      assert.ok(q.ids, "健康索引仅应读取候选消息");
      stats.messages += q.ids.length;
      return q.ids.map(id => rows[Number(id.slice(1))]);
    },
    async repair() { stats.repaired = true; }
  };
  async function measure(action) {
    stats = { messages: 0, readKeys: 0, writtenKeys: 0, readBytes: 0, writtenBytes: 0 };
    const start = performance.now();
    const result = await action();
    const ms = performance.now() - start;
    assert.ok(!stats.repaired, "健康索引触发修复");
    return { result, data: { ms, ...stats } };
  }
  return { kv, rows, source, measure };
}

async function snapshot(kv, label) {
  const name = path.join(output, label + ".jsonl");
  const stream = createWriteStream(name + ".pending");
  let bytes = 0;
  for (const [key, value] of kv) {
    bytes += Buffer.byteLength(value);
    if (!stream.write(JSON.stringify([key, value]) + "\n")) await once(stream, "drain");
  }
  stream.end();
  await once(stream, "close");
  await rename(name + ".pending", name);
  console.log("snapshot", label, bytes, "bytes");
  return bytes;
}

async function sqliteSize(kv, label) {
  const dir = await mkdtemp(path.join(output, label + "-"));
  const file = path.join(dir, "general.sqlite");
  const sqlite = new DatabaseSync(file);
  let meta;
  try {
    sqlite.exec("PRAGMA page_size=4096; CREATE TABLE general_index (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)");
    const insert = sqlite.prepare("INSERT INTO general_index VALUES (?, ?)");
    const start = performance.now();
    sqlite.exec("BEGIN");
    for (const [key, value] of kv) insert.run(key, Buffer.from(value));
    sqlite.exec("COMMIT");
    const writeMs = performance.now() - start;
    const { n, bytes } = sqlite.prepare("SELECT count(*) AS n, sum(length(value)) AS bytes FROM general_index").get();
    assert.equal(n, kv.size);
    meta = { version: sqlite.prepare("SELECT sqlite_version() AS v").get().v, n, bytes, writeMs };
  } finally {
    sqlite.close();
  }
  const diskBytes = (await stat(file)).size;
  await unlink(file);
  await rmdir(dir);
  return { ...meta, diskBytes };
}

async function sample(db, action, reset) {
  const runs = [];
  for (let i = 0; i < warmups + samples; i++) {
    const { data } = await db.measure(action);
    if (i >= warmups) runs.push(data);
    if (reset) await db.measure(reset);
  }
  const median = runs.slice().sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)];
  return { ...median, samplesMs: runs.map(run => run.ms) };
}

async function search(api, db, { query, domain }) {
  const tool = api.createGeneralHistoryTools({ source: db.source }).find(item => item.name === "conversation_search");
  const reply = await tool.execute({ parsedArgs: { query, limit: 5, domain }, emitNotice() {} });
  return Array.from(reply.content.matchAll(/^- \[(m\d+) \|/gm), match => match[1]);
}

async function benchmark(api, name, n, oracle, reference) {
  const db = memory(n);
  const { kv, source, rows, measure } = db;
  const { data: cold } = await measure(async () => {
    for (let end = n; end > 0; end -= 100) await api.applyGeneralIndexChanges(source, rows.slice(end - 100, end));
  });
  const label = name + "-" + n;
  console.log(label, "built", cold.ms.toFixed(1), "ms");
  const bytes = await snapshot(kv, label);
  const sqlite = await sqliteSize(kv, label);
  assert.equal(sqlite.bytes, bytes);
  const metrics = {};
  for (const kind of Object.keys(groups)) {
    const probe = probes.find(item => item.kind === kind);
    metrics[kind] = await sample(db, () => search(api, db, probe));
  }
  const tokio = probes.find(item => item.query === "Tokio");
  metrics.precheck = await sample(db, async () => {
    const reply = await api.precheckIndexedGeneralHistory(source, {
      activeSegmentId: "new", userText: "之前讨论过的 Tokio 怎么工作？"
    });
    assert.ok(reply.pointers.some(p => p.msgId === tokio.targetId));
  });
  const cases = [];
  for (const [i, p] of probes.entries()) {
    const { result: ids } = await measure(() => search(api, db, p));
    const expected = reference ? reference[i].expected : (await measure(() => search(oracle, db, p))).result;
    assert.ok(expected.includes(p.targetId), JSON.stringify({ p, expected }));
    cases.push({
      ...p, ids, expected,
      recalled: ids.includes(p.targetId), exact: JSON.stringify(ids) === JSON.stringify(expected)
    });
  }
  const inserted = row(n);
  const removed = { id: inserted.id, seq: inserted.seq, segmentPosition: inserted.segmentPosition };
  metrics.append = await sample(db, () => api.applyGeneralIndexChanges(source, [inserted]),
    () => api.applyGeneralIndexChanges(source, [removed]));
  assert.ok(metrics.append.writtenBytes);
  const recalled = cases.filter(item => item.recalled).length;
  const exact = cases.filter(item => item.exact).length;
  console.log(label, "sqlite", sqlite.diskBytes, "recall", recalled, "exact", exact, "out of", cases.length);
  return { name, n, cold, bytes, keys: kv.size, sqlite, metrics, recalled, exact, cases };
}

const report = {
  node: process.version, cpu: cpus()[0].model.trim(), icu: process.versions.icu, esbuild: version,
  baseline, target, warmups, samples, sizes,
  command: "node --max-old-space-size=8192 scripts/general-index-benchmark.mjs " + target,
  scope: "Node 内存 KV 与合成历史。建索引从空库起每批 100 条，由新到旧。冷建单次，其余计时为预热后 9 次中位数。查询运行 conversation_search 工具，含候选回读、格式化和结果 ID 提取。追加只计索引写入，不含删除复原。均不含设备、磁盘、跨进程和模型。",
  probes: "前 461 条内植入 24 个早期目标，按高频、多词、域名限定、稀有词各 6 个查询。每条查询指定 1 个目标，recalled 统计进入前 5 的数量，exact 统计全部返回 ID 及顺序一致的查询数。expected 用旧索引取消 4 块上限后的结果。计时取各类第 1 个查询。",
  storage: "bytes 为 UTF-8 值长度。sqlite.diskBytes 为与 Android general_index 同表结构的桌面 SQLite 文件大小。空库以 4096 字节页一次写入全部活跃索引键值，提交关闭后统计，不含消息原文、应用其他表、增量写入碎片和日志。",
  results: []
};
await mkdir(output, { recursive: true });
const oracle = await load(baseline, true);
for (const [name, ref] of Object.entries({ before: baseline, after: target })) {
  const api = await load(ref);
  for (const n of sizes) {
    const reference = report.results.find(item => item.n === n)?.cases;
    const data = await benchmark(api, name, n, oracle, reference);
    report.results.push(data);
    await writeFile(path.join(output, "benchmark.json"), JSON.stringify(report, null, 2) + "\n");
  }
}
