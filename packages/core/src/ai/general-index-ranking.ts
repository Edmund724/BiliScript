import type { GeneralIndexStore } from "./general-history-port.js";
import type { GeneralHistoryScope } from "./general-index.js";
import { DamagedIndex, locations, PAGE_SIZE, postings, type Location } from "./general-index-codec.js";
import {
  directory, DOMAIN_PREFIX, ENTITY_PREFIX, header, pageKey, shardOf, visitBlocks,
  type Directory, type Header
} from "./general-index-directory.js";

const TERM_LIMIT = 40;
const DIRECTORY_LIMIT = 128;

export interface GeneralIndexCandidate extends Location {
  score: number;
  rareCount: number;
  hasVeryRareEntity: boolean;
  matchedTerms: string[];
}

export interface Filter {
  domain?: string;
  minTs?: number;
  limit?: number;
  trust?: "recall" | "strict";
  excludeIds?: ReadonlySet<string>;
  exhaustive?: boolean;
}

interface SearchResult {
  candidates: GeneralIndexCandidate[];
  partial: boolean;
  repair?: number[];
  unavailable?: boolean;
}

interface Term {
  key: string;
  word: string;
  shard: number;
  factor: number;
  rare: boolean;
  entity: boolean;
}

interface Plan {
  block: number;
  score: number;
  createdAt: number;
  seq: number;
  terms: Term[];
}

function compare(a: Pick<Plan, "score" | "createdAt" | "seq">, b: Pick<Plan, "score" | "createdAt" | "seq">) {
  return b.score - a.score || b.createdAt - a.createdAt || b.seq - a.seq;
}

function score(term: Term, tf: number, length: number, average: number) {
  if (term.key.startsWith(DOMAIN_PREFIX)) return 1;
  return term.factor * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (length / average)));
}

export function trustedMatch(rareCount: number, entity: boolean, trust: Filter["trust"]) {
  return !trust || entity || rareCount >= (trust === "recall" ? 1 : 2);
}

function selectBlocks(
  initial: Record<string, string>, meta: Header, weights: Map<string, number>,
  keys: string[], average: number, filter: Filter
) {
  const available = new Set(meta.shards);
  const directories = new Map<number, Directory>();
  const terms = keys.flatMap(key => {
    const shard = shardOf(key);
    if (!available.has(shard)) return [];
    let dir = directories.get(shard);
    if (!dir) {
      dir = directory(initial["t:" + shard]);
      directories.set(shard, dir);
    }
    const entry = dir.get(key);
    if (!entry) return [];
    const entity = key.startsWith(ENTITY_PREFIX);
    const bigram = key.startsWith("bg:");
    const word = entity ? key.slice(ENTITY_PREFIX.length) : bigram ? key.slice(3) : key;
    const weight = weights.get(key);
    if (!weight || entry.df > meta.count) throw new DamagedIndex();
    const factor = weight * Math.log(1 + (meta.count - entry.df + 0.5) / (entry.df + 0.5));
    const term = {
      key, word, shard, factor, entity: entity && entry.df <= 2, rare: !bigram && word.length >= 2 && entry.df <= 5
    };
    return [{ term, entry }];
  });
  terms.sort((a, b) => Number(b.term.entity) - Number(a.term.entity) ||
    Number(b.term.rare) - Number(a.term.rare) || a.entry.df - b.entry.df);
  const plans = new Map<number, Plan>();
  for (const { term, entry } of terms.slice(0, TERM_LIMIT)) {
    if (filter.trust && !filter.exhaustive && !term.rare && !term.entity && !plans.size) break;
    visitBlocks(entry, (block, maxTf, minLength) => {
      const info = meta.blocks[block];
      if (!info) throw new DamagedIndex();
      const [createdAt, hasSource] = info;
      if (!filter.exhaustive && (createdAt < (filter.minTs ?? 0) || (filter.domain && !hasSource))) return;
      let plan = plans.get(block);
      if (!plan) {
        if (filter.trust && !filter.exhaustive && !term.rare && !term.entity) return;
        plan = { block, score: 0, createdAt, seq: (block + 1) * PAGE_SIZE, terms: [] };
        plans.set(block, plan);
      }
      plan.terms.push(term);
      plan.score += score(term, maxTf, minLength, average);
    });
  }
  const ranked = Array.from(plans.values()).filter(plan => filter.exhaustive || !filter.trust ||
    trustedMatch(plan.terms.filter(term => term.rare).length, plan.terms.some(term => term.entity), filter.trust));
  return { ranked: ranked.sort(compare), truncated: terms.length > TERM_LIMIT || weights.size > keys.length };
}

