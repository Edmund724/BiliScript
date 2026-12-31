import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, version } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 8 << 20 }).trimEnd();
const revision = ref => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
const baseline = revision("839c79515f067fb423fa10ecb03f5d2883afa267");
const [target = "HEAD", output = ".scratch/general-perf/bench.json"] = process.argv.slice(2);
const coldSamples = 3;
const warmups = 2;
const samples = 9;

async function load(ref) {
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
        builder.onLoad({ filter: /.*/, namespace: "snapshot" }, args => ({
          contents: git("show", ref + ":" + args.path), loader: "ts"
        }));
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

function messageAt(kind, i) {
  const content = kind === "repeated"
    ? ("第" + i + "条记录，今天整理视频阅读器的笔记。讨论了字幕时间轴、离线导出、合并历史消息的方法，以及跟进事项。").repeat(2)
    : (i % 2 ? "答复：" : "请处理：") + topics[i % topics.length] + " 编号 P-" + i + "。" +
      topics[(Math.floor(i / topics.length) + 3) % topics.length] + "本周核对第 " + (i % 37 + 1) + " 个样本。";
  return {
    id: "m" + i, segmentId: "seg" + Math.floor(i / 20), role: i % 2 ? "assistant" : "user",
    createdAt: 1700000000000 + i * 1000,
    content: content + (i === 5 ? " Tokio work-stealing 异步调度器。" : "") +
      (kind === "mixed" && i === 334 ? " 视频 BV1tQCjz9EE8 对应 parseCueTimes v1.7.2。" : "")
  };
}

function memory(history) {
  const rows = history.map((message, i) => ({ message, id: message.id, seq: i + 1, segmentPosition: i % 20 }));
  const byId = new Map(rows.map(row => [row.id, row]));
  const kv = new Map();
  let counters;
  const track = n => { counters.messages += n; };
  const source = {
    async read(keys) {
      const values = Object.create(null);
      counters.readKeys += keys.length;
      for (const key of keys) {
        const value = kv.get(key);
        if (value === undefined) continue;
        values[key] = value;
        counters.readBytes += Buffer.byteLength(value);
      }
      return values;
    },
    async write(changes) {
      for (const [key, value] of Object.entries(changes)) {
        counters.writtenKeys++;
        if (value === null) kv.delete(key);
        else {
          kv.set(key, value);
          counters.writtenBytes += Buffer.byteLength(value);
        }
      }
    },
    async messages(q) {
      let found;
      if (q.ids) found = q.ids.map(id => byId.get(id)).filter(Boolean);
      else if (q.sequences) found = q.sequences.map(seq => rows[seq - 1]).filter(Boolean);
      else if (q.segmentId) found = rows.filter(row => row.message.segmentId === q.segmentId);
      else if (q.around) {
        const index = byId.get(q.around).seq - 1;
        found = rows.slice(Math.max(index - q.radius, 0), index + q.radius + 1);
      } else if (q.recent) {
        const end = q.before == null ? rows.length : q.before - 1;
        found = rows.slice(Math.max(0, end - q.recent), end);
      } else if (q.dirty) found = [];
      else throw new Error("未知查询 " + JSON.stringify(q));
      track(found.length);
      return found;
    },
    async repair() { counters.repaired = true; }
  };
  return {
    source, rows, track, kv, byId,
    all() { track(history.length); return history; },
    async measure(fn) {
      counters = { messages: 0, readKeys: 0, writtenKeys: 0, readBytes: 0, writtenBytes: 0 };
      const start = performance.now();
      const value = await fn();
      const ms = performance.now() - start;
      assert.ok(!counters.repaired, "健康索引触发修复");
      return { value, data: { ms, ...counters } };
    }
  };
}

function summarize(runs) {
  const median = runs.slice().sort((a, b) => a.ms - b.ms)[Math.floor(runs.length / 2)];
  return { ...median, samplesMs: runs.map(row => row.ms) };
}

async function benchmark(api, legacy, kind, n) {
  const history = Array.from({ length: n }, (_, i) => messageAt(kind, i));
  const db = memory(history);
  const { source } = db;
  async function buildIndex() {
    let batches = 0;
    if (legacy) {
      do { batches++; } while (!await api.syncGeneralIndex(source, db.all()));
    } else {
      for (let end = n; end > 0; end -= 100) {
        const batch = db.rows.slice(Math.max(0, end - 100), end);
        db.track(batch.length);
        await api.applyGeneralIndexChanges(source, batch);
        batches++;
      }
    }
    return batches;
  }
  const builds = [];
  for (let i = 0; i < coldSamples; i++) {
    db.kv.clear();
    const { value, data } = await db.measure(buildIndex);
    builds.push({ ...data, batches: value });
  }
  const bytes = Array.from(db.kv.values()).reduce((total, value) => total + Buffer.byteLength(value), 0);
  const results = { cold: summarize(builds), bytes, keys: db.kv.size };
  const tool = (name, args) => {
    const deps = legacy ? { getMessages: db.all, indexStore: source } : { source };
    return api.createGeneralHistoryTools(deps).find(item => item.name === name).execute({ parsedArgs: args, emitNotice() {} });
  };
  async function sample(name, action, verify, reset) {
    const runs = [];
    for (let i = 0; i < warmups + samples; i++) {
      const { value, data } = await db.measure(action);
      verify(value, data);
      if (i >= warmups) runs.push(data);
      if (reset) await reset();
    }
    results[name] = summarize(runs);
  }
  const query = { activeSegmentId: "new", userText: "之前讨论过的 Tokio 调度器怎么工作？" };
  await sample("precheck",
    () => legacy ? api.precheckIndexedGeneralHistory(db.all(), query, source) : api.precheckIndexedGeneralHistory(source, query),
    reply => assert.ok(reply.pointers.some(pointer => pointer.msgId === "m5"), "遗漏旧段 Tokio 记录"));
  await sample("common", () => tool("conversation_search", { query: "字幕" }),
    reply => assert.match(reply.content, /\[m\d+\b.*字幕/));
  if (kind === "mixed") {
    await sample("entity", () => tool("conversation_search", { query: "BV1tQCjz9EE8" }),
      reply => assert.match(reply.content, /m334\b/));
  }
  await sample("read", () => tool("conversation_read", { msgId: "m5", around: 2 }),
    reply => assert.match(reply.content, /Tokio/));
  if (!legacy) {
    await sample("scan", () => tool("conversation_search", { query: "Tokio work-stealing", fullHistory: true }),
      (reply, data) => {
        assert.match(reply.content, /\[m5\b.*Tokio/);
        assert.equal(data.messages, n);
      });
  }
  const added = { ...messageAt(kind, n), content: "核对新增记录 queueDelta。" + history[n - 1].content };
  const next = [...history, added];
  const insert = { id: added.id, seq: n + 1, segmentPosition: 0, message: added };
  const remove = { id: added.id, seq: n + 1, segmentPosition: 0 };
  const sync = async add => {
    if (legacy) {
      const input = add ? next : history;
      db.track(input.length);
      assert.equal(await api.syncGeneralIndex(source, input), true);
    } else {
      db.track(Number(add));
      await api.applyGeneralIndexChanges(source, [add ? insert : remove]);
    }
  };
  await sample("append", () => sync(true), (_, data) => assert.ok(data.writtenBytes, "追加后没有写入索引"), () => sync(false));
  await sync(true);
  db.rows.push(insert);
  db.byId.set(added.id, insert);
  history.push(added);
  const reply = await tool("conversation_search", { query: "queueDelta" });
  assert.ok(reply.content.includes(added.id) && reply.content.includes("queueDelta"), "未搜到追加的消息");
  return results;
}

const refs = target === "--baseline-only" ? [baseline] : [baseline, revision(target)];
const report = {
  node: process.version, cpu: cpus()[0].model.trim(), icu: process.versions.icu, esbuild: version,
  refs, coldSamples, warmups, samples,
  command: "node scripts/general-history-benchmark.mjs " + (refs[1] ?? "--baseline-only"),
  scope: "同一 Node 进程，内存 KV，合成历史。包含分词、序列化和 KV 值字节计数，不含消息建库、跨进程、磁盘和模型耗时。",
  metrics: {
    cold: "从空索引开始，先补最近记录，每批 100 条，取多次完整补建耗时中位数。其余耗时取预热后中位数。",
    messages: "传给索引、检索或读取的原文条次，含重复读取。追加计入新增消息本身。",
    bytes: "建成索引的 UTF-8 值字节数，不含键和原文。readBytes 和 writtenBytes 统计各操作读取和写入的 KV 值。readKeys 含未命中的键，writtenKeys 含删除。",
    queries: "precheck 检查 Tokio，common 检索高频词字幕，entity 检索 BV 号，read 读取 Tokio 消息及前后各两条。仅新版支持 scan 显式全文检索，目标在最早一批。",
    append: "测量追加一条消息时的索引更新，不含删除复原。repeated 使用同一模板，mixed 混排八种中英文主题。"
  },
  cases: []
};
const apis = await Promise.all(refs.map(load));
if (apis[1]) assert.equal(typeof apis[1].applyGeneralIndexChanges, "function", "请指定包含增量检索实现的提交。");
for (const kind of ["repeated", "mixed"]) {
  for (const n of [1000, 5000, 10000]) {
    for (const [index, api] of apis.entries()) {
      const metrics = await benchmark(api, index === 0, kind, n);
      const name = index === 0 ? "baseline" : "current";
      report.cases.push({ kind, n, name, ...metrics });
      console.log(kind, n, name, Object.entries(metrics).map(([key, value]) =>
        key + "=" + (value.ms === undefined ? value : value.ms.toFixed(3) + "ms")).join(" "));
    }
  }
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
console.log(path.resolve(output));
