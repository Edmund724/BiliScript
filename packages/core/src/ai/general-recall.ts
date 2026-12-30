import { isRecord } from "../shared/record.js";
import type { ChatSessionMessage } from "./conversation-types.js";
import { getMessageSegmentId } from "./general-stream.js";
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
const ENTITY_PATTERNS: readonly RegExp[] = [
  /\bBV[0-9A-Za-z]{10}\b/gu,
  /\b(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+){1,3}\b/giu,
  /\bv?\d+(?:\.\d+){1,3}(?:-[\w.]+)?\b/giu,
  /\b\d{4,}\b/gu,
  /\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/gu
];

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
}

function cleanMessageBody(msg: ChatSessionMessage): string {
  if (msg.role === "assistant") {
    return msg.content.replace(/<think\b[^>]*>[^]*?(?:<\/think>|$)|<\/think>/gi, "").trim();
  }
  if (msg.role === "user") {
    const raw = typeof msg.userInput === "string" && msg.userInput.trim() ? msg.userInput.trim() : msg.content;
    return raw.replace(/^<quoted_message\b[^]*?<\/quoted_message>\s*/u, "").trim();
  }
  return "";
}

function resolveMsgId(msg: ChatSessionMessage, index: number): string {
  return typeof msg.id === "string" && msg.id.trim() ? msg.id.trim() : `m_${index}`;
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

function buildIndexedMessages(
  messages: readonly ChatSessionMessage[],
  excludeSegmentId?: string
): GeneralIndexedMessage[] {
  const docs: GeneralIndexedMessage[] = [];
  let currentAnchorTitle = "";
  let currentAnchorOrigin = "";
  let currentSeg = "";

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
    const segmentId = getMessageSegmentId(msg);
    if (segmentId !== currentSeg) {
      currentSeg = segmentId;
      currentAnchorTitle = "";
      currentAnchorOrigin = "";
    }
    if (msg.role === "user" && msg.pageAnchor) {
      currentAnchorTitle = msg.pageAnchor.title || "";
      currentAnchorOrigin = msg.pageAnchor.origin || msg.pageAnchor.url || "";
    }
    if (excludeSegmentId && segmentId === excludeSegmentId) continue;

    const text = cleanMessageBody(msg);
    if (!text) continue;

    const combinedForTokens = currentAnchorTitle ? `${currentAnchorTitle}\n${text}` : text;
    const dual = tokenizeDualGranularity(combinedForTokens);
    const tf = new Map<string, number>();
    let docLen = 0;
    for (const token of dual) {
      tf.set(token.key, (tf.get(token.key) ?? 0) + token.weight);
      docLen += token.weight;
    }

    docs.push({
      index: i,
      msgId: resolveMsgId(msg, i),
      role: msg.role,
      segmentId,
      createdAt: msg.createdAt ?? 0,
      pageTitle: currentAnchorTitle,
      pageOrigin: currentAnchorOrigin,
      text,
      lowerText: `${currentAnchorTitle}\n${text}`.toLowerCase(),
      tokens: tf,
      docLen: Math.max(1, docLen)
    });
  }
  return docs;
}

function extractEntities(query: string): string[] {
  const seen = new Set<string>();
  for (const pattern of ENTITY_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(query)) !== null) {
      const value = match[0].trim().toLowerCase();
      if (value.length >= 3) seen.add(value);
      if (seen.size >= 8) break;
    }
  }
  return [...seen];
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

