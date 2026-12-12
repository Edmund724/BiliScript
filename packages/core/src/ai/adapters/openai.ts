import { parseOpenAiUsage, parseSsePayload } from "../sse-parser.js";
import type { ProviderHttpResponseLike } from "../../settings/provider-http-shared.js";
import { makeAbortedError } from "../../shared/error-helpers.js";
import { formatModelListHttpError } from "./http-error.js";
import type { ThinkingWireOutput } from "../thinking-wire-map.js";
import type { NormalizedSearchResult } from "../../search/adapters/types.js";
import {
  dedupeNativeSearchSources,
  NATIVE_SEARCH_PLATFORM_LABELS,
  type NativeWebSearchConfig,
  type NativeWebSearchResult
} from "../native-web-search.js";
import type {
  AssistantChatMessage,
  ChatMessage,
  ChatToolCall,
  ChatUsage,
  SystemChatMessage,
  ToolChatMessage,
  UserChatMessage
} from "../types.js";
import type { ChatRequest, ChatToolDefinition, DrainContext, DrainResult, ListModelsInput, ListModelsResult, ProtocolAdapter } from "../protocol-adapter.js";

export const OPENAI_CHAT_PATH = "/chat/completions";

interface BuildChatRequestBodyInput {
  model: string;
  messages: ChatRequest["messages"];
  stream?: boolean;
  thinkingWire: ThinkingWireOutput;
  maxTokens?: number | null;
  temperature?: number;
  tools?: ChatToolDefinition[];
  nativeWebSearch?: NativeWebSearchConfig;
}

type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type WireMessage =
  | SystemChatMessage
  | (Omit<UserChatMessage, "content" | "images"> & { content: string | ChatContentPart[] })
  | AssistantChatMessage
  | ToolChatMessage;

type ChatRequestBody = {
  model: string;
  messages: WireMessage[];
  stream: boolean;
  tools?: Array<ChatToolDefinition | { type: "deepseek_web_search"; name: "deepseek_web_search" }>;
  tool_choice?: "auto";
  web_search_options?: Record<string, unknown>;
} & Record<string, unknown>;

