import assert from "node:assert/strict";
import path from "node:path";
import {
  artifactDir, attachPage, createWorkerSession, log, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const profilePrefix = "biliscript-upgrade-";
const mainId = "general-main-stream";
const database = "biliscript-subtitle-store";
const checks = [];
const output = artifactDir(path.join("scenarios", "general-chat-upgrade"));

function check(name, actual, expected) {
  assert.deepEqual(actual, expected, name);
  checks.push(name);
  log("PASS " + name);
}

async function seedVersionEight(name, id) {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("临时浏览器数据库仍被占用"));
  });
  await request(indexedDB.deleteDatabase(name));
  const open = indexedDB.open(name, 8);
  const attachment = { name: "旧记录.txt", mime: "text/plain", byteLength: 6, idbRef: "att-q2" };
  const messages = [
    { id: "q1", segmentId: "seg-a", role: "user", content: "轨道参数" },
    { id: "a1", role: "assistant", content: "轨道周期为九十分钟" },
    { id: "q2", segmentId: "seg-a", role: "user", content: "起点在哪里", attachments: [attachment] },
    { id: "a2", role: "assistant", content: "发射场" },
    { id: "q3", segmentId: "seg-b", role: "user", content: "何时返回" },
    { id: "a3", role: "assistant", content: "周五返航" }
  ];
  const anchor = { text: "轨道周期", coveredMessageCount: 2, coveredMessageIds: ["q1", "a1"], boundaryHash: "n41lai" };
  const body = (id, messages) => ({ id, messages, kind: "chat", updatedAt: 2 });
  const video = body("conv-video", [{ id: "q1", role: "user", content: "视频问题" }]);
  const archive = body("conv-archive", [{ id: "a1", role: "assistant", content: "归档回答" }]);
  open.onupgradeneeded = () => {
    const db = open.result;
    const meta = db.createObjectStore("conversation_meta", { keyPath: "id" });
    const bodies = db.createObjectStore("conversation_messages", { keyPath: "id" });
    for (const record of [body(id, messages), video, archive]) {
      meta.put({
        id: record.id, kind: "chat", contextKey: record === video ? "bilibili|BV1mAam6tEL8|101" : "general",
        title: "旧对话", isVideoContext: record === video, messageCount: record.messages.length, createdAt: 1, updatedAt: 2
      });
      bodies.put(record);
    }
    db.createObjectStore("general_segment_anchors", { keyPath: "segmentId" }).put({ segmentId: "seg-a", anchor });
    db.createObjectStore("general_search_index", { keyPath: "key" }).put({ key: "meta", value: '{"docs":[]}' });
    db.createObjectStore("chat_images", { keyPath: "id" }).put({
      id: attachment.idbRef, conversationId: id, kind: "text", name: attachment.name, mime: attachment.mime,
      blob: new Blob(["QX4729"], { type: attachment.mime }), byteLength: 6, createdAt: 1, updatedAt: 2
    });
  };
  const db = await request(open);
  db.close();
  return { messages, video, archive, anchor };
}

async function readStoredRows(name, id) {
  const read = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const db = await read(indexedDB.open(name));
  try {
    const tx = db.transaction(["conversation_messages", "general_messages", "general_search_index"]);
    const bodies = tx.objectStore("conversation_messages");
    const [main, video, archive, count, entry] = await Promise.all([
      read(bodies.get(id)), read(bodies.get("conv-video")), read(bodies.get("conv-archive")),
      read(tx.objectStore("general_messages").count()), read(tx.objectStore("general_search_index").get("d:a1"))
    ]);
    return { version: db.version, main, video, archive, count, indexed: Boolean(entry?.value) };
  } finally {
    db.close();
  }
}

try {
  await withBrowser({ muted: true, profilePrefix }, async ctx => {
    assert.ok(path.basename(ctx.browser.profileDir).startsWith(profilePrefix));
    const { cdp } = await attachPage(ctx.browser);
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
    const handle = await worker.connect();
    ctx.cdps = [cdp, handle.cdp];
    const url = await worker.evaluate('chrome.runtime.getURL("entry/feedback.html?upgrade")');
    await cdp.send("Page.navigate", { url });
    await waitFor("扩展存储上下文", () => cdp.evaluate(`location.href === ${JSON.stringify(url)} && !!chrome.runtime?.id`));
    const inspect = fn => cdp.evaluate(`(${fn})(${JSON.stringify(database)}, ${JSON.stringify(mainId)})`);
    const send = (op, params) => cdp.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: "subtitle-cache", op, ...params })})`);
    const before = await inspect(seedVersionEight);
    const { rows } = await send("read-general-messages", { query: { ids: ["a1"] } });
    check("按 ID 读取一条旧段消息并恢复段号", rows?.map(({ id, message }) =>
      [id, message.segmentId, message.content]), [["a1", "seg-a", before.messages[1].content]]);
    const { conversation } = await send("get-conversation", { id: mainId });
    check("完整读取保留顺序、正文和附件引用", conversation.messages, before.messages.map((message, index) =>
      ({ ...message, segmentId: index < 4 ? "seg-a" : "seg-b" })));
    const { chatImage } = await send("get-chat-image", { id: "att-q2" });
    check("旧附件仍可读取", chatImage?.dataUrl, "data:text/plain;base64," + Buffer.from("QX4729").toString("base64"));
    const { summaryAnchor } = await send("get-general-segment-anchor", { segmentId: "seg-a" });
    check("已有分段摘要保持有效", summaryAnchor, before.anchor);
    const keys = before.messages.map(message => "d:" + message.id);
    const entries = await waitFor("迁移后完成索引补建", async () => {
      const { entries } = await send("read-general-index", { keys: ["meta", ...keys] });
      return entries?.meta && JSON.parse(entries.meta).count === keys.length && entries;
    });
    check("新索引包含每条通用主流消息", keys.filter(key => entries[key]), keys);
    const saved = await inspect(readStoredRows);
    check("数据库升至 v9 并持久化消息和索引", [saved.version, saved.count, saved.indexed], [9, 6, true]);
    check("主流元数据不再存放原文，时间不变", [saved.main.messages, saved.main.updatedAt], [[], 2]);
    check("视频与其他通用会话仍保留旧记录", [saved.video, saved.archive], [before.video, before.archive]);
  });
} finally {
  await writeEvidence(output, { checks });
}
