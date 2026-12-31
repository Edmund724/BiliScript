import type { ChatSessionMessage, GeneralPageAnchor } from "./conversation-types.js";
import { getMessageSegmentId } from "./general-stream.js";
import { tokenizeDualGranularity } from "./lexical-tokens.js";
import { isRecord } from "../shared/record.js";
import { fnv1a32, getSharedZhWordSegmenter } from "../shared/text-primitives.js";

import type { GeneralIndexChange, GeneralIndexStore } from "./general-history-port.js";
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

export const GENERAL_INDEX_VERSION = getSharedZhWordSegmenter() ? "2-intl" : "2-fallback";
const PAGE_SIZE = 64;
const SHARDS = 1024;
const TERM_LIMIT = 40;
const PAGE_LIMIT = 4;
const ENTITY_PREFIX = "entity:";
const DOMAIN_PREFIX = "host:";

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

interface Header {
  version: string;
  count: number;
  length: number;
  shards: number[];
}

type Frequency = [term: string, tf: number];
type Posting = [term: string, seq: number, tf: number];
interface Reverse extends Location {
  terms: Frequency[];
}

interface Location extends Pick<GeneralIndexedMessage, "msgId" | "role" | "segmentId" | "createdAt" | "pageTitle" | "pageOrigin" | "docLen"> {
  seq: number;
  segmentPosition: number;
}

interface DirectoryEntry {
  df: number;
  ranges: number[];
}

type Directory = Map<string, DirectoryEntry>;
export class DamagedIndex extends Error {}

function parse(raw: string | undefined): unknown {
  if (raw !== undefined) {
    try {
      return JSON.parse(raw);
    } catch {
      throw new DamagedIndex("历史索引记录损坏。");
    }
  }
  throw new DamagedIndex("历史索引记录缺失。");
}

function header(raw: string): Header {
  const value = parse(raw);
  if (!isRecord(value) || value.version !== GENERAL_INDEX_VERSION || typeof value.count !== "number" ||
      !Number.isSafeInteger(value.count) || value.count <= 0 || typeof value.length !== "number" ||
      !Number.isFinite(value.length) || value.length <= 0 || !Array.isArray(value.shards) ||
      !value.shards.every(shard => Number.isInteger(shard) && shard >= 0 && shard < SHARDS)) {
    throw new DamagedIndex("历史索引版本或统计信息无效。");
  }
  return { version: GENERAL_INDEX_VERSION, count: value.count, length: value.length, shards: value.shards };
}

function isLocation(row: unknown): row is Location {
  return isRecord(row) && Number.isSafeInteger(row.seq) &&
    typeof row.msgId === "string" && typeof row.segmentId === "string" && Number.isSafeInteger(row.segmentPosition) &&
    typeof row.pageTitle === "string" && typeof row.pageOrigin === "string" && Number.isFinite(row.docLen) &&
    Number.isFinite(row.createdAt) && (row.role === "user" || row.role === "assistant");
}

function loadReverse(raw: string | undefined): Reverse {
  const row = parse(raw);
  if (!isRecord(row) || !isLocation(row) || !Array.isArray(row.terms) ||
      !row.terms.every(pair => Array.isArray(pair) && typeof pair[0] === "string" && Number.isFinite(pair[1]))) {
    throw new DamagedIndex("历史索引消息词频无效。");
  }
  return { ...row, terms: row.terms };
}

function directory(raw: string | undefined): Directory {
  const rows = parse(raw);
  if (!Array.isArray(rows) || !rows.length || !rows.every(pair => Array.isArray(pair) && typeof pair[0] === "string" &&
      Number.isSafeInteger(pair[1]?.df) && pair[1].df > 0 && Array.isArray(pair[1]?.ranges) &&
      pair[1].ranges.length > 0 && pair[1].ranges.length % 2 === 0 &&
      pair[1].ranges.every((n: unknown, i: number, list: number[]) => typeof n === "number" && Number.isSafeInteger(n) &&
        n >= 0 && n >= (list[i - 1] ?? -1)))) throw new DamagedIndex("历史索引词项目录无效。");
  return new Map(rows);
}

function locations(raw: string | undefined): Location[] {
  const rows = parse(raw);
  if (!Array.isArray(rows) || !rows.length || !rows.every(isLocation)) throw new DamagedIndex();
  return rows;
}

function postings(raw: string | undefined): Posting[] {
  const rows = parse(raw);
  if (!Array.isArray(rows) || !rows.length || !rows.every(row => Array.isArray(row) && typeof row[0] === "string" &&
      Number.isSafeInteger(row[1]) && Number.isFinite(row[2]))) throw new DamagedIndex();
  return rows;
}

function blockOf(seq: number) {
  return Math.floor((seq - 1) / PAGE_SIZE);
}

function shardOf(term: string) {
  return fnv1a32(term) % SHARDS;
}

function pageKey(block: number, shard: number) {
  return "p:" + block + ":" + shard;
}

