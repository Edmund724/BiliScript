import { summaryForWrite } from "@biliscript/core/ai/compaction";
import { normalizeConversations } from "@biliscript/core/ai/conversation";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import type { GeneralMessageQuery, GeneralIndexChange } from "@biliscript/core/ai/general-history-port";
import { cleanMessageBody, GENERAL_INDEX_VERSION } from "@biliscript/core/ai/general-index";
import { generalSegmentAnchor, getMessageSegmentId, migrateGeneralAnchor, videoSegmentId } from "@biliscript/core/ai/general-stream";
import { quizMessageId } from "@biliscript/core/ai/quiz-progress";
import {
  CONVERSATION_MESSAGES_IDB_STORE, CONVERSATION_META_IDB_STORE, GENERAL_MESSAGES_IDB_STORE,
  GENERAL_SEGMENTS_IDB_STORE, GENERAL_REF_COUNTS_IDB_STORE, GENERAL_PENDING_IDB_STORE,
  GENERAL_SEQUENCE_INDEX, GENERAL_SCOPE_INDEX, GENERAL_SEGMENT_INDEX, GENERAL_SEGMENT_ANCHORS_IDB_STORE,
  GENERAL_SEARCH_INDEX_IDB_STORE, estimateJsonBytes,
  type ConversationMessagesRecord, type ConversationMetaRecord, type PersistedConversationMessage
} from "./idb-leaf.js";
import { idbReq, walkCursor, walkKeyCursor } from "./idb-request.js";

type ChatBody = Extract<ConversationMessagesRecord, { kind: "chat" }>;
interface Page {
  pageTitle?: string;
  pageOrigin?: string;
}
interface Segment extends Page {
  segmentId: string;
  count: number;
}
interface Row extends Page {
  id: string | [string, string];
  scope: string;
  seq: number;
  segmentId: string;
  segmentPosition: number;
  message: PersistedConversationMessage;
}
interface Totals {
  lastSeq: number;
  count: number;
  withImages: number;
  bytes: number;
}
interface Pending {
  id: Row["id"];
  seq: number;
}

export const GENERAL_INDEX_STORES = [
  GENERAL_MESSAGES_IDB_STORE, GENERAL_PENDING_IDB_STORE, GENERAL_SEARCH_INDEX_IDB_STORE
];
export const CHAT_STREAM_STORES = [
  ...GENERAL_INDEX_STORES, GENERAL_SEGMENTS_IDB_STORE, GENERAL_REF_COUNTS_IDB_STORE, GENERAL_SEGMENT_ANCHORS_IDB_STORE
];

const VERSION_KEY = "_indexVersion";
const INDEX_VERSION = GENERAL_INDEX_VERSION + ":chat";
const VIDEO_PREFIX = videoSegmentId("");
const LEGACY_PREFIX = "legacy:";

function singleSegmentId(id: string, meta: ConversationMetaRecord | undefined) {
  return meta?.isVideoContext === false ? LEGACY_PREFIX + id : videoSegmentId(id);
}

export function isSingleSegment(segmentId: string) {
  return segmentId.startsWith(VIDEO_PREFIX) || segmentId.startsWith(LEGACY_PREFIX);
}

const MAX_SEQ = Number.MAX_SAFE_INTEGER;

export function clearChatStreams(tx: IDBTransaction): void {
  for (const store of CHAT_STREAM_STORES) tx.objectStore(store).clear();
}

function bound(lower: IDBValidKey, upper: IDBValidKey): IDBKeyRange {
  if (typeof IDBKeyRange !== "undefined") return IDBKeyRange.bound(lower, upper);
  return { lower, upper, lowerOpen: false, upperOpen: false, includes() { throw new Error("Unsupported"); } };
}

export function scopeRange(id: string, lower = 0, upper = MAX_SEQ) {
  return bound([id, lower], [id, upper]);
}

async function lastSequence(tx: IDBTransaction, store: string) {
  let last = 0;
  const index = tx.objectStore(store).index(GENERAL_SEQUENCE_INDEX);
  await walkKeyCursor(index, undefined, (_, seq) => {
    last = Number(seq);
    return false;
  }, "prev");
  return last;
}

async function lastLiveOrPendingSequence(tx: IDBTransaction) {
  const [live, pending] = await Promise.all([
    lastSequence(tx, GENERAL_MESSAGES_IDB_STORE), lastSequence(tx, GENERAL_PENDING_IDB_STORE)
  ]);
  return Math.max(live, pending);
}

