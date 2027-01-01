import { groupOf, indexPages } from "./general-index-pages.js";
import type { GeneralIndexReader, GeneralScoreRequest } from "./general-history-port.js";
import type { GeneralHistoryScope } from "./general-index.js";
import {
  DamagedIndex, lengths, locations, PAGE_SIZE, postingGroups, visitPostings, type Location, type PostingGroup
} from "./general-index-codec.js";
import {
  directory, DOMAIN_PREFIX, ENTITY_PREFIX, header, pageKey, shardOf, visitBlocks,
  type Directory, type Header
} from "./general-index-directory.js";

const TERM_LIMIT = 40;
const DIRECTORY_LIMIT = 128;
const SMALL_BATCH = 4;
const BATCH_KEY_BUDGET = 1024;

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
  const singleWord = terms.every(({ term }) => term.word === terms[0]?.term.word);
  return { ranked: ranked.sort(compare), singleWord, truncated: terms.length > TERM_LIMIT || weights.size > keys.length };
}

interface ScoredBlock {
  plan: Plan;
  sizes: number[];
  scores: Float64Array;
  groups: PostingGroup[];
}

function scoreBlock(
  plan: Plan, raw: Record<string, string>, average: number, threshold: GeneralIndexCandidate | undefined,
  scores: Float64Array
): ScoredBlock | undefined {
  const { block, terms } = plan;
  const sizes = lengths(raw["l:" + block]);
  scores.fill(0);
  const groups: PostingGroup[] = [];
  let best = 0;
  for (const term of terms) {
    const page = postingGroups(raw[pageKey(block, term.shard)]);
    const group = page.find(row => row[0] === term.key);
    if (!group) throw new DamagedIndex();
    groups.push(group);
    visitPostings(group, (offset, tf) => {
      const length = sizes[offset];
      const previous = scores[offset];
      if (!length || previous === undefined) throw new DamagedIndex();
      const value = previous + score(term, tf, length, average);
      scores[offset] = value;
      if (value > best) best = value;
    });
  }
  if (threshold && compare({ ...plan, score: best }, threshold) >= 0) return;
  return { plan, sizes, scores, groups };
}

function includeCandidate(candidates: GeneralIndexCandidate[], hit: GeneralIndexCandidate, limit: number) {
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const other = candidates[mid];
    if (other && compare(other, hit) < 0) low = mid + 1;
    else high = mid;
  }
  if (low >= limit) return;
  candidates.splice(low, 0, hit);
  if (candidates.length > limit) candidates.pop();
}

function collectHits(
  block: ScoredBlock, encoded: string | undefined, scope: GeneralHistoryScope, filter: Filter,
  candidates: GeneralIndexCandidate[], limit: number
) {
  const { plan, sizes, scores, groups } = block;
  const docs = locations(encoded, plan.block, sizes);
  const hits = new Map<number, GeneralIndexCandidate>();
  const threshold = filter.exhaustive ? undefined : candidates[limit - 1];
  for (const doc of docs) {
    const offset = doc.seq - plan.block * PAGE_SIZE - 1;
    const value = scores[offset];
    if (!value || (threshold && compare({ score: value, createdAt: doc.createdAt, seq: doc.seq }, threshold) >= 0)) continue;
    if (doc.segmentId === scope.activeSegmentId && doc.segmentPosition >= (scope.coveredMessageCount ?? 0)) continue;
    if (doc.createdAt < (filter.minTs ?? 0) || filter.excludeIds?.has(doc.msgId)) continue;
    if (filter.domain && !doc.pageOrigin.toLowerCase().includes(filter.domain) &&
        !doc.pageTitle.toLowerCase().includes(filter.domain)) continue;
    hits.set(offset, { ...doc, score: value, rareCount: 0, hasVeryRareEntity: false, matchedTerms: [] });
  }
  if (!hits.size) return;
  for (const [index, term] of plan.terms.entries()) {
    const group = groups[index];
    if (!group || term.key.startsWith(DOMAIN_PREFIX)) continue;
    visitPostings(group, offset => {
      const hit = hits.get(offset);
      if (!hit) return;
      if (term.entity) hit.hasVeryRareEntity = true;
      if (!hit.matchedTerms.includes(term.word)) {
        hit.matchedTerms.push(term.word);
        if (term.rare) hit.rareCount++;
      }
    });
  }
  for (const hit of hits.values()) {
    if (trustedMatch(hit.rareCount, hit.hasVeryRareEntity, filter.trust)) includeCandidate(candidates, hit, limit);
  }
}

