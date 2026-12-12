import type { ProviderHttpResponseLike } from "../../settings/provider-http-shared.js";
import { formatClock } from "../../shared/clock-text.js";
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
import type {
  ChatMessage,
  ChatToolCall,
  ChatUsage,
  NativeVideoProcessingMode,
  StreamVideoNavigationEvent,
  VideoNavigationPhase
} from "../types.js";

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

export interface GeminiFunctionCallWire {
  name: string;
  args: Record<string, unknown>;
  id?: string;
}

export interface GeminiFunctionResponseWire {
  name: string;
  response: Record<string, unknown>;
  id?: string;
}

export type GeminiOutboundPart =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | { functionCall: GeminiFunctionCallWire; thoughtSignature?: string }
  | { functionResponse: GeminiFunctionResponseWire }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType?: string }; mediaProcessing?: NativeVideoProcessingMode }
  | { thoughtSignature: string; text?: string; thought?: boolean };

export interface GeminiOutboundContent {
  role: "user" | "model";
  parts: GeminiOutboundPart[];
}

export interface GeminiSystemInstructionWire {
  parts: Array<{ text: string }>;
}

export interface GeminiGenerationConfigWire {
  thinkingConfig?: unknown;
  maxOutputTokens?: number;
  temperature?: number;
  mediaResolution?: string;
  [tokenParam: string]: unknown;
}

export type GeminiRequestBodyWire = {
  contents: GeminiOutboundContent[];
  systemInstruction?: GeminiSystemInstructionWire;
  generationConfig?: GeminiGenerationConfigWire;
  tools?: GeminiToolEntry[];
  toolConfig?: { functionCallingConfig: { mode: "AUTO" } };
};

interface PendingCall {
  id?: string;
  name: string;
  responded: boolean;
}

