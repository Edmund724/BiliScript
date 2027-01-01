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

async function seedHistory(name, id, version) {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("临时浏览器数据库仍被占用"));
  });
  await request(indexedDB.deleteDatabase(name));
  const open = indexedDB.open(name, version);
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
    for (const record of version === 6 ? [video, archive] : [body(id, messages), video, archive]) {
      meta.put({
        id: record.id, kind: "chat", contextKey: record === video ? "bilibili|BV1mAam6tEL8|101" : "general",
        title: "旧对话", isVideoContext: record === video, messageCount: record.messages.length, createdAt: 1, updatedAt: 2
      });
      bodies.put(record);
    }
    if (version === 6) return;
    db.createObjectStore("general_segment_anchors", { keyPath: "segmentId" }).put({ segmentId: "seg-a", anchor });
    const index = db.createObjectStore("general_search_index", { keyPath: "key" });
    index.put({ key: "obsolete", value: "旧缓存" });
    if (version === 9) {
      const store = db.createObjectStore("general_messages", { keyPath: "id" });
      store.createIndex("by_seq", "seq");
      store.createIndex("by_segment", ["segmentId", "seq"]);
      const segments = db.createObjectStore("general_segments", { keyPath: "segmentId" });
      segments.put({ segmentId: "seg-a", count: 4 });
      segments.put({ segmentId: "seg-b", count: 2 });
      db.createObjectStore("general_pending", { keyPath: "id" }).createIndex("by_seq", "seq");
      db.createObjectStore("general_ref_counts", { keyPath: "id" }).put({ id: attachment.idbRef, count: 1 });
      const totals = { count: messages.length, lastSeq: messages.length, withImages: 0, bytes: 0 };
      messages.forEach((item, pos) => {
        const segmentId = pos < 4 ? "seg-a" : "seg-b";
        const row = {
          id: item.id, seq: pos + 1, segmentId, segmentPosition: pos < 4 ? pos : pos - 4, message: { ...item, segmentId }
        };
        totals.bytes += new TextEncoder().encode(JSON.stringify(row)).length;
        store.put(row);
      });
      bodies.put({ ...body(id, []), totals });
      index.put({ key: "_indexVersion", value: "4-intl" });
      index.put({ key: "meta", value: JSON.stringify({ version: "4-intl", count: messages.length }) });
      index.put({ key: "l:0", value: JSON.stringify([2, 6, 4, 3, 3, 3]) });
    }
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

async function verifyUpgrade(version) {
  await withBrowser({ muted: true, profilePrefix }, async ctx => {
    assert.ok(path.basename(ctx.browser.profileDir).startsWith(profilePrefix));
    const { cdp } = await attachPage(ctx.browser);
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
    const handle = await worker.connect();
    ctx.cdps = [cdp, handle.cdp];
    const url = await worker.evaluate('chrome.runtime.getURL("entry/feedback.html?upgrade")');
    await cdp.send("Page.navigate", { url });
    await waitFor("扩展存储上下文", () => cdp.evaluate(`location.href === ${JSON.stringify(url)} && !!chrome.runtime?.id`));
    const inspect = fn => cdp.evaluate(`(${fn})(${JSON.stringify(database)}, ${JSON.stringify(mainId)}, ${version})`);
    const send = (op, params) => cdp.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: "subtitle-cache", op, ...params })})`);
    const before = await inspect(seedHistory);
    if (version === 6) {
      const { conversation: video } = await send("get-conversation", { id: "conv-video" });
      check("3.2.0 视频按旧 ID 恢复", video.messages, [{ ...before.video.messages[0], segmentId: "video:conv-video" }]);
      const migrated = await inspect(readStoredRows);
      check("3.2.0 会话只保存一份正文", [migrated.version, migrated.count, migrated.video.messages, migrated.archive.messages],
        [10, 2, [], []]);
      const reply = { role: "assistant", id: "a1", content: "视频回答" };
      await send("upsert-conversation-atomic", { conversation: { ...video, messages: [...video.messages, reply] } });
      const { rows } = await send("read-general-messages", { query: { recent: 5 } });
      check("视频可跨段检索", rows.map(row => row.message.content), [video.messages[0].content, reply.content]);
      const { rows: neighbors } = await send("read-general-messages", { query: { around: rows[0].id, radius: 2 } });
      check("视频可按检索 ID 读取本段上下文", neighbors.map(row => row.id), rows.map(row => row.id));
      const { conversation: resumed } = await send("get-conversation", { id: video.id });
      check("升级后能在原段追问", resumed.messages, [...video.messages, { ...reply, segmentId: "video:conv-video" }]);
      await send("delete-conversation-atomic", { ids: [video.id] });
      const { conversation: archive } = await send("get-conversation", { id: before.archive.id });
      check("删除视频保留旧普通段同名消息", archive.messages[0].content, before.archive.messages[0].content);
      check("删除视频只清理目标段", (await inspect(readStoredRows)).count, 1);
      return;
    }
    const first = await send("read-general-index", { keys: ["meta", "obsolete", "l:0"] });
    check(`v${version} 首次检索已切换到新编码`, [JSON.parse(first.entries.meta).version, first.entries.obsolete], ["5-intl", undefined]);
    const block = Buffer.from(first.entries["l:0"], "base64");
    const { rows: recent } = await send("read-general-messages", { query: { recent: 10 } });
    const occupied = Array.from({ length: block.length / 8 }, (_, i) => block.readDoubleLE(i * 8) > 0);
    const videoHits = recent.filter(row => row.message.segmentId === "video:conv-video");
    check("视频与普通段同名消息可独立召回", [videoHits.map(row => row.message.content), new Set(recent.map(row => row.id)).size],
      [[before.video.messages[0].content], before.messages.length + 1]);
    check("普通消息的检索 ID 保持不变", recent.filter(row => !videoHits.includes(row)).map(row => row.id),
      before.messages.map(message => message.id));
    check("长度块按共享序号记录双精度长度，其他段的位置留空",
      occupied, Array.from({ length: recent.at(-1).seq }, (_, i) => recent.some(row => row.seq === i + 1)));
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
    const keys = recent.map(row => "d:" + row.id);
    const entries = await waitFor("迁移后完成索引补建", async () => {
      const { entries } = await send("read-general-index", { keys: ["meta", ...keys] });
      return entries?.meta && JSON.parse(entries.meta).count === keys.length && entries;
    });
    check("共享索引同时包含普通和视频消息", keys.filter(key => entries[key]), keys);
    const saved = await inspect(readStoredRows);
    check("数据库 v10 已持久化消息和索引", [saved.version, saved.count, saved.indexed], [10, 8, true]);
    check("主流元数据不再存放原文，时间不变", [saved.main.messages, saved.main.updatedAt], [[], 2]);
    check("视频只保留分段引用，旧普通记录等待读取时合并",
      [saved.video.messages, saved.video.segmentId, saved.archive.messages, saved.archive.segmentId],
      [[], "video:conv-video", [], "legacy:conv-archive"]);
    const { conversation: video } = await send("get-conversation", { id: "conv-video" });
    check("视频和普通段复用消息 ID 后仍各自可读", video.messages,
      [{ ...before.video.messages[0], segmentId: "video:conv-video" }]);
  });
}

try {
  await verifyUpgrade(6);
  await verifyUpgrade(8);
  await verifyUpgrade(9);
} finally {
  await writeEvidence(output, { checks });
}
