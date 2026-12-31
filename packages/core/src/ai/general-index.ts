import type { ChatSessionMessage, GeneralPageAnchor } from "./conversation-types.js";
import { getMessageSegmentId } from "./general-stream.js";
import { tokenizeDualGranularity } from "./lexical-tokens.js";
import { isRecord } from "../shared/record.js";
import { fnv1a32, getSharedZhWordSegmenter } from "../shared/text-primitives.js";

export interface GeneralIndexStore {
  read(keys: string[]): Promise<Record<string, string>>;
  write(changes: Record<string, string | null>): Promise<void>;
}

export interface GeneralHistoryScope {
  activeSegmentId?: string;
  coveredMessageCount?: number;
}

export interface GeneralIndexedMessage {
  index: number;
  msgId: string;
  role: "user" | "assistant";
  segmentId: string;
  createdAt: number;
  pageTitle: string;
  pageOrigin: string;
  text: string;
  lowerText: string;
  tokens: Map<string, number>;
  docLen: number;
}

const BATCH_SIZE = 100;
const SHARD_COUNT = 4096;
const tokenizerVersion = () => getSharedZhWordSegmenter() ? "1-intl" : "1-fallback";

type Posting = [term: string, msgId: string, frequency: number];
type DocStats = [fingerprint: number, length: number];
interface Manifest {
  version: string;
  docs: [string, DocStats][];
  shards: string[];
}

export function cleanMessageBody(msg: ChatSessionMessage): string {
  if (msg.role === "assistant") {
    return msg.content.replace(/<think\b[^>]*>[^]*?(?:<\/think>|$)|<\/think>/gi, "").trim();
  }
  if (msg.role === "user") {
    const raw = typeof msg.userInput === "string" && msg.userInput.trim() ? msg.userInput.trim() : msg.content;
    return raw.replace(/^<quoted_message\b[^]*?<\/quoted_message>\s*/u, "").trim();
  }
  return "";
}

export function resolveMsgId(msg: ChatSessionMessage, index: number): string {
  return typeof msg.id === "string" && msg.id.trim() ? msg.id.trim() : `m_${index}`;
}

function documents(messages: readonly ChatSessionMessage[], scope: GeneralHistoryScope): GeneralIndexedMessage[] {
  const docs: GeneralIndexedMessage[] = [];
  const pages = new Map<string, GeneralPageAnchor>();
  let position = 0;
  messages.forEach((msg, index) => {
    const segmentId = getMessageSegmentId(msg);
    if (segmentId === scope.activeSegmentId && ++position > (scope.coveredMessageCount ?? 0)) return;
    if (msg.role !== "user" && msg.role !== "assistant") return;
    if (msg.role === "user" && msg.pageAnchor) pages.set(segmentId, msg.pageAnchor);
    const text = cleanMessageBody(msg);
    if (!text) return;
    const page = pages.get(segmentId);
    const pageTitle = page?.title ?? "";
    docs.push({
      index, msgId: resolveMsgId(msg, index), role: msg.role, segmentId, createdAt: msg.createdAt ?? 0,
      pageTitle, pageOrigin: page?.origin || page?.url || "", text,
      lowerText: `${pageTitle}\n${text}`.toLowerCase(), tokens: new Map(), docLen: 0
    });
  });
  return docs;
}

function tokenize(doc: GeneralIndexedMessage) {
  const input = doc.pageTitle ? `${doc.pageTitle}\n${doc.text}` : doc.text;
  let length = 0;
  for (const token of tokenizeDualGranularity(input)) {
    doc.tokens.set(token.key, (doc.tokens.get(token.key) ?? 0) + token.weight);
    length += token.weight;
  }
  doc.docLen = Math.max(1, length);
}

export function buildIndexedMessages(messages: readonly ChatSessionMessage[], scope: GeneralHistoryScope): GeneralIndexedMessage[] {
  const docs = documents(messages, scope);
  docs.forEach(tokenize);
  return docs;
}

function fingerprint(doc: GeneralIndexedMessage): number {
  return fnv1a32(doc.text, fnv1a32(doc.pageTitle));
}

function shard(term: string): string {
  return "t:" + (fnv1a32(term) % SHARD_COUNT);
}

class DamagedIndex extends Error {}

function decode(raw: string | undefined): unknown {
  if (raw === undefined) throw new DamagedIndex();
  try {
    return JSON.parse(raw);
  } catch {
    throw new DamagedIndex();
  }
}

function isShardList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(key => typeof key === "string" && /^t:\d+$/.test(key));
}

function manifest(raw: string): Manifest {
  const value = decode(raw);
  if (!isRecord(value) || typeof value.version !== "string" || !isShardList(value.shards) ||
    !Array.isArray(value.docs) || !value.docs.every(entry =>
      Array.isArray(entry) && typeof entry[0] === "string" && Array.isArray(entry[1]) &&
      Number.isInteger(entry[1][0]) && Number.isFinite(entry[1][1]))) throw new DamagedIndex();
  return { version: value.version, docs: value.docs, shards: value.shards };
}

