import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { attachPage, createWorkerSession, log, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const [directory = ".scratch/p13-results", ...selection] = process.argv.slice(2).filter(arg => arg !== "--");
const snapshots = ["before", "after"].flatMap(stage => [10000, 50000, 100000].map(size => stage + "-" + size));
const profilePrefix = "biliscript-index-bench-";
const batchSize = 2048;

async function openIndex() {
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
  const db = await open();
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
    async finish() {
      db.close();
      const reopened = await open();
      const index = reopened.transaction(store).objectStore(store);
      const [count, meta] = await Promise.all([request(index.count()), request(index.get("meta"))]);
      reopened.close();
      return { count, documents: meta ? JSON.parse(meta.value).count : 0 };
    }
  };
}

async function writeIndex(cdp, file) {
  const { result } = await cdp.send("Runtime.evaluate", { expression: "(" + openIndex + ")()", awaitPromise: true });
  assert.ok(result.objectId);
  const call = async (method, rows) => {
    const response = await cdp.send("Runtime.callFunctionOn", {
      objectId: result.objectId,
      functionDeclaration: "function(rows){return this." + method + "(rows)}",
      arguments: rows ? [{ value: rows }] : [],
      returnByValue: true, awaitPromise: true
    });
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
  const saved = await call("finish");
  assert.equal(saved.count, count);
  return { ...saved, valueBytes };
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
      scope: "每次使用全新扩展配置，按快照顺序写入独立索引表，重开计数，正常退出后统计扩展 IndexedDB 文件。fileBytes 为文件长度总和，allocatedBytes 为 stat.blocks × 512，包含数据库内部日志和空库开销。"
    };
  });
  log(name + " entries=" + evidence.count + " fileBytes=" + evidence.fileBytes + " allocatedBytes=" + evidence.allocatedBytes);
  await writeEvidence(directory, evidence, { filename: "edge-" + name + ".json" });
}

for (const name of selection.length ? selection : ["empty", ...snapshots]) {
  assert.ok(name === "empty" || snapshots.includes(name), "不支持的索引快照 " + name);
  await measure(name);
}
