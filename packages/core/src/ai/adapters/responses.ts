import { isRecord } from "../../shared/record.js";
import type { NormalizedSearchResult } from "../../search/adapters/types.js";
import { dedupeNativeSearchSources, NATIVE_SEARCH_PLATFORM_LABELS } from "../native-web-search.js";
import type { ChatRequest, DrainResult, ProtocolAdapter } from "../protocol-adapter.js";
import { parseOpenAiUsage } from "../sse-parser.js";
import type { ChatMessage, ChatToolCall } from "../types.js";
import { openaiAdapter, parseToolArgs } from "./openai.js";
import { readSseLines } from "./stream-drain.js";

type Item = Record<string, unknown>;

function toInput(message: ChatMessage): Item[] {
  const { role, content } = message;
  if (role === "tool") {
    return [{ type: "function_call_output", call_id: message.tool_call_id, output: content }];
  }
  if (role === "assistant") {
    if (message.responseItems) return message.responseItems;
    const calls = (message.tool_calls ?? []).map(call => ({
      type: "function_call", call_id: call.id, name: call.function.name, arguments: call.function.arguments
    }));
    return content ? [{ role, content }, ...calls] : calls;
  }
  if (role !== "user" || !message.images?.length) return [{ role, content }];
  return [{
    role,
    content: [
      ...(content ? [{ type: "input_text", text: content }] : []),
      ...message.images.map(image => ({
        type: "input_image", image_url: `data:${image.mime};base64,${image.data}`
      }))
    ]
  }];
}

function buildBody(request: ChatRequest): Item {
  const { model, messages, stream, thinkingWire, maxTokens, nativeWebSearch } = request;
  const search = nativeWebSearch?.provider === "openai";
  const tools: Item[] = (request.tools ?? [])
    .filter(tool => tool.execution !== "server" && !(search && tool.function.name === "web_search"))
    .map(tool => ({ type: "function", ...tool.function, strict: false }));
  if (search) tools.push({ type: "web_search" });
  return {
    model, input: messages.flatMap(toInput), stream, store: false,
    ...thinkingWire.fields,
    ...(maxTokens != null ? { [thinkingWire.tokenParam]: Math.max(16, maxTokens) } : {}),
    ...(tools.length ? { tools } : {}),
    ...(search && nativeWebSearch.maxUses ? { max_tool_calls: nativeWebSearch.maxUses } : {})
  };
}

function responseError(error: unknown): Error {
  const detail = isRecord(error) ? error.message ?? error.code : error;
  return new Error(`[OpenAI Responses] ${typeof detail === "string" ? detail : "模型请求失败，请检查平台配置后重试。"}`);
}

function collectSources(items: unknown, sources: NormalizedSearchResult[]) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!isRecord(item) || typeof item.url !== "string") continue;
    sources.push({ url: item.url, title: typeof item.title === "string" ? item.title : item.url, snippet: "" });
  }
}

