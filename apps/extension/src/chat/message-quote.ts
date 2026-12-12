export const CHAT_QUOTE_MAX_CHARS = 4000;

export type ChatMessageQuoteSourceRole = "assistant" | "user";

export interface ChatMessageQuote {
  text: string;
  sourceRole: ChatMessageQuoteSourceRole;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function truncateChatQuoteText(raw: string): string {
  const normalized = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return "";
  }
  if (normalized.length <= CHAT_QUOTE_MAX_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, CHAT_QUOTE_MAX_CHARS - 1).trimEnd()}…`;
}

export function normalizeChatMessageQuote(raw: unknown): ChatMessageQuote | undefined {
  if (!isPlainObject(raw)) {
    return undefined;
  }
  const sourceRole = raw.sourceRole;
  if (sourceRole !== "assistant" && sourceRole !== "user") {
    return undefined;
  }
  if (typeof raw.text !== "string") {
    return undefined;
  }
  const text = truncateChatQuoteText(raw.text);
  if (!text) {
    return undefined;
  }
  return { text, sourceRole };
}

export function formatChatQuoteSingleLine(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function formatChatQuoteRoleLabel(sourceRole: ChatMessageQuoteSourceRole): string {
  return sourceRole === "user" ? "用户历史消息" : "AI 回复";
}

export function formatChatQuotePromptBlock(quote: ChatMessageQuote): string {
  const normalized = normalizeChatMessageQuote(quote);
  if (!normalized) {
    return "";
  }
  const roleLabel = formatChatQuoteRoleLabel(normalized.sourceRole);
  const quotedLines = normalized.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `<quoted_message source="${roleLabel}">\n${quotedLines}\n</quoted_message>`;
}

export function buildQuoteInjectedOutgoingPrompt(
  basePrompt: string,
  quote: ChatMessageQuote | null | undefined
): string {
  const cleanPrompt = String(basePrompt ?? "").trim();
  const block = quote ? formatChatQuotePromptBlock(quote) : "";
  if (!block) {
    return cleanPrompt;
  }
  return cleanPrompt ? `${block}\n\n${cleanPrompt}` : block;
}

export function quotesEqual(
  a: ChatMessageQuote | null | undefined,
  b: ChatMessageQuote | null | undefined
): boolean {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.sourceRole === b.sourceRole && a.text === b.text;
}
