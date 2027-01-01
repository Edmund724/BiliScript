import type { ChatSessionMessage, GeneralPageAnchor } from "./conversation-types.js";
import { getMessageSegmentId } from "./general-stream.js";
import { tokenizeDualGranularity } from "./lexical-tokens.js";
import {
  DamagedIndex, encodeLengths, encodeLocations, encodePostings, encodeReverse, lengths, loadReverse, locations, PAGE_SIZE,
  parseIndexValue, postings, type Location, type Posting, type Reverse
} from "./general-index-codec.js";
import {
  blockBounds, directory, domainOf, DOMAIN_PREFIX, encodeDirectory, ENTITY_PREFIX, GENERAL_INDEX_VERSION,
  header, openShards, pageKey, recordedInBlock, shardOf, updateTerm, type Directory, type Header
} from "./general-index-directory.js";
import { groupOf, indexPages, sealKeys } from "./general-index-pages.js";
import { rankGeneralIndex, type Filter } from "./general-index-ranking.js";
export { GENERAL_INDEX_VERSION, DamagedIndex };
export { trustedMatch, type GeneralIndexCandidate } from "./general-index-ranking.js";
import type { GeneralIndexChange, GeneralIndexReader, GeneralIndexStore } from "./general-history-port.js";
export type { GeneralIndexChange, GeneralIndexStore } from "./general-history-port.js";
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

const ENTITY_PATTERNS = [
  /\bBV[0-9A-Za-z]{10}\b/gu,
  /\bhttps?:\/\/[\w.-]+(?::\d+)?(?:\/[\w.\/%-]*)?/giu,
  /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/giu,
  /\bv?\d+(?:\.\d+){1,3}(?:-[\w.]+)?\b/giu,
  /\b\d{4,}\b/gu,
  /\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/gu
];

export function extractGeneralEntities(text: string, limit = 8): string[] {
  const entities = new Set<string>();
  for (const pattern of ENTITY_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const candidate = match[0].toLowerCase();
      if (candidate.length >= 3 && candidate.length <= 512) entities.add(candidate);
      if (entities.size >= limit) return [...entities];
    }
  }
  return [...entities];
}

export function buildChangedDocuments(changes: readonly GeneralIndexChange[]): GeneralIndexedMessage[] {
  const docs: GeneralIndexedMessage[] = [];
  for (const change of changes) {
    const msg = change.message;
    if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
    const text = cleanMessageBody(msg);
    if (!text) continue;
    const page = msg.role === "user" ? msg.pageAnchor : undefined;
    const pageTitle = change.pageTitle ?? page?.title ?? "";
    const pageOrigin = change.pageOrigin ?? (page?.origin || page?.url || "");
    const doc: GeneralIndexedMessage = {
      msgId: change.id, index: change.seq, role: msg.role, segmentId: getMessageSegmentId(msg), createdAt: msg.createdAt ?? 0,
      pageTitle, pageOrigin, text, lowerText: [pageOrigin, pageTitle, text].join("\n").toLowerCase(),
      docLen: 0, tokens: new Map()
    };
    tokenize(doc);
    docs.push(doc);
  }
  return docs;
}

function frequencies(doc: GeneralIndexedMessage) {
  const terms = doc.tokens;
  for (const entity of extractGeneralEntities([doc.pageOrigin, doc.pageTitle, doc.text].join("\n"), 256)) {
    terms.set(ENTITY_PREFIX + entity, 1);
  }
  const domain = domainOf(doc.pageOrigin);
  if (domain) {
    terms.set(DOMAIN_PREFIX + domain, 1);
    const components = domain.split(".");
    for (let i = 1; i < components.length - 1; i++) terms.set(DOMAIN_PREFIX + components.slice(i).join("."), 1);
  }
  return [...terms];
}

interface BlockDelta {
  removed: Set<number>;
  additions: Location[];
  pages: Map<number, Posting[]>;
  counts: Map<string, number>;
}