function parseResponse(json: unknown): DrainResult {
  if (!isRecord(json)) throw responseError(null);
  if (json.error || json.status === "failed" || json.status === "cancelled") throw responseError(json.error);
  const incomplete = json.status === "incomplete";
  const reason = isRecord(json.incomplete_details) ? json.incomplete_details.reason : undefined;
  if (incomplete && reason !== "max_output_tokens") {
    throw responseError(`模型未完成响应（${String(reason ?? "原因未知")}），请调整输入后重试。`);
  }

  const output = Array.isArray(json.output) ? json.output.filter(isRecord) : [];
  const toolCalls: ChatToolCall[] = [];
  const sources: NormalizedSearchResult[] = [];
  let query = "";
  let content = "";
  for (const item of output) {
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!isRecord(part)) continue;
        if (part.type === "output_text" && typeof part.text === "string") content += part.text;
        if (part.type === "refusal" && typeof part.refusal === "string") content += part.refusal;
        collectSources(part.annotations, sources);
      }
    }
    if (item.type === "web_search_call" && isRecord(item.action)) {
      if (typeof item.action.query === "string") query = item.action.query;
      collectSources(item.action.sources, sources);
    }
    if (item.type === "function_call" && !incomplete) {
      if (typeof item.call_id !== "string" || !item.call_id || typeof item.name !== "string" ||
          !item.name || typeof item.arguments !== "string") {
        throw responseError("模型返回的工具调用缺少标识、名称或参数，请检查平台协议。");
      }
      toolCalls.push({
        type: "function", id: item.call_id, function: { name: item.name, arguments: item.arguments }
      });
    }
  }
  const usage = parseOpenAiUsage(json.usage);
  return {
    content, toolCalls,
    finishReason: incomplete ? "length" : toolCalls.length ? "tool_calls" : "stop",
    ...(toolCalls.length ? { responseItems: output.filter(item => item.type !== "reasoning" || item.encrypted_content) } : {}),
    ...(usage ? { usage } : {}),
    ...(query || sources.length ? { nativeSearch: {
      platform: NATIVE_SEARCH_PLATFORM_LABELS.openai, query, sources: dedupeNativeSearchSources(sources)
    } } : {})
  };
}

const drainStream: ProtocolAdapter["drainStream"] = async (response, { signal, onEvent, onToolProgress }) => {
  let text = "";
  let terminal: Item | undefined;
  const completedItems = new Map<number, Item>();
  await readSseLines(response, signal, line => {
    if (!line.startsWith("data:")) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") return;
    const event: unknown = JSON.parse(raw);
    if (!isRecord(event)) return;
    switch (event.type) {
      case "error":
        throw responseError(event.error ?? event);
      case "response.failed":
        throw responseError(isRecord(event.response) ? event.response.error : event.error);
      case "response.output_text.delta":
      case "response.refusal.delta":
        if (typeof event.delta === "string") {
          text += event.delta;
          onEvent?.({ type: "token", data: event.delta });
        }
        break;
      case "response.reasoning_summary_text.delta":
        if (typeof event.delta === "string") onEvent?.({ type: "reasoning", data: event.delta });
        break;
      case "response.output_item.added":
        if (isRecord(event.item) && (event.item.type === "function_call" || event.item.type === "web_search_call")) onToolProgress?.();
        break;
      case "response.function_call_arguments.delta":
        if (typeof event.delta === "string" && event.delta.trim()) onToolProgress?.();
        break;
      case "response.output_item.done":
        if (typeof event.output_index === "number" && isRecord(event.item)) {
          completedItems.set(event.output_index, event.item);
        }
        break;
      case "response.completed":
      case "response.incomplete":
        if (isRecord(event.response)) {
          terminal = { ...event.response, status: event.type === "response.completed" ? "completed" : "incomplete" };
        }
        break;
    }
  });
  if (!terminal) throw responseError("响应流在完成前中断，请重试。");
  if (!Array.isArray(terminal.output) || !terminal.output.length) {
    terminal.output = [...completedItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
  }
  const result = parseResponse(terminal);
  if (!result.content) result.content = text;
  if (result.content.length > text.length && result.content.startsWith(text)) {
    onEvent?.({ type: "token", data: result.content.slice(text.length) });
  }
  for (const call of result.toolCalls) {
    onEvent?.({ type: "tool-call", name: call.function.name, args: parseToolArgs(call.function.arguments) });
  }
  return result;
};

export const responsesAdapter: ProtocolAdapter = {
  protocol: "openai-responses",
  capabilities: { tools: true, thinkingProfiles: true, unsupported: {} },
  consumes: ["sessionHeader", "contentPartsAsArray", "bearerOptionalWithoutKey"],
  endpoint: baseUrl => `${baseUrl}/responses`,
  authHeaders: openaiAdapter.authHeaders,
  extractErrorDetail: openaiAdapter.extractErrorDetail,
  listModels: openaiAdapter.listModels,
  buildBody,
  parseResponse,
  drainStream
};