async function readRows(
  index: IDBIndex,
  query?: IDBValidKey | IDBKeyRange,
  direction: IDBCursorDirection = "next",
  limit = MAX_SEQ,
  accept?: (row: Row) => boolean
): Promise<Row[]> {
  const rows: Row[] = [];
  if (limit <= 0) return rows;
  await walkCursor(index, query, cursor => {
    const row: Row = cursor.value;
    if (!accept || accept(row)) rows.push(row);
    return rows.length < limit;
  }, direction);
  return rows;
}

function segmentRows(tx: IDBTransaction, segmentId: string, limit?: number) {
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SEGMENT_INDEX);
  return readRows(index, bound([segmentId, 0], [segmentId, MAX_SEQ]), "next", limit);
}

export async function segmentPrefix(tx: IDBTransaction, segmentId: string, count: number) {
  const rows = await segmentRows(tx, segmentId, count + 1);
  return rows.map(row => row.message);
}

export async function loadChatBody(tx: IDBTransaction, body: ConversationMessagesRecord | null) {
  if (body?.kind !== "chat") return body;
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SCOPE_INDEX);
  const rows = await readRows(index, scopeRange(body.id));
  body.messages = rows.map(row => row.message);
  if (body.segmentId) {
    const saved = await idbReq(tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE).get(body.segmentId));
    if (saved) body.summaryAnchor = saved.anchor;
  }
  return body;
}

function messageKey(key: Row["id"]) {
  return typeof key === "string" ? key : key[1];
}

function searchable(row: Row) {
  return row.scope === GENERAL_MAIN_STREAM_ID || row.segmentId.startsWith(VIDEO_PREFIX);
}

function searchId(key: Row["id"]) {
  if (typeof key !== "string") return VIDEO_PREFIX + encodeURIComponent(key[0]) + ":" + key[1];
  return key.startsWith(VIDEO_PREFIX) ? VIDEO_PREFIX + ":" + key : key;
}

function searchKey(id: string): Row["id"] {
  if (id.startsWith(VIDEO_PREFIX + ":")) return id.slice(VIDEO_PREFIX.length + 1);
  if (!id.startsWith(VIDEO_PREFIX)) return id;
  const split = id.indexOf(":", VIDEO_PREFIX.length);
  if (split < 0) return id;
  try {
    return [decodeURIComponent(id.slice(VIDEO_PREFIX.length, split)), id.slice(split + 1)];
  } catch {
    return id;
  }
}

function toChange({ id: key, seq, segmentPosition, message, pageTitle, pageOrigin }: Row): GeneralIndexChange {
  const id = searchId(key);
  const [chat] = normalizeConversations([{ id: GENERAL_MAIN_STREAM_ID, messages: [message] }]);
  const normalized = chat?.kind === "chat" ? chat.messages[0] : undefined;
  return {
    id, seq, segmentPosition, ...(normalized && { message: normalized }),
    ...(pageTitle && { pageTitle }), ...(pageOrigin && { pageOrigin })
  };
}

function visible(row: Row) {
  const { role, content, userInput } = row.message;
  if (typeof content !== "string" || (role !== "user" && role !== "assistant")) return false;
  return !!cleanMessageBody({ role, content, ...(userInput && { userInput }) });
}

async function readPending(tx: IDBTransaction, limit: number): Promise<GeneralIndexChange[]> {
  if (limit <= 0) return [];
  const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE).index(GENERAL_SEQUENCE_INDEX);
  const pending: Pending[] = [];
  await walkCursor(queue, undefined, cursor => {
    pending.push(cursor.value);
    return pending.length < limit;
  }, "prev");
  const store = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  return Promise.all(pending.reverse().map(async ({ id, seq }) => {
    const row: Row | undefined = await idbReq(store.get(id));
    return row && searchable(row) ? toChange(row) : { id: searchId(id), seq, segmentPosition: 0 };
  }));
}