function competitiveBlocks(
  store: GeneralIndexReader, plans: Plan[], threshold: GeneralIndexCandidate, average: number, tail: number
) {
  if (!store.scoreBlocks || plans.length < 32) return plans;
  const request: GeneralScoreRequest = { average, threshold: threshold.score, terms: [], plans: [], tieBlocks: [] };
  const indices = new Map<Term, number>();
  for (const plan of plans) {
    if (groupOf(plan.block) >= tail) continue;
    if (compare({ ...plan, score: threshold.score }, threshold) < 0) request.tieBlocks.push(plan.block);
    const row = [plan.block];
    for (const term of plan.terms) {
      let index = indices.get(term);
      if (index === undefined) {
        index = request.terms.length;
        indices.set(term, index);
        request.terms.push({ key: term.key, shard: term.shard, factor: term.factor });
      }
      row.push(index);
    }
    request.plans.push(row);
  }
  if (!request.plans.length) return plans;
  const blocks = store.scoreBlocks(request);
  if (!blocks) return plans;
  const keep = new Set(blocks);
  return plans.filter(plan => groupOf(plan.block) >= tail || keep.has(plan.block));
}

export async function rankGeneralIndex(
  store: GeneralIndexReader, scope: GeneralHistoryScope, weights: Map<string, number>, filter: Filter
): Promise<SearchResult> {
  if (!weights.size) return { candidates: [], partial: true };
  const keys = [...weights.keys()].slice(0, DIRECTORY_LIMIT);
  const initial = await store.read(["meta", ...new Set(keys.map(key => "t:" + shardOf(key)))]);
  if (initial.meta === undefined) return { candidates: [], partial: true, unavailable: true };
  const meta = header(initial.meta);
  const average = Math.max(1, meta.length / meta.count);
  const { ranked, singleWord, truncated } = selectBlocks(initial, meta, weights, keys, average, filter);
  const candidates: GeneralIndexCandidate[] = [];
  const repair: number[] = [];
  let partial = truncated || (!ranked.length && keys.some(key => key.startsWith(DOMAIN_PREFIX)));
  function damaged(error: unknown, block: number) {
    if (!(error instanceof DamagedIndex)) throw error;
    partial = true;
    if (repair.length < 256) {
      for (let i = 1; i <= PAGE_SIZE; i++) repair.push(block * PAGE_SIZE + i);
    }
  }
  const limit = Math.min(64, Math.max(1, Math.floor(filter.limit ?? 24)));
  const pages = indexPages(store, meta.tail);
  let scores = new Float64Array(PAGE_SIZE);
  const maxBatch = Math.min(256, Math.floor(BATCH_KEY_BUDGET / (Math.min(keys.length, TERM_LIMIT) + 2)));
  let batch = singleWord ? Math.min(8, limit) : SMALL_BATCH;
  for (let start = 0; start < ranked.length;) {
    const threshold = filter.exhaustive ? undefined : candidates[limit - 1];
    const native = !singleWord && threshold && store.scoreBlocks && batch >= 32;
    const width = native ? maxBatch * 8 : batch;
    const window = ranked.slice(start, start + width).filter(plan => !threshold || compare(plan, threshold) < 0);
    if (!window.length) break;
    start += window.length;
    const remaining = native ? competitiveBlocks(store, window, threshold, average, meta.tail) : window;
    for (let offset = 0; offset < remaining.length; offset += maxBatch) {
      const active = remaining.slice(offset, offset + maxBatch);
      const defer = threshold && active.length > SMALL_BATCH;
      const needed = new Set<string>();
      for (const { block, terms } of active) {
        needed.add("l:" + block);
        if (!defer) needed.add("b:" + block);
        for (const term of terms) needed.add(pageKey(block, term.shard));
      }
      const raw = await pages.read(needed);
      const scored: ScoredBlock[] = [];
      for (const plan of active) {
        try {
          const block = scoreBlock(plan, raw, average, threshold, scores);
          if (block) {
            scored.push(block);
            scores = new Float64Array(PAGE_SIZE);
          }
        } catch (error) {
          damaged(error, plan.block);
        }
      }
      const metadata = defer && scored.length ? await store.read(scored.map(row => "b:" + row.plan.block)) : raw;
      for (const block of scored) {
        try {
          collectHits(block, metadata["b:" + block.plan.block], scope, filter, candidates, limit);
        } catch (error) {
          damaged(error, block.plan.block);
        }
      }
    }
    batch = Math.min(maxBatch, batch * 4);
  }
  return { candidates, partial, ...(repair.length ? { repair } : {}) };
}
