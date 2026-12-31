import {
  DamagedIndex, buildChangedDocuments, cleanMessageBody, queryGeneralIndex,
  type GeneralHistoryScope, type GeneralIndexCandidate, type GeneralIndexedMessage
} from "./general-index.js";
import type { GeneralHistorySource, GeneralIndexChange } from "./general-history-port.js";
import { getMessageSegmentId } from "./general-stream.js";

const DIRTY_LIMIT = 32;
const RECENT_LIMIT = 64;
const SCAN_BATCH = 100;

export interface HistoryFilter {
  domain: string;
  minTs: number;
  limit: number;
}

export interface HistoryMatch {
  doc: Pick<GeneralIndexedMessage, "msgId" | "index" | "text" | "role" | "segmentId" | "pageTitle" | "pageOrigin" | "createdAt">;
  matchedTerms: string[];
  score: number;
}

function visible(row: GeneralIndexChange, scope: GeneralHistoryScope) {
  return row.message && (row.message.role === "user" || row.message.role === "assistant") &&
    (getMessageSegmentId(row.message) !== scope.activeSegmentId || row.segmentPosition < (scope.coveredMessageCount ?? 0));
}

function materialize(
  row: GeneralIndexChange, filter: HistoryFilter, matchedTerms: string[], score: number
): HistoryMatch | undefined {
  const message = row.message;
  if (!message || (message.role !== "assistant" && message.role !== "user")) return;
  const createdAt = message.createdAt ?? 0;
  if (createdAt < filter.minTs) return;
  const page = message.role === "user" ? message.pageAnchor : undefined;
  const pageOrigin = row.pageOrigin ?? (page?.origin || page?.url || "");
  const pageTitle = row.pageTitle ?? page?.title ?? "";
  const title = (pageTitle + "\n" + pageOrigin).toLowerCase();
  if (filter.domain && !title.includes(filter.domain)) return;
  const text = cleanMessageBody(message);
  if (!text) return;
  const lower = text.toLowerCase();
  if (matchedTerms.length && !matchedTerms.some(term => lower.includes(term) || title.includes(term))) return;
  return {
    doc: {
      msgId: row.id, index: row.seq, text, role: message.role,
      segmentId: getMessageSegmentId(message), createdAt, pageTitle, pageOrigin
    },
    score, matchedTerms
  };
}

export function bestMatches(matches: HistoryMatch[], limit: number) {
  return matches.sort((a, b) => b.score - a.score || b.doc.createdAt - a.doc.createdAt || b.doc.index - a.doc.index)
    .slice(0, limit);
}

export async function lookupHistory(
  source: GeneralHistorySource, scope: GeneralHistoryScope, query: string, filter: HistoryFilter,
  eligible: (candidate: GeneralIndexCandidate) => boolean
) {
  let partial = false;
  let missingIndex = false;
  let readFailed = false;
  let candidates: GeneralIndexCandidate[] = [];
  let dirty: GeneralIndexChange[] = [];
  let repair: number[] | undefined;
  try {
    const [result, changes] = await Promise.all([
      queryGeneralIndex(source, scope, query, { domain: filter.domain, minTs: filter.minTs }),
      source.messages({ dirty: DIRTY_LIMIT + 1 })
    ]);
    dirty = changes.slice(-DIRTY_LIMIT);
    missingIndex = !!result.unavailable;
    partial = result.partial || changes.length > DIRTY_LIMIT;
    const changed = new Set(changes.map(row => row.id));
    candidates = result.candidates.filter(c => !changed.has(c.msgId) && eligible(c)).slice(0, filter.limit);
    repair = result.repair;
  } catch (error) {
    partial = true;
    readFailed = true;
    if (error instanceof DamagedIndex) repair = [];
  }
  const rows = candidates.length ? await source.messages({ ids: candidates.map(c => c.msgId) }) : [];
  const current = new Map(rows.map(row => [row.id, row]));
  const matches: HistoryMatch[] = [];
  for (const candidate of candidates) {
    const row = current.get(candidate.msgId);
    if (!row || row.seq !== candidate.seq || !visible(row, scope)) continue;
    const hit = materialize(row, filter, candidate.matchedTerms, candidate.score);
    if (hit) matches.push(hit);
  }
  if (missingIndex || readFailed) {
    const recent = await source.messages({ recent: RECENT_LIMIT });
    if (missingIndex && !dirty.length && recent.some(row => row.message && cleanMessageBody(row.message))) repair = [];
    dirty.push(...recent);
  }
  if (repair) {
    if (repair.length) dirty.push(...await source.messages({ sequences: repair }).catch(() => []));
    await source.repair(repair).catch(() => {});
  }
  const fallback = new Map(dirty.filter(row => visible(row, scope)).map(row => [row.id, row]));
  for (const hit of matches) fallback.delete(hit.doc.msgId);
  return { matches, fallback: buildChangedDocuments([...fallback.values()]), partial };
}

export async function recentHistory(source: GeneralHistorySource, filter: HistoryFilter) {
  const rows = await source.messages({ recent: RECENT_LIMIT });
  const matches: HistoryMatch[] = [];
  for (const row of rows.reverse()) {
    const hit = materialize(row, filter, [], 1);
    if (hit) matches.push(hit);
    if (matches.length === filter.limit) break;
  }
  return { matches, partial: rows.length === RECENT_LIMIT && matches.length < filter.limit };
}

export async function scanHistory(
  source: GeneralHistorySource, query: string, filter: HistoryFilter, signal?: AbortSignal | null, progress?: (count: number) => void
) {
  const terms = query ? [query.toLowerCase()] : [];
  const matches: HistoryMatch[] = [];
  let before: number | undefined;
  let count = 0;
  for (;;) {
    signal?.throwIfAborted();
    const rows = await source.messages({ recent: SCAN_BATCH, ...(before !== undefined ? { before } : {}) });
    const first = rows[0]?.seq;
    if (first === undefined) break;
    if (before !== undefined && first >= before) throw new Error("读取较早的对话时位置没有变化，请重新检索。");
    before = first;
    count += rows.length;
    for (let i = rows.length - 1; i >= 0 && matches.length < filter.limit; i--) {
      const row = rows[i];
      if (!row) continue;
      const hit = materialize(row, filter, terms, 1);
      if (hit) matches.push(hit);
    }
    if (matches.length >= filter.limit || rows.length < SCAN_BATCH) break;
    if (count % 1000 === 0) progress?.(count);
  }
  return matches;
}