export async function readGeneralMessages(tx: IDBTransaction, query: GeneralMessageQuery): Promise<GeneralIndexChange[]> {
  if ("dirty" in query) return readPending(tx, query.dirty);
  if ("segmentId" in query) {
    if (isSingleSegment(query.segmentId)) return [];
    return (await segmentRows(tx, query.segmentId)).map(toChange);
  }
  const store = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const index = store.index(GENERAL_SEQUENCE_INDEX);
  if ("ids" in query || "sequences" in query) {
    const rows: (Row | undefined)[] = "ids" in query
      ? await Promise.all(Array.from(new Set(query.ids), id => idbReq(store.get(searchKey(id)))))
      : await Promise.all(Array.from(new Set(query.sequences), async seq => (await readRows(index, seq))[0]));
    return rows.filter((row): row is Row => !!row && searchable(row)).sort((a, b) => a.seq - b.seq).map(toChange);
  }
  if ("recent" in query) {
    const upper = query.before === undefined ? MAX_SEQ : query.before - 1;
    if (upper < 1) return [];
    return (await readRows(index, bound(1, upper), "prev", query.recent, row => searchable(row) && visible(row))).reverse().map(toChange);
  }
  const target: Row | undefined = await idbReq(store.get(searchKey(query.around)));
  if (!target || !searchable(target) || !visible(target)) return [];
  const bySegment = store.index(GENERAL_SEGMENT_INDEX);
  const [prev, next] = await Promise.all([
    readRows(bySegment, scopeRange(target.segmentId, 0, target.seq - 1), "prev", query.radius, visible),
    readRows(bySegment, scopeRange(target.segmentId, target.seq + 1, MAX_SEQ), "next", query.radius, visible)
  ]);
  return [...prev.reverse(), target, ...next].map(toChange);
}

function resetIndex(tx: IDBTransaction, through?: number) {
  const store = tx.objectStore(GENERAL_SEARCH_INDEX_IDB_STORE);
  store.clear();
  store.put({ key: VERSION_KEY, value: INDEX_VERSION, through });
  tx.objectStore(GENERAL_PENDING_IDB_STORE).clear();
}

export async function requeueGeneralIndex(tx: IDBTransaction, sequences: readonly number[]): Promise<void> {
  if (!sequences.length) {
    resetIndex(tx, MAX_SEQ);
    return;
  }
  const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE);
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SEQUENCE_INDEX);
  await Promise.all(sequences.map(seq =>
    walkKeyCursor(index, seq, id => { queue.put({ id, seq }); })
  ));
}

export async function prepareGeneralIndexBatch(tx: IDBTransaction, limit: number): Promise<void> {
  const store = tx.objectStore(GENERAL_SEARCH_INDEX_IDB_STORE);
  const entry = await idbReq(store.get(VERSION_KEY));
  let through: number | undefined = entry?.through;
  if (entry?.value !== INDEX_VERSION) {
    through = MAX_SEQ;
    resetIndex(tx, through);
  }
  if (through === undefined) return;
  const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE);
  const currentAndNextBatch = limit * 2;
  let remaining = currentAndNextBatch - await idbReq(queue.count());
  if (remaining <= 0) return;
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SEQUENCE_INDEX);
  let next: number | undefined;
  await walkKeyCursor(index, bound(1, through), (id, key) => {
    const seq = Number(key);
    queue.put({ id, seq });
    if (--remaining > 0) return true;
    if (seq > 1) next = seq - 1;
    return false;
  }, "prev");
  store.put({ key: VERSION_KEY, value: INDEX_VERSION, through: next });
}

export function clearIndexedChanges(tx: IDBTransaction, changes: GeneralIndexChange[]) {
  const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE);
  for (const change of changes) queue.delete(searchKey(change.id));
}

function markDirty(tx: IDBTransaction, row: Row) {
  if (searchable(row)) tx.objectStore(GENERAL_PENDING_IDB_STORE).put({ id: row.id, seq: row.seq });
}

function changeRefs(refs: Map<string, number>, message: PersistedConversationMessage, direction: 1 | -1) {
  for (const list of [message.images, message.attachments]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const key = entry && "idbRef" in entry && typeof entry.idbRef === "string" ? entry.idbRef.trim() : "";
      if (key) refs.set(key, (refs.get(key) ?? 0) + direction);
    }
  }
}

function updateTotals(totals: Totals, refs: Map<string, number>, row: Row, direction: 1 | -1) {
  totals.count += direction;
  totals.bytes += estimateJsonBytes(row) * direction;
  if (row.message.images?.length) totals.withImages += direction;
  changeRefs(refs, row.message, direction);
}

function mainSegmentId(message: PersistedConversationMessage) {
  const id = getMessageSegmentId(message);
  if (isSingleSegment(id)) throw new Error("该分段标识已保留，不能写入普通聊天");
  return id;
}

function addRow(tx: IDBTransaction, scope: string, message: PersistedConversationMessage, id: string,
  segment: Segment, totals: Totals, refs: Map<string, number>, previous?: Row) {
  if (message.role === "user" && message.pageAnchor) {
    segment.pageTitle = message.pageAnchor.title;
    segment.pageOrigin = message.pageAnchor.origin || message.pageAnchor.url;
  }
  const { segmentId, count, ...page } = segment;
  const seq = previous?.seq ?? ++totals.lastSeq;
  const row: Row = {
    id: scope === GENERAL_MAIN_STREAM_ID ? id : [scope, id], scope, seq, ...page,
    segmentId, segmentPosition: count,
    message: { ...message, ...(message.id || scope === GENERAL_MAIN_STREAM_ID ? { id } : {}), segmentId }
  };
  segment.count++;
  updateTotals(totals, refs, row, 1);
  if (!previous || JSON.stringify(previous) !== JSON.stringify(row)) {
    tx.objectStore(GENERAL_MESSAGES_IDB_STORE).put(row);
    markDirty(tx, row);
  }
  return seq;
}

