import { isRecord } from "../shared/record.js";
import { fnv1a32, getSharedZhWordSegmenter } from "../shared/text-primitives.js";
import { DamagedIndex, parseIndexValue, type Location, type Posting } from "./general-index-codec.js";

export const GENERAL_INDEX_VERSION = getSharedZhWordSegmenter() ? "5-intl" : "5-fallback";
export const ENTITY_PREFIX = "entity:";
export const DOMAIN_PREFIX = "host:";
const SHARDS = 1024;
const STRIDE = 4;

export interface Header {
  version: string;
  count: number;
  length: number;
  shards: number[];
  tail: number;
  open: Record<number, number[]>;
  blocks: Record<number, [latest: number, hasSource: boolean]>;
}

function isOpenMap(value: unknown): value is Header["open"] {
  return isRecord(value) && Object.values(value).every(shards => Array.isArray(shards) &&
    shards.every(shard => Number.isInteger(shard) && shard >= 0 && shard < SHARDS));
}

function isBlockMap(value: unknown): value is Header["blocks"] {
  return isRecord(value) && Object.values(value).every(row =>
    Array.isArray(row) && Number.isFinite(row[0]) && typeof row[1] === "boolean");
}

export function header(raw: string): Header {
  const value = parseIndexValue(raw);
  if (!isRecord(value) || value.version !== GENERAL_INDEX_VERSION || typeof value.count !== "number" ||
      !Number.isSafeInteger(value.count) || value.count <= 0 || typeof value.length !== "number" ||
      !Number.isFinite(value.length) || value.length <= 0 || !Array.isArray(value.shards) ||
      !value.shards.every(shard => Number.isInteger(shard) && shard >= 0 && shard < SHARDS) ||
      typeof value.tail !== "number" || !Number.isSafeInteger(value.tail) || value.tail < 0 ||
      !isOpenMap(value.open) || !isBlockMap(value.blocks)) {
    throw new DamagedIndex("历史索引版本或统计信息无效。");
  }
  return { version: GENERAL_INDEX_VERSION, count: value.count, length: value.length,
    shards: value.shards, blocks: value.blocks, tail: value.tail, open: value.open };
}

export function shardOf(term: string) {
  return fnv1a32(term) % SHARDS;
}

export function pageKey(block: number, shard: number) {
  return "p:" + block + ":" + shard;
}

export function domainOf(origin: string) {
  return origin.toLowerCase().replace(/^[a-z]+:\/\//u, "").split(/[:/?#]/u, 1)[0] ?? "";
}

interface Bound {
  maxTf: number;
  minLength: number;
}

interface Entry {
  df: number;
  blocks: number[];
}

export type Directory = Map<string, Entry>;

export function directory(raw: string | undefined): Directory {
  const rows = parseIndexValue(raw);
  if (!Array.isArray(rows) || !rows.length) throw new DamagedIndex();
  const result: Directory = new Map();
  for (const row of rows) {
    if (!Array.isArray(row)) throw new DamagedIndex();
    const [term, df, blocks] = row;
    if (typeof term !== "string" || !Number.isSafeInteger(df) || df <= 0 || !Array.isArray(blocks) ||
        !blocks.length || blocks.length % STRIDE || blocks.length / STRIDE > df) throw new DamagedIndex();
    let covered = 0;
    for (let i = 0; i < blocks.length; i += STRIDE) {
      if (!Number.isSafeInteger(blocks[i]) || blocks[i] <= (blocks[i - STRIDE + 1] ?? -1) ||
          !Number.isSafeInteger(blocks[i + 1]) || blocks[i + 1] < blocks[i] ||
          !Number.isFinite(blocks[i + 2]) || blocks[i + 2] <= 0 ||
          !Number.isFinite(blocks[i + 3]) || blocks[i + 3] <= 0) throw new DamagedIndex();
      covered += blocks[i + 1] - blocks[i] + 1;
    }
    if (covered > df) throw new DamagedIndex();
    result.set(term, { df, blocks });
  }
  return result;
}

export function encodeDirectory(dir: Directory) {
  return JSON.stringify(Array.from(dir, ([term, { df, blocks }]) => [term, df, blocks]));
}

export function visitBlocks(entry: Entry, visit: (block: number, maxTf: number, minLength: number) => void) {
  for (let i = 0; i < entry.blocks.length; i += STRIDE) {
    const start = entry.blocks[i];
    const end = entry.blocks[i + 1];
    const maxTf = entry.blocks[i + 2];
    const minLength = entry.blocks[i + 3];
    if (start === undefined || end === undefined || maxTf === undefined || minLength === undefined) throw new DamagedIndex();
    for (let block = start; block <= end; block++) visit(block, maxTf, minLength);
  }
}

function offset(blocks: number[], block: number) {
  let first = 0;
  let end = blocks.length / STRIDE;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    const id = blocks[middle * STRIDE + 1];
    if (id === undefined) throw new DamagedIndex();
    if (id < block) first = middle + 1;
    else end = middle;
  }
  return first * STRIDE;
}