export function convertGeminiMessages(
  messages: ChatMessage[],
  model: string
): {
  systemInstruction?: GeminiSystemInstructionWire;
  contents: GeminiOutboundContent[];
} {
  const isG3 = isGemini3OrHigher(model);

  let systemInstruction: GeminiSystemInstructionWire | undefined;
  let topSystemIdx = -1;
  const firstMsg = messages[0];
  if (firstMsg?.role === "system") {
    topSystemIdx = 0;
    if (typeof firstMsg.content === "string" && firstMsg.content.trim()) {
      systemInstruction = { parts: [{ text: firstMsg.content }] };
    }
  }

  const intermediateTurns: GeminiOutboundContent[] = [];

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

      const parts: GeminiOutboundPart[] = [];

      if (Array.isArray(msg.parts) && msg.parts.length > 0) {
        for (const rawPart of msg.parts) {
          if (!rawPart || typeof rawPart !== "object") continue;
          if ("functionCall" in rawPart) {
            if (!rawPart.functionCall || typeof rawPart.functionCall !== "object") continue;
            const rawFc = rawPart.functionCall;
            const fcName = String(rawFc.name || "");
            const fcId = typeof rawFc.id === "string" ? rawFc.id : undefined;
            const fcArgs = typeof rawFc.args === "object" && rawFc.args !== null ? rawFc.args : {};
            const fc: GeminiFunctionCallWire = {
              name: fcName,
              args: fcArgs,
              ...(isG3 && fcId ? { id: sanitizeGeminiCallId(fcId) } : {})
            };
            const thoughtSignature =
              typeof rawPart.thoughtSignature === "string" ? rawPart.thoughtSignature : msg.thoughtSignature;
            parts.push({
              functionCall: fc,
              ...(isG3 && thoughtSignature ? { thoughtSignature } : {})
            });
            pendingCalls.push({ ...(fcId !== undefined ? { id: fcId } : {}), name: fcName, responded: false });
          } else if ("thoughtSignature" in rawPart && rawPart.thoughtSignature) {
            parts.push({ ...rawPart });
          } else if ("text" in rawPart && typeof rawPart.text === "string") {
            if (rawPart.text !== "") {
              parts.push({ ...rawPart });
            }
          } else {
            parts.push({ ...rawPart });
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
          if (parts.some((p) => "functionCall" in p && p.functionCall.id === call.id)) {
            continue;
          }
          let args: Record<string, unknown> = {};
          try {
            const parsedArgs: unknown = JSON.parse(call.function.arguments);
            args = isPlainObject(parsedArgs) ? parsedArgs : { query: String(call.function.arguments) };
          } catch {
            args = { query: call.function.arguments };
          }
          const fc: GeminiFunctionCallWire = {
            name: call.function.name,
            args,
            ...(isG3 && call.id ? { id: sanitizeGeminiCallId(call.id) } : {})
          };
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

      const resolvedCallId = matchedCall.id || msg.tool_call_id;
      const fr: GeminiFunctionResponseWire = {
        name: matchedCall.name,
        response: responseObj,
        ...(isG3 && resolvedCallId ? { id: sanitizeGeminiCallId(resolvedCallId) } : {})
      };

      intermediateTurns.push({
        role: "user",
        parts: [{ functionResponse: fr }]
      });
    } else {
      const parts: GeminiOutboundPart[] = [];
      if (Array.isArray(msg.parts) && msg.parts.length > 0) {
        for (const rawPart of msg.parts) {
          if (!rawPart || typeof rawPart !== "object") continue;
          if ("functionCall" in rawPart) {
            parts.push({
              ...rawPart,
              functionCall: {
                ...rawPart.functionCall,
                args: rawPart.functionCall.args ?? {}
              }
            });
          } else if ("thoughtSignature" in rawPart && rawPart.thoughtSignature) {
            parts.push({ ...rawPart });
          } else if ("text" in rawPart && typeof rawPart.text === "string") {
            if (rawPart.text !== "") {
              parts.push({ ...rawPart });
            }
          } else {
            parts.push({ ...rawPart });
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

  const contents: GeminiOutboundContent[] = [];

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
      const funcResponses: GeminiOutboundPart[] = [];
      const others: GeminiOutboundPart[] = [];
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

export function buildGeminiRequestBody(request: ChatRequest): GeminiRequestBodyWire {
  const { systemInstruction, contents } = convertGeminiMessages(request.messages, request.model);

  const wire = request.thinkingWire;

  const generationConfig: GeminiGenerationConfigWire = {};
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

  const body: GeminiRequestBodyWire = {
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

interface ActiveMediaNavigationStep {
  callId: string;
  phase: VideoNavigationPhase;
  detail?: string;
}

const MEDIA_PROCESSING_HINT_RE =
  /media_?processing|video|transcript|subtitle|subtitles|caption|captions|frame|frames|clip|segment|audio|speech/i;
const TRANSCRIPT_PHASE_RE = /(?:transcript|subtitle|subtitles|caption|captions|audio|speech|asr)/i;
const FRAMES_PHASE_RE =
  /(?:frame|frames|clip|segment|video|fps|visual|image|screenshot|start_time|end_time|starttime|endtime|start_offset|end_offset|timestamp)/i;
const FRAMES_EXPLICIT_OP_RE = /(?:frame|frames|fps|screenshot|visual)/i;
const SEARCH_PHASE_RE = /(?:search|query|keyword)/i;

const MEDIA_START_TIME_KEYS = [
  "start_time",
  "startTime",
  "start_offset",
  "startOffset",
  "start_sec",
  "startSeconds",
  "from",
  "begin"
];
const MEDIA_END_TIME_KEYS = [
  "end_time",
  "endTime",
  "end_offset",
  "endOffset",
  "end_sec",
  "endSeconds",
  "to",
  "end"
];
const MEDIA_SINGLE_TIME_KEYS = ["timestamp", "time", "offset", "at", "second", "seconds"];
const MEDIA_ARRAY_TIME_KEYS = ["timestamps", "times"];
const MEDIA_NESTED_RANGE_KEYS = ["range", "segment", "clip", "window", "time_range", "timeRange"];

function formatVideoNavClock(seconds: number): string {
  const formatted = formatClock(Math.floor(seconds), { hours: "auto" });
  const parts = formatted.split(":");
  if (parts.length === 2 && parts[0] && parts[0].length === 1) {
    return `0${formatted}`;
  }
  return formatted;
}

function parseMediaTimeSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const secMatch = /^(\d+(?:\.\d+)?)s?$/i.exec(trimmed);
  if (secMatch && secMatch[1]) {
    const parsed = Number.parseFloat(secMatch[1]);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  const clockMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(trimmed);
  if (clockMatch) {
    const first = Number.parseInt(clockMatch[1] ?? "0", 10);
    const second = Number.parseInt(clockMatch[2] ?? "0", 10);
    const third = clockMatch[3] !== undefined ? Number.parseInt(clockMatch[3], 10) : null;
    if (third !== null) {
      return first * 3600 + second * 60 + third;
    }
    return first * 60 + second;
  }
  return null;
}

function readFirstMediaTime(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    if (key in obj) {
      const parsed = parseMediaTimeSeconds(obj[key]);
      if (parsed !== null) {
        return parsed;
      }
    }
  }
  return null;
}

function extractVideoNavTimeDetail(args: Record<string, unknown>): string | undefined {
  const containers: Record<string, unknown>[] = [args];
  for (const nestedKey of MEDIA_NESTED_RANGE_KEYS) {
    const candidate = args[nestedKey];
    if (isPlainObject(candidate)) {
      containers.push(candidate);
    }
  }

  for (const container of containers) {
    const startSec = readFirstMediaTime(container, MEDIA_START_TIME_KEYS);
    const endSec = readFirstMediaTime(container, MEDIA_END_TIME_KEYS);
    if (startSec !== null && endSec !== null) {
      return `${formatVideoNavClock(startSec)}–${formatVideoNavClock(endSec)}`;
    }
    const singleSec = readFirstMediaTime(container, MEDIA_SINGLE_TIME_KEYS);
    if (singleSec !== null) {
      return formatVideoNavClock(singleSec);
    }
    for (const arrKey of MEDIA_ARRAY_TIME_KEYS) {
      const rawArr = container[arrKey];
      if (!Array.isArray(rawArr)) continue;
      const valid = rawArr
        .map((item) => parseMediaTimeSeconds(item))
        .filter((item): item is number => item !== null);
      if (valid.length === 1 && valid[0] !== undefined) {
        return formatVideoNavClock(valid[0]);
      }
      if (valid.length === 2 && valid[0] !== undefined && valid[1] !== undefined) {
        return `${formatVideoNavClock(valid[0])}、${formatVideoNavClock(valid[1])}`;
      }
      if (valid.length > 2 && valid[0] !== undefined && valid[1] !== undefined) {
        return `${formatVideoNavClock(valid[0])}、${formatVideoNavClock(valid[1])} 等 ${valid.length} 处`;
      }
    }
    if (startSec !== null) {
      return formatVideoNavClock(startSec);
    }
  }
  return undefined;
}

function extractVideoNavQueryDetail(args: Record<string, unknown>): string | undefined {
  for (const key of ["query", "keyword", "keywords", "text"]) {
    const raw = args[key];
    if (typeof raw === "string" && raw.trim()) {
      const trimmed = raw.trim();
      return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
    }
  }
  return undefined;
}

function collectMediaClues(raw: Record<string, unknown>, args: Record<string, unknown>): {
  opText: string;
  allClues: string;
} {
  const opParts: string[] = [];
  for (const key of ["name", "type", "toolType", "tool_type", "operation", "action", "toolName", "method"]) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) {
      opParts.push(value.trim());
    }
  }
  const argParts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    argParts.push(key);
    if (typeof value === "string" && value.trim()) {
      argParts.push(value.trim());
    } else if (isPlainObject(value)) {
      for (const [subKey, subVal] of Object.entries(value)) {
        argParts.push(subKey);
        if (typeof subVal === "string" && subVal.trim()) {
          argParts.push(subVal.trim());
        }
      }
    }
  }
  return {
    opText: opParts.join(" "),
    allClues: [...opParts, ...argParts].join(" ")
  };
}

function isGeminiMediaProcessingTool(
  raw: Record<string, unknown>,
  activeCalls?: ReadonlyMap<string, ActiveMediaNavigationStep>
): boolean {
  const toolType = String(raw.toolType ?? raw.tool_type ?? "").trim().toUpperCase();
  if (toolType === "MEDIA_PROCESSING") {
    return true;
  }
  const callId = typeof raw.id === "string" ? raw.id.trim() : "";
  if (callId && activeCalls?.has(callId)) {
    return true;
  }
  const descriptors = [raw.name, raw.type, raw.toolType, raw.tool_type, raw.operation, raw.action]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");
  return MEDIA_PROCESSING_HINT_RE.test(descriptors);
}

function videoNavigationPhaseLabel(phase: VideoNavigationPhase, status: "running" | "done"): string {
  if (phase === "transcript") {
    return status === "running" ? "正在检视字幕" : "已检视字幕";
  }
  if (phase === "frames") {
    return status === "running" ? "正在加载画面片段" : "已加载画面片段";
  }
  return status === "running" ? "正在浏览视频内容" : "已浏览视频内容";
}

function resolveVideoNavigationPhase(raw: Record<string, unknown>, args: Record<string, unknown>): VideoNavigationPhase {
  const { opText, allClues } = collectMediaClues(raw, args);
  if (TRANSCRIPT_PHASE_RE.test(allClues) && !FRAMES_EXPLICIT_OP_RE.test(opText)) {
    return "transcript";
  }
  if (FRAMES_PHASE_RE.test(allClues)) {
    return "frames";
  }
  if (SEARCH_PHASE_RE.test(allClues)) {
    return "transcript";
  }
  return "general";
}

function parseGeminiMediaToolCall(
  raw: Record<string, unknown>,
  nextSeq: () => number,
  activeCalls: Map<string, ActiveMediaNavigationStep>
): StreamVideoNavigationEvent | null {
  if (!isGeminiMediaProcessingTool(raw, activeCalls)) {
    return null;
  }
  const args = isPlainObject(raw.args) ? raw.args : {};
  const callId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `media_nav_${nextSeq()}`;
  const phase = resolveVideoNavigationPhase(raw, args);
  const timeDetail = extractVideoNavTimeDetail(args);
  const detail = timeDetail ?? (phase === "transcript" ? extractVideoNavQueryDetail(args) : undefined);
  activeCalls.set(callId, { callId, phase, ...(detail !== undefined ? { detail } : {}) });
  return {
    type: "video-navigation",
    status: "running",
    callId,
    phase,
    label: videoNavigationPhaseLabel(phase, "running"),
    ...(detail !== undefined ? { detail } : {})
  };
}

function parseGeminiMediaToolResponse(
  raw: Record<string, unknown>,
  activeCalls: Map<string, ActiveMediaNavigationStep>
): StreamVideoNavigationEvent | null {
  if (!isGeminiMediaProcessingTool(raw, activeCalls)) {
    return null;
  }
  const rawId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
  let matched: ActiveMediaNavigationStep | undefined;
  if (rawId) {
    matched = activeCalls.get(rawId);
    if (matched) {
      activeCalls.delete(rawId);
    }
  } else if (activeCalls.size > 0) {
    const entries = [...activeCalls.values()];
    matched = entries[entries.length - 1];
    if (matched) {
      activeCalls.delete(matched.callId);
    }
  }
  const responseObj = isPlainObject(raw.response) ? raw.response : {};
  const phase = matched?.phase ?? resolveVideoNavigationPhase(raw, responseObj);
  const detail = matched?.detail ?? extractVideoNavTimeDetail(responseObj);
  const callId = matched?.callId ?? (rawId || undefined);
  return {
    type: "video-navigation",
    status: "done",
    ...(callId !== undefined ? { callId } : {}),
    phase,
    label: videoNavigationPhaseLabel(phase, "done"),
    ...(detail !== undefined ? { detail } : {})
  };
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
  const activeMediaNavCalls = new Map<string, ActiveMediaNavigationStep>();
  let mediaNavSeq = 0;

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
            const serverToolCall = isPlainObject(part.toolCall)
              ? part.toolCall
              : isPlainObject(part.tool_call)
                ? part.tool_call
                : null;
            const serverToolResponse = isPlainObject(part.toolResponse)
              ? part.toolResponse
              : isPlainObject(part.tool_response)
                ? part.tool_response
                : null;
            if (part.thought === true) {
              if (typeof part.text === "string" && part.text) {
                ctx.onEvent?.({ type: "reasoning", data: part.text });
              }
            } else if (serverToolCall) {
              const navEvent = parseGeminiMediaToolCall(
                serverToolCall,
                () => {
                  mediaNavSeq += 1;
                  return mediaNavSeq;
                },
                activeMediaNavCalls
              );
              if (navEvent) {
                ctx.onEvent?.(navEvent);
              }
            } else if (serverToolResponse) {
              const navEvent = parseGeminiMediaToolResponse(serverToolResponse, activeMediaNavCalls);
              if (navEvent) {
                ctx.onEvent?.(navEvent);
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
        if (
          isPlainObject(part.toolCall) ||
          isPlainObject(part.tool_call) ||
          isPlainObject(part.toolResponse) ||
          isPlainObject(part.tool_response)
        ) {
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

export async function listGeminiModels({ baseUrl, apiKey, fetchImpl, http }: ListModelsInput): Promise<ListModelsResult> {
  const modelsBaseUrl = String(baseUrl || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1beta$/i, "")
    .replace(/\/v1$/i, "");
  const headers: Record<string, string> = { Accept: "application/json", ...geminiAdapter.authHeaders(apiKey) };
  if (!http && !fetchImpl) {
    throw new Error("listModels 缺少网络传输实现（请提供 http 或 fetchImpl）");
  }
  const models: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const url = `${modelsBaseUrl}/v1beta/models${pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ""}`;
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
  consumes: [],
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