function stage(blocks: Map<number, BlockDelta>, reverse: Reverse, add?: Location) {
  const index = Math.floor((reverse.seq - 1) / PAGE_SIZE);
  let block = blocks.get(index);
  if (!block) {
    block = { removed: new Set(), additions: [], pages: new Map(), counts: new Map() };
    blocks.set(index, block);
  }
  if (add) block.additions.push(add);
  else block.removed.add(reverse.seq);
  for (const [term, tf] of reverse.terms) {
    const shard = shardOf(term);
    const rows = block.pages.get(shard) ?? [];
    if (add) rows.push([term, reverse.seq, tf]);
    block.pages.set(shard, rows);
    block.counts.set(term, (block.counts.get(term) ?? 0) + (add ? 1 : -1));
  }
}

function requireValue<K, V>(map: Map<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new Error("通用对话索引缺少对应的变更记录。");
  return value;
}

async function retainedLocations(
  store: GeneralIndexStore, raw: Record<string, string>, block: number, removed: Set<number>
): Promise<Location[]> {
  const encoded = raw["b:" + block];
  const sizes = raw["l:" + block];
  const ids = raw["i:" + block];
  if (encoded === undefined && sizes === undefined && ids === undefined && !removed.size) return [];
  try {
    return locations(encoded, block, lengths(sizes)).filter(row => !removed.has(row.seq));
  } catch (error) {
    if (!(error instanceof DamagedIndex)) throw error;
    const saved = parseIndexValue(ids);
    if (!Array.isArray(saved) || !saved.length || !saved.every(id => typeof id === "string")) throw new DamagedIndex();
    const docs = await store.read(saved.map(id => "d:" + id));
    const retained: Location[] = [];
    for (const id of saved) {
      const { terms, ...row } = loadReverse(docs["d:" + id]);
      if (!removed.has(row.seq)) retained.push(row);
    }
    return retained;
  }
}

async function retainedPages(
  store: GeneralIndexStore, raw: Record<string, string>, directories: Map<number, Directory>,
  block: number, delta: BlockDelta, retained: Location[]
) {
  const repairs = new Set<number>();
  for (const [shard, rows] of delta.pages) {
    const value = raw[pageKey(block, shard)];
    try {
      if (value === undefined && !recordedInBlock(requireValue(directories, shard), block)) continue;
      for (const row of postings(value, block)) {
        if (!delta.removed.has(row[1])) rows.push(row);
      }
    } catch (error) {
      if (!(error instanceof DamagedIndex)) throw error;
      repairs.add(shard);
    }
  }
  if (!repairs.size || !retained.length) return;
  const docs = await store.read(retained.map(doc => "d:" + doc.msgId));
  for (const { msgId } of retained) {
    const saved = docs["d:" + msgId];
    if (!saved) throw new DamagedIndex("历史索引缺少消息词频。");
    const { terms, seq } = loadReverse(saved);
    for (const [term, tf] of terms) {
      const shard = shardOf(term);
      if (repairs.has(shard)) requireValue(delta.pages, shard).push([term, seq, tf]);
    }
  }
}