function scoreBlock(
  plan: Plan, raw: Record<string, string>, scope: GeneralHistoryScope, filter: Filter, average: number
) {
  const { block } = plan;
  const docs = new Map(locations(raw["b:" + block], block).map(doc => [doc.seq, doc]));
  const wanted = new Set(plan.terms.map(term => term.key));
  const lists = new Map<string, [number, number][]>();
  for (const shard of new Set(plan.terms.map(term => term.shard))) {
    for (const [key, seq, tf] of postings(raw[pageKey(block, shard)], block)) {
      if (!wanted.has(key)) continue;
      const list = lists.get(key);
      if (list) list.push([seq, tf]);
      else lists.set(key, [[seq, tf]]);
    }
  }
  const hits = new Map<number, GeneralIndexCandidate>();
  for (const term of plan.terms) {
    const matches = lists.get(term.key);
    if (!matches) throw new DamagedIndex();
    for (const [seq, tf] of matches) {
      const doc = docs.get(seq);
      if (!doc) throw new DamagedIndex();
      if (doc.segmentId === scope.activeSegmentId && doc.segmentPosition >= (scope.coveredMessageCount ?? 0)) continue;
      if (doc.createdAt < (filter.minTs ?? 0) || filter.excludeIds?.has(doc.msgId)) continue;
      if (filter.domain && !doc.pageOrigin.toLowerCase().includes(filter.domain) &&
          !doc.pageTitle.toLowerCase().includes(filter.domain)) continue;
      let hit = hits.get(seq);
      if (!hit) {
        hit = { ...doc, score: 0, rareCount: 0, hasVeryRareEntity: false, matchedTerms: [] };
        hits.set(seq, hit);
      }
      hit.score += score(term, tf, doc.docLen, average);
      if (term.entity) hit.hasVeryRareEntity = true;
      if (!term.key.startsWith(DOMAIN_PREFIX) && !hit.matchedTerms.includes(term.word)) {
        hit.matchedTerms.push(term.word);
        if (term.rare) hit.rareCount++;
      }
    }
  }
  return Array.from(hits.values()).filter(hit => trustedMatch(hit.rareCount, hit.hasVeryRareEntity, filter.trust));
}

export async function rankGeneralIndex(
  store: Pick<GeneralIndexStore, "read">, scope: GeneralHistoryScope, weights: Map<string, number>, filter: Filter
): Promise<SearchResult> {
  if (!weights.size) return { candidates: [], partial: true };
  const keys = [...weights.keys()].slice(0, DIRECTORY_LIMIT);
  const initial = await store.read(["meta", ...new Set(keys.map(key => "t:" + shardOf(key)))]);
  if (initial.meta === undefined) return { candidates: [], partial: true, unavailable: true };
  const meta = header(initial.meta);
  const average = Math.max(1, meta.length / meta.count);
  const { ranked, truncated } = selectBlocks(initial, meta, weights, keys, average, filter);
  const candidates: GeneralIndexCandidate[] = [];
  const repair: number[] = [];
  let partial = truncated || (!ranked.length && keys.some(key => key.startsWith(DOMAIN_PREFIX)));
  const limit = Math.min(64, Math.max(1, Math.floor(filter.limit ?? 24)));
  let batch = 4;
  for (let start = 0; start < ranked.length;) {
    const window = ranked.slice(start, start + batch);
    const threshold = candidates[limit - 1];
    // 上界与实分按相同的词序计算。同分时还要比较时间与序号，不能提前丢掉较新的记录。
    const active = threshold && !filter.exhaustive ? window.filter(plan => compare(plan, threshold) < 0) : window;
    if (!active.length) {
      partial = true;
      break;
    }
    const needed = new Set<string>();
    for (const { block, terms } of active) {
      needed.add("b:" + block);
      for (const term of terms) needed.add(pageKey(block, term.shard));
    }
    const raw = await store.read([...needed]);
    for (const plan of active) {
      try {
        candidates.push(...scoreBlock(plan, raw, scope, filter, average));
      } catch (error) {
        if (!(error instanceof DamagedIndex)) throw error;
        partial = true;
        if (repair.length < 256) {
          for (let i = 1; i <= PAGE_SIZE; i++) repair.push(plan.block * PAGE_SIZE + i);
        }
      }
    }
    candidates.sort(compare);
    if (candidates.length > limit) {
      candidates.length = limit;
      partial = true;
    }
    start += window.length;
    batch = Math.min(32, batch * 2);
  }
  return { candidates, partial, ...(repair.length ? { repair } : {}) };
}
