import type { HttpStreamPort, HttpStreamResponse } from "../ports/http-stream.js";
import type {
  ChatMessage,
  ChatToolCall,
  ChatUsage,
  NativeVideoMediaResolution,
  StreamChatEvent,
  ThinkingBlock
} from "./types.js";
import type { ThinkingWireOutput } from "./thinking-wire-map.js";
import type { ThinkingLevel } from "./thinking-levels.js";
import type { NativeWebSearchConfig, NativeWebSearchResult } from "./native-web-search.js";

export type { NativeWebSearchConfig, NativeWebSearchResult } from "./native-web-search.js";

export { isAiProtocol, PROTOCOL_OPTIONS, type AiProtocol } from "./protocol-vocab.js";
import { isAiProtocol, type AiProtocol } from "./protocol-vocab.js";

export type { CompatQuirk } from "./compat-vocab.js";
import type { CompatQuirk } from "./compat-vocab.js";

export interface ChatToolDefinition {
  type: "function";
  execution?: "client" | "server";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ProtocolCapabilities {
  tools: boolean;
  thinkingProfiles: boolean;
  unsupported: Record<string, string>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  thinkingWire: ThinkingWireOutput;
  maxTokens?: number | null;
  temperature?: number;
  tools?: ChatToolDefinition[];
  nativeWebSearch?: NativeWebSearchConfig;
  mediaResolution?: NativeVideoMediaResolution;
}

export interface DrainResult {
  responseItems?: Record<string, unknown>[];
  content: string;
  toolCalls: ChatToolCall[];
  finishReason: string | null;
  usage?: ChatUsage;
  thoughtSignature?: string;
  thinkingBlocks?: ThinkingBlock[];
  nativeSearch?: NativeWebSearchResult;
}

export interface DrainContext {
  onToolProgress?: () => void;
  signal?: AbortSignal | null;
  onEvent?: (event: StreamChatEvent) => void;
}

export interface ListModelsInput {
  baseUrl: string;
  apiKey?: string;
  http: HttpStreamPort;
}

export type ListModelsResult =
  | { ok: true; models: string[]; modelThinkingLevels?: Record<string, ThinkingLevel[]> }
  | { ok: false; error: string };

export interface ProtocolAdapter {
  readonly protocol: AiProtocol;

  readonly defaultMaxTokens?: number;

  readonly capabilities: ProtocolCapabilities;
  readonly consumes: readonly CompatQuirk[];

  endpoint(baseUrl: string, options?: { model?: string; stream?: boolean }): string;

  authHeaders(apiKey: string | undefined): Record<string, string>;

  buildBody(request: ChatRequest): Record<string, unknown>;

  extractErrorDetail(bodyText: string): string;

  drainStream(response: HttpStreamResponse, ctx: DrainContext): Promise<DrainResult>;

  parseResponse(json: unknown): DrainResult;

  listModels(input: ListModelsInput): Promise<ListModelsResult>;
}

import { openaiAdapter } from "./adapters/openai.js";
import { responsesAdapter } from "./adapters/responses.js";
import { anthropicAdapter } from "./adapters/anthropic.js";
import { geminiAdapter } from "./adapters/gemini.js";

export const PROTOCOL_ADAPTERS: Record<AiProtocol, ProtocolAdapter> = {
  openai: openaiAdapter,
  "openai-responses": responsesAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter
};

export function resolveAdapter(protocol: unknown): ProtocolAdapter {
  if (isAiProtocol(protocol)) {
    return PROTOCOL_ADAPTERS[protocol];
  }
  return PROTOCOL_ADAPTERS.openai;
}

