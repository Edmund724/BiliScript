import { normalizeConversations } from "@biliscript/core/ai/conversation";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import type { GeneralMessageQuery, GeneralIndexChange } from "@biliscript/core/ai/general-history-port";
import { cleanMessageBody, GENERAL_INDEX_VERSION } from "@biliscript/core/ai/general-index";
import { generalSegmentAnchor, getMessageSegmentId, migrateGeneralAnchor } from "@biliscript/core/ai/general-stream";
import { quizMessageId } from "@biliscript/core/ai/quiz-progress";
import {
  CONVERSATION_MESSAGES_IDB_STORE, CONVERSATION_META_IDB_STORE, GENERAL_MESSAGES_IDB_STORE,
  GENERAL_SEGMENTS_IDB_STORE, GENERAL_REF_COUNTS_IDB_STORE, GENERAL_PENDING_IDB_STORE,
  GENERAL_SEQUENCE_INDEX, GENERAL_SEGMENT_INDEX, GENERAL_SEGMENT_ANCHORS_IDB_STORE,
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
  id: string;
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
  id: string;
  seq: number;
}

export const GENERAL_INDEX_STORES = [
  GENERAL_MESSAGES_IDB_STORE, GENERAL_PENDING_IDB_STORE, GENERAL_SEARCH_INDEX_IDB_STORE
];
export const GENERAL_STORES = [
  ...GENERAL_INDEX_STORES, GENERAL_SEGMENTS_IDB_STORE, GENERAL_REF_COUNTS_IDB_STORE, GENERAL_SEGMENT_ANCHORS_IDB_STORE
];

const VERSION_KEY = "_indexVersion";
const MAX_SEQ = Number.MAX_SAFE_INTEGER;

export function clearGeneralStream(tx: IDBTransaction): void {
  for (const store of GENERAL_STORES) tx.objectStore(store).clear();
}

function bound(lower: IDBValidKey, upper: IDBValidKey): IDBKeyRange {
  if (typeof IDBKeyRange !== "undefined") return IDBKeyRange.bound(lower, upper);
  return { lower, upper, lowerOpen: false, upperOpen: false, includes() { throw new Error("Unsupported"); } };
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

export async function loadGeneralBody(tx: IDBTransaction, body: ConversationMessagesRecord | null) {
  if (body?.kind === "chat" && body.id === GENERAL_MAIN_STREAM_ID) {
    const rows = await readRows(tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SEQUENCE_INDEX));
    body.messages = rows.map(row => row.message);
  }
  return body;
}

function toChange({ id, seq, segmentPosition, message, pageTitle, pageOrigin }: Row): GeneralIndexChange {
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
    return row ? toChange(row) : { id, seq, segmentPosition: 0 };
  }));
}

export async function readGeneralMessages(tx: IDBTransaction, query: GeneralMessageQuery): Promise<GeneralIndexChange[]> {
  if ("dirty" in query) return readPending(tx, query.dirty);
  if ("segmentId" in query) return (await segmentRows(tx, query.segmentId)).map(toChange);
  const store = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const index = store.index(GENERAL_SEQUENCE_INDEX);
  if ("ids" in query || "sequences" in query) {
    const rows: (Row | undefined)[] = "ids" in query
      ? await Promise.all(Array.from(new Set(query.ids), id => idbReq(store.get(id))))
      : await Promise.all(Array.from(new Set(query.sequences), async seq => (await readRows(index, seq))[0]));
    return rows.filter(row => !!row).sort((a, b) => a.seq - b.seq).map(toChange);
  }
  if ("recent" in query) {
    const upper = query.before === undefined ? MAX_SEQ : query.before - 1;
    if (upper < 1) return [];
    return (await readRows(index, bound(1, upper), "prev", query.recent, visible)).reverse().map(toChange);
  }
  const target: Row | undefined = await idbReq(store.get(query.around));
  if (!target || !visible(target)) return [];
  const [prev, next] = await Promise.all([
    readRows(index, bound(0, target.seq - 1), "prev", query.radius, visible),
    readRows(index, bound(target.seq + 1, MAX_SEQ), "next", query.radius, visible)
  ]);
  return [...prev.reverse(), target, ...next].map(toChange);
}

function resetIndex(tx: IDBTransaction, through?: number) {
  const store = tx.objectStore(GENERAL_SEARCH_INDEX_IDB_STORE);
  store.clear();
  store.put({ key: VERSION_KEY, value: GENERAL_INDEX_VERSION, through });
  tx.objectStore(GENERAL_PENDING_IDB_STORE).clear();
}

export async function requeueGeneralIndex(tx: IDBTransaction, sequences: readonly number[]): Promise<void> {
  if (!sequences.length) {
    resetIndex(tx, MAX_SEQ);
    return;
  }
  const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE);
  const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SEQUENCE_INDEX);
  const enqueue = (id: IDBValidKey, seq: IDBValidKey) => { queue.put({ id, seq }); };
  await Promise.all(sequences.map(seq => walkKeyCursor(index, seq, enqueue)));
}

