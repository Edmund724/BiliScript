import { isRecord } from "../../shared/record.js";
import type { HttpStreamResponse } from "../../ports/http-stream.js";
import type { NormalizedSearchResult } from "../../search/adapters/types.js";
import {
  dedupeNativeSearchSources,
  NATIVE_SEARCH_PLATFORM_LABELS,
  type NativeWebSearchConfig,
  type NativeWebSearchResult
} from "../native-web-search.js";
import { DEFAULT_MAX_TOKENS } from "../output-budget.js";
import { listOpenAiCompatibleModels, parseToolArgs } from "./openai.js";
import { readSseLines } from "./stream-drain.js";
import type { ChatRequest, DrainContext, DrainResult, ListModelsInput, ListModelsResult, ProtocolAdapter } from "../protocol-adapter.js";
import type { ChatMessage, ChatToolCall, ChatUsage, ThinkingBlock } from "../types.js";

function extractSystem(messages: ChatMessage[]): { system: string | undefined; rest: ChatMessage[] } {
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  return {
    system: systemParts.length ? systemParts.join("\n\n") : undefined,
    rest: messages.filter((m) => m.role !== "system")
  };
}

function parseToolInput(rawArguments: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    if (isRecord(parsed)) {
      return parsed;
    }
  } catch {}
  return { query: rawArguments };
}

const EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const;

const CACHEABLE_BLOCK_TYPES = new Set(["text", "tool_result", "tool_use", "image"]);

interface AnthropicContentBlock {
  type: string;
  text?: string;
  cache_control?: { type: "ephemeral" };
  [key: string]: unknown;
}

interface AnthropicMessage {
  role: string;
  content: string | AnthropicContentBlock[];
}

function attachRollingCacheBreakpoint(messages: AnthropicMessage[]): void {
  if (messages.length < 2) return;
  const target = messages[messages.length - 2];
  if (!target) return;
  if (typeof target.content === "string") {
    if (!target.content) return;
    target.content = [{ type: "text", text: target.content, cache_control: { ...EPHEMERAL_CACHE_CONTROL } }];
    return;
  }
  if (!Array.isArray(target.content)) return;
  for (let i = target.content.length - 1; i >= 0; i -= 1) {
    const block = target.content[i];
    if (!block || !CACHEABLE_BLOCK_TYPES.has(block.type)) continue;
    if (block.type === "text" && !block.text) continue;
    block.cache_control = { ...EPHEMERAL_CACHE_CONTROL };
    return;
  }
}

function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "assistant": {
        if (message.tool_calls?.length || message.thinkingBlocks?.length) {
          const blocks: AnthropicContentBlock[] = [];
          if (message.thinkingBlocks?.length) {
            for (const block of message.thinkingBlocks) {
              switch (block.type) {
                case "thinking":
                  if (block.signature) {
                    blocks.push({ type: "thinking", thinking: block.thinking, signature: block.signature });
                  }
                  break;
                case "redacted_thinking":
                  if (block.data) {
                    blocks.push({ type: "redacted_thinking", data: block.data });
                  }
                  break;
                default: {
                  const _exhaustive: never = block;
                  void _exhaustive;
                }
              }
            }
          }
          if (message.content) blocks.push({ type: "text", text: message.content });
          for (const call of message.tool_calls ?? []) {
            blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: parseToolInput(call.function.arguments) });
          }
          out.push({ role: "assistant", content: blocks.length ? blocks : message.content });
        } else {
          out.push({ role: "assistant", content: message.content });
        }
        break;
      }
      case "tool": {
        const resultBlock: AnthropicContentBlock = { type: "tool_result", tool_use_id: message.tool_call_id ?? "", content: message.content };
        const last = out[out.length - 1];
        if (
          last?.role === "user" &&
          Array.isArray(last.content) &&
          last.content.some((b) => b.type === "tool_result")
        ) {
          last.content.push(resultBlock);
        } else {
          out.push({ role: "user", content: [resultBlock] });
        }
        break;
      }
      case "user": {
        if (message.images?.length) {
          const blocks: AnthropicContentBlock[] = [];
          if (message.content) blocks.push({ type: "text", text: message.content });
          for (const image of message.images) {
            blocks.push({ type: "image", source: { type: "base64", media_type: image.mime, data: image.data } });
          }
          const last = out[out.length - 1];
          if (last?.role === "user") {
            if (typeof last.content === "string") {
              const prevBlocks: AnthropicContentBlock[] = last.content ? [{ type: "text", text: last.content }] : [];
              last.content = [...prevBlocks, ...blocks];
            } else {
              last.content.push(...blocks);
            }
          } else {
            out.push({ role: "user", content: blocks });
          }
        } else {
          out.push({ role: "user", content: message.content });
        }
        break;
      }
      case "system": {
        out.push({ role: "system", content: message.content });
        break;
      }
      default: {
        const _exhaustive: never = message;
        void _exhaustive;
      }
    }
  }
  return out;
}

