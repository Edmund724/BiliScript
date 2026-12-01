import type { ChatUsage, SseEvent } from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseOpenAiUsage(raw: unknown): ChatUsage | undefined {
  if (!isPlainObject(raw)) return undefined;
  const inputTokens = toTokenCount(raw.prompt_tokens);
  const outputTokens = toTokenCount(raw.completion_tokens);
  const details = isPlainObject(raw.completion_tokens_details) ? raw.completion_tokens_details : undefined;
  const reasoningTokens = toTokenCount(details?.reasoning_tokens);
  if (inputTokens == null && outputTokens == null && reasoningTokens == null) return undefined;
  return {
    ...(inputTokens != null ? { inputTokens } : {}),
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(reasoningTokens != null ? { reasoningTokens } : {})
  };
}

function toTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export type OpenAiSseEvent =
  | SseEvent
  | { type: "tool-call-fragment"; index: number; id?: string; name?: string; argsFragment: string }
  | { type: "url-citation"; title: string; url: string }
  | { type: "finish"; reason: string }
  | { type: "usage"; usage: ChatUsage };

export function parseSsePayload(text: unknown): OpenAiSseEvent[] {
  const trimmed = String(text || "").trim();
  if (!trimmed || trimmed === "[DONE]") {
    return [];
  }

  try {
    const json: unknown = JSON.parse(trimmed);
    if (!isPlainObject(json)) {
      return [];
    }
    const rawChoice = Array.isArray(json.choices) ? json.choices[0] : undefined;
    const choice = isPlainObject(rawChoice) ? rawChoice : undefined;
    const delta = isPlainObject(choice?.delta) ? choice.delta : {};
    const events: OpenAiSseEvent[] = [];

    if (delta.reasoning_content) {
      events.push({ type: "reasoning", data: String(delta.reasoning_content) });
    }
    if (delta.content) {
      events.push({ type: "content", data: String(delta.content) });
    }
    if (Array.isArray(delta.annotations)) {
      for (const annotation of delta.annotations) {
        if (!isPlainObject(annotation)) continue;
        const urlCitation = isPlainObject(annotation.url_citation) ? annotation.url_citation : undefined;
        if (annotation.type === "url_citation" && urlCitation && typeof urlCitation.url === "string" && urlCitation.url) {
          events.push({
            type: "url-citation",
            url: urlCitation.url,
            title: typeof urlCitation.title === "string" && urlCitation.title ? urlCitation.title : urlCitation.url
          });
        }
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const fragment of delta.tool_calls) {
        if (!isPlainObject(fragment)) continue;
        const fn = isPlainObject(fragment.function) ? fragment.function : undefined;
        events.push({
          type: "tool-call-fragment",
          index: Number(fragment.index ?? 0),
          ...(typeof fragment.id === "string" && fragment.id ? { id: fragment.id } : {}),
          ...(typeof fn?.name === "string" && fn.name
            ? { name: fn.name }
            : {}),
          argsFragment: typeof fn?.arguments === "string" ? fn.arguments : ""
        });
      }
    }
    if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
      events.push({ type: "finish", reason: choice.finish_reason });
    }
    const usage = parseOpenAiUsage(json.usage);
    if (usage) {
      events.push({ type: "usage", usage });
    }
    return events;
  } catch {
    return [];
  }
}