function toWireMessages(messages: ChatMessage[]): WireMessage[] {
  return messages.map((message) => {
    if (message.role !== "user") {
      return message;
    }
    const { images, ...rest } = message;
    if (!images?.length) return rest;
    const parts: ChatContentPart[] = [];
    if (rest.content) parts.push({ type: "text", text: rest.content });
    for (const image of images) {
      parts.push({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data}` } });
    }
    return { ...rest, content: parts };
  });
}

export function buildChatRequestBody({ model, messages, stream = false, thinkingWire, maxTokens, temperature, tools, nativeWebSearch }: BuildChatRequestBodyInput): ChatRequestBody {
  const body: ChatRequestBody = { model, messages: toWireMessages(messages), stream };
  const isOpenAiNativeSearch = nativeWebSearch?.provider === "openai";
  const isDeepSeekNativeSearch = nativeWebSearch?.provider === "deepseek";
  const clientTools = (tools ?? [])
    .filter((t) => t.execution !== "server" && !((isOpenAiNativeSearch || isDeepSeekNativeSearch) && t.function.name === "web_search"))
    .map((t) => ({ type: t.type, function: t.function }));

  if (isOpenAiNativeSearch) {
    body.web_search_options = {};
    if (clientTools.length) {
      body.tools = clientTools;
      body.tool_choice = "auto";
    }
  } else if (isDeepSeekNativeSearch) {
    body.tools = [{ type: "deepseek_web_search", name: "deepseek_web_search" }, ...clientTools];
    if (clientTools.length) {
      body.tool_choice = "auto";
    }
  } else if (clientTools.length) {
    body.tools = clientTools;
    body.tool_choice = "auto";
  }

  Object.assign(body, thinkingWire.fields);
  if (maxTokens != null) {
    body[thinkingWire.tokenParam] = maxTokens;
  }
  if (typeof temperature === "number" && Number.isFinite(temperature)) {
    body.temperature = temperature;
  }
  return body;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseToolArgs(rawArguments: string): { query: string } {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    if (isPlainObject(parsed) && typeof parsed.query === "string") {
      return { query: parsed.query };
    }
  } catch {}
  return { query: rawArguments };
}

function extractOpenAiAnnotationSources(rawAnnotations: unknown): NormalizedSearchResult[] {
  if (!Array.isArray(rawAnnotations)) return [];
  const raw: NormalizedSearchResult[] = [];
  for (const item of rawAnnotations) {
    if (!isPlainObject(item) || item.type !== "url_citation" || !isPlainObject(item.url_citation)) continue;
    const url = typeof item.url_citation.url === "string" ? item.url_citation.url.trim() : "";
    if (!url) continue;
    const title = typeof item.url_citation.title === "string" && item.url_citation.title.trim()
      ? item.url_citation.title.trim()
      : url;
    raw.push({ title, url, snippet: "" });
  }
  return dedupeNativeSearchSources(raw);
}

function buildOpenAiNativeSearch(sources: NormalizedSearchResult[]): NativeWebSearchResult | undefined {
  const deduped = dedupeNativeSearchSources(sources);
  if (!deduped.length) return undefined;
  return {
    platform: NATIVE_SEARCH_PLATFORM_LABELS.openai,
    query: "",
    sources: deduped
  };
}

async function drainSseStream({ response, signal, onEvent }: { response: ProviderHttpResponseLike } & DrainContext): Promise<DrainResult> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("响应没有可读流");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  let usage: ChatUsage | undefined;
  const fragments = new Map<number, { id: string; name: string; args: string }>();
  const rawCitations: NormalizedSearchResult[] = [];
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
    if (!data || data === "[DONE]") return;

    const events = parseSsePayload(data);
    for (const event of events) {
      switch (event.type) {
        case "reasoning":
          onEvent?.({ type: "reasoning", data: event.data });
          break;
        case "content":
          content += event.data;
          onEvent?.({ type: "token", data: event.data });
          break;
        case "tool-call-fragment": {
          const existing = fragments.get(event.index) || { id: "", name: "", args: "" };
          if (event.id) existing.id = event.id;
          if (event.name) existing.name = event.name;
          existing.args += event.argsFragment;
          fragments.set(event.index, existing);
          break;
        }
        case "url-citation":
          rawCitations.push({ title: event.title, url: event.url, snippet: "" });
          break;
        case "finish":
          finishReason = event.reason;
          break;
        case "usage":
          usage = event.usage;
          break;
        case "error":
          throw new Error(`[openai] ${event.message}`);
        default: {
          const _exhaustive: never = event;
          void _exhaustive;
        }
      }
    }
  };

  while (true) {
    if (signal?.aborted) {
      throw makeAbortedError();
    }

    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      processLine(rawLine);
    }
  }

  if (buffer.trim()) {
    processLine(buffer);
  }

  if (!sawDataLine && nonDataLines.length > 0) {
    const rawText = nonDataLines.join("\n");
    const events = parseSsePayload(rawText);
    for (const event of events) {
      if (event.type === "error") {
        throw new Error(`[openai] ${event.message}`);
      }
    }
  }

  const toolCalls: ChatToolCall[] = [...fragments.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, fragment]) => fragment.name !== "deepseek_web_search")
    .map(([index, fragment]) => ({
      id: fragment.id || `tool_call_${index}`,
      type: "function" as const,
      function: { name: fragment.name, arguments: fragment.args }
    }));
  for (const call of toolCalls) {
    onEvent?.({ type: "tool-call", name: call.function.name, args: parseToolArgs(call.function.arguments) });
  }
  const nativeSearch = buildOpenAiNativeSearch(rawCitations);
  return {
    content,
    toolCalls,
    finishReason,
    ...(usage ? { usage } : {}),
    ...(nativeSearch ? { nativeSearch } : {})
  };
}

export async function listOpenAiCompatibleModels({ baseUrl, apiKey, fetchImpl, http }: ListModelsInput): Promise<ListModelsResult> {
  const normalizedBaseUrl = String(baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const url = `${normalizedBaseUrl}/v1/models`;
  let resp: { readonly ok: boolean; readonly status: number; text(): Promise<string>; json(): Promise<unknown> };
  if (http) {
    resp = await http.request({ url, headers, method: "GET" });
  } else if (fetchImpl) {
    resp = await fetchImpl(url, { headers, method: "GET" });
  } else {
    throw new Error("listModels 缺少网络传输实现（请提供 http 或 fetchImpl）");
  }
  if (!resp.ok) {
    const text = await resp.text();
    return { ok: false, error: formatModelListHttpError(resp.status, text) };
  }
  const payload: unknown = await resp.json();
  const models: string[] = [];
  if (isPlainObject(payload) && Array.isArray(payload.data)) {
    for (const item of payload.data) {
      if (!isPlainObject(item)) continue;
      if (typeof item.id === "string" && item.id) {
        models.push(item.id);
      } else if (typeof item.id === "number" && Number.isFinite(item.id)) {
        models.push(String(item.id));
      }
    }
  }
  return { ok: true, models };
}

export const openaiAdapter: ProtocolAdapter = {
  protocol: "openai",
  capabilities: {
    tools: true,
    thinkingProfiles: true,
    unsupported: {}
  },

  consumes: [
    "maxTokensField",
    "thinkingFormat",
    "streamingOnlyThinkingOff",
    "contentPartsAsArray",
    "toolCallFragmentsByIndex",
    "sessionHeader",
    "bearerOptionalWithoutKey"
  ],

  endpoint(baseUrl: string): string {
    return `${baseUrl}${OPENAI_CHAT_PATH}`;
  },

  authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  },

  buildBody(request: ChatRequest): Record<string, unknown> {
    return buildChatRequestBody({
      model: request.model,
      messages: request.messages,
      stream: request.stream,
      thinkingWire: request.thinkingWire,
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.tools !== undefined ? { tools: request.tools } : {}),
      ...(request.nativeWebSearch !== undefined ? { nativeWebSearch: request.nativeWebSearch } : {})
    });
  },

  extractErrorDetail(bodyText: string): string {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (isPlainObject(parsed) && isPlainObject(parsed.error) && typeof parsed.error.message === "string") {
        return parsed.error.message;
      }
    } catch {}
    return bodyText;
  },

  async drainStream(response: ProviderHttpResponseLike, ctx: DrainContext): Promise<DrainResult> {
    return drainSseStream({
      response,
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      ...(ctx.onEvent !== undefined ? { onEvent: ctx.onEvent } : {})
    });
  },

  parseResponse(json: unknown): DrainResult {
    if (!isPlainObject(json)) {
      return { content: "", toolCalls: [], finishReason: null };
    }
    const firstChoice = Array.isArray(json.choices) && isPlainObject(json.choices[0]) ? json.choices[0] : null;
    const message = firstChoice && isPlainObject(firstChoice.message) ? firstChoice.message : null;
    const content = message?.content;
    const rawToolCalls = message && Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const toolCalls: ChatToolCall[] = [];
    for (const [index, call] of rawToolCalls.entries()) {
      if (!isPlainObject(call)) continue;
      const fn = isPlainObject(call.function) ? call.function : null;
      const fnName = typeof fn?.name === "string" ? fn.name : "";
      if (fnName === "deepseek_web_search") continue;
      toolCalls.push({
        id: typeof call.id === "string" && call.id ? call.id : `tool_call_${index}`,
        type: "function",
        function: {
          name: fnName,
          arguments: typeof fn?.arguments === "string" ? fn.arguments : "{}"
        }
      });
    }
    const usage = parseOpenAiUsage(json.usage);
    const nativeSearch = buildOpenAiNativeSearch(extractOpenAiAnnotationSources(message?.annotations));
    return {
      content: typeof content === "string" ? content : "",
      toolCalls,
      finishReason: typeof firstChoice?.finish_reason === "string" ? firstChoice.finish_reason : null,
      ...(usage ? { usage } : {}),
      ...(nativeSearch ? { nativeSearch } : {})
    };
  },

  listModels: listOpenAiCompatibleModels
};