function postings(raw: string | undefined): Posting[] {
  const rows = decode(raw);
  if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row) && typeof row[0] === "string" &&
    typeof row[1] === "string" && Number.isFinite(row[2]))) throw new DamagedIndex();
  return rows;
}

export async function syncGeneralIndex(store: GeneralIndexStore, messages: readonly ChatSessionMessage[]): Promise<boolean> {
  const { meta } = await store.read(["meta"]);
  if (!meta && !messages.length) return true;
  const version = tokenizerVersion();
  const empty: Manifest = { version, docs: [], shards: [] };
  let previous: Manifest | undefined;
  try {
    previous = meta ? manifest(meta) : empty;
    if (messages.length && previous.version === version) return await updateIndex(store, messages, previous, {});
  } catch (error) {
    if (!(error instanceof DamagedIndex)) throw error;
  }

  const changes: Record<string, string | null> = {};
  const shards = previous?.shards ?? Array.from({ length: SHARD_COUNT }, (_, i) => "t:" + i);
  for (const key of shards) changes[key] = null;
  const ids = previous?.docs.map(([id]) => id) ?? messages.map(resolveMsgId);
  for (const id of ids) changes["d:" + id] = null;
  return updateIndex(store, messages, empty, changes);
}

async function updateIndex(
  store: GeneralIndexStore, messages: readonly ChatSessionMessage[], previous: Manifest, changes: Record<string, string | null>
): Promise<boolean> {
  const stats = new Map(previous.docs);
  const shards = new Set(previous.shards);
  const remove = new Set(stats.keys());
  const pending: GeneralIndexedMessage[] = [];
  for (const doc of documents(messages, {})) {
    if (stats.get(doc.msgId)?.[0] === fingerprint(doc)) remove.delete(doc.msgId);
    else pending.push(doc);
  }
  if (!remove.size && !pending.length && !Object.keys(changes).length) return true;

  const touched = new Set<string>();
  if (remove.size) {
    const keys = Array.from(remove, id => "d:" + id);
    const old = await store.read(keys);
    for (const id of remove) {
      const key = "d:" + id;
      const keys = decode(old[key]);
      if (!isShardList(keys)) throw new DamagedIndex();
      keys.forEach(term => touched.add(term));
      changes[key] = null;
      stats.delete(id);
    }
  }

  const additions = new Map<string, Posting[]>();
  for (const doc of pending.slice(-BATCH_SIZE)) {
    tokenize(doc);
    const keys = new Set<string>();
    for (const [term, frequency] of doc.tokens) {
      const key = shard(term);
      const bucket = additions.get(key) ?? [];
      bucket.push([term, doc.msgId, frequency]);
      additions.set(key, bucket);
      keys.add(key);
      touched.add(key);
    }
    changes["d:" + doc.msgId] = JSON.stringify([...keys]);
    stats.set(doc.msgId, [fingerprint(doc), doc.docLen]);
  }

  const existing = [...touched].filter(key => shards.has(key));
  const raw = existing.length ? await store.read(existing) : {};
  for (const key of touched) {
    const kept = shards.has(key) ? postings(raw[key]).filter(([, id]) => !remove.has(id)) : [];
    const rows = kept.concat(additions.get(key) ?? []);
    changes[key] = rows.length ? JSON.stringify(rows) : null;
    if (rows.length) shards.add(key);
    else shards.delete(key);
  }

  const next: Manifest = { version: previous.version, docs: [...stats], shards: [...shards] };
  changes.meta = stats.size ? JSON.stringify(next) : null;
  await store.write(changes);
  return pending.length <= BATCH_SIZE;
}

export async function queryGeneralIndex(
  store: Pick<GeneralIndexStore, "read"> | undefined, messages: readonly ChatSessionMessage[], scope: GeneralHistoryScope, query: string
): Promise<GeneralIndexedMessage[]> {
  if (!store) return buildIndexedMessages(messages, scope);
  const terms = new Set(tokenizeDualGranularity(query).map(token => token.key));
  const keys = new Set(Array.from(terms, shard));
  try {
    const raw = await store.read(["meta", ...keys]);
    if (!raw.meta) return buildIndexedMessages(messages, scope);
    const savedIndex = manifest(raw.meta);
    if (savedIndex.version !== tokenizerVersion()) return buildIndexedMessages(messages, scope);
    const stats = new Map(savedIndex.docs);
    const shards = new Set(savedIndex.shards);
    const docs = documents(messages, scope);
    const indexed = new Map<string, GeneralIndexedMessage>();
    for (const doc of docs) {
      const saved = stats.get(doc.msgId);
      if (!saved || saved[0] !== fingerprint(doc)) {
        tokenize(doc);
        continue;
      }
      doc.docLen = saved[1];
      indexed.set(doc.msgId, doc);
    }
    for (const key of keys) {
      if (!shards.has(key)) continue;
      for (const [term, id, frequency] of postings(raw[key])) {
        if (terms.has(term)) indexed.get(id)?.tokens.set(term, frequency);
      }
    }
    return docs;
  } catch {
    return buildIndexedMessages(messages, scope);
  }
}