export function recordedInBlock(dir: Directory, block: number) {
  for (const { blocks } of dir.values()) {
    const start = blocks[offset(blocks, block)];
    if (start !== undefined && start <= block) return true;
  }
  return false;
}

export function blockBounds(docs: Location[], pages: Map<number, Posting[]>) {
  const lengths = new Map(docs.map(doc => [doc.seq, doc.docLen]));
  const bounds = new Map<string, Bound & { bestTf: number }>();
  for (const rows of pages.values()) {
    for (const [term, seq, tf] of rows) {
      const length = lengths.get(seq);
      if (length === undefined) throw new DamagedIndex();
      const prior = bounds.get(term);
      if (prior) {
        prior.maxTf = Math.max(prior.maxTf, tf);
        if (length * prior.bestTf < prior.minLength * tf) {
          prior.minLength = length;
          prior.bestTf = tf;
        }
      } else bounds.set(term, { maxTf: tf, minLength: length, bestTf: tf });
    }
  }
  for (const bound of bounds.values()) {
    if (bound.bestTf !== bound.maxTf) {
      const normalized = bound.minLength / bound.bestTf * bound.maxTf;
      bound.minLength = Math.max(1, Math.floor(normalized * (1 - 16 * Number.EPSILON)));
    }
  }
  return bounds;
}

export function updateTerm(dir: Directory, term: string, change: number, block: number, bound: Bound | undefined) {
  const entry = dir.get(term) ?? { df: 0, blocks: [] };
  const { blocks } = entry;
  let index = offset(blocks, block);
  const start = blocks[index];
  if (start !== undefined && start <= block) {
    const end = blocks[index + 1];
    const tf = blocks[index + 2];
    const length = blocks[index + 3];
    if (end === undefined || tf === undefined || length === undefined) throw new DamagedIndex();
    if (bound?.maxTf === tf && bound.minLength === length) {
      entry.df += change;
      if (entry.df <= 0) throw new DamagedIndex();
      return;
    }
    blocks.splice(index, STRIDE);
    if (start < block) {
      blocks.splice(index, 0, start, block - 1, tf, length);
      index += STRIDE;
    }
    if (block < end) blocks.splice(index, 0, block + 1, end, tf, length);
  }
  if (bound) {
    const same = (at: number) => blocks[at + 2] === bound.maxTf && blocks[at + 3] === bound.minLength;
    const left = blocks[index - STRIDE + 1] === block - 1 && same(index - STRIDE);
    const right = blocks[index] === block + 1 && same(index);
    if (left && right) blocks.splice(index - STRIDE + 1, STRIDE);
    else if (left) blocks[index - STRIDE + 1] = block;
    else if (right) blocks[index] = block;
    else blocks.splice(index, 0, block, block, bound.maxTf, bound.minLength);
  }
  entry.df += change;
  if (entry.df < blocks.length / STRIDE || (!blocks.length && entry.df)) throw new DamagedIndex();
  if (entry.df) dir.set(term, entry);
  else dir.delete(term);
}
