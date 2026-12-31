import { isRecord } from "../shared/record.js";
import type { ConversationSummaryBase } from "./conversation-types.js";

export function matchConversationMetadata(
  summary: Pick<ConversationSummaryBase, "title" | "contextTitle" | "contextUrl">,
  query: string
): boolean {
  const needle = query.trim().toLowerCase();
  return [summary.title, summary.contextTitle, summary.contextUrl].some(text => text.toLowerCase().includes(needle));
}

export function messageText(message: unknown): string {
  if (!isRecord(message) || (message.role !== "user" && message.role !== "assistant")) return "";
  const content = typeof message.content === "string" ? message.content : "";
  if (message.role === "assistant") return content.replace(/<think\b[^>]*>[^]*?(?:<\/think>|$)|<\/think>/gi, "");
  const input = typeof message.userInput === "string" ? message.userInput.trim() : "";
  if (isRecord(message.slashSkill)) {
    const command = typeof message.slashSkill.command === "string" ? `/${message.slashSkill.command}` : "";
    return `${command} ${input}`.trim();
  }
  if (input) return input;
  return isRecord(message.quote) ? content.replace(/^<quoted_message\b[^]*?<\/quoted_message>\s*/, "") : content;
}

export function findConversationExcerpt(messages: unknown, query: string): string | null {
  const needle = query.trim().toLowerCase();
  if (!needle || !Array.isArray(messages)) return null;
  for (const message of messages) {
    const text = messageText(message);
    const index = text.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const start = Math.max(0, index - 18);
    const end = Math.min(text.length, start + Math.min(120, 60 + needle.length));
    const excerpt = text.slice(start, end).replace(/^\p{Cs}|\p{Cs}$/gu, "").replace(/\s+/g, " ").trim();
    return `${start ? "…" : ""}${excerpt}${end < text.length ? "…" : ""}`;
  }
  return null;
}