function putHeader(tx: IDBTransaction, body: ChatBody, totals: Totals, meta?: ConversationMetaRecord) {
  const header = { ...body, messages: [], totals };
  delete header.summaryAnchor;
  const written = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).put(header);
  if (!meta) return written;
  meta.messageCount = totals.count;
  meta.hasImages = totals.withImages > 0;
  const historyBytes = estimateJsonBytes({ ...meta, historyBytes: undefined }) + estimateJsonBytes(header) + totals.bytes;
  return tx.objectStore(CONVERSATION_META_IDB_STORE).put({ ...meta, historyBytes });
}

function emptyTotals(): Totals {
  return { lastSeq: 0, count: 0, withImages: 0, bytes: 0 };
}

export async function deleteChatStream(tx: IDBTransaction, id: string) {
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SCOPE_INDEX);
  const segments = new Set<string>();
  await walkCursor(index, scopeRange(id), cursor => {
    markDirty(tx, cursor.value);
    segments.add(cursor.value.segmentId);
    cursor.delete();
  });
  if (segments.size && !await idbReq(tx.objectStore(GENERAL_MESSAGES_IDB_STORE).count())) resetIndex(tx);
  if (id === GENERAL_MAIN_STREAM_ID) tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE).clear();
  else {
    const header = await idbReq(tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).get(id));
    if (header?.segmentId) segments.add(header.segmentId);
  }
  for (const segmentId of segments) {
    tx.objectStore(GENERAL_SEGMENTS_IDB_STORE).delete(segmentId);
    tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE).delete(segmentId);
  }
}

export async function replaceChatStream(
  tx: IDBTransaction, body: ChatBody, meta: ConversationMetaRecord, clearAnchor: boolean
) {
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SCOPE_INDEX);
  const [lastSeq, previous] = await Promise.all([lastLiveOrPendingSequence(tx), readRows(index, scopeRange(body.id))]);
  if (body.id === GENERAL_MAIN_STREAM_ID) tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE).clear();
  else if (!clearAnchor) {
    const saved = await idbReq(tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE).get(singleSegmentId(body.id, meta)));
    const anchor = summaryForWrite(body.messages, body.summaryAnchor, {
      messages: previous.map(row => row.message), summaryAnchor: saved?.anchor
    });
    if (anchor) body.summaryAnchor = anchor;
    else delete body.summaryAnchor;
  }
  writeChatRows(tx, body, meta, lastSeq, previous);
}

export function writeChatRows(
  tx: IDBTransaction, body: ChatBody, meta: ConversationMetaRecord | undefined, lastSeq: number, previous: Row[]
) {
  const segments = tx.objectStore(GENERAL_SEGMENTS_IDB_STORE);
  const counts = tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE);
  const totals = { ...emptyTotals(), lastSeq };
  if (body.id !== GENERAL_MAIN_STREAM_ID) body.segmentId = singleSegmentId(body.id, meta);
  const grouped = new Map<string, { segment: Segment; messages: PersistedConversationMessage[] }>();
  const refs = new Map<string, number>();
  const reserved = new Set(body.messages.map(msg => msg.id));
  const used = new Set<string>();
  const byId = new Map(previous.map(row => [messageKey(row.id), row]));
  let lastWritten = 0;
  for (const [index, message] of body.messages.entries()) {
    const segmentId = body.segmentId ?? mainSegmentId(message);
    const group = grouped.get(segmentId) ?? { segment: { segmentId, count: 0 }, messages: [] };
    const base = quizMessageId(message, index);
    let id = base;
    let n = 0;
    while (used.has(id) || (message.id !== id && reserved.has(id))) id = base + ":" + ++n;
    used.add(id);
    const old = byId.get(id);
    lastWritten = addRow(tx, body.id, message, id, group.segment, totals, refs, old && old.seq > lastWritten ? old : undefined);
    group.messages.push({ ...message, id, segmentId });
    grouped.set(segmentId, group);
  }
  const removed = new Set<string>();
  for (const row of previous) {
    if (!used.has(messageKey(row.id))) {
      markDirty(tx, row);
      tx.objectStore(GENERAL_MESSAGES_IDB_STORE).delete(row.id);
    }
    if (!grouped.has(row.segmentId)) removed.add(row.segmentId);
  }
  for (const id of removed) segments.delete(id);
  for (const { segment } of grouped.values()) segments.put(segment);
  const anchors = tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE);
  if (body.segmentId) {
    const { segmentId } = body;
    if (!grouped.size) segments.put({ segmentId, count: 0 });
    if (body.summaryAnchor) anchors.put({ segmentId, anchor: body.summaryAnchor });
    else anchors.delete(segmentId);
  } else {
    for (const [id, count] of refs) counts.put({ id, count });
    const incoming = migrateGeneralAnchor(body.messages, body.summaryAnchor);
    let keepPrevious = false;
    const request = anchors.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        if (incoming && !keepPrevious) anchors.put(incoming);
        return;
      }
      const id = String(cursor.primaryKey);
      if (isSingleSegment(id)) { cursor.continue(); return; }
      const valid = generalSegmentAnchor(grouped.get(id)?.messages ?? [], id, cursor.value.anchor);
      if (!valid) cursor.delete();
      else if (incoming?.segmentId === id && valid.coveredMessageCount >= incoming.anchor.coveredMessageCount) keepPrevious = true;
      cursor.continue();
    };
  }
  putHeader(tx, body, totals, meta);
  return totals.lastSeq;
}