function toAnthropicTools(
  tools: ChatRequest["tools"],
  nativeWebSearch?: NativeWebSearchConfig
): { tools?: unknown[]; hasClientTools: boolean } {
  const enableNativeSearch = nativeWebSearch?.provider === "anthropic";
  const clientTools = (tools ?? [])
    .filter((t) => t.execution !== "server" && !(enableNativeSearch && t.function.name === "web_search"))
    .map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters
    }));
  const combined: unknown[] = [];
  if (enableNativeSearch) {
    const maxUses = Math.max(1, Math.min(20, Math.floor(Number(nativeWebSearch?.maxUses) || 5)));
    combined.push({
      type: "web_search_20250305",
      name: "web_search",
      max_uses: maxUses
    });
  }
  combined.push(...clientTools);
  return {
    ...(combined.length ? { tools: combined } : {}),
    hasClientTools: clientTools.length > 0
  };
}

function extractAnthropicWebSearchResults(content: unknown): NormalizedSearchResult[] {
  if (!Array.isArray(content)) return [];
  const out: NormalizedSearchResult[] = [];
  for (const item of content) {
    if (!isRecord(item) || item.type !== "web_search_result") continue;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!url) continue;
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : url;
    out.push({ title, url, snippet: "" });
  }
  return out;
}

function extractAnthropicCitationSource(citation: unknown): NormalizedSearchResult | null {
  if (!isRecord(citation) || citation.type !== "web_search_result_location") return null;
  const url = typeof citation.url === "string" ? citation.url.trim() : "";
  if (!url) return null;
  const title = typeof citation.title === "string" && citation.title.trim() ? citation.title.trim() : url;
  const snippet = typeof citation.cited_text === "string" ? citation.cited_text.trim() : "";
  return { title, url, snippet };
}

function buildAnthropicNativeSearch(
  queries: readonly string[],
  rawSources: readonly NormalizedSearchResult[]
): NativeWebSearchResult | undefined {
  const uniqueQueries = [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
  const sources = dedupeNativeSearchSources(rawSources);
  if (!uniqueQueries.length && !sources.length) return undefined;
  return {
    platform: NATIVE_SEARCH_PLATFORM_LABELS.anthropic,
    query: uniqueQueries.join(" / "),
    sources
  };
}

function mapStopReason(reason: string): string {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
    case "refusal":
    case "pause_turn":
      return "stop";
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
      return "length";
    default:
      return reason;
  }
}