export async function prepareGeneralIndexBatch(tx: IDBTransaction, limit: number): Promise<void> {
  const store = tx.objectStore(GENERAL_SEARCH_INDEX_IDB_STORE);
  const entry = await idbReq(store.get(VERSION_KEY));
  let through: number | undefined = entry?.through;
  if (entry?.value !== GENERAL_INDEX_VERSION) {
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
  await walkKeyCursor(index, bound(1, through), (id, seq) => {
    queue.put({ id, seq });
    if (--remaining > 0) return true;
    if (Number(seq) > 1) next = Number(seq) - 1;
    return false;
  }, "prev");
  store.put({ key: VERSION_KEY, value: GENERAL_INDEX_VERSION, through: next });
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

function addRow(tx: IDBTransaction, message: PersistedConversationMessage, id: string,
  segment: Segment, totals: Totals, refs: Map<string, number>) {
  if (message.role === "user" && message.pageAnchor) {
    segment.pageTitle = message.pageAnchor.title;
    segment.pageOrigin = message.pageAnchor.origin || message.pageAnchor.url;
  }
  const { segmentId, count, ...page } = segment;
  const seq = ++totals.lastSeq;
  const row: Row = { id, seq, ...page, segmentId, segmentPosition: count, message: { ...message, id } };
  segment.count++;
  updateTotals(totals, refs, row, 1);
  tx.objectStore(GENERAL_MESSAGES_IDB_STORE).put(row);
  tx.objectStore(GENERAL_PENDING_IDB_STORE).put({ id, seq });
}

function putHeader(tx: IDBTransaction, body: ChatBody, totals: Totals, meta?: ConversationMetaRecord) {
  const header = { ...body, messages: [], totals };
  delete header.summaryAnchor;
  const written = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).put(header);
  if (!meta) return written;
  meta.messageCount = totals.count;
  meta.hasImages = totals.withImages > 0;
  const historyBytes = estimateJsonBytes(meta) + estimateJsonBytes(header) + totals.bytes;
  return tx.objectStore(CONVERSATION_META_IDB_STORE).put({ ...meta, historyBytes });
}

function emptyTotals(): Totals {
  return { lastSeq: 0, count: 0, withImages: 0, bytes: 0 };
}

export function replaceGeneralStream(tx: IDBTransaction, body: ChatBody, meta?: ConversationMetaRecord) {
  const messages = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const segments = tx.objectStore(GENERAL_SEGMENTS_IDB_STORE);
  const counts = tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE);
  messages.clear();
  segments.clear();
  counts.clear();
  resetIndex(tx);
  const incoming = migrateGeneralAnchor(body.messages, body.summaryAnchor);
  const totals = emptyTotals();
  const grouped = new Map<string, { segment: Segment; messages: PersistedConversationMessage[] }>();
  const refs = new Map<string, number>();
  const reserved = new Set(body.messages.map(msg => msg.id));
  const used = new Set<string>();
  for (const [index, message] of body.messages.entries()) {
    const segmentId = getMessageSegmentId(message);
    const group = grouped.get(segmentId) ?? { segment: { segmentId, count: 0 }, messages: [] };
    const base = quizMessageId(message, index);
    let id = base;
    let n = 0;
    while (used.has(id) || (message.id !== id && reserved.has(id))) id = base + ":" + ++n;
    used.add(id);
    addRow(tx, message, id, group.segment, totals, refs);
    group.messages.push({ ...message, id });
    grouped.set(segmentId, group);
  }
  for (const { segment } of grouped.values()) segments.put(segment);
  for (const [id, count] of refs) counts.put({ id, count });
  const written = putHeader(tx, body, totals, meta);

  const anchors = tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE);
  const req = anchors.openCursor();
  let keepPrevious = false;
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) {
      if (incoming && !keepPrevious) anchors.put(incoming);
      return;
    }
    const id = String(cursor.primaryKey);
    const valid = generalSegmentAnchor(grouped.get(id)?.messages ?? [], id, cursor.value.anchor);
    if (!valid) cursor.delete();
    else if (incoming?.segmentId === id && valid.coveredMessageCount >= incoming.anchor.coveredMessageCount) keepPrevious = true;
    cursor.continue();
  };
  return written;
}

async function truncateSegment(
  tx: IDBTransaction, target: Row, totals: Totals, refs: Map<string, number>, removed: Set<string>
) {
  const { segmentId, segmentPosition, seq } = target;
  const store = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const index = store.index(GENERAL_SEGMENT_INDEX);
  const anchors = tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE);
  const pending = tx.objectStore(GENERAL_PENDING_IDB_STORE);
  const [previous] = await readRows(index, bound([segmentId, 0], [segmentId, seq - 1]), "prev", 1);
  const segment: Segment = { segmentId, count: segmentPosition };
  if (previous?.pageTitle) segment.pageTitle = previous.pageTitle;
  if (previous?.pageOrigin) segment.pageOrigin = previous.pageOrigin;
  const anchor = await idbReq(anchors.get(segmentId));
  if (anchor?.anchor?.coveredMessageCount > segmentPosition) anchors.delete(segmentId);
  await walkCursor(index, bound([segmentId, seq], [segmentId, MAX_SEQ]), cursor => {
    const row: Row = cursor.value;
    removed.add(row.id);
    pending.put({ id: row.id, seq: row.seq });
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
  const refs = new Map<string, number>();
  const removed = new Set<string>();
  const segments = new Map<string, Segment>();
  const messages = tx.objectStore(GENERAL_MESSAGES_IDB_STORE);
  const segmentStore = tx.objectStore(GENERAL_SEGMENTS_IDB_STORE);
  const target: Row | undefined = replaceMessageId ? await idbReq(messages.get(replaceMessageId)) : undefined;
  if (target) segments.set(target.segmentId, await truncateSegment(tx, target, totals, refs, removed));
  for (const message of body.messages) {
    const segmentId = getMessageSegmentId(message);
    const id = quizMessageId(message, totals.lastSeq);
    if (await idbReq(messages.get(id))) continue;
    const segment: Segment = segments.get(segmentId) ?? await idbReq(segmentStore.get(segmentId)) ?? { segmentId, count: 0 };
    addRow(tx, message, id, segment, totals, refs);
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