async function truncateSegment(
  tx: IDBTransaction, target: Row, totals: Totals, refs: Map<string, number>, removed: Set<string>
) {
  const { segmentId, segmentPosition, seq } = target;
  const store = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const index = store.index(GENERAL_SEGMENT_INDEX);
  const anchors = tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE);
  const [previous] = await readRows(index, bound([segmentId, 0], [segmentId, seq - 1]), "prev", 1);
  const segment: Segment = { segmentId, count: segmentPosition };
  if (previous?.pageTitle) segment.pageTitle = previous.pageTitle;
  if (previous?.pageOrigin) segment.pageOrigin = previous.pageOrigin;
  const anchor = await idbReq(anchors.get(segmentId));
  if (anchor?.anchor?.coveredMessageCount > segmentPosition) anchors.delete(segmentId);
  await walkCursor(index, bound([segmentId, seq], [segmentId, MAX_SEQ]), cursor => {
    const row: Row = cursor.value;
    const id = messageKey(row.id);
    removed.add(id);
    markDirty(tx, row);
    updateTotals(totals, refs, row, -1);
    cursor.delete();
  });
  return segment;
}

export async function appendGeneralTurn(
  tx: IDBTransaction, body: ChatBody, meta: ConversationMetaRecord, replaceMessageId?: string
) {
  const [header, previousMeta] = await Promise.all([
    idbReq(tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).get(body.id)),
    idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).get(body.id))
  ]);
  if (header && !header.totals) throw new Error("通用对话尚未完成迁移，无法追加消息");
  const totals: Totals = header?.totals ?? emptyTotals();
  totals.lastSeq = Math.max(totals.lastSeq, await lastLiveOrPendingSequence(tx));
  const refs = new Map<string, number>();
  const removed = new Set<string>();
  const segments = new Map<string, Segment>();
  const messages = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const segmentStore = tx.objectStore(GENERAL_SEGMENTS_IDB_STORE);
  const target: Row | undefined = replaceMessageId ? await idbReq(messages.get(replaceMessageId)) : undefined;
  if (target) segments.set(target.segmentId, await truncateSegment(tx, target, totals, refs, removed));
  for (const message of body.messages) {
    const segmentId = body.segmentId ?? mainSegmentId(message);
    const id = quizMessageId(message, totals.lastSeq);
    if (await idbReq(messages.get(id))) continue;
    const segment: Segment = segments.get(segmentId) ?? await idbReq(segmentStore.get(segmentId)) ?? { segmentId, count: 0 };
    addRow(tx, body.id, message, id, segment, totals, refs);
    removed.delete(id);
    segments.set(segmentId, segment);
  }
  for (const segment of segments.values()) {
    if (segment.count) segmentStore.put(segment);
    else segmentStore.delete(segment.segmentId);
  }
  meta.title = "通用对话";
  meta.createdAt = previousMeta?.createdAt || meta.createdAt;
  await idbReq(putHeader(tx, body, totals, meta));

  const stale: string[] = [];
  const counts = tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE);
  for (const [id, delta] of refs) {
    if (!delta) continue;
    const count = ((await idbReq(counts.get(id)))?.count ?? 0) + delta;
    if (count > 0) counts.put({ id, count });
    else {
      counts.delete(id);
      stale.push(id);
    }
  }
  return { removed, stale };
}