function updateRanges(ranges: number[], block: number, present: boolean) {
  let i = 0;
  while (i < ranges.length) {
    const left = ranges[i];
    const right = ranges[i + 1];
    if (left === undefined || right === undefined) throw new DamagedIndex();
    if (left > block) break;
    if (right < block) {
      i += 2;
      continue;
    }
    if (present) return;
    ranges.splice(i, 2, ...(left < block ? [left, block - 1] : []), ...(block < right ? [block + 1, right] : []));
    return;
  }
  if (!present) return;
  const prev = ranges[i - 1] === block - 1;
  const next = ranges[i] === block + 1;
  if (prev && next) ranges.splice(i - 1, 2);
  else if (prev) ranges[i - 1] = block;
  else if (next) ranges[i] = block;
  else ranges.splice(i, 0, block, block);
}

function domainOf(origin: string) {
  return origin.toLowerCase().replace(/^[a-z]+:\/\//u, "").split(/[:/?#]/u, 1)[0] ?? "";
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
  const index = blockOf(reverse.seq);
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

function recordedInBlock(directory: Directory, block: number) {
  for (const { ranges } of directory.values()) {
    for (let i = 0; i < ranges.length; i += 2) {
      const start = ranges[i];
      const end = ranges[i + 1];
      if (start === undefined || end === undefined) throw new DamagedIndex();
      if (block >= start && block <= end) return true;
    }
  }
  return false;
}

async function retainedLocations(
  store: GeneralIndexStore, raw: Record<string, string>, block: number, removed: Set<number>
): Promise<Location[]> {
  const encoded = raw["b:" + block];
  const ids = raw["i:" + block];
  if (encoded === undefined && ids === undefined && !removed.size) return [];
  try {
    return locations(encoded).filter(row => !removed.has(row.seq));
  } catch (error) {
    if (!(error instanceof DamagedIndex)) throw error;
    const saved = parse(ids);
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
      for (const row of postings(value)) {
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
  const meta = initial.meta === undefined
    ? { version: GENERAL_INDEX_VERSION, count: 0, length: 0, shards: [] }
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
    writes["d:" + msgId] = JSON.stringify(reverse);
  }
  if (!blocks.size) return;
  const shards = new Set(meta.shards);
  const touched = new Set<number>();
  const keys: string[] = [];
  for (const [block, delta] of blocks) {
    keys.push("b:" + block, "i:" + block);
    for (const shard of delta.pages.keys()) {
      touched.add(shard);
      if (shards.has(shard)) keys.push(pageKey(block, shard));
    }
  }
  for (const shard of touched) {
    if (shards.has(shard)) keys.push("t:" + shard);
  }
  const raw = await store.read(keys);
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
    const next = retained.concat(delta.additions);
    writes["i:" + block] = next.length ? JSON.stringify(next.map(row => row.msgId)) : null;
    writes[key] = next.length ? JSON.stringify(next) : null;
    const present = new Set<string>();
    for (const [shard, rows] of delta.pages) {
      for (const [term] of rows) present.add(term);
      writes[pageKey(block, shard)] = rows.length ? JSON.stringify(rows) : null;
    }
    for (const [term, count] of delta.counts) {
      const dir = requireValue(directories, shardOf(term));
      const entry = dir.get(term) ?? { df: 0, ranges: [] };
      entry.df += count;
      updateRanges(entry.ranges, block, present.has(term));
      if (entry.df < 0) throw new DamagedIndex("历史索引文档计数无效。");
      if (entry.df) dir.set(term, entry);
      else dir.delete(term);
    }
  }
  for (const [shard, dir] of directories) {
    writes["t:" + shard] = dir.size ? JSON.stringify([...dir]) : null;
    if (dir.size) shards.add(shard);
    else shards.delete(shard);
  }
  writes.meta = meta.count ? JSON.stringify({ ...meta, shards: [...shards] }) : null;
  await store.write(writes);
}

export interface GeneralIndexCandidate extends Location {
  score: number;
  rareCount: number;
  hasVeryRareEntity: boolean;
  matchedTerms: string[];
}

interface Filter {
  domain?: string;
  minTs?: number;
  limit?: number;
}

interface SearchResult {
  candidates: GeneralIndexCandidate[];
  partial: boolean;
  repair?: number[];
  unavailable?: boolean;
}

function queryWeights(query: string, domain: string) {
  const weights = new Map<string, number>();
  if (domain && !query.trim()) weights.set(DOMAIN_PREFIX + domainOf(domain), 1);
  for (const entity of extractGeneralEntities(query)) weights.set(ENTITY_PREFIX + entity, 2);
  for (const token of tokenizeDualGranularity(query)) weights.set(token.key, token.weight);
  return weights;
}

function visible(doc: Location, scope: GeneralHistoryScope, domain: string, minTs: number) {
  if (doc.segmentId === scope.activeSegmentId && doc.segmentPosition >= (scope.coveredMessageCount ?? 0)) return false;
  if (doc.createdAt < minTs) return false;
  return !domain || doc.pageOrigin.toLowerCase().includes(domain) || doc.pageTitle.toLowerCase().includes(domain);
}

function addTerm(
  candidate: GeneralIndexCandidate, term: string, tf: number, df: number, weight: number, meta: Header
) {
  const entity = term.startsWith(ENTITY_PREFIX);
  const bigram = term.startsWith("bg:");
  const word = entity ? term.slice(ENTITY_PREFIX.length) : bigram ? term.slice(3) : term;
  const idf = Math.log(1 + (meta.count - df + 0.5) / (df + 0.5));
  const ratio = candidate.docLen / Math.max(1, meta.length / meta.count);
  candidate.score += weight * idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * ratio));
  const seen = candidate.matchedTerms.includes(word);
  if (entity && df <= 2) candidate.hasVeryRareEntity = true;
  if (!bigram && !seen && word.length >= 2 && df <= 5) candidate.rareCount++;
  if (!seen) candidate.matchedTerms.push(word);
}

