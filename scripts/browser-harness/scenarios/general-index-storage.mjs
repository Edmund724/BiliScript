import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { attachPage, createWorkerSession, log, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const [directory = ".scratch/p16-results", ...selection] = process.argv.slice(2).filter(arg => arg !== "--");
const snapshots = ["before", "after"].flatMap(stage => [10000, 50000, 100000].map(size => stage + "-" + size));
const profilePrefix = "biliscript-index-bench-";
const batchSize = 2048;

async function openIndex(batchSize) {
  const store = "general_search_index";
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const open = () => {
    const req = indexedDB.open("index-benchmark", 1);
    req.onupgradeneeded = () => req.result.createObjectStore(store, { keyPath: "key" });
    return request(req);
  };
  let db = await open();
  const read = async keys => {
    const index = db.transaction(store).objectStore(store);
    const entries = Object.create(null);
    await Promise.all(keys.map(async key => {
      const row = await request(index.get(key));
      if (row) entries[key] = row.value;
    }));
    return entries;
  };
  return {
    async put(rows) {
      const tx = db.transaction(store, "readwrite");
      const index = tx.objectStore(store);
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => reject(tx.error);
      });
      for (const [key, value] of rows) index.put({ key, value });
      return done;
    },
    async verify() {
      db.close();
      db = await open();
      const encoder = new TextEncoder();
      let count = 0;
      let valueBytes = 0;
      let range;
      for (;;) {
        const index = db.transaction(store).objectStore(store);
        const rows = await request(index.getAll(range, batchSize));
        count += rows.length;
        for (const row of rows) valueBytes += encoder.encode(row.value).length;
        if (rows.length < batchSize) break;
        range = IDBKeyRange.lowerBound(rows.at(-1).key, true);
      }
      const { meta } = await read(["meta"]);
      return { count, valueBytes, documents: meta ? JSON.parse(meta).count : 0 };
    },
    async probe() {
      const probe = globalThis.generalIndexProbe;
      const cases = [];
      const metrics = {};
      for (const [i, { query, kind, targetId }] of probe.cases.entries()) {
        const hits = await probe.run(read, i);
        cases.push({ kind, query, targetId, hits, recalled: hits.some(hit => hit.msgId === targetId) });
        if (metrics[kind]) continue;
        const samplesMs = [];
        for (let j = 0; j < 11; j++) {
          const start = performance.now();
          await probe.run(read, i);
          if (j >= 2) samplesMs.push(performance.now() - start);
        }
        metrics[kind] = { query, samplesMs, ms: [...samplesMs].sort((a, b) => a - b)[4] };
      }
      return { metrics, cases };
    },
    close() {
      db.close();
    }
  };
}

async function writeIndex(cdp, file) {
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: "(" + openIndex + ")(" + batchSize + ")", awaitPromise: true
  });
  assert.ok(result.objectId);
  const call = async (method, rows) => {
    const response = await cdp.send("Runtime.callFunctionOn", {
      objectId: result.objectId,
      functionDeclaration: "function(rows){return this." + method + "(rows)}",
      arguments: rows ? [{ value: rows }] : [],
      returnByValue: true, awaitPromise: true
    }, undefined, 120000);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? method);
    return response.result.value;
  };
  let count = 0;
  let valueBytes = 0;
  if (file) {
    const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    let batch = [];
    for await (const line of lines) {
      const [key, value] = JSON.parse(line);
      assert.equal(typeof key, "string");
      assert.equal(typeof value, "string");
      valueBytes += Buffer.byteLength(value);
      count++;
      batch.push([key, value]);
      if (batch.length === batchSize) {
        await call("put", batch);
        batch = [];
      }
    }
    if (batch.length) await call("put", batch);
  }
  const saved = await call("verify");
  assert.equal(saved.count, count);
  assert.equal(saved.valueBytes, valueBytes);
  if (file) {
    const script = await readFile(file.replace(/\.jsonl$/, ".js"), "utf8");
    await cdp.evaluate(script + "\n;void 0");
    const { cases, metrics } = await call("probe");
    assert.equal(cases.length, 24);
    assert.equal(cases.filter(item => item.recalled).length, cases.length);
    Object.assign(saved, { cases, metrics });
  }
  await call("close");
  return saved;
}

async function inspectDisk(profileDir, extensionId) {
  const root = path.join(profileDir, "Default", "IndexedDB");
  const names = (await readdir(root)).filter(name => name.startsWith("chrome-extension_" + extensionId + "_0.indexeddb."));
  assert.ok(names.length, "未找到扩展的 IndexedDB 存储目录");
  const files = [];
  for (const name of names) {
    const folder = path.join(root, name);
    for (const relative of await readdir(folder, { recursive: true })) {
      const info = await stat(path.join(folder, relative));
      if (!info.isFile()) continue;
      files.push({ file: path.join(path.extname(name).slice(1), relative), size: info.size, blocks: info.blocks });
    }
  }
  const allocatedBytes = files.reduce((sum, item) => sum + item.blocks * 512, 0);
  const fileBytes = files.reduce((sum, item) => sum + item.size, 0);
  assert.ok(fileBytes > 0 && allocatedBytes > 0);
  return { fileBytes, allocatedBytes, files };
}

async function measure(name) {
  const file = name === "empty" ? null : path.resolve(directory, name + ".jsonl");
  if (file) await stat(file);
  const evidence = await withBrowser({ profilePrefix }, async ctx => {
    const { browser } = ctx;
    assert.ok(path.basename(browser.profileDir).startsWith(profilePrefix));
    const { cdp } = await attachPage(browser);
    const worker = createWorkerSession({ pageCdp: cdp, browser });
    const handle = await worker.connect();
    ctx.cdps = [cdp, handle.cdp];
    const url = await worker.evaluate('chrome.runtime.getURL("entry/feedback.html?index-benchmark")');
    await cdp.send("Page.navigate", { url });
    await waitFor("扩展存储上下文", () => cdp.evaluate("location.href===" + JSON.stringify(url) + "&&!!chrome.runtime?.id"));
    const saved = await writeIndex(cdp, file);
    assert.equal(saved.documents, file ? Number(name.split("-")[1]) : 0);
    await cdp.send("Browser.close");
    await waitFor("浏览器退出", () => browser.child.exitCode !== null);
    assert.equal(browser.child.exitCode, 0);
    return {
      name, browser: browser.version.Browser, batchSize, ...saved,
      ...await inspectDisk(browser.profileDir, new URL(url).hostname),
      scope: "全新扩展配置，按快照顺序写入独立索引表，重开回读所有值。正常退出后统计扩展 IndexedDB 文件，fileBytes 为文件长度总和，allocatedBytes 为 stat.blocks × 512，包含数据库内部日志和空库开销。",
      timing: "扩展页读取 IndexedDB 并对预分词查询排名，含结果核对，不含扩展消息传输和原文回读。每类首个查询校验后再预热 2 次，记录 9 次计时及中位数，单位毫秒。"
    };
  });
  log(name + " entries=" + evidence.count + " fileBytes=" + evidence.fileBytes + " allocatedBytes=" + evidence.allocatedBytes);
  await writeEvidence(directory, evidence, { filename: "edge-" + name + ".json" });
}

for (const name of selection.length ? selection : ["empty", ...snapshots]) {
  assert.ok(name === "empty" || snapshots.includes(name), "不支持的索引快照 " + name);
  await measure(name);
}
