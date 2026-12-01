import type { ProviderHttpResponseLike } from "../../core/provider-http-shared.js";
import { makeAbortedError } from "../../shared/error-helpers.js";
import type { NormalizedSearchResult } from "../../search/adapters/types.js";
import {
  dedupeNativeSearchSources,
  NATIVE_SEARCH_PLATFORM_LABELS,
  type NativeWebSearchConfig,
  type NativeWebSearchResult
} from "../native-web-search.js";
import { formatModelListHttpError } from "./http-error.js";
import { parseToolArgs } from "./openai.js";
import type { ChatRequest, ChatToolDefinition, DrainContext, DrainResult, ListModelsInput, ListModelsResult, ProtocolAdapter } from "../protocol-adapter.js";
import type { ChatMessage, ChatToolCall, ChatUsage } from "../types.js";
import type { CompatQuirk } from "../compat-vocab.js";

export { parseToolArgs };

export const GEMINI_ERROR_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "MALFORMED_FUNCTION_CALL",
  "UNEXPECTED_TOOL_CALL",
  "TOO_MANY_TOOL_CALLS",
  "LANGUAGE",
  "OTHER",
  "FINISH_REASON_UNSPECIFIED"
]);

export function mapGeminiFinishReason(reason: string): string {
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    default:
      if (GEMINI_ERROR_FINISH_REASONS.has(reason)) {
        return "error";
      }
      throw new Error(`未穷举的 Gemini finishReason: ${reason}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type GeminiErrorCategory = "quota" | "rate_limit" | "other";

export function classifyGeminiError(bodyText: string): GeminiErrorCategory {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (!isPlainObject(parsed) || !isPlainObject(parsed.error)) return "other";
    const code = Number(parsed.error.code);
    const status = typeof parsed.error.status === "string" ? parsed.error.status : "";
    const message = typeof parsed.error.message === "string" ? parsed.error.message : "";

    const is429 = code === 429 || status === "RESOURCE_EXHAUSTED";
    if (is429) {
      if (/quota/i.test(message)) {
        return "quota";
      }
      return "rate_limit";
    }
  } catch {}
  return "other";
}

export function extractGeminiErrorDetail(bodyText: string): string {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
      const status = typeof parsed.error.status === "string" ? parsed.error.status : "";
      const message = typeof parsed.error.message === "string" ? parsed.error.message : "";
      if (status && message) return `${status}: ${message}`;
      if (message) return message;
      if (status) return status;
    }
  } catch {}
  return bodyText;
}

export function parseGeminiUsage(metadata: unknown): ChatUsage | undefined {
  if (!isPlainObject(metadata)) return undefined;
  const promptTokenCount = typeof metadata.promptTokenCount === "number" && Number.isFinite(metadata.promptTokenCount) ? metadata.promptTokenCount : 0;
  const cachedContentTokenCount = typeof metadata.cachedContentTokenCount === "number" && Number.isFinite(metadata.cachedContentTokenCount) ? metadata.cachedContentTokenCount : 0;
  const candidatesTokenCount = typeof metadata.candidatesTokenCount === "number" && Number.isFinite(metadata.candidatesTokenCount) ? metadata.candidatesTokenCount : 0;
  const thoughtsTokenCount = typeof metadata.thoughtsTokenCount === "number" && Number.isFinite(metadata.thoughtsTokenCount) ? metadata.thoughtsTokenCount : undefined;

  const inputTokens = Math.max(0, promptTokenCount - cachedContentTokenCount);
  const outputTokens = candidatesTokenCount + (thoughtsTokenCount ?? 0);

  const usage: ChatUsage = {};
  if (inputTokens > 0 || promptTokenCount > 0) usage.inputTokens = inputTokens;
  if (outputTokens > 0 || candidatesTokenCount > 0) usage.outputTokens = outputTokens;
  if (thoughtsTokenCount !== undefined) usage.reasoningTokens = thoughtsTokenCount;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function buildGeminiEndpoint(baseUrl: string, options?: { model?: string; stream?: boolean }): string {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, "").replace(/\/v1beta$/, "");
  const model = (options?.model ?? "{model}").replace(/^models\//, "");
  const action = options?.stream === false ? "generateContent" : "streamGenerateContent?alt=sse";
  return `${cleanBaseUrl}/v1beta/models/${model}:${action}`;
}

export function isGemini3OrHigher(model: string): boolean {
  const clean = model.replace(/^models\//, "");
  return /^(gemini-[3-9]|gemini-[1-9][0-9]|gemma-[4-9])/i.test(clean);
}

export function sanitizeGeminiCallId(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  return cleaned || "call_0";
}

type GeminiToolEntry =
  | { google_search: Record<string, never> }
  | { functionDeclarations: Array<{ name: string; description: string; parametersJsonSchema: Record<string, unknown> }> };

export function toGeminiToolsAndConfig(
  tools: ChatToolDefinition[] | undefined,
  nativeWebSearch?: NativeWebSearchConfig
): {
  tools?: GeminiToolEntry[];
  toolConfig?: { functionCallingConfig: { mode: "AUTO" } };
} {
  const enableGoogleSearch = nativeWebSearch?.provider === "gemini";
  const clientTools = (tools ?? []).filter(
    (t) => t.execution !== "server" && !(enableGoogleSearch && t.function.name === "web_search")
  );
  const geminiTools: GeminiToolEntry[] = [];
  if (enableGoogleSearch) {
    geminiTools.push({ google_search: {} });
  }
  if (clientTools.length > 0) {
    geminiTools.push({
      functionDeclarations: clientTools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        parametersJsonSchema: t.function.parameters
      }))
    });
  }
  if (geminiTools.length === 0) return {};
  return {
    tools: geminiTools,
    ...(clientTools.length > 0
      ? {
          toolConfig: {
            functionCallingConfig: {
              mode: "AUTO" as const
            }
          }
        }
      : {})
  };
}

function collectGeminiGrounding(
  groundingMetadata: unknown,
  queriesOut: string[],
  sourcesOut: NormalizedSearchResult[]
): void {
  if (!isPlainObject(groundingMetadata)) return;
  if (Array.isArray(groundingMetadata.webSearchQueries)) {
    for (const q of groundingMetadata.webSearchQueries) {
      if (typeof q === "string" && q.trim()) {
        queriesOut.push(q.trim());
      }
    }
  }
  const snippetByChunkIndex = new Map<number, string>();
  if (Array.isArray(groundingMetadata.groundingSupports)) {
    for (const support of groundingMetadata.groundingSupports) {
      if (!isPlainObject(support)) continue;
      const segment = isPlainObject(support.segment) ? support.segment : null;
      const text = typeof segment?.text === "string" ? segment.text.trim() : "";
      if (!text || !Array.isArray(support.groundingChunkIndices)) continue;
      for (const idx of support.groundingChunkIndices) {
        if (typeof idx === "number" && Number.isInteger(idx) && !snippetByChunkIndex.has(idx)) {
          snippetByChunkIndex.set(idx, text);
        }
      }
    }
  }
  if (Array.isArray(groundingMetadata.groundingChunks)) {
    for (let index = 0; index < groundingMetadata.groundingChunks.length; index += 1) {
      const chunk = groundingMetadata.groundingChunks[index];
      if (!isPlainObject(chunk) || !isPlainObject(chunk.web)) continue;
      const url = typeof chunk.web.uri === "string" ? chunk.web.uri.trim() : "";
      if (!url) continue;
      const title = typeof chunk.web.title === "string" && chunk.web.title.trim() ? chunk.web.title.trim() : url;
      sourcesOut.push({
        title,
        url,
        snippet: snippetByChunkIndex.get(index) ?? ""
      });
    }
  }
}

function buildGeminiNativeSearch(
  queries: readonly string[],
  rawSources: readonly NormalizedSearchResult[]
): NativeWebSearchResult | undefined {
  const uniqueQueries = [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
  const sources = dedupeNativeSearchSources(rawSources);
  if (!uniqueQueries.length && !sources.length) return undefined;
  return {
    platform: NATIVE_SEARCH_PLATFORM_LABELS.gemini,
    query: uniqueQueries.join(" / "),
    sources
  };
}

interface PendingCall {
  id?: string;
  name: string;
  responded: boolean;
}

export function convertGeminiMessages(
  messages: ChatMessage[],
  model: string
): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }>;
} {
  const isG3 = isGemini3OrHigher(model);

  let systemInstruction: { parts: Array<{ text: string }> } | undefined;
  let topSystemIdx = -1;
  const firstMsg = messages[0];
  if (firstMsg?.role === "system") {
    topSystemIdx = 0;
    if (typeof firstMsg.content === "string" && firstMsg.content.trim()) {
      systemInstruction = { parts: [{ text: firstMsg.content }] };
    }
  }

  const intermediateTurns: Array<{
    role: "user" | "model";
    parts: Array<Record<string, unknown>>;
  }> = [];

  let pendingCalls: PendingCall[] = [];
  let hasEncounteredNonSystem = false;

  for (let i = 0; i < messages.length; i++) {
    if (i === topSystemIdx) {
      continue;
    }

    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === "system") {
      if (!hasEncounteredNonSystem) {
        continue;
      }
      if (typeof msg.content === "string" && msg.content !== "") {
        intermediateTurns.push({
          role: "user",
          parts: [{ text: msg.content }]
        });
      }
      continue;
    }

    hasEncounteredNonSystem = true;

    if (msg.role === "assistant") {
      const unresponded = pendingCalls.find((c) => !c.responded);
      if (unresponded) {
        throw new Error(`Gemini 工具响应与调用未 1:1 配对: 工具调用 '${unresponded.name}' 缺失响应`);
      }
      pendingCalls = [];

      const parts: Array<Record<string, unknown>> = [];

      if (Array.isArray(msg.parts) && msg.parts.length > 0) {
        for (const rawPart of msg.parts) {
          if (!rawPart || typeof rawPart !== "object") continue;
          const p = rawPart as Record<string, unknown>;
          if (p.functionCall && typeof p.functionCall === "object") {
            const rawFc = p.functionCall as Record<string, unknown>;
            const fcName = String(rawFc.name || "");
            const fcId = typeof rawFc.id === "string" ? rawFc.id : undefined;
            const fcArgs = typeof rawFc.args === "object" && rawFc.args !== null ? rawFc.args : {};
            const fc: Record<string, unknown> = {
              name: fcName,
              args: fcArgs
            };
            if (isG3 && fcId) {
              fc.id = sanitizeGeminiCallId(fcId);
            }
            const thoughtSignature = typeof p.thoughtSignature === "string" ? p.thoughtSignature : msg.thoughtSignature;
            parts.push({
              functionCall: fc,
              ...(isG3 && thoughtSignature ? { thoughtSignature } : {})
            });
            pendingCalls.push({ ...(fcId !== undefined ? { id: fcId } : {}), name: fcName, responded: false });
          } else if (p.thoughtSignature) {
            parts.push({ ...p });
          } else if (typeof p.text === "string") {
            if (p.text !== "") {
              parts.push({ ...p });
            }
          } else {
            parts.push({ ...p });
          }
        }
      } else {
        if (msg.thoughtSignature) {
          parts.push({
            ...(typeof msg.content === "string" ? { text: msg.content } : { text: "" }),
            thoughtSignature: msg.thoughtSignature
          });
        } else if (typeof msg.content === "string" && msg.content !== "") {
          parts.push({ text: msg.content });
        }
      }

      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          if (parts.some((p) => p.functionCall && (p.functionCall as { id?: unknown }).id === call.id)) {
            continue;
          }
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            args = { query: call.function.arguments };
          }
          if (!args || typeof args !== "object" || Array.isArray(args)) {
            args = { query: String(call.function.arguments) };
          }
          const fc: Record<string, unknown> = {
            name: call.function.name,
            args
          };
          if (isG3 && call.id) {
            fc.id = sanitizeGeminiCallId(call.id);
          }
          parts.push({
            functionCall: fc,
            ...(isG3 && msg.thoughtSignature ? { thoughtSignature: msg.thoughtSignature } : {})
          });
          pendingCalls.push({ id: call.id, name: call.function.name, responded: false });
        }
      }

      if (parts.length > 0) {
        intermediateTurns.push({ role: "model", parts });
      }
    } else if (msg.role === "tool") {
      if (pendingCalls.length === 0) {
        throw new Error("Gemini 工具响应与调用未 1:1 配对: 收到多余的工具响应（未发起调用）");
      }

      let matchedCall: PendingCall | undefined;
      if (msg.tool_call_id) {
        matchedCall = pendingCalls.find((c) => c.id === msg.tool_call_id);
        if (!matchedCall) {
          throw new Error(`Gemini 工具响应与调用未 1:1 配对: 找不到对应 id '${msg.tool_call_id}' 的工具调用`);
        }
        if (matchedCall.responded) {
          throw new Error(`Gemini 工具响应与调用未 1:1 配对: 工具调用 '${msg.tool_call_id}' 收到重复响应`);
        }
      } else {
        matchedCall = pendingCalls.find((c) => !c.responded);
        if (!matchedCall) {
          throw new Error("Gemini 工具响应与调用未 1:1 配对: 收到多余的工具响应");
        }
      }

      matchedCall.responded = true;

      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          responseObj = parsed;
        } else {
          responseObj = { output: msg.content };
        }
      } catch {
        responseObj = { output: msg.content };
      }

      const fr: Record<string, unknown> = {
        name: matchedCall.name,
        response: responseObj
      };
      const resolvedCallId = matchedCall.id || msg.tool_call_id;
      if (isG3 && resolvedCallId) {
        fr.id = sanitizeGeminiCallId(resolvedCallId);
      }

      intermediateTurns.push({
        role: "user",
        parts: [{ functionResponse: fr }]
      });
    } else {
      const parts: Array<Record<string, unknown>> = [];
      if (Array.isArray(msg.parts) && msg.parts.length > 0) {
        for (const rawPart of msg.parts) {
          if (!rawPart || typeof rawPart !== "object") continue;
          const p = rawPart as Record<string, unknown>;
          if (p.thoughtSignature) {
            parts.push({ ...p });
          } else if (typeof p.text === "string") {
            if (p.text !== "") {
              parts.push({ ...p });
            }
          } else {
            parts.push({ ...p });
          }
        }
      } else {
        if (msg.thoughtSignature) {
          parts.push({
            ...(typeof msg.content === "string" ? { text: msg.content } : { text: "" }),
            thoughtSignature: msg.thoughtSignature
          });
        } else if (typeof msg.content === "string" && msg.content !== "") {
          parts.push({ text: msg.content });
        }
      }

      for (const image of msg.images ?? []) {
        parts.push({ inlineData: { mimeType: image.mime, data: image.data } });
      }

      if (parts.length > 0) {
        intermediateTurns.push({ role: "user", parts });
      }
    }
  }

  const unresponded = pendingCalls.find((c) => !c.responded);
  if (unresponded) {
    throw new Error(`Gemini 工具响应与调用未 1:1 配对: 工具调用 '${unresponded.name}' 缺失响应`);
  }

  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];

  for (const turn of intermediateTurns) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts.push(...turn.parts);
    } else {
      contents.push({ role: turn.role, parts: [...turn.parts] });
    }
  }

  for (const content of contents) {
    if (content.role === "user") {
      const funcResponses: Array<Record<string, unknown>> = [];
      const others: Array<Record<string, unknown>> = [];
      for (const part of content.parts) {
        if ("functionResponse" in part) {
          funcResponses.push(part);
        } else {
          others.push(part);
        }
      }
      content.parts = [...funcResponses, ...others];
    }
  }

  return { ...(systemInstruction !== undefined ? { systemInstruction } : {}), contents };
}

export function buildGeminiRequestBody(request: ChatRequest): Record<string, unknown> {
  const { systemInstruction, contents } = convertGeminiMessages(request.messages, request.model);

  const wire = request.thinkingWire;

  const generationConfig: Record<string, unknown> = {};
  if (wire.fields.thinkingConfig) {
    generationConfig.thinkingConfig = wire.fields.thinkingConfig;
  }
  if (typeof request.maxTokens === "number" && Number.isFinite(request.maxTokens)) {
    generationConfig[wire.tokenParam] = request.maxTokens;
  }
  if (typeof request.temperature === "number" && Number.isFinite(request.temperature)) {
    generationConfig.temperature = request.temperature;
  }
  if (typeof request.mediaResolution === "string" && request.mediaResolution.trim()) {
    generationConfig.mediaResolution = request.mediaResolution.trim();
  }

  const { tools, toolConfig } = toGeminiToolsAndConfig(request.tools, request.nativeWebSearch);

  const body: Record<string, unknown> = {
    contents
  };
  if (systemInstruction) {
    body.systemInstruction = systemInstruction;
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  if (tools) {
    body.tools = tools;
  }
  if (toolConfig) {
    body.toolConfig = toolConfig;
  }

  return body;
}

export async function drainGeminiSseStream(response: ProviderHttpResponseLike, ctx: DrainContext): Promise<DrainResult> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("响应没有可读流");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  let usage: ChatUsage | undefined;
  let thoughtSignature: string | undefined;
  const toolCalls: ChatToolCall[] = [];
  const groundingQueries: string[] = [];
  const groundingSources: NormalizedSearchResult[] = [];

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (!isPlainObject(parsed)) return;

    if (parsed.error) {
      throw new Error(extractGeminiErrorDetail(JSON.stringify(parsed)));
    }

    if (parsed.usageMetadata) {
      const u = parseGeminiUsage(parsed.usageMetadata);
      if (u) usage = u;
    }

    if (Array.isArray(parsed.candidates)) {
      for (const candidate of parsed.candidates) {
        if (!isPlainObject(candidate)) continue;
        if (candidate.groundingMetadata) {
          collectGeminiGrounding(candidate.groundingMetadata, groundingQueries, groundingSources);
        }
        if (typeof candidate.finishReason === "string" && candidate.finishReason) {
          finishReason = mapGeminiFinishReason(candidate.finishReason);
        }
        const candidateContent = isPlainObject(candidate.content) ? candidate.content : null;
        const parts = candidateContent && Array.isArray(candidateContent.parts) ? candidateContent.parts : null;
        if (parts) {
          for (const part of parts) {
            if (!isPlainObject(part)) continue;
            if (typeof part.thoughtSignature === "string") {
              thoughtSignature = part.thoughtSignature;
            }
            if (part.thought === true) {
              if (typeof part.text === "string" && part.text) {
                ctx.onEvent?.({ type: "reasoning", data: part.text });
              }
            } else if (isPlainObject(part.functionCall)) {
              const fc = part.functionCall;
              const name = typeof fc.name === "string" ? fc.name : "";
              const argsObj = isPlainObject(fc.args) ? fc.args : {};
              const argsStr = JSON.stringify(argsObj);
              const callId = typeof fc.id === "string" && fc.id ? fc.id : `call_${toolCalls.length}`;
              toolCalls.push({
                id: callId,
                type: "function",
                function: {
                  name,
                  arguments: argsStr
                }
              });
              ctx.onEvent?.({
                type: "tool-call",
                name,
                args: parseToolArgs(argsStr)
              });
            } else if (typeof part.text === "string" && part.text) {
              content += part.text;
              ctx.onEvent?.({ type: "token", data: part.text });
            }
          }
        }
      }
    }
  };

  while (true) {
    if (ctx.signal?.aborted) {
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
    processLine(buffer.trim());
  }

  if (toolCalls.length > 0) {
    finishReason = "tool_calls";
  }

  if (!finishReason) {
    throw new Error("流结束时未收到 finishReason");
  }

  const nativeSearch = buildGeminiNativeSearch(groundingQueries, groundingSources);
  return {
    content,
    toolCalls,
    finishReason,
    ...(usage ? { usage } : {}),
    ...(thoughtSignature ? { thoughtSignature } : {}),
    ...(nativeSearch ? { nativeSearch } : {})
  };
}

export function parseGeminiResponse(json: unknown): DrainResult {
  if (!isPlainObject(json)) {
    throw new Error("Gemini 响应非合法 JSON 对象");
  }
  if (json.error) {
    throw new Error(extractGeminiErrorDetail(JSON.stringify(json)));
  }

  let content = "";
  let finishReason: string | null = null;
  let thoughtSignature: string | undefined;
  const toolCalls: ChatToolCall[] = [];
  const groundingQueries: string[] = [];
  const groundingSources: NormalizedSearchResult[] = [];

  const candidates = Array.isArray(json.candidates) ? json.candidates : [];
  const candidate = candidates.length > 0 && isPlainObject(candidates[0]) ? candidates[0] : null;
  if (candidate) {
    if (candidate.groundingMetadata) {
      collectGeminiGrounding(candidate.groundingMetadata, groundingQueries, groundingSources);
    }
    if (typeof candidate.finishReason === "string") {
      finishReason = mapGeminiFinishReason(candidate.finishReason);
    }
    const candidateContent = isPlainObject(candidate.content) ? candidate.content : null;
    const parts = candidateContent && Array.isArray(candidateContent.parts) ? candidateContent.parts : null;
    if (parts) {
      for (const part of parts) {
        if (!isPlainObject(part)) continue;
        if (typeof part.thoughtSignature === "string") {
          thoughtSignature = part.thoughtSignature;
        }
        if (part.thought === true) {
          continue;
        }
        if (isPlainObject(part.functionCall)) {
          const fc = part.functionCall;
          const name = typeof fc.name === "string" ? fc.name : "";
          const argsObj = isPlainObject(fc.args) ? fc.args : {};
          const argsStr = JSON.stringify(argsObj);
          const callId = typeof fc.id === "string" && fc.id ? fc.id : `call_${toolCalls.length}`;
          toolCalls.push({
            id: callId,
            type: "function",
            function: {
              name,
              arguments: argsStr
            }
          });
        } else if (typeof part.text === "string") {
          content += part.text;
        }
      }
    }
  }

  if (toolCalls.length > 0) {
    finishReason = "tool_calls";
  }

  const usage = parseGeminiUsage(json.usageMetadata);
  const nativeSearch = buildGeminiNativeSearch(groundingQueries, groundingSources);
  return {
    content,
    toolCalls,
    finishReason,
    ...(usage ? { usage } : {}),
    ...(thoughtSignature ? { thoughtSignature } : {}),
    ...(nativeSearch ? { nativeSearch } : {})
  };
}

export async function listGeminiModels({ baseUrl, apiKey, fetchImpl }: ListModelsInput): Promise<ListModelsResult> {
  const modelsBaseUrl = String(baseUrl || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1beta$/i, "")
    .replace(/\/v1$/i, "");
  const headers: Record<string, string> = { Accept: "application/json", ...geminiAdapter.authHeaders(apiKey) };
  const doFetch = fetchImpl ?? fetch;
  const models: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const url = `${modelsBaseUrl}/v1beta/models${pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const resp = await doFetch(url, { headers, method: "GET" });
    if (!resp.ok) {
      const text = await resp.text();
      return { ok: false, error: formatModelListHttpError(resp.status, text) };
    }
    const payload: unknown = await resp.json();
    const rawModels = isPlainObject(payload) && Array.isArray(payload.models) ? payload.models : [];
    for (const item of rawModels) {
      if (!isPlainObject(item) || typeof item.name !== "string" || !item.name) continue;
      if (Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes("generateContent")) continue;
      models.push(item.name.replace(/^models\//, ""));
    }
    pageToken = isPlainObject(payload) && typeof payload.nextPageToken === "string" ? payload.nextPageToken : "";
    if (!pageToken) break;
  }
  return { ok: true, models };
}

export const geminiAdapter: ProtocolAdapter = {
  protocol: "gemini",
  capabilities: {
    tools: true,
    thinkingProfiles: true,
    unsupported: {}
  },
  consumes: [] as readonly CompatQuirk[],
  endpoint(baseUrl: string, options?: { model?: string; stream?: boolean }): string {
    return buildGeminiEndpoint(baseUrl, options);
  },
  authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { "x-goog-api-key": apiKey } : {};
  },
  buildBody(request: ChatRequest): Record<string, unknown> {
    return buildGeminiRequestBody(request);
  },
  extractErrorDetail(bodyText: string): string {
    return extractGeminiErrorDetail(bodyText);
  },
  async drainStream(response: ProviderHttpResponseLike, ctx: DrainContext): Promise<DrainResult> {
    return drainGeminiSseStream(response, ctx);
  },
  parseResponse(json: unknown): DrainResult {
    return parseGeminiResponse(json);
  },
  listModels: listGeminiModels
};
