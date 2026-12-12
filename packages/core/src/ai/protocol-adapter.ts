import type { HttpStreamPort } from "../ports/http-stream.js";
import type { ProviderHttpResponseLike } from "../settings/provider-http-shared.js";
import type {
  ChatMessage,
  ChatToolCall,
  ChatUsage,
  NativeVideoMediaResolution,
  StreamChatEvent,
  ThinkingBlock
} from "./types.js";
import type { ThinkingWireOutput } from "./thinking-wire-map.js";
import type { NativeWebSearchConfig, NativeWebSearchResult } from "./native-web-search.js";

export type { NativeWebSearchConfig, NativeWebSearchResult } from "./native-web-search.js";

export { isAiProtocol, type AiProtocol } from "./protocol-vocab.js";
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
  content: string;
  toolCalls: ChatToolCall[];
  finishReason: string | null;
  usage?: ChatUsage;
  thoughtSignature?: string;
  thinkingBlocks?: ThinkingBlock[];
  nativeSearch?: NativeWebSearchResult;
}

export interface DrainContext {
  signal?: AbortSignal | null;
  onEvent?: (event: StreamChatEvent) => void;
}

export type ModelListResponseLike = Pick<ProviderHttpResponseLike, "ok" | "status" | "text" | "json">;

export interface ModelListFetchInit {
  method?: string;
  headers?: Record<string, string>;
}

export type ModelListFetchImpl = (
  input: string,
  init?: ModelListFetchInit
) => Promise<ModelListResponseLike>;

export interface ListModelsInput {
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: ModelListFetchImpl;
  http?: HttpStreamPort;
}

export type ListModelsResult =
  | { ok: true; models: string[] }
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

  drainStream(response: ProviderHttpResponseLike, ctx: DrainContext): Promise<DrainResult>;

  parseResponse(json: unknown): DrainResult;

  listModels(input: ListModelsInput): Promise<ListModelsResult>;
}

import { openaiAdapter } from "./adapters/openai.js";
import { anthropicAdapter } from "./adapters/anthropic.js";
import { geminiAdapter } from "./adapters/gemini.js";

export const PROTOCOL_ADAPTERS: Record<AiProtocol, ProtocolAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter
};

export function resolveAdapter(protocol: unknown): ProtocolAdapter {
  if (isAiProtocol(protocol)) {
    return PROTOCOL_ADAPTERS[protocol];
  }
  return PROTOCOL_ADAPTERS.openai;
}

export const PROTOCOL_OPTIONS: ReadonlyArray<{ value: AiProtocol; label: string }> = [
  { value: "openai", label: "OpenAI Chat Completions" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "gemini", label: "Gemini GenerateContent" }
];