export function precheckGeneralHistory(
  messages: readonly ChatSessionMessage[],
  input: { activeSegmentId?: string; userText: string }
): GeneralPrecheckResult {
  const query = input.userText.trim();
  if (!query) return { pointers: [], promptBlock: "" };

  const docs = buildIndexedMessages(messages, input.activeSegmentId);
  if (!docs.length) return { pointers: [], promptBlock: "" };

  const entities = extractEntities(query);
  const words = [...new Set(tokenizeLexicalText(query).filter((w) => w.length >= 2))].slice(0, 10);
  const recallCue = RECALL_CUES_RE.test(query);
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

  const trusted = [...candidates.values()]
    .filter((c) => c.hasVeryRareEntity || c.rareCount >= (recallCue ? 1 : 2))
    .sort((a, b) => b.score - a.score || b.doc.createdAt - a.doc.createdAt || b.doc.index - a.doc.index)
    .slice(0, MAX_PRECHECK_POINTERS);

  if (!trusted.length) return { pointers: [], promptBlock: "" };

  let limit = PRECHECK_SNIPPET_CHARS;
  let pointers: GeneralRecallPointer[] = [];
  let promptBlock = "";
  while (limit >= 30) {
    pointers = trusted.map((c) => ({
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

  return { pointers, promptBlock };
}

export function searchGeneralHistory(
  messages: readonly ChatSessionMessage[],
  args: GeneralSearchArgs
): GeneralSearchHit[] {
  const query = String(args.query || "").trim();
  const domain = String(args.domain || "").trim().toLowerCase();
  const sinceDays = typeof args.sinceDays === "number" && Number.isFinite(args.sinceDays) && args.sinceDays > 0
    ? args.sinceDays
    : 0;
  const nowMs = typeof args.nowMs === "number" && Number.isFinite(args.nowMs) ? args.nowMs : Date.now();
  const minTs = sinceDays > 0 ? nowMs - sinceDays * 24 * 60 * 60_000 : 0;
  const limit = Math.min(MAX_SEARCH_HITS, Math.max(1, Math.floor(Number(args.limit) || 5)));

  let docs = buildIndexedMessages(messages);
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
    return docs
      .slice(-limit)
      .reverse()
      .map((doc) => ({
        msgId: doc.msgId,
        role: doc.role,
        time: formatShortTime(doc.createdAt),
        segmentId: doc.segmentId,
        pageTitle: doc.pageTitle,
        pageOrigin: doc.pageOrigin,
        excerpt: snippetAround(doc.text, [], 140),
        totalChars: doc.text.length,
        score: 1
      }));
  }

  const bm25 = computeBm25Scores(docs, query);
  const lowerQuery = query.toLowerCase();
  const queryTerms = [...new Set([...extractEntities(query), ...tokenizeLexicalText(query), query])];

  const scored: Array<{ doc: GeneralIndexedMessage; score: number }> = [];
  for (const doc of docs) {
    let score = bm25.get(doc.index) ?? 0;
    if (doc.lowerText.includes(lowerQuery)) score += 3;
    if (score > 0) scored.push({ doc, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || b.doc.createdAt - a.doc.createdAt || b.doc.index - a.doc.index)
    .slice(0, limit)
    .map(({ doc, score }) => ({
      msgId: doc.msgId,
      role: doc.role,
      time: formatShortTime(doc.createdAt),
      segmentId: doc.segmentId,
      pageTitle: doc.pageTitle,
      pageOrigin: doc.pageOrigin,
      excerpt: snippetAround(doc.text, queryTerms, 140),
      totalChars: doc.text.length,
      score: Math.round(score * 100) / 100
    }));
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
  if (pos < 0) {
    return { ok: false, text: `未找到消息 ${targetId}，请先使用 conversation_search 核对消息编号。` };
  }

  const around = Math.min(5, Math.max(0, Math.floor(Number(args.around ?? 2))));
  const start = Math.max(0, pos - around);
  const end = Math.min(visible.length - 1, pos + around);

  const lines: string[] = [];
  let usedChars = 0;
  for (let i = start; i <= end; i += 1) {
    const entry = visible[i];
    if (!entry) continue;
    const roleLabel = entry.msg.role === "user" ? "用户" : "助手";
    const time = formatShortTime(entry.msg.createdAt ?? 0);
    const anchor = entry.msg.role === "user" && entry.msg.pageAnchor?.title ? ` | ${entry.msg.pageAnchor.title}` : "";
    const body = cleanMessageBody(entry.msg);
    const header = `[${entry.msgId}${time ? ` | ${time}` : ""}${anchor}] ${roleLabel}：`;
    const budget = MAX_READ_CHARS - usedChars - header.length - 2;
    if (budget <= 40) {
      lines.push("（超出单次读取字符上限，已截断后续消息）");
      break;
    }
    const piece = body.length > budget ? `${body.slice(0, budget)}…（原文 ${body.length} 字）` : body;
    lines.push(`${header}\n${piece}`);
    usedChars += header.length + piece.length + 2;
  }

  return { ok: true, text: lines.join("\n\n") };
}

export interface GeneralHistoryToolsDeps {
  getMessages: () => Promise<readonly ChatSessionMessage[]> | readonly ChatSessionMessage[];
  nowMs?: () => number;
}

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
        description: "在通用对话的早期归档记录中按关键词、域名或时间范围搜索历史消息，返回带 msgId 的精简片段列表。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索关键词或短语（可换用同义词或实体名）" },
            domain: { type: "string", description: "可选，按来源网页域名或标题过滤，如 x.com" },
            sinceDays: { type: "number", description: "可选，仅查最近 N 天内的消息" },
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
      const messages = await deps.getMessages();
      const hits = searchGeneralHistory(messages, {
        query: String(args.query ?? ""),
        ...(typeof args.domain === "string" ? { domain: args.domain } : {}),
        ...(typeof args.sinceDays === "number" ? { sinceDays: args.sinceDays } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        ...(deps.nowMs ? { nowMs: deps.nowMs() } : {})
      });
      if (!hits.length) {
        return { content: "未在早期归档对话中找到相关记录。" };
      }
      const formatted = hits
        .map((h) => `- [${h.msgId} | ${h.time || "未知时间"}${h.pageTitle ? ` | ${h.pageTitle}` : ""}] ${h.role === "user" ? "用户" : "助手"}: ${h.excerpt}（原文 ${h.totalChars} 字）`)
        .join("\n");
      return {
        content: `共找到 ${hits.length} 条相关历史记录（如需引用细节或结论，请调用 conversation_read 读取原文）：\n${formatted}`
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
        description: "按 msgId 读取通用对话中某条归档消息及其前后若干轮的完整原文。",
        parameters: {
          type: "object",
          properties: {
            msgId: { type: "string", description: "来自预检指针或 conversation_search 的消息编号" },
            around: { type: "number", description: "前后附带的邻近消息条数（0-5，默认 2）" }
          },
          required: ["msgId"]
        }
      }
    },
    async execute(ctx) {
      const args = isRecord(ctx.parsedArgs) ? ctx.parsedArgs : {};
      const messages = await deps.getMessages();
      const res = readGeneralHistoryContext(messages, {
        msgId: String(args.msgId ?? ""),
        ...(typeof args.around === "number" ? { around: args.around } : {})
      });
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
