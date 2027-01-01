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

async function bundle(ref, contents, indexVersion) {
  const result = await build({
    stdin: { contents, sourcefile: "benchmark.js" },
    write: false, bundle: true, format: indexVersion ? "iife" : "esm", platform: "neutral",
    plugins: [{
      name: "git-snapshot",
      setup(builder) {
        builder.onResolve({ filter: /^\./ }, args => ({
          path: path.posix.join(args.namespace === "snapshot" ? path.posix.dirname(args.importer) : "packages/core/src/ai",
            args.path.replace(/\.js$/, ".ts")), namespace: "snapshot"
        }));
        builder.onLoad({ filter: /.*/, namespace: "snapshot" }, args => {
          let source = git("show", ref + ":" + args.path);
          if (args.path.endsWith("/general-index.ts")) {
            source += "\nexport { queryWeights };";
            if (indexVersion) {
              const call = "tokenize(doc);";
              assert.equal(source.split(call).length, 2);
              source = source.replace(call, "doc.tokens = new Map(change.tokens); doc.docLen = change.docLen;");
            }
          }
          if (indexVersion && args.path.endsWith("/general-index-directory.ts")) {
            const declaration = /export const GENERAL_INDEX_VERSION = [^;]+;/;
            assert.match(source, declaration);
            source = source.replace(declaration, "export const GENERAL_INDEX_VERSION = " + JSON.stringify(indexVersion) + ";");
          }
          return { contents: source, loader: "ts" };
        });
      }
    }]
  });
  return result.outputFiles[0].text;
}

async function load(ref) {
  const source = await bundle(ref, 'export * from "./general-index.js";export * from "./general-recall.js";');
  return import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
}

function deviceProbe(rankGeneralIndex, applyGeneralIndexChanges, cases, updates) {
  async function check(read, { query, domain, weights, expected }, scoreBlocks) {
    const result = await rankGeneralIndex({ read, scoreBlocks }, {}, new Map(weights), { limit: 5, domain });
    const hits = result.candidates.map(({ msgId, score }) => ({ msgId, score }));
    if (result.partial || result.repair || result.unavailable || hits.length !== expected.length ||
        hits.some(({ msgId, score }, j) => msgId !== expected[j].msgId || !Number.isFinite(score) ||
          Math.abs(score - expected[j].score) > 1e-12 * Math.abs(expected[j].score))) {
      throw new Error("设备评分与完整评分不一致：" + JSON.stringify({ query, hits, expected }));
    }
    return hits;
  }
  function run(read, i, scoreBlocks) {
    return check(read, cases[i], scoreBlocks);
  }
  function change(read, write, kind, restore) {
    const mutation = updates[kind];
    return applyGeneralIndexChanges({ read, write }, [restore ? mutation.undo : mutation.action]);
  }
  function verify(read, kind, restore, scoreBlocks) {
    const mutation = updates[kind];
    return check(read, restore ? mutation.restored : mutation.changed, scoreBlocks);
  }
  return { cases, run, mutations: Object.keys(updates), change, verify };
}

