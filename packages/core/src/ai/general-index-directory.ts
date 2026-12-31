import { isRecord } from "../shared/record.js";
import { fnv1a32, getSharedZhWordSegmenter } from "../shared/text-primitives.js";
import { DamagedIndex, parseIndexValue, type Location, type Posting } from "./general-index-codec.js";

export const GENERAL_INDEX_VERSION = getSharedZhWordSegmenter() ? "3-intl" : "3-fallback";
export const ENTITY_PREFIX = "entity:";
export const DOMAIN_PREFIX = "host:";
const SHARDS = 1024;
const STRIDE = 3;

export interface Header {
  version: string;
  count: number;
  length: number;
  shards: number[];
  blocks: Record<number, [latest: number, hasSource: boolean]>;
}

export function header(raw: string): Header {
  const value = parseIndexValue(raw);
  if (!isRecord(value) || value.version !== GENERAL_INDEX_VERSION || typeof value.count !== "number" ||
      !Number.isSafeInteger(value.count) || value.count <= 0 || typeof value.length !== "number" ||
      !Number.isFinite(value.length) || value.length <= 0 || !Array.isArray(value.shards) ||
      !value.shards.every(shard => Number.isInteger(shard) && shard >= 0 && shard < SHARDS) ||
      !isRecord(value.blocks) || !Object.values(value.blocks).every(row =>
        Array.isArray(row) && Number.isFinite(row[0]) && typeof row[1] === "boolean")) {
    throw new DamagedIndex("历史索引版本或统计信息无效。");
  }
  return { version: GENERAL_INDEX_VERSION, count: value.count, length: value.length,
    shards: value.shards, blocks: value.blocks as Header["blocks"] };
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

// 按块号排序的三元组。只存统计量，让查询按当前文档频率和平均长度计算上界。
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
    for (let i = 0; i < blocks.length; i += STRIDE) {
      if (!Number.isSafeInteger(blocks[i]) || blocks[i] <= (blocks[i - STRIDE] ?? -1) ||
          !Number.isFinite(blocks[i + 1]) || blocks[i + 1] <= 0 ||
          !Number.isFinite(blocks[i + 2]) || blocks[i + 2] <= 0) throw new DamagedIndex();
    }
    result.set(term, { df, blocks });
  }
  return result;
}

export function encodeDirectory(dir: Directory) {
  return JSON.stringify(Array.from(dir, ([term, { df, blocks }]) => [term, df, blocks]));
}

export function visitBlocks(entry: Entry, visit: (block: number, maxTf: number, minLength: number) => void) {
  for (let i = 0; i < entry.blocks.length; i += STRIDE) {
    const block = entry.blocks[i];
    const maxTf = entry.blocks[i + 1];
    const minLength = entry.blocks[i + 2];
    if (block === undefined || maxTf === undefined || minLength === undefined) throw new DamagedIndex();
    visit(block, maxTf, minLength);
  }
}

function offset(blocks: number[], block: number) {
  let first = 0;
  let end = blocks.length / STRIDE;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    const id = blocks[middle * STRIDE];
    if (id === undefined) throw new DamagedIndex();
    if (id < block) first = middle + 1;
    else end = middle;
  }
  return first * STRIDE;
}

export function recordedInBlock(dir: Directory, block: number) {
  for (const { blocks } of dir.values()) {
    if (blocks[offset(blocks, block)] === block) return true;
  }
  return false;
}

export function blockBounds(docs: Location[], pages: Map<number, Posting[]>) {
  const lengths = new Map(docs.map(doc => [doc.seq, doc.docLen]));
  const bounds = new Map<string, Bound>();
  for (const rows of pages.values()) {
    for (const [term, seq, tf] of rows) {
      const length = lengths.get(seq);
      if (length === undefined) throw new DamagedIndex();
      const prior = bounds.get(term);
      if (prior) {
        prior.maxTf = Math.max(prior.maxTf, tf);
        prior.minLength = Math.min(prior.minLength, length);
      } else bounds.set(term, { maxTf: tf, minLength: length });
    }
  }
  return bounds;
}

export function updateTerm(dir: Directory, term: string, change: number, block: number, bound: Bound | undefined) {
  const entry = dir.get(term) ?? { df: 0, blocks: [] };
  const { blocks } = entry;
  const index = offset(blocks, block);
  const size = blocks[index] === block ? STRIDE : 0;
  if (bound) blocks.splice(index, size, block, bound.maxTf, bound.minLength);
  else blocks.splice(index, size);
  entry.df += change;
  if (entry.df < blocks.length / STRIDE || (!blocks.length && entry.df)) throw new DamagedIndex();
  if (entry.df) dir.set(term, entry);
  else dir.delete(term);
}