export async function applyGeneralIndexChanges(
  store: GeneralIndexStore, changes: readonly GeneralIndexChange[]
): Promise<void> {
  if (!changes.length) return;
  const unique = new Map(changes.map(change => [change.id, change]));
  const initial = await store.read(["meta", ...Array.from(unique.keys(), id => "d:" + id)]);
  const meta: Header = initial.meta === undefined
    ? { version: GENERAL_INDEX_VERSION, count: 0, length: 0, shards: [], blocks: {}, tail: 0 }
    : header(initial.meta);
  const blocks = new Map<number, BlockDelta>();
  const writes: Record<string, string | null> = {};
  for (const id of unique.keys()) {
    const key = "d:" + id;
    const raw = initial[key];
    if (raw === undefined) continue;
    if (!initial.meta) throw new DamagedIndex("缺少历史索引统计信息。");
    const old = loadReverse(raw);
    if (old.msgId !== id) throw new DamagedIndex("历史索引消息标识不一致。");
    stage(blocks, old);
    meta.count--;
    meta.length -= old.docLen;
    writes[key] = null;
  }
  for (const doc of buildChangedDocuments([...unique.values()])) {
    const { msgId, index: seq, docLen, role, segmentId, createdAt, pageTitle, pageOrigin } = doc;
    const segmentPosition = requireValue(unique, msgId).segmentPosition;
    const location = { seq, msgId, role, segmentId, segmentPosition, createdAt, pageTitle, pageOrigin, docLen };
    const reverse = { ...location, terms: frequencies(doc) };
    stage(blocks, reverse, location);
    meta.count++;
    meta.length += docLen;
    writes["d:" + msgId] = encodeReverse(reverse);
  }
  if (!blocks.size) return;
  const shards = new Set(meta.shards);
  const touched = new Set<number>();
  let nextTail = meta.tail;
  for (const block of blocks.keys()) nextTail = Math.max(nextTail, groupOf(block));
  const sealing = nextTail > meta.tail ? await sealKeys(store, meta, writes) : new Set<string>();
  const keys = [...sealing];
  for (const [block, delta] of blocks) {
    keys.push("b:" + block, "l:" + block, "i:" + block);
    if (groupOf(block) === nextTail && meta.blocks[block]) keys.push("o:" + block);
    for (const shard of delta.pages.keys()) {
      touched.add(shard);
      if (shards.has(shard)) keys.push(pageKey(block, shard));
    }
  }
  for (const shard of touched) {
    if (shards.has(shard)) keys.push("t:" + shard);
  }
  const pages = indexPages(store, meta.tail);
  const raw = await pages.read(keys);
  for (const key of sealing) {
    const value = raw[key];
    if (!value) throw new DamagedIndex();
    writes[key] = value;
  }
  meta.tail = nextTail;
  const directories = new Map<number, Directory>();
  for (const shard of touched) {
    directories.set(shard, shards.has(shard) ? directory(raw["t:" + shard]) : new Map());
  }
  for (const [block, delta] of blocks) {
    const key = "b:" + block;
    const retained = await retainedLocations(store, raw, block, delta.removed);
    if (retained.some(row => unique.has(row.msgId)) || (retained.length && !initial.meta)) {
      throw new DamagedIndex("历史索引缺少消息词频或统计信息。");
    }
    await retainedPages(store, raw, directories, block, delta, retained);
    const next = retained.concat(delta.additions).sort((a, b) => a.seq - b.seq);
    writes["i:" + block] = next.length ? JSON.stringify(next.map(row => row.msgId)) : null;
    writes[key] = next.length ? encodeLocations(next) : null;
    writes["l:" + block] = next.length ? encodeLengths(next, block) : null;
    if (groupOf(block) === meta.tail) {
      const open = new Set(meta.blocks[block] ? openShards(raw["o:" + block]) : []);
      for (const [shard, rows] of delta.pages) {
        if (rows.length) open.add(shard);
        else open.delete(shard);
      }
      writes["o:" + block] = next.length ? JSON.stringify([...open]) : null;
    }
    if (next.length) {
      meta.blocks[block] = [Math.max(...next.map(doc => doc.createdAt)), next.some(doc => doc.pageOrigin || doc.pageTitle)];
    } else delete meta.blocks[block];
    const bounds = blockBounds(next, delta.pages);
    for (const [shard, rows] of delta.pages) {
      writes[pageKey(block, shard)] = rows.length ? encodePostings(rows, block) : null;
    }
    for (const [term, count] of delta.counts) {
      updateTerm(requireValue(directories, shardOf(term)), term, count, block, bounds.get(term));
    }
  }
  for (const [shard, dir] of directories) {
    writes["t:" + shard] = dir.size ? encodeDirectory(dir) : null;
    if (dir.size) shards.add(shard);
    else shards.delete(shard);
  }
  for (const key of Object.keys(writes)) {
    if (!sealing.has(key) && writes[key] === raw[key]) delete writes[key];
  }
  pages.pack(writes, nextTail, sealing);
  writes.meta = meta.count ? JSON.stringify({ ...meta, shards: [...shards] }) : null;
  await store.write(writes);
}

function queryWeights(query: string, domain: string) {
  const weights = new Map<string, number>();
  if (domain && !query.trim()) weights.set(DOMAIN_PREFIX + domainOf(domain), 1);
  for (const entity of extractGeneralEntities(query)) weights.set(ENTITY_PREFIX + entity, 2);
  for (const token of tokenizeDualGranularity(query)) weights.set(token.key, token.weight);
  return weights;
}

export function queryGeneralIndex(
  store: GeneralIndexReader, scope: GeneralHistoryScope, query: string, filter: Filter = {}
) {
  const domain = filter.domain?.trim().toLowerCase() ?? "";
  return rankGeneralIndex(store, scope, queryWeights(query, domain), { ...filter, domain });
}