async function writeProbe(ref, api, label, { n, cases, mutations }) {
  const prepareQuery = ({ kind, query, targetId, domain, exhaustive }) => ({
    kind, query, targetId, domain, expected: exhaustive, weights: [...api.queryWeights(query, domain ?? "")]
  });
  function prepareChange(change) {
    if (!change.message) return change;
    const [doc] = api.buildChangedDocuments([change]);
    return { ...change, tokens: [...doc.tokens], docLen: doc.docLen };
  }
  const updates = {};
  for (const { kind, action, undo } of changes(n)) {
    updates[kind] = {
      action: prepareChange(action), undo: prepareChange(undo),
      changed: prepareQuery(mutations[kind].changed), restored: prepareQuery(mutations[kind].restored)
    };
  }
  const source = await bundle(ref, [
    'import { rankGeneralIndex } from "./general-index-ranking.js";',
    'import { applyGeneralIndexChanges } from "./general-index.js";',
    "globalThis.generalIndexProbe = (" + deviceProbe + ")(rankGeneralIndex, applyGeneralIndexChanges,",
    JSON.stringify(cases.map(prepareQuery)) + ", " + JSON.stringify(updates) + ");"
  ].join("\n"), api.GENERAL_INDEX_VERSION);
  await writeFile(path.join(output, label + ".js"), source);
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

const [requested = "HEAD", output = ".scratch/p19-results"] = process.argv.slice(2);
const target = revision(requested);
const baseline = revision("0a07e331e35d8bfd7873cd9fceaa6b1196cdea53");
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

function changes(n) {
  const inserted = row(n);
  const old = row(510);
  const edited = { ...old, message: { ...old.message, content: old.message.content.replace("P-510", "P-777777") } };
  const deleted = row(530);
  const remove = ({ id, seq, segmentPosition }) => ({ id, seq, segmentPosition });
  return [
    { kind: "append", action: inserted, undo: remove(inserted), query: n + " 611 612 613 614" },
    { kind: "edit", action: edited, undo: old, query: "510 777777 511 512 513 514" },
    { kind: "delete", action: remove(deleted), undo: deleted, query: "530 531 532 533 534" }
  ];
}

function memory(count) {
  const kv = new Map();
  const rows = Array.from({ length: count }, (_, i) => row(i));
  let stats;
  const source = {
    async read(keys) {
      const values = Object.create(null);
      stats.readCalls++;
      stats.readKeys += keys.length;
      for (const key of keys) {
        const value = kv.get(key);
        if (value === undefined) continue;
        values[key] = value;
        const bytes = Buffer.byteLength(value);
        stats.readBytes += bytes;
        if (key.startsWith("b:")) {
          stats.metadataBlocks++;
          stats.metadataBytes += bytes;
        } else if (key.startsWith("l:") || key.startsWith("L:")) {
          stats.scoreBlocks++;
          stats.scoreBytes += bytes;
        }
      }
      return values;
    },
    async write(changes) {
      stats.writeCalls++;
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
      return q.ids.map(id => rows[Number(id.slice(1))]).filter(row => row?.message);
    },
    async repair() { stats.repaired = true; }
  };
  async function measure(action) {
    stats = {
      messages: 0, readCalls: 0, writeCalls: 0, readKeys: 0, writtenKeys: 0, readBytes: 0, writtenBytes: 0,
      metadataBlocks: 0, metadataBytes: 0, scoreBlocks: 0, scoreBytes: 0
    };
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
    if (reset) await reset();
  }
  const median = runs.slice().sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)];
  return { ...median, samplesMs: runs.map(run => run.ms) };
}