function latestBlocks(entry: DirectoryEntry) {
  const blocks: number[] = [];
  const { ranges } = entry;
  for (let i = ranges.length - 1; i > 0; i -= 2) {
    const start = ranges[i - 1];
    const end = ranges[i];
    if (start === undefined || end === undefined) throw new DamagedIndex();
    for (let block = end; block >= start; block--) {
      if (blocks.length === PAGE_LIMIT) return { blocks, partial: true };
      blocks.push(block);
    }
  }
  return { blocks, partial: false };
}

export async function queryGeneralIndex(
  store: Pick<GeneralIndexStore, "read">, scope: GeneralHistoryScope, query: string, filter: Filter = {}
): Promise<SearchResult> {
  const domain = filter.domain?.trim().toLowerCase() ?? "";
  const weights = queryWeights(query, domain);
  if (!weights.size) return { candidates: [], partial: true };
  const terms = [...weights.keys()].slice(0, TERM_LIMIT);
  const shards = new Set(terms.map(shardOf));
  const initial = await store.read(["meta", ...Array.from(shards, shard => "t:" + shard)]);
  if (initial.meta === undefined) return { candidates: [], partial: true, unavailable: true };
  const meta = header(initial.meta);
  const available = new Set(meta.shards);
  const directories = new Map<number, Directory>();
  for (const shard of shards) {
    if (available.has(shard)) directories.set(shard, directory(initial["t:" + shard]));
  }
  const keys = new Set<string>();
  let partial = weights.size > TERM_LIMIT;
  type Needed = Map<string, { df: number; weight: number }>;
  const pages = new Map<number, Map<number, Needed>>();
  for (const term of terms) {
    const shard = shardOf(term);
    const entry = directories.get(shard)?.get(term);
    if (!entry) continue;
    const window = latestBlocks(entry);
    if (window.partial) partial = true;
    for (const block of window.blocks) {
      const byShard = pages.get(block) ?? new Map<number, Needed>();
      const needed: Needed = byShard.get(shard) ?? new Map();
      needed.set(term, { df: entry.df, weight: requireValue(weights, term) });
      byShard.set(shard, needed);
      pages.set(block, byShard);
      keys.add("b:" + block);
      keys.add(pageKey(block, shard));
    }
  }
  if (domain && !query.trim() && !keys.size) partial = true;
  if (!keys.size) return { candidates: [], partial };
  const raw = await store.read([...keys]);
  const hits = new Map<number, GeneralIndexCandidate>();
  const repair = new Set<number>();
  for (const [block, shards] of pages) {
    try {
      const docs = new Map(locations(raw["b:" + block]).map(doc => [doc.seq, doc]));
      for (const [shard, needed] of shards) {
        const seen = new Set<string>();
        for (const [term, seq, tf] of postings(raw[pageKey(block, shard)])) {
          const stats = needed.get(term);
          if (!stats) continue;
          const doc = docs.get(seq);
          if (!doc) throw new DamagedIndex();
          seen.add(term);
          if (!visible(doc, scope, domain, filter.minTs ?? 0)) continue;

          const hit: GeneralIndexCandidate = hits.get(seq) ?? {
            ...doc, score: 0, rareCount: 0, hasVeryRareEntity: false, matchedTerms: []
          };
          if (term.startsWith(DOMAIN_PREFIX)) hit.score = 1;
          else addTerm(hit, term, tf, stats.df, stats.weight, meta);
          hits.set(seq, hit);
        }
        if (seen.size !== needed.size) throw new DamagedIndex();
      }
    } catch (error) {
      if (!(error instanceof DamagedIndex)) throw error;
      partial = true;
      if (repair.size < 256) {
        for (let i = 1; i <= PAGE_SIZE; i++) repair.add(block * PAGE_SIZE + i);
      }
    }
  }
  const limit = Math.min(64, Math.max(1, filter.limit ?? 24));
  const candidates = [...hits.values()].sort((a, b) => b.score - a.score || b.createdAt - a.createdAt || b.seq - a.seq);
  return {
    candidates: candidates.slice(0, limit), partial: partial || candidates.length > limit,
    ...(repair.size ? { repair: [...repair] } : {})
  };
}