function usageTokenCount(
  container: unknown,
  field: "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens"
): number | undefined {
  if (!isRecord(container)) return undefined;
  const value = container[field];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function inputUsage(container: unknown): ChatUsage | undefined {
  const inputTokens = usageTokenCount(container, "input_tokens");
  if (inputTokens == null) return undefined;
  const read = usageTokenCount(container, "cache_read_input_tokens") ?? 0;
  const written = usageTokenCount(container, "cache_creation_input_tokens") ?? 0;
  return { inputTokens, contextInputTokens: inputTokens + read + written };
}

function usageFromContainer(container: unknown): ChatUsage | undefined {
  const input = inputUsage(container);
  const outputTokens = usageTokenCount(container, "output_tokens");
  return outputTokens == null ? input : { ...input, outputTokens };
}

export const anthropicAdapter: ProtocolAdapter = {
  protocol: "anthropic",
  defaultMaxTokens: DEFAULT_MAX_TOKENS,
  capabilities: {
    tools: true,
    thinkingProfiles: true,
    unsupported: {}
  },

  consumes: [
    "maxTokensRequired",
    "thinkingFormat",
    "thinkingDisabledMustBeExplicit",
    "effortVocabMessages",
    "probeOmitsThinking",
    "systemOutOfBand",
    "toolResultInUserMessage",
    "stopReasonVocabulary",
    "noDoneSentinel",
    "preservedThinkingReplay",
    "parallelToolUseFlattened",
    "serverToolsNotTranslated",
    "contentPartsAsArray",
    "authHeaderScheme"
  ],

  endpoint(baseUrl: string): string {
    return `${baseUrl}/v1/messages`;
  },

  authHeaders(apiKey: string | undefined): Record<string, string> {
    const headers: Record<string, string> = { "anthropic-version": "2023-06-01" };
    if (apiKey) headers["x-api-key"] = apiKey;
    return headers;
  },

  buildBody(request: ChatRequest): Record<string, unknown> {
    const { system, rest } = extractSystem(request.messages);
    const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;
    const wire = request.thinkingWire;
    const anthropicMessages = toAnthropicMessages(rest);
    attachRollingCacheBreakpoint(anthropicMessages);
    const body: Record<string, unknown> = {
      model: request.model,
      messages: anthropicMessages,
      stream: request.stream,
      [wire.tokenParam]: maxTokens
    };
    if (system) {
      body.system = [{ type: "text", text: system, cache_control: { ...EPHEMERAL_CACHE_CONTROL } }];
    }
    const { tools, hasClientTools } = toAnthropicTools(request.tools, request.nativeWebSearch);
    if (tools) {
      body.tools = tools;
      if (hasClientTools) {
        body.tool_choice = { type: "auto", disable_parallel_tool_use: true };
      }
    }
    Object.assign(body, wire.fields);
    if (typeof request.temperature === "number" && Number.isFinite(request.temperature)) {
      body.temperature = request.temperature;
    }
    return body;
  },

  extractErrorDetail(bodyText: string): string {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (isRecord(parsed) && isRecord(parsed.error)) {
        const type = typeof parsed.error.type === "string" ? parsed.error.type : "";
        const message = typeof parsed.error.message === "string" ? parsed.error.message : "";
        if (type && message) return `${type}: ${message}`;
        if (message) return message;
        if (type) return type;
      }
    } catch {}
    return bodyText;
  },

  async drainStream(response: HttpStreamResponse, ctx: DrainContext): Promise<DrainResult> {
    let content = "";
    let finishReason: string | null = null;
    let usage: ChatUsage | undefined;
    let cumulativeUsage: Record<string, unknown> = {};
    const fragments = new Map<number, { id: string; name: string; args: string }>();
    const serverToolFragments = new Map<number, { name: string; query: string; args: string }>();
    const nativeSources: NormalizedSearchResult[] = [];
    const thinkingFragments = new Map<number, ThinkingBlock>();
    let sawDataLine = false;
    const nonDataLines: string[] = [];

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      if (!line.startsWith("data:")) {
        if (!sawDataLine) {
          nonDataLines.push(line);
        }
        return;
      }
      sawDataLine = true;
      const data = line.slice(5).trim();
      if (!data) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      const eventType = typeof parsed.type === "string" ? parsed.type : "";
      const index = typeof parsed.index === "number" && Number.isFinite(parsed.index) ? parsed.index : 0;

      switch (eventType) {
        case "content_block_start": {
          const contentBlock = isRecord(parsed.content_block) ? parsed.content_block : null;
          if (contentBlock?.type === "tool_use" || contentBlock?.type === "server_tool_use") ctx.onToolProgress?.();
          if (contentBlock?.type === "tool_use") {
            fragments.set(index, {
              id: typeof contentBlock.id === "string" ? contentBlock.id : "",
              name: typeof contentBlock.name === "string" ? contentBlock.name : "",
              args: ""
            });
          } else if (contentBlock?.type === "server_tool_use") {
            const inputObj = isRecord(contentBlock.input) ? contentBlock.input : null;
            serverToolFragments.set(index, {
              name: typeof contentBlock.name === "string" ? contentBlock.name : "",
              query: typeof inputObj?.query === "string" ? inputObj.query : "",
              args: ""
            });
          } else if (contentBlock?.type === "web_search_tool_result") {
            nativeSources.push(...extractAnthropicWebSearchResults(contentBlock.content));
          } else if (contentBlock?.type === "thinking") {
            const initialThinking = typeof contentBlock.thinking === "string" ? contentBlock.thinking : "";
            const initialSignature = typeof contentBlock.signature === "string" ? contentBlock.signature : "";
            thinkingFragments.set(index, { type: "thinking", thinking: initialThinking, signature: initialSignature });
            if (initialThinking) {
              ctx.onEvent?.({ type: "reasoning", data: initialThinking });
            }
          } else if (contentBlock?.type === "redacted_thinking" && typeof contentBlock.data === "string" && contentBlock.data) {
            thinkingFragments.set(index, { type: "redacted_thinking", data: contentBlock.data });
          }
          break;
        }
        case "content_block_delta": {
          const delta = isRecord(parsed.delta) ? parsed.delta : null;
          if (delta?.type === "text_delta") {
            const chunk = typeof delta.text === "string" ? delta.text : "";
            content += chunk;
            ctx.onEvent?.({ type: "token", data: chunk });
          } else if (delta?.type === "citations_delta") {
            const source = extractAnthropicCitationSource(delta.citation);
            if (source) nativeSources.push(source);
          } else if (delta?.type === "thinking_delta") {
            const chunk = typeof delta.thinking === "string" ? delta.thinking : "";
            ctx.onEvent?.({ type: "reasoning", data: chunk });
            const existing = thinkingFragments.get(index);
            if (existing?.type === "thinking") {
              existing.thinking += chunk;
            } else if (!existing) {
              thinkingFragments.set(index, { type: "thinking", thinking: chunk, signature: "" });
            }
          } else if (delta?.type === "signature_delta") {
            const sigChunk = typeof delta.signature === "string" ? delta.signature : "";
            const existing = thinkingFragments.get(index);
            if (existing?.type === "thinking") {
              existing.signature += sigChunk;
            } else if (!existing) {
              thinkingFragments.set(index, { type: "thinking", thinking: "", signature: sigChunk });
            }
          } else if (delta?.type === "input_json_delta") {
            const partial = typeof delta.partial_json === "string" ? delta.partial_json : "";
            if (partial.trim()) ctx.onToolProgress?.();
            const serverFragment = serverToolFragments.get(index);
            if (serverFragment) {
              serverFragment.args += partial;
            } else {
              const existing = fragments.get(index) || { id: "", name: "", args: "" };
              existing.args += partial;
              fragments.set(index, existing);
            }
          }
          break;
        }
        case "message_delta": {
          const delta = isRecord(parsed.delta) ? parsed.delta : null;
          if (typeof delta?.stop_reason === "string" && delta.stop_reason) {
            finishReason = mapStopReason(delta.stop_reason);
          }
          const outputTokens = usageTokenCount(parsed.usage, "output_tokens");
          if (outputTokens != null) usage = { ...usage, outputTokens };
          if (isRecord(parsed.usage)) {
            cumulativeUsage = { ...cumulativeUsage, ...parsed.usage };
            const contextInputTokens = inputUsage(cumulativeUsage)?.contextInputTokens;
            if (contextInputTokens != null) usage = { ...usage, contextInputTokens };
          }
          break;
        }
        case "message_start": {
          const message = isRecord(parsed.message) ? parsed.message : null;
          if (isRecord(message?.usage)) cumulativeUsage = message.usage;
          const input = inputUsage(cumulativeUsage);
          if (input) usage = { ...usage, ...input };
          break;
        }
        case "error": {
          const err = isRecord(parsed.error) ? parsed.error : null;
          const errType = typeof err?.type === "string" ? err.type : "error";
          const errMessage = typeof err?.message === "string" ? err.message : "";
          throw new Error(`[anthropic] ${errType}: ${errMessage}`);
        }
      }
    };

    await readSseLines(response, ctx.signal, processLine);

    if (!sawDataLine && nonDataLines.length > 0) {
      const rawText = nonDataLines.join("\n");
      try {
        const parsed: unknown = JSON.parse(rawText);
        if (isRecord(parsed) && isRecord(parsed.error)) {
          const errType = typeof parsed.error.type === "string" ? parsed.error.type : "error";
          const errMessage = typeof parsed.error.message === "string" ? parsed.error.message : "";
          throw new Error(`[anthropic] ${errType}: ${errMessage}`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("[anthropic]")) {
          throw err;
        }
      }
    }

    const toolCalls: ChatToolCall[] = [...fragments.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, fragment]) => ({
        id: fragment.id || `tool_call_${index}`,
        type: "function" as const,
        function: { name: fragment.name, arguments: fragment.args }
      }));
    const thinkingBlocks: ThinkingBlock[] = [...thinkingFragments.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, block]) => block)
      .filter((block) => (block.type === "thinking" ? Boolean(block.signature) : Boolean(block.data)));
    for (const call of toolCalls) {
      ctx.onEvent?.({ type: "tool-call", name: call.function.name, args: parseToolArgs(call.function.arguments) });
    }
    const nativeQueries: string[] = [];
    for (const [, fragment] of [...serverToolFragments.entries()].sort((a, b) => a[0] - b[0])) {
      if (fragment.query) {
        nativeQueries.push(fragment.query);
      } else if (fragment.args) {
        const parsedQuery = parseToolArgs(fragment.args).query.trim();
        if (parsedQuery) nativeQueries.push(parsedQuery);
      }
    }
    const nativeSearch = buildAnthropicNativeSearch(nativeQueries, nativeSources);
    return {
      content,
      toolCalls,
      finishReason,
      ...(usage ? { usage } : {}),
      ...(thinkingBlocks.length ? { thinkingBlocks } : {}),
      ...(nativeSearch ? { nativeSearch } : {})
    };
  },

  parseResponse(json: unknown): DrainResult {
    if (!isRecord(json)) {
      return { content: "", toolCalls: [], finishReason: null };
    }
    let content = "";
    const toolCalls: ChatToolCall[] = [];
    const thinkingBlocks: ThinkingBlock[] = [];
    const nativeQueries: string[] = [];
    const nativeSources: NormalizedSearchResult[] = [];
    const rawContent = Array.isArray(json.content) ? json.content : [];
    for (const block of rawContent) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        content += block.text;
        if (Array.isArray(block.citations)) {
          for (const citation of block.citations) {
            const source = extractAnthropicCitationSource(citation);
            if (source) nativeSources.push(source);
          }
        }
      } else if (block.type === "server_tool_use") {
        const inputObj = isRecord(block.input) ? block.input : null;
        if (typeof inputObj?.query === "string" && inputObj.query.trim()) {
          nativeQueries.push(inputObj.query.trim());
        }
      } else if (block.type === "web_search_tool_result") {
        nativeSources.push(...extractAnthropicWebSearchResults(block.content));
      } else if (block.type === "thinking" && typeof block.thinking === "string" && typeof block.signature === "string" && block.signature) {
        thinkingBlocks.push({ type: "thinking", thinking: block.thinking, signature: block.signature });
      } else if (block.type === "redacted_thinking" && typeof block.data === "string" && block.data) {
        thinkingBlocks.push({ type: "redacted_thinking", data: block.data });
      } else if (block.type === "tool_use") {
        toolCalls.push({
          id: typeof block.id === "string" && block.id ? block.id : `tool_call_${toolCalls.length}`,
          type: "function" as const,
          function: { name: typeof block.name === "string" ? block.name : "", arguments: JSON.stringify(block.input ?? {}) }
        });
      }
    }
    const usage = usageFromContainer(json.usage);
    const nativeSearch = buildAnthropicNativeSearch(nativeQueries, nativeSources);
    return {
      content,
      toolCalls,
      finishReason: typeof json.stop_reason === "string" && json.stop_reason ? mapStopReason(json.stop_reason) : null,
      ...(usage ? { usage } : {}),
      ...(thinkingBlocks.length ? { thinkingBlocks } : {}),
      ...(nativeSearch ? { nativeSearch } : {})
    };
  },

  listModels(input: ListModelsInput): Promise<ListModelsResult> {
    return listOpenAiCompatibleModels(input);
  }
};