async function search(api, db, { query, domain }) {
  const tool = api.createGeneralHistoryTools({ source: db.source }).find(item => item.name === "conversation_search");
  const reply = await tool.execute({ parsedArgs: { query, limit: 5, domain }, emitNotice() {} });
  return Array.from(reply.content.matchAll(/^- \[(m\d+) \|/gm), match => match[1]);
}

async function rank(api, db, { query, domain }, exhaustive) {
  const result = await api.queryGeneralIndex(db.source, {}, query, { limit: 5, domain, exhaustive });
  assert.ok(!result.partial && !result.repair && !result.unavailable, "健康索引不应降级");
  return result.candidates.map(({ msgId, score }) => {
    assert.ok(Number.isFinite(score));
    return { msgId, score };
  });
}

async function checkQuery(api, db, probe, reference, context) {
  const { result: ids } = await db.measure(() => search(api, db, probe));
  const { result: scores } = await db.measure(() => rank(api, db, probe, false));
  const exhaustive = reference?.exhaustive ?? (await db.measure(() => rank(api, db, probe, true))).result;
  const expected = exhaustive.map(item => item.msgId);
  assert.deepEqual(scores, exhaustive, context);
  assert.deepEqual(ids, expected, context);
  return { ...probe, ids, expected, scores, exhaustive, exact: true };
}

async function measureChanges(api, db, n, metrics, reference) {
  const mutations = {};
  for (const { kind, action, undo, query } of changes(n)) {
    const update = change => api.applyGeneralIndexChanges(db.source, [change]);
    async function verify(change, expected) {
      db.rows[change.seq - 1] = change.message ? change : undefined;
      const result = await checkQuery(api, db, { query }, expected, kind + " " + query);
      assert.equal(result.ids.includes(change.id), !!change.message);
      assert.equal(result.ids.length, change.message ? 5 : 4);
      return result;
    }
    let changed = reference?.[kind].changed;
    let restored = reference?.[kind].restored;
    metrics[kind] = await sample(db, () => update(action), async () => {
      changed = await verify(action, changed);
      await db.measure(() => update(undo));
      restored = await verify(undo, restored);
    });
    assert.ok(metrics[kind].writtenBytes);
    assert.notDeepEqual(changed.scores, restored.scores);
    mutations[kind] = { id: action.id, changed, restored, rounds: warmups + samples };
  }
  return mutations;
}

async function benchmark(api, name, n, reference) {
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
  const cases = [];
  for (const [i, p] of probes.entries()) {
    const timing = p.kind === "mixed" || !metrics[p.kind] ? await sample(db, () => search(api, db, p)) : undefined;
    if (timing && !metrics[p.kind]) metrics[p.kind] = timing;
    const context = JSON.stringify({ name, n, ...p });
    const result = await checkQuery(api, db, p, reference?.cases[i], context);
    assert.ok(result.expected.includes(p.targetId), context);
    cases.push({ ...result, timing, recalled: result.ids.includes(p.targetId) });
  }
  const tokio = probes.find(item => item.query === "Tokio");
  metrics.precheck = await sample(db, async () => {
    const reply = await api.precheckIndexedGeneralHistory(source, {
      activeSegmentId: "new", userText: "之前讨论过的 Tokio 怎么工作？"
    });
    assert.ok(reply.pointers.some(p => p.msgId === tokio.targetId));
  });
  const mutations = await measureChanges(api, db, n, metrics, reference?.mutations);
  for (const [i, probe] of probes.entries()) {
    await checkQuery(api, db, probe, cases[i], label + " 恢复后 " + probe.query);
  }
  const recalled = cases.filter(item => item.recalled).length;
  const exact = cases.filter(item => item.exact).length;
  console.log(label, "sqlite", sqlite.diskBytes, "recall", recalled, "exact", exact, "out of", cases.length);
  return { name, n, cold, bytes, keys: sqlite.n, sqlite, metrics, recalled, exact, cases, mutations, restored: probes.length };
}

const report = {
  node: process.version, cpu: cpus()[0].model.trim(), icu: process.versions.icu, esbuild: version,
  baseline, target, warmups, samples, sizes,
  command: "node --max-old-space-size=8192 scripts/general-index-benchmark.mjs " + target,
  scope: "Node 内存 KV 与合成历史。建索引从空库起每批 100 条，由新到旧。冷建单次，其余计时为预热后 9 次中位数。查询运行 conversation_search 工具，含候选回读、格式化和结果 ID 提取。均不含设备、磁盘、跨进程和模型。",
  changes: "append 追加一条，edit 修改第 511 条正文里的编号，delete 删除第 531 条。只计相应索引更新，含分词与 KV 读写。每次变更与复原后均用目标编号加四个对照编号查验排名，对照基线首次完整评分。全部复原后复测 24 例。",
  probes: "前 461 条内植入 24 个早期目标，按高频、多词、域名限定、稀有词各 6 个查询。每条查询指定 1 个目标，recalled 统计进入前 5 的数量。每条查询均校验工具返回 ID 与排序、优化评分和 exhaustive 完整评分的 Top-5 ID、顺序和未取整分值，并跨版本对照。metrics 取各类第 1 个查询，cases[].timing 包含全部多词查询。",
  reads: "readCalls、writeCalls 统计 KV 读写次数，metadataBlocks 统计 b: 命中键次，scoreBlocks 统计 l: 和 L: 命中键次，合并的长度页计一次。readBytes、writtenBytes 按 UTF-8 值计算，删除键计入 writtenKeys，写入字节记零。messages 只计请求的消息条次。",
  device: "设备脚本固定快照的分词版本，重放查询词权重和变更文档的分词，实测索引更新、数据库读写与评分。Top-5 ID 和顺序须与基线 exhaustive 完全相同，跨引擎分值允许 1e-12 相对误差。Node 逐项严格比较。",
  storage: "bytes 为 UTF-8 值长度。sqlite.diskBytes 为与 Android general_index 同表结构的桌面 SQLite 文件大小。空库以 4096 字节页一次写入全部活跃索引键值，提交关闭后统计，不含消息原文、应用其他表、增量写入碎片和日志。",
  results: []
};
await mkdir(output, { recursive: true });
for (const [name, ref] of Object.entries({ before: baseline, after: target })) {
  const api = await load(ref);
  for (const n of sizes) {
    const reference = report.results.find(item => item.n === n);
    const data = await benchmark(api, name, n, reference);
    await writeProbe(ref, api, name + "-" + n, data);
    report.results.push(data);
    await writeFile(path.join(output, "benchmark.json"), JSON.stringify(report, null, 2) + "\n");
  }
}
