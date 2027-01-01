import { isRecord } from "../shared/record.js";
import type { ChatSessionMessage } from "./conversation-types.js";
import {
  buildIndexedMessages, cleanMessageBody, extractGeneralEntities, resolveMsgId, trustedMatch,
  type GeneralHistoryScope, type GeneralIndexedMessage
} from "./general-index.js";
import { bestMatches, lookupHistory, recentHistory, scanHistory, type HistoryMatch } from "./general-lookup.js";
import type { GeneralHistorySource } from "./general-history-port.js";
export type { GeneralIndexedMessage } from "./general-index.js";
import {
  CHAR_BIGRAM_WEIGHT,
  estimateCompactPromptTokens,
  tokenizeDualGranularity,
  tokenizeLexicalText,
  WORD_TOKEN_WEIGHT
} from "./l0-bm25.js";
import type { ToolDescriptor } from "./tool-registry.js";
import {
  applyPersonalMemoryMutation,
  type PersonalMemoryAction,
  type PersonalMemoryItem
} from "../settings/personal-memory.js";

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const MAX_PRECHECK_POINTERS = 3;
const PRECHECK_TOKEN_BUDGET = 400;
const PRECHECK_SNIPPET_CHARS = 120;
const RARE_MAX_DOCS = 5;
const VERY_RARE_ENTITY_MAX_DOCS = 2;
const MAX_SEARCH_HITS = 8;
const MAX_READ_CHARS = 4000;
const MAX_GENERAL_HISTORY_SEARCH_CALLS = 3;

const RECALL_CUES_RE =
  /之前|上次|刚才|那天|说过|提过|聊过|还记得|对比一下|\b(?:before|earlier|previously|last time|remember|we discussed|you said)\b/iu;

export interface GeneralRecallPointer {
  msgId: string;
  time: string;
  segmentId: string;
  pageTitle: string;
  snippet: string;
  totalChars: number;
}

export interface GeneralPrecheckResult {
  pointers: GeneralRecallPointer[];
  promptBlock: string;
}

export interface GeneralSearchHit {
  msgId: string;
  role: "user" | "assistant";
  time: string;
  segmentId: string;
  pageTitle: string;
  pageOrigin: string;
  excerpt: string;
  totalChars: number;
  score: number;
}

export interface GeneralSearchArgs {
  query: string;
  domain?: string;
  sinceDays?: number;
  limit?: number;
  nowMs?: number;
}

export interface GeneralReadArgs {
  msgId: string;
  around?: number;
  offset?: number;
}

function formatShortTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function snippetAround(text: string, terms: readonly string[], limit: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= limit) return flat;
  const lower = flat.toLowerCase();
  let bestPos = 0;
  for (const term of terms) {
    const pos = lower.indexOf(term.toLowerCase());
    if (pos >= 0) {
      bestPos = pos;
      break;
    }
  }
  const start = Math.max(0, bestPos - Math.floor(limit / 3));
  const end = Math.min(flat.length, start + limit);
  const slice = flat.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < flat.length ? "…" : ""}`;
}

function computeBm25Scores(docs: readonly GeneralIndexedMessage[], query: string): Map<number, number> {
  const scores = new Map<number, number>();
  if (!docs.length || !query.trim()) return scores;

  const queryTokens = tokenizeDualGranularity(query);
  if (!queryTokens.length) return scores;

  const avgdl = docs.reduce((sum, doc) => sum + doc.docLen, 0) / docs.length;
  const df = new Map<string, number>();
  const uniqueQuery = new Map<string, number>();
  for (const qt of queryTokens) {
    uniqueQuery.set(qt.key, Math.max(uniqueQuery.get(qt.key) ?? 0, qt.weight));
  }

  for (const doc of docs) {
    for (const key of uniqueQuery.keys()) {
      if (doc.tokens.has(key)) df.set(key, (df.get(key) ?? 0) + 1);
    }
  }

  const N = docs.length;
  for (const doc of docs) {
    let score = 0;
    for (const [key, qWeight] of uniqueQuery) {
      const tf = doc.tokens.get(key);
      if (!tf) continue;
      const docFreq = df.get(key) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.docLen / Math.max(1, avgdl)));
      score += qWeight * idf * ((tf * (BM25_K1 + 1)) / denom);
    }
    if (score > 0) scores.set(doc.index, score);
  }
  return scores;
}

export function formatRecallPointersBlock(pointers: readonly GeneralRecallPointer[]): string {
  if (!pointers.length) return "";
  const lines = [
    "以下为本机检索到的可能相关的早期归档对话指针（均为截断摘要，不含完整结论；引用或回答前须先调用 conversation_read 读取原文）："
  ];
  for (const p of pointers) {
    const meta = [p.msgId, p.time, p.pageTitle].filter(Boolean).join(" | ");
    const lengthNote = p.totalChars > p.snippet.length ? `（原文 ${p.totalChars} 字）` : "";
    lines.push(`- [${meta}] ${p.snippet}${lengthNote}`);
  }
  return lines.join("\n");
}

interface GeneralPrecheckInput extends GeneralHistoryScope {
  userText: string;
}

export function precheckGeneralHistory(
  messages: readonly ChatSessionMessage[], input: GeneralPrecheckInput
): GeneralPrecheckResult {
  const query = input.userText.trim();
  if (!query) return { pointers: [], promptBlock: "" };
  return formatPointers(precheck(buildIndexedMessages(messages, input), query));
}

export async function precheckIndexedGeneralHistory(
  source: GeneralHistorySource, input: GeneralPrecheckInput
): Promise<GeneralPrecheckResult> {
  const query = input.userText.trim();
  if (!query) return { pointers: [], promptBlock: "" };
  const filter = { limit: MAX_PRECHECK_POINTERS, domain: "", minTs: 0 };
  try {
    const result = await lookupHistory(source, input, query, filter, RECALL_CUES_RE.test(query) ? "recall" : "strict");
    return formatPointers([...result.matches, ...precheck(result.fallback, query)]);
  } catch {
    return { pointers: [], promptBlock: "" };
  }
}

function trusted(candidate: { hasVeryRareEntity: boolean; rareCount: number }, query: string) {
  return trustedMatch(candidate.rareCount, candidate.hasVeryRareEntity, RECALL_CUES_RE.test(query) ? "recall" : "strict");
}

function precheck(docs: GeneralIndexedMessage[], query: string): HistoryMatch[] {
  if (!docs.length) return [];
  const entities = extractGeneralEntities(query);
  const words = [...new Set(tokenizeLexicalText(query).filter((w) => w.length >= 2))].slice(0, 10);
  const bm25 = computeBm25Scores(docs, query);

  const entityHits = new Map<string, GeneralIndexedMessage[]>();
  for (const entity of entities) {
    const matched = docs.filter((doc) => doc.lowerText.includes(entity));
    if (matched.length > 0 && matched.length <= RARE_MAX_DOCS) {
      entityHits.set(entity, matched);
    }
  }

  const rareWordHits = new Map<string, GeneralIndexedMessage[]>();
  for (const word of words) {
    const matched = docs.filter((doc) => doc.tokens.has(word) || doc.lowerText.includes(word));
    if (matched.length > 0 && matched.length <= RARE_MAX_DOCS) {
      rareWordHits.set(word, matched);
    }
  }

  type Candidate = {
    doc: GeneralIndexedMessage;
    matchedTerms: string[];
    hasVeryRareEntity: boolean;
    rareCount: number;
    score: number;
  };
  const candidates = new Map<number, Candidate>();

  const touch = (doc: GeneralIndexedMessage): Candidate => {
    const existing = candidates.get(doc.index);
    if (existing) return existing;
    const created: Candidate = {
      doc,
      matchedTerms: [],
      hasVeryRareEntity: false,
      rareCount: 0,
      score: bm25.get(doc.index) ?? 0
    };
    candidates.set(doc.index, created);
    return created;
  };

  for (const [entity, matched] of entityHits) {
    const veryRare = matched.length <= VERY_RARE_ENTITY_MAX_DOCS;
    for (const doc of matched) {
      const c = touch(doc);
      c.matchedTerms.push(entity);
      c.rareCount += 1;
      if (veryRare) c.hasVeryRareEntity = true;
      c.score += veryRare ? WORD_TOKEN_WEIGHT * 4 : WORD_TOKEN_WEIGHT * 2;
    }
  }

  for (const [word, matched] of rareWordHits) {
    for (const doc of matched) {
      const c = touch(doc);
      if (!c.matchedTerms.includes(word)) {
        c.matchedTerms.push(word);
        c.rareCount += 1;
        c.score += CHAR_BIGRAM_WEIGHT * 2;
      }
    }
  }

  return [...candidates.values()].filter(c => trusted(c, query));
}

function formatPointers(matches: HistoryMatch[]): GeneralPrecheckResult {
  const selected = bestMatches(matches, MAX_PRECHECK_POINTERS);
  if (!selected.length) return { pointers: [], promptBlock: "" };
  let limit = PRECHECK_SNIPPET_CHARS;
  let pointers: GeneralRecallPointer[] = [];
  let promptBlock = "";
  while (limit >= 30) {
    pointers = selected.map((c) => ({
      msgId: c.doc.msgId,
      time: formatShortTime(c.doc.createdAt),
      segmentId: c.doc.segmentId,
      pageTitle: c.doc.pageTitle,
      snippet: snippetAround(c.doc.text, c.matchedTerms, limit),
      totalChars: c.doc.text.length
    }));
    promptBlock = formatRecallPointersBlock(pointers);
    if (estimateCompactPromptTokens(promptBlock) <= PRECHECK_TOKEN_BUDGET) break;
    limit -= 15;
  }

  while (pointers.length && estimateCompactPromptTokens(promptBlock) > PRECHECK_TOKEN_BUDGET) {
    pointers.pop();
    promptBlock = formatRecallPointersBlock(pointers);
  }
  return { pointers, promptBlock };
}

export function searchGeneralHistory(
  messages: readonly ChatSessionMessage[],
  args: GeneralSearchArgs
): GeneralSearchHit[] {
  return searchDocuments(buildIndexedMessages(messages, {}), args).map(toSearchHit);
}

function searchFilter(args: GeneralSearchArgs) {
  const domain = String(args.domain || "").trim().toLowerCase();
  const days = args.sinceDays;
  const now = args.nowMs ?? Date.now();
  const minTs = days && days > 0 && Number.isFinite(days) ? now - days * 86400000 : 0;
  const limit = Math.min(MAX_SEARCH_HITS, Math.max(1, Math.floor(Number(args.limit) || 5)));
  return { domain, minTs, limit };
}

function toSearchHit({ doc, score, matchedTerms }: HistoryMatch): GeneralSearchHit {
  return {
    msgId: doc.msgId, role: doc.role, time: formatShortTime(doc.createdAt), segmentId: doc.segmentId,
    pageTitle: doc.pageTitle, pageOrigin: doc.pageOrigin, excerpt: snippetAround(doc.text, matchedTerms, 140),
    totalChars: doc.text.length, score: Math.round(score * 100) / 100
  };
}

function searchDocuments(docs: GeneralIndexedMessage[], args: GeneralSearchArgs): HistoryMatch[] {
  const query = args.query.trim();
  const { domain, minTs, limit } = searchFilter(args);
  if (domain) {
    docs = docs.filter(
      (doc) => doc.pageOrigin.toLowerCase().includes(domain) || doc.pageTitle.toLowerCase().includes(domain)
    );
  }
  if (minTs > 0) {
    docs = docs.filter((doc) => doc.createdAt >= minTs);
  }
  if (!docs.length) return [];

  if (!query) {
    return docs.slice(-limit).reverse().map(doc => ({ doc, score: 1, matchedTerms: [] }));
  }

  const bm25 = computeBm25Scores(docs, query);
  const lowerQuery = query.toLowerCase();
  const queryTerms = [...new Set([...extractGeneralEntities(query), ...tokenizeLexicalText(query), query])];

  const scored: HistoryMatch[] = [];
  for (const doc of docs) {
    let score = bm25.get(doc.index) ?? 0;
    if (doc.lowerText.includes(lowerQuery)) score += 3;
    if (score > 0) scored.push({ doc, score, matchedTerms: queryTerms });
  }
  return bestMatches(scored, limit);
}

async function searchSource(
  source: GeneralHistorySource, args: GeneralSearchArgs, fullHistory: boolean,
  signal: AbortSignal | null | undefined, notify: (text: string) => void
) {
  const filter = searchFilter(args);
  if (fullHistory) {
    const matches = await scanHistory(source, args.query, filter, signal, count =>
      notify("正在检索对话原文，已检查 " + count + " 条消息"));
    return { hits: matches.map(toSearchHit), partial: false };
  }
  if (!args.query && !filter.domain) {
    const { matches, partial } = await recentHistory(source, filter);
    return { hits: matches.map(toSearchHit), partial };
  }
  const result = await lookupHistory(source, {}, args.query, filter);
  const matches = bestMatches([...result.matches, ...searchDocuments(result.fallback, args)], filter.limit);
  return { hits: matches.map(toSearchHit), partial: result.partial };
}

export function readGeneralHistoryContext(
  messages: readonly ChatSessionMessage[],
  args: GeneralReadArgs
): { ok: boolean; text: string } {
  const targetId = String(args.msgId || "").trim();
  if (!targetId) return { ok: false, text: "缺少有效的 msgId 参数。" };

  const visible = messages
    .map((msg, index) => ({ msg, index, msgId: resolveMsgId(msg, index) }))
    .filter((entry) => entry.msg.role === "user" || entry.msg.role === "assistant");

  const pos = visible.findIndex((entry) => entry.msgId === targetId);
  const target = visible[pos];
  if (!target) return { ok: false, text: `未找到消息 ${targetId}，请先使用 conversation_search 核对消息编号。` };
  const header = (entry: typeof target) => {
    const roleLabel = entry.msg.role === "user" ? "用户" : "助手";
    const time = formatShortTime(entry.msg.createdAt ?? 0);
    const anchor = entry.msg.role === "user" && entry.msg.pageAnchor?.title ? " | " + entry.msg.pageAnchor.title : "";
    return `[${entry.msgId}${time ? " | " + time : ""}${anchor}] ${roleLabel}：\n`;
  };
  const offset = args.offset ?? 0;
  const body = cleanMessageBody(target.msg);
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset > 0 && offset >= body.length)) {
    return { ok: false, text: "读取位置超出消息范围，请使用上次返回的 offset。" };
  }
  const prefix = header(target);
  const remaining = MAX_READ_CHARS - prefix.length;
  if (body.length - offset > remaining) {
    let end = offset + remaining - 64;
    if (end <= offset) return { ok: false, text: "消息标题过长，无法在本次读取范围内展示正文。" };
    if (/[\uD800-\uDBFF]/u.test(body.charAt(end - 1))) end--;
    return { ok: true, text: prefix + body.slice(offset, end) + `\n（原文 ${body.length} 字，续读本条消息请传 offset=${end}）` };
  }
  const lines = [prefix + body.slice(offset)];
  const around = offset ? 0 : Math.min(5, Math.max(0, Math.floor(Number(args.around ?? 2))));
  let available = remaining - (body.length - offset);
  for (let distance = 1; distance <= around; distance++) {
    for (const index of [pos - distance, pos + distance]) {
      const entry = visible[index];
      if (!entry) continue;
      const line = header(entry) + cleanMessageBody(entry.msg);
      if (line.length + 2 > available) continue;
      if (index < pos) lines.unshift(line);
      else lines.push(line);
      available -= line.length + 2;
    }
  }
  return { ok: true, text: lines.join("\n\n") };
}

export type GeneralHistoryToolsDeps = { nowMs?: () => number } & (
  | { source: GeneralHistorySource }
  | { getMessages: () => Promise<readonly ChatSessionMessage[]> | readonly ChatSessionMessage[] }
);

export function createGeneralHistoryTools<TStatus = unknown>(
  deps: GeneralHistoryToolsDeps
): ToolDescriptor<TStatus>[] {
  let searchCalls = 0;

  const searchTool: ToolDescriptor<TStatus> = {
    name: "conversation_search",
    parallelRead: true,
    definition: {
      type: "function",
      function: {
        name: "conversation_search",
        description: "按关键词、域名或时间范围搜索通用对话和视频问答的历史消息，返回带 msgId 的精简片段列表。仅包含聊天正文，不提供原片字幕。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索关键词或短语（可换用同义词或实体名）" },
            domain: { type: "string", description: "可选，按来源网页域名或标题过滤，如 x.com" },
            sinceDays: { type: "number", description: "可选，仅查最近 N 天内的消息" },
            fullHistory: { type: "boolean", description: "仅在用户明确要求查遍历史原文时开启，按连续原文匹配，优先返回最近记录。" },
            limit: { type: "number", description: "可选，返回条数上限（1-8，默认 5）" }
          },
          required: ["query"]
        }
      }
    },
    async execute(ctx) {
      if (searchCalls >= MAX_GENERAL_HISTORY_SEARCH_CALLS) {
        return {
          content: `本轮历史检索已达上限（${MAX_GENERAL_HISTORY_SEARCH_CALLS} 次），请基于已有结果直接回答或告知用户未找到相关记录。`
        };
      }
      searchCalls += 1;
      const args = isRecord(ctx.parsedArgs) ? ctx.parsedArgs : {};
      const search = {
        query: String(args.query ?? "").trim(),
        ...(typeof args.domain === "string" ? { domain: args.domain } : {}),
        ...(typeof args.sinceDays === "number" ? { sinceDays: args.sinceDays } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        ...(deps.nowMs ? { nowMs: deps.nowMs() } : {})
      };
      const { hits, partial } = "source" in deps
        ? await searchSource(deps.source, search, args.fullHistory === true, ctx.signal, ctx.emitNotice)
        : { hits: searchGeneralHistory(await deps.getMessages(), search), partial: false };
      const warning = partial ? "本次仅检索了部分记录，未命中时请勿断言历史中没有相关内容。\n" : "";
      if (!hits.length) {
        return { content: warning + "未在本次检索范围内找到相关记录。" };
      }
      const formatted = hits
        .map((h) => `- [${h.msgId} | ${h.time || "未知时间"}${h.pageTitle ? ` | ${h.pageTitle}` : ""}] ${h.role === "user" ? "用户" : "助手"}: ${h.excerpt}（原文 ${h.totalChars} 字）`)
        .join("\n");
      return {
        content: warning + `返回 ${hits.length} 条相关历史记录（如需引用细节或结论，请调用 conversation_read 读取原文）：\n${formatted}`
      };
    }
  };

  const readTool: ToolDescriptor<TStatus> = {
    name: "conversation_read",
    parallelRead: true,
    definition: {
      type: "function",
      function: {
        name: "conversation_read",
        description: "按 msgId 读取通用对话或视频问答中的历史消息及相邻消息。较长的正文可按 offset 续读。",
        parameters: {
          type: "object",
          properties: {
            msgId: { type: "string", description: "来自预检指针或 conversation_search 的消息编号" },
            around: { type: "integer", description: "前后附带的邻近消息条数（0-5，默认 2）" },
            offset: { type: "integer", description: "续读长消息时使用上次返回的 offset，只读取指定消息。" }
          },
          required: ["msgId"]
        }
      }
    },
    async execute(ctx) {
      const args = isRecord(ctx.parsedArgs) ? ctx.parsedArgs : {};
      const msgId = String(args.msgId ?? "").trim();
      const offset = typeof args.offset === "number" ? args.offset : 0;
      const around = offset ? 0 : Math.min(5, Math.max(0, Math.floor(Number(args.around ?? 2) || 0)));
      const messages = "source" in deps
        ? (await deps.source.messages({ around: msgId, radius: around }))
            .flatMap(row => row.message ? [{ ...row.message, id: row.id }] : [])
        : await deps.getMessages();
      const res = readGeneralHistoryContext(messages, { msgId, around, offset });
      return { content: res.text };
    }
  };

  return [searchTool, readTool];
}

export interface PersonalMemoryToolDeps {
  getMemories: () => Promise<readonly PersonalMemoryItem[]> | readonly PersonalMemoryItem[];
  saveMemories: (items: PersonalMemoryItem[]) => Promise<void> | void;
  nowMs?: () => number;
  createId?: () => string;
}

export function createPersonalMemoryTool<TStatus = unknown>(
  deps: PersonalMemoryToolDeps
): ToolDescriptor<TStatus> {
  return {
    name: "remember_memory",
    definition: {
      type: "function",
      function: {
        name: "remember_memory",
        description: "仅在用户明确要求记住、修改或忘记个人长期信息/偏好时调用，用于维护用户的个人长期记忆列表。严禁私自记录单次网页浏览内容。",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["add", "update", "remove"],
              description: "操作类型：add 新增、update 修改已有条目、remove 删除条目"
            },
            text: { type: "string", description: "简短明确的记忆内容（add/update 必填，remove 可作匹配文本）" },
            id: { type: "string", description: "update 必填、remove 可选的既有记忆 id" }
          },
          required: ["action"]
        }
      }
    },
    async execute(ctx) {
      const args = isRecord(ctx.parsedArgs) ? ctx.parsedArgs : {};
      const rawAction = String(args.action ?? "").trim();
      if (rawAction !== "add" && rawAction !== "update" && rawAction !== "remove") {
        return { content: "无效的 action，仅支持 add、update 或 remove。" };
      }
      const existing = await deps.getMemories();
      const action: PersonalMemoryAction = rawAction;
      const result = applyPersonalMemoryMutation(existing, {
        action,
        ...(typeof args.id === "string" ? { id: args.id } : {}),
        ...(typeof args.text === "string" ? { text: args.text } : {}),
        ...(deps.nowMs ? { nowMs: deps.nowMs() } : {}),
        ...(deps.createId ? { createId: deps.createId } : {})
      });
      if (!result.ok) {
        return { content: result.message };
      }
      await deps.saveMemories(result.items);
      ctx.emitNotice(result.message);
      return { content: result.message };
    }
  };
}
