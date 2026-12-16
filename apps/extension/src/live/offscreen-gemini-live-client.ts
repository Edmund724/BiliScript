import {
  DEFAULT_LIVE_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_LIVE_OVERVIEW_TOOL_TIMEOUT_MS,
  DEFAULT_LIVE_PAGE_TOOL_TIMEOUT_MS,
  OffscreenLiveSessionRuntime,
  type LiveSessionClientState,
  type LiveWireProtocolAdapter,
  type LiveWireRuntimeCallbacks,
  type LiveWireSocketOpenContext,
  type LiveWireTransport,
  type OffscreenLiveSessionRuntimeOptions
} from "./offscreen-live-session-runtime.js";
import {
  DEFAULT_GEMINI_LIVE_WS_URL,
  buildVideoInstructions,
  decodeBase64Bytes,
  isLiveRoomContext,
  type MossLiveClientAction,
  type MossLiveDelegationRequest,
  type MossLiveSessionContext
} from "./moss-live-protocol.js";

export type GeminiLiveClientState = LiveSessionClientState;

export const DEFAULT_GEMINI_LIVE_MODEL = "gemini-3.8-live";
export const GEMINI_LIVE_TURN_COVERAGE = "TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO" as const;
export const DEFAULT_GEMINI_HANDSHAKE_TIMEOUT_MS = DEFAULT_LIVE_HANDSHAKE_TIMEOUT_MS;
export const DEFAULT_GEMINI_OVERVIEW_TOOL_TIMEOUT_MS = DEFAULT_LIVE_OVERVIEW_TOOL_TIMEOUT_MS;
export const DEFAULT_GEMINI_PAGE_TOOL_TIMEOUT_MS = DEFAULT_LIVE_PAGE_TOOL_TIMEOUT_MS;

const liveDecoder = new TextDecoder();

const GEMINI_LIVE_VIDEO_TASK_PARAMETERS = {
  type: "OBJECT",
  properties: {
    scope: {
      type: "STRING",
      enum: ["full", "time_range", "query"],
      description: "full：总结全片；time_range：总结指定时间段；query：检索全片字幕并回答特定问题。"
    },
    query: {
      type: "STRING",
      description: "用户关注的具体问题或主题；scope 为 query 时必填。"
    },
    start_sec: {
      type: "NUMBER",
      description: "时间段起始秒数；scope 为 time_range 时使用。"
    },
    end_sec: {
      type: "NUMBER",
      description: "时间段结束秒数；scope 为 time_range 时使用。"
    }
  },
  required: ["scope"]
} as const;

export const GEMINI_LIVE_PAGE_FUNCTION_DECLARATIONS = [
  {
    name: "control_bilibili_player",
    description:
      "控制当前 B 站视频播放器（精确跳转 seek、相对快进/快退 seekBy、暂停 pause、播放 play、调整倍速 rate、调整视频音量或静音 volume；仅控制视频播放器音量，不影响伴看 AI 语音音量）。仅在用户明确要求控制播放时调用。",
    parameters: {
      type: "OBJECT",
      properties: {
        command: {
          type: "STRING",
          enum: ["seek", "seekBy", "pause", "play", "rate", "volume"],
          description: "播放器控制动作：seek（精确跳转到指定秒数）、seekBy（按相对秒数快进/快退）、pause（暂停）、play（播放）、rate（倍速）、volume（视频音量/静音）。"
        },
        time: {
          type: "NUMBER",
          description: "跳转目标秒数（仅 command 为 seek 时必填；超出 [0, 视频时长] 时自动钳制）。"
        },
        offset: {
          type: "NUMBER",
          description: "相对时间偏移秒数（仅 command 为 seekBy 时必填；正数快进、负数快退，如 15 或 -15）。"
        },
        rate: {
          type: "NUMBER",
          description: "播放倍速（仅 command 为 rate 时必填，合法区间 0.5–4.0）。"
        },
        volume: {
          type: "NUMBER",
          description: "视频音量百分比（0–100，仅 command 为 volume 时使用；不能与 delta 同时传入）。"
        },
        delta: {
          type: "NUMBER",
          description: "相对音量变化量（-100 到 100，如 -15 降低 15%、15 提高 15%，仅 command 为 volume 时使用；不能与 volume 同时传入）。"
        },
        muted: {
          type: "BOOLEAN",
          description: "是否静音视频播放器（true 静音，false 取消静音，仅 command 为 volume 时使用）。"
        }
      },
      required: ["command"]
    }
  },
  {
    name: "get_subtitles_around_time",
    description: "读取当前视频指定秒数（不传则为当前播放位置）前后的字幕片段。",
    parameters: {
      type: "OBJECT",
      properties: {
        current_time: {
          type: "NUMBER",
          description: "中心时间点（秒），不传则取当前播放器进度。"
        },
        before_seconds: {
          type: "NUMBER",
          description: "向前读取的秒数窗口（默认 30，范围 1–300）。"
        },
        after_seconds: {
          type: "NUMBER",
          description: "向后读取的秒数窗口（默认 30，范围 1–300）。"
        }
      }
    }
  },
  {
    name: "summarize_video",
    description:
      "在后台总结当前视频全片或指定时间段，梳理核心观点、内容脉络与关键细节。常规脉络请直接根据上下文概览或章节骨架秒答；仅在概览未就绪或需要按时间段深入总结时调用，完成后会自动播报结果。",
    parameters: GEMINI_LIVE_VIDEO_TASK_PARAMETERS
  },
  {
    name: "analyze_video_transcript",
    description:
      "在后台检索并深入分析当前视频全片字幕，回答需要跨片段查证的具体台词与细节问题。常规脉络请直接根据上下文概览或章节骨架秒答；仅在用户追问具体某段原话细节需跨片查证时调用，完成后会自动播报结果。",
    parameters: GEMINI_LIVE_VIDEO_TASK_PARAMETERS
  }
] as const;

export const GEMINI_LIVE_WEB_SEARCH_DECLARATION = {
  name: "web_search",
  description:
    "当问题涉及视频字幕与画面之外的最新资讯、背景事实或外部信息时，调用联网搜索查证。",
  parameters: {
    type: "OBJECT",
    properties: {
      query: {
        type: "STRING",
        description: "联网搜索查询词。"
      }
    },
    required: ["query"]
  }
} as const;

export type GeminiFunctionResponseScheduling = "SILENT" | "WHEN_IDLE";

export function supportsGeminiNonBlockingTools(model?: string | null): boolean {
  const raw = typeof model === "string" ? model.trim() : "";
  const normalized = (raw || DEFAULT_GEMINI_LIVE_MODEL).replace(/^models\//i, "").toLowerCase();
  return normalized !== "gemini-3.1" && !normalized.startsWith("gemini-3.1-");
}

export function supportsGeminiClientContentMidSession(model?: string | null): boolean {
  const raw = typeof model === "string" ? model.trim() : "";
  const normalized = (raw || DEFAULT_GEMINI_LIVE_MODEL).replace(/^models\//i, "").toLowerCase();
  return normalized !== "gemini-3.1" && !normalized.startsWith("gemini-3.1-");
}

export function resolveGeminiToolResponseScheduling(
  toolName: string,
  model?: string | null
): GeminiFunctionResponseScheduling | undefined {
  if (!supportsGeminiNonBlockingTools(model)) return undefined;
  if (toolName === "control_bilibili_player") return "SILENT";
  return "WHEN_IDLE";
}

export interface GeminiFunctionDeclarationDto {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly behavior?: "NON_BLOCKING";
}

export type GeminiSetupToolDto =
  | { googleSearch: Record<string, never> }
  | { functionDeclarations: GeminiFunctionDeclarationDto[] };

export interface GeminiSetupClientMessage {
  setup: {
    model: string;
    generationConfig: { responseModalities: ["AUDIO"] };
    realtimeInputConfig: { turnCoverage: typeof GEMINI_LIVE_TURN_COVERAGE };
    systemInstruction: { parts: Array<{ text: string }> };
    tools: GeminiSetupToolDto[];
    inputAudioTranscription: Record<string, never>;
    outputAudioTranscription: Record<string, never>;
    sessionResumption: { handle?: string };
  };
}

export type GeminiRealtimeInputClientMessage =
  | { realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000"; data: string } } }
  | { realtimeInput: { video: { mimeType: "image/jpeg"; data: string } } }
  | { realtimeInput: { text: string } }
  | { realtimeInput: { audioStreamEnd: true } };

export interface GeminiClientContentClientMessage {
  clientContent: {
    turns: Array<{ role: "user"; parts: Array<{ text: string }> }>;
    turnComplete: true;
  };
}

export interface GeminiToolResponsePayloadDto {
  result?: unknown;
  factText?: string;
  spokenBriefing?: string;
  error?: string;
}

export interface GeminiFunctionResponseDto {
  id: string;
  name: string;
  response: GeminiToolResponsePayloadDto;
  scheduling?: GeminiFunctionResponseScheduling;
}

export interface GeminiToolResponseClientMessage {
  toolResponse: {
    functionResponses: GeminiFunctionResponseDto[];
  };
}

export type GeminiLiveClientMessage =
  | GeminiSetupClientMessage
  | GeminiRealtimeInputClientMessage
  | GeminiClientContentClientMessage
  | GeminiToolResponseClientMessage;

export interface GeminiSessionResumptionUpdateDto {
  resumable?: boolean;
  newHandle?: string;
  [key: string]: unknown;
}

export interface GeminiTranscriptionDto {
  text?: string;
  [key: string]: unknown;
}

export interface GeminiInlineDataDto {
  mimeType?: string;
  data?: string;
  [key: string]: unknown;
}

export interface GeminiModelTurnPartDto {
  inlineData?: GeminiInlineDataDto;
  [key: string]: unknown;
}

export interface GeminiModelTurnDto {
  parts?: GeminiModelTurnPartDto[];
  [key: string]: unknown;
}

export interface GeminiServerContentDto {
  interimInputTranscription?: GeminiTranscriptionDto;
  inputTranscription?: GeminiTranscriptionDto;
  outputTranscription?: GeminiTranscriptionDto;
  modelTurn?: GeminiModelTurnDto;
  interrupted?: boolean;
  turnComplete?: boolean;
  interactionStatus?: string;
  [key: string]: unknown;
}

export interface GeminiFunctionCallDto {
  id?: string;
  name?: string;
  args?: unknown;
  [key: string]: unknown;
}

export interface GeminiToolCallDto {
  functionCalls?: GeminiFunctionCallDto[];
  [key: string]: unknown;
}

export interface GeminiToolCallCancellationDto {
  ids?: string[];
  [key: string]: unknown;
}

export interface GeminiServerMessageDto {
  error?: unknown;
  sessionResumptionUpdate?: GeminiSessionResumptionUpdateDto;
  setupComplete?: unknown;
  serverContent?: GeminiServerContentDto;
  toolCall?: GeminiToolCallDto;
  toolCallCancellation?: GeminiToolCallCancellationDto;
  [key: string]: unknown;
}

function withGeminiToolBehavior<T extends GeminiFunctionDeclarationDto>(
  declarations: readonly T[],
  nonBlocking: boolean
): Array<T & { behavior?: "NON_BLOCKING" }> {
  return declarations.map((decl) =>
    nonBlocking ? { ...decl, behavior: "NON_BLOCKING" as const } : { ...decl }
  );
}

export function buildGeminiSetupTools(
  liveGeminiNativeSearch: boolean,
  context?: MossLiveSessionContext | null,
  model: string = DEFAULT_GEMINI_LIVE_MODEL
): GeminiSetupToolDto[] {
  const nonBlocking = supportsGeminiNonBlockingTools(model);
  if (isLiveRoomContext(context)) {
    return liveGeminiNativeSearch
      ? [{ googleSearch: {} }]
      : [{ functionDeclarations: withGeminiToolBehavior([GEMINI_LIVE_WEB_SEARCH_DECLARATION], nonBlocking) }];
  }
  if (liveGeminiNativeSearch) {
    return [
      { googleSearch: {} },
      { functionDeclarations: withGeminiToolBehavior(GEMINI_LIVE_PAGE_FUNCTION_DECLARATIONS, nonBlocking) }
    ];
  }
  return [
    {
      functionDeclarations: withGeminiToolBehavior(
        [...GEMINI_LIVE_PAGE_FUNCTION_DECLARATIONS, GEMINI_LIVE_WEB_SEARCH_DECLARATION],
        nonBlocking
      )
    }
  ];
}

export interface GeminiLiveClientOptions extends OffscreenLiveSessionRuntimeOptions {
  model?: string;
  liveGeminiNativeSearch?: boolean;
}

interface GeminiTurn {
  runId: string;
  turnId: string;
  inputText: string;
  interimInputText: string;
  outputText: string;
  inputDone: boolean;
  outputDone: boolean;
  hasOutput: boolean;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isObjectRecord(value) ? value : null;
}

function readErrorMessage(raw: Record<string, unknown>): string | null {
  if (raw.error === undefined) return null;
  if (typeof raw.error === "string") return raw.error;
  const error = asRecord(raw.error);
  return typeof error?.message === "string" && error.message
    ? error.message
    : "Gemini Live 会话发生未知错误";
}

function parseGeminiTranscriptionDto(raw: unknown): GeminiTranscriptionDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { text, ...rest } = obj;
  return {
    ...rest,
    ...(typeof text === "string" ? { text } : {})
  };
}

function parseGeminiInlineDataDto(raw: unknown): GeminiInlineDataDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { mimeType, data, ...rest } = obj;
  return {
    ...rest,
    ...(typeof mimeType === "string" ? { mimeType } : {}),
    ...(typeof data === "string" ? { data } : {})
  };
}

function parseGeminiModelTurnPartDto(raw: unknown): GeminiModelTurnPartDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { inlineData: rawInlineData, ...rest } = obj;
  const inlineData = parseGeminiInlineDataDto(rawInlineData);
  return {
    ...rest,
    ...(inlineData !== undefined ? { inlineData } : {})
  };
}

function parseGeminiModelTurnDto(raw: unknown): GeminiModelTurnDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { parts: rawParts, ...rest } = obj;
  const parts = Array.isArray(rawParts)
    ? rawParts
        .map(parseGeminiModelTurnPartDto)
        .filter((part): part is GeminiModelTurnPartDto => part !== undefined)
    : undefined;
  return {
    ...rest,
    ...(parts !== undefined ? { parts } : {})
  };
}

function parseGeminiServerContentDto(raw: unknown): GeminiServerContentDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const {
    interimInputTranscription: rawInterim,
    inputTranscription: rawInput,
    outputTranscription: rawOutput,
    modelTurn: rawModelTurn,
    interrupted,
    turnComplete,
    interactionStatus,
    ...rest
  } = obj;
  const interimInputTranscription = parseGeminiTranscriptionDto(rawInterim);
  const inputTranscription = parseGeminiTranscriptionDto(rawInput);
  const outputTranscription = parseGeminiTranscriptionDto(rawOutput);
  const modelTurn = parseGeminiModelTurnDto(rawModelTurn);
  return {
    ...rest,
    ...(interimInputTranscription !== undefined ? { interimInputTranscription } : {}),
    ...(inputTranscription !== undefined ? { inputTranscription } : {}),
    ...(outputTranscription !== undefined ? { outputTranscription } : {}),
    ...(modelTurn !== undefined ? { modelTurn } : {}),
    ...(typeof interrupted === "boolean" ? { interrupted } : {}),
    ...(typeof turnComplete === "boolean" ? { turnComplete } : {}),
    ...(typeof interactionStatus === "string" ? { interactionStatus } : {})
  };
}

function parseGeminiFunctionCallDto(raw: unknown): GeminiFunctionCallDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { id, name, args, ...rest } = obj;
  return {
    ...rest,
    ...(typeof id === "string" ? { id } : {}),
    ...(typeof name === "string" ? { name } : {}),
    ...(args !== undefined ? { args } : {})
  };
}

function parseGeminiToolCallDto(raw: unknown): GeminiToolCallDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { functionCalls: rawCalls, ...rest } = obj;
  const functionCalls = Array.isArray(rawCalls)
    ? rawCalls
        .map(parseGeminiFunctionCallDto)
        .filter((item): item is GeminiFunctionCallDto => item !== undefined)
    : undefined;
  return {
    ...rest,
    ...(functionCalls !== undefined ? { functionCalls } : {})
  };
}

function parseGeminiToolCallCancellationDto(raw: unknown): GeminiToolCallCancellationDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { ids: rawIds, ...rest } = obj;
  const ids = Array.isArray(rawIds)
    ? rawIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : undefined;
  return {
    ...rest,
    ...(ids !== undefined ? { ids } : {})
  };
}

function parseGeminiSessionResumptionUpdateDto(
  raw: unknown
): GeminiSessionResumptionUpdateDto | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const { resumable, newHandle, ...rest } = obj;
  return {
    ...rest,
    ...(typeof resumable === "boolean" ? { resumable } : {}),
    ...(typeof newHandle === "string" ? { newHandle } : {})
  };
}

export function parseGeminiServerMessage(raw: Record<string, unknown>): GeminiServerMessageDto {
  const {
    sessionResumptionUpdate: rawResumption,
    serverContent: rawServerContent,
    toolCall: rawToolCall,
    toolCallCancellation: rawCancellation,
    ...rest
  } = raw;
  const sessionResumptionUpdate = parseGeminiSessionResumptionUpdateDto(rawResumption);
  const serverContent = parseGeminiServerContentDto(rawServerContent);
  const toolCall = parseGeminiToolCallDto(rawToolCall);
  const toolCallCancellation = parseGeminiToolCallCancellationDto(rawCancellation);
  return {
    ...rest,
    ...(sessionResumptionUpdate !== undefined ? { sessionResumptionUpdate } : {}),
    ...(serverContent !== undefined ? { serverContent } : {}),
    ...(toolCall !== undefined ? { toolCall } : {}),
    ...(toolCallCancellation !== undefined ? { toolCallCancellation } : {})
  };
}

function sendGeminiClientMessage(
  transport: Pick<LiveWireTransport, "sendJson">,
  payload: GeminiLiveClientMessage
): boolean {
  return transport.sendJson(payload);
}

function extractGeminiSearchQuery(args: unknown): string {
  if (typeof args === "string") {
    try {
      const parsed = asRecord(JSON.parse(args));
      return typeof parsed?.query === "string" ? parsed.query.trim() : "";
    } catch {
      return "";
    }
  }
  const record = asRecord(args);
  return typeof record?.query === "string" ? record.query.trim() : "";
}

function readGeminiArgs(args: unknown): Record<string, unknown> {
  if (typeof args === "string") {
    try {
      return asRecord(JSON.parse(args)) ?? {};
    } catch {
      return {};
    }
  }
  return asRecord(args) ?? {};
}

function buildGeminiVideoDelegation(
  callId: string,
  name: string,
  rawArgs: unknown
): MossLiveDelegationRequest {
  const args = readGeminiArgs(rawArgs);
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const hasTimeRange =
    typeof args.start_sec === "number" || typeof args.end_sec === "number";
  const requestedScope = args.scope;
  const scope: "full" | "time_range" | "query" =
    requestedScope === "full" || requestedScope === "time_range" || requestedScope === "query"
      ? requestedScope
      : name === "analyze_video_transcript" || query
        ? "query"
        : hasTimeRange
          ? "time_range"
          : "full";
  const baseObjective = scope === "query"
    ? "检索当前视频全片字幕并回答用户关注的问题"
    : scope === "time_range"
      ? "总结当前视频指定时间段的内容，梳理核心观点与关键细节"
      : name === "analyze_video_transcript"
        ? "深入分析当前视频全片字幕，梳理核心观点与关键细节"
        : "总结当前视频全片内容，梳理核心观点与内容脉络";
  const objective = query ? `${baseObjective}：${query}` : baseObjective;
  const startSec = typeof args.start_sec === "number" ? args.start_sec : undefined;
  const endSec = typeof args.end_sec === "number" ? args.end_sec : undefined;
  return {
    delegationId: callId,
    objective,
    context: [],
    scope,
    ...(scope === "time_range" && (startSec !== undefined || endSec !== undefined)
      ? {
          timeRange: {
            ...(startSec !== undefined ? { startSec } : {}),
            ...(endSec !== undefined ? { endSec } : {})
          }
        }
      : {})
  };
}

export class GeminiWireAdapter implements LiveWireProtocolAdapter {
  readonly defaultWsUrl = DEFAULT_GEMINI_LIVE_WS_URL;
  readonly handshakeTimeoutMessage =
    "Gemini Live 握手超时：未在规定时间内收到 setupComplete";
  readonly audioSampleRate = 24000;
  readonly enablePlaybackReceipts = false;
  readonly reconnectOnIdentityChange = true;

  private model: string;
  private liveGeminiNativeSearch: boolean;
  private runId = "";
  private turnCounter = 0;
  private toolCallCounter = 0;
  private audioChunkCounter = 0;
  private currentTurn: GeminiTurn | null = null;
  private discardOutputUntilInput = false;
  private awaitingInterruptedTurnSeal = false;
  private pendingBargeInServerAck = false;
  private readonly activeVideoTaskCalls = new Map<string, string>();
  private readonly pendingSyncVideoTaskFacts = new Map<string, string>();
  private delegationVideoKey = "";

  constructor(options: { model?: string; liveGeminiNativeSearch?: boolean } = {}) {
    this.model = options.model || DEFAULT_GEMINI_LIVE_MODEL;
    this.liveGeminiNativeSearch = Boolean(options.liveGeminiNativeSearch ?? false);
  }

  onStartAction(msg: Extract<MossLiveClientAction, { action: "start" }>): void {
    if (msg.model !== undefined) {
      this.model = msg.model || DEFAULT_GEMINI_LIVE_MODEL;
    }
    if (msg.liveGeminiNativeSearch !== undefined) {
      this.liveGeminiNativeSearch = Boolean(msg.liveGeminiNativeSearch);
    }
  }

  onConnectReset(generation: number): void {
    this.currentTurn = null;
    this.discardOutputUntilInput = false;
    this.awaitingInterruptedTurnSeal = false;
    this.pendingBargeInServerAck = false;
    this.turnCounter = 0;
    this.toolCallCounter = 0;
    this.audioChunkCounter = 0;
    this.activeVideoTaskCalls.clear();
    this.pendingSyncVideoTaskFacts.clear();
    this.runId = `gemini-live-${generation}`;
  }

  onResetPlayback(): void {
    this.currentTurn = null;
    this.awaitingInterruptedTurnSeal = false;
    this.pendingBargeInServerAck = false;
    this.activeVideoTaskCalls.clear();
    this.pendingSyncVideoTaskFacts.clear();
  }

  onSocketOpen(context: LiveWireSocketOpenContext): void {
    const videoContext = context.videoContext;
    this.delegationVideoKey = videoContext?.kind === "video"
      ? `${videoContext.bvid}:${videoContext.cid}:${videoContext.pageIndex}`
      : "";
    context.markContextSent(context.videoContext);
    const setupMessage: GeminiSetupClientMessage = {
      setup: {
        model: `models/${this.model.replace(/^models\//, "")}`,
        generationConfig: { responseModalities: ["AUDIO"] },
        realtimeInputConfig: {
          turnCoverage: GEMINI_LIVE_TURN_COVERAGE
        },
        systemInstruction: {
          parts: [{ text: buildVideoInstructions(context.videoContext) }]
        },
        tools: buildGeminiSetupTools(this.liveGeminiNativeSearch, context.videoContext, this.model),
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: context.sessionId ? { handle: context.sessionId } : {}
      }
    };
    context.sendJson(setupMessage);
  }

  async handleIncomingData(data: unknown, callbacks: LiveWireRuntimeCallbacks): Promise<void> {
    if (!callbacks.isCurrent()) return;
    let text = "";
    try {
      if (typeof data === "string") {
        text = data;
      } else if (data instanceof ArrayBuffer) {
        text = liveDecoder.decode(data);
      } else if (ArrayBuffer.isView(data)) {
        text = liveDecoder.decode(
          new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        );
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        text = liveDecoder.decode(await data.arrayBuffer());
      } else {
        return;
      }
      if (!callbacks.isCurrent()) return;
      this.handleServerMessage(JSON.parse(text), callbacks);
    } catch {
      return;
    }
  }

  private handleServerMessage(rawMessage: unknown, callbacks: LiveWireRuntimeCallbacks): void {
    if (!callbacks.isCurrent()) return;
    const raw = asRecord(rawMessage);
    if (!raw) return;

    const error = readErrorMessage(raw);
    if (error !== null) {
      callbacks.failOrReconnectOnServerError(error);
      return;
    }

    const message = parseGeminiServerMessage(raw);
    const resumption = message.sessionResumptionUpdate;
    if (resumption) {
      const resumable = resumption.resumable === true;
      const newHandle = resumption.newHandle ? resumption.newHandle.trim() : "";
      if (resumable && newHandle) {
        callbacks.updateSessionHandle(newHandle);
      }
    }

    if (message.setupComplete !== undefined) {
      if (callbacks.getState() !== "connecting") return;
      callbacks.completeHandshake();
      return;
    }

    if (callbacks.getState() !== "connected") return;

    if (message.serverContent) {
      this.handleServerContent(message.serverContent, callbacks);
    }
    if (message.toolCall) {
      this.handleToolCall(message.toolCall, callbacks);
    }
    if (message.toolCallCancellation) {
      this.handleToolCallCancellation(message.toolCallCancellation, callbacks);
    }
  }

  private getOrCreateTurn(
    kind: "input" | "output",
    callbacks: LiveWireRuntimeCallbacks
  ): GeminiTurn | null {
    if (!this.currentTurn && kind === "output" && this.discardOutputUntilInput) return null;
    if (kind === "input" && this.currentTurn?.hasOutput) {
      this.finishCompletedTurn(callbacks);
    }
    if (!this.currentTurn) {
      if (kind === "input") {
        this.discardOutputUntilInput = false;
      }
      this.currentTurn = {
        runId: this.runId,
        turnId: `turn-${++this.turnCounter}`,
        inputText: "",
        interimInputText: "",
        outputText: "",
        inputDone: false,
        outputDone: false,
        hasOutput: false
      };
    }
    return this.currentTurn;
  }

  private handleServerContent(
    content: GeminiServerContentDto,
    callbacks: LiveWireRuntimeCallbacks
  ): void {
    const interimInput = content.interimInputTranscription;
    if (interimInput?.text) {
      const turn = this.getOrCreateTurn("input", callbacks);
      if (turn) {
        turn.interimInputText = interimInput.text;
        callbacks.emitTranscript({
          kind: "input.updated",
          text: turn.inputText + turn.interimInputText
        });
      }
    }

    const input = content.inputTranscription;
    if (input?.text) {
      const turn = this.getOrCreateTurn("input", callbacks);
      if (turn) {
        turn.inputText += input.text;
        turn.interimInputText = "";
        callbacks.emitTranscript({ kind: "input.updated", text: turn.inputText });
      }
    }

    const output = content.outputTranscription;
    if (!this.awaitingInterruptedTurnSeal && output?.text) {
      const turn = this.getOrCreateTurn("output", callbacks);
      if (turn) {
        this.pendingBargeInServerAck = false;
        turn.hasOutput = true;
        turn.outputText += output.text;
        callbacks.emitTranscript({
          kind: "output.updated",
          text: turn.outputText,
          runId: turn.runId,
          turnId: turn.turnId
        });
      }
    }

    const modelTurn = content.modelTurn;
    if (!this.awaitingInterruptedTurnSeal && modelTurn?.parts) {
      this.handleModelTurn(modelTurn.parts, callbacks);
    }

    if (content.interrupted === true) {
      if (this.awaitingInterruptedTurnSeal || this.pendingBargeInServerAck) {
        this.cancelAllVideoTaskDelegations(callbacks);
        this.awaitingInterruptedTurnSeal = false;
        this.pendingBargeInServerAck = false;
        this.discardOutputUntilInput = !(this.currentTurn && !this.currentTurn.hasOutput);
        return;
      }
      callbacks.interrupt();
      return;
    }

    if (content.turnComplete === true) {
      const interactionStatus = content.interactionStatus ?? "";
      if (interactionStatus !== "IN_PROGRESS") {
        if (this.awaitingInterruptedTurnSeal) {
          this.awaitingInterruptedTurnSeal = false;
          this.pendingBargeInServerAck = false;
          this.discardOutputUntilInput = !(this.currentTurn && !this.currentTurn.hasOutput);
          return;
        }
        if (this.currentTurn) {
          this.finishCompletedTurn(callbacks);
        }
      }
    }
  }

  private handleModelTurn(
    parts: readonly GeminiModelTurnPartDto[],
    callbacks: LiveWireRuntimeCallbacks
  ): void {
    const turn = this.getOrCreateTurn("output", callbacks);
    if (!turn) return;
    this.pendingBargeInServerAck = false;
    turn.hasOutput = true;
    for (const part of parts) {
      const inlineData = part.inlineData;
      const mimeType = inlineData?.mimeType ?? "";
      const data = inlineData?.data ?? "";
      if (!mimeType.startsWith("audio/pcm") || !data) continue;
      const bytes = decodeBase64Bytes(data);
      if (bytes.byteLength === 0) continue;
      const chunkId = `gemini-audio-${++this.audioChunkCounter}`;
      callbacks.enqueueAudioChunk(chunkId, turn.runId, turn.turnId, bytes.buffer);
    }
  }

  private finishCompletedTurn(callbacks: LiveWireRuntimeCallbacks): void {
    const turn = this.currentTurn;
    if (!turn) return;
    this.currentTurn = null;

    const fullInputText = (turn.inputText + turn.interimInputText).trim();
    if (!turn.inputDone && fullInputText) {
      turn.inputDone = true;
      callbacks.emitTranscript({ kind: "input.done", text: fullInputText });
    }
    if (!turn.outputDone && turn.outputText) {
      turn.outputDone = true;
      callbacks.emitTranscript({
        kind: "output.done",
        text: turn.outputText,
        runId: turn.runId,
        turnId: turn.turnId
      });
    }

    callbacks.markResponseEnded(turn.runId, turn.turnId);
    callbacks.handleAudioDone({ runId: turn.runId, turnId: turn.turnId });
    callbacks.finishActiveTurn(turn.runId, turn.turnId);
    callbacks.emitTranscript({
      kind: "response.ended",
      status: "completed",
      runId: turn.runId,
      turnId: turn.turnId
    });
  }

  private cancelAllVideoTaskDelegations(callbacks: LiveWireRuntimeCallbacks): void {
    for (const callId of this.activeVideoTaskCalls.keys()) {
      callbacks.cancelDelegation(callId);
    }
    this.activeVideoTaskCalls.clear();
    this.pendingSyncVideoTaskFacts.clear();
  }

  private settleTurnTranscriptsOnInterrupt(
    turn: GeminiTurn,
    callbacks: LiveWireRuntimeCallbacks
  ): { runId: string; turnId: string } {
    const fullInputText = (turn.inputText + turn.interimInputText).trim();
    if (!turn.inputDone && fullInputText) {
      turn.inputDone = true;
      callbacks.emitTranscript({ kind: "input.done", text: fullInputText });
    }
    if (!turn.outputDone && turn.outputText) {
      turn.outputDone = true;
      callbacks.emitTranscript({
        kind: "output.done",
        text: turn.outputText,
        runId: turn.runId,
        turnId: turn.turnId
      });
    }
    return { runId: turn.runId, turnId: turn.turnId };
  }

  hasActiveOutputTurn(): boolean {
    return Boolean(this.currentTurn?.hasOutput);
  }

  onBeforeLocalBargeIn(
    callbacks: LiveWireRuntimeCallbacks
  ): { runId: string; turnId: string } | null {
    this.cancelAllVideoTaskDelegations(callbacks);
    this.pendingBargeInServerAck = true;

    const turn = this.currentTurn;
    if (turn?.hasOutput) {
      this.currentTurn = null;
      this.awaitingInterruptedTurnSeal = true;
      this.discardOutputUntilInput = true;
      return this.settleTurnTranscriptsOnInterrupt(turn, callbacks);
    }

    this.awaitingInterruptedTurnSeal = false;
    if (!turn) {
      this.discardOutputUntilInput = true;
    }
    return null;
  }

  onBeforeInterrupt(
    callbacks: LiveWireRuntimeCallbacks
  ): { runId: string; turnId: string } | null {
    this.awaitingInterruptedTurnSeal = false;
    this.pendingBargeInServerAck = false;
    this.discardOutputUntilInput = true;
    this.cancelAllVideoTaskDelegations(callbacks);
    const turn = this.currentTurn;
    if (!turn) return null;
    this.currentTurn = null;
    return this.settleTurnTranscriptsOnInterrupt(turn, callbacks);
  }

  private handleToolCall(
    toolCall: GeminiToolCallDto,
    callbacks: LiveWireRuntimeCallbacks
  ): void {
    const functionCalls = toolCall.functionCalls ?? [];
    const turnId = this.currentTurn?.turnId ?? `turn-${this.turnCounter}`;
    for (const item of functionCalls) {
      const name = item.name ? item.name.trim() : "";
      if (!name) continue;
      const callId =
        item.id && item.id.trim()
          ? item.id.trim()
          : `gemini-tool-${++this.toolCallCounter}`;
      const args = item.args ?? {};
      if (name === "summarize_video" || name === "analyze_video_transcript") {
        if (this.activeVideoTaskCalls.has(callId)) continue;
        this.activeVideoTaskCalls.set(callId, name);
        callbacks.startDelegation(buildGeminiVideoDelegation(callId, name, args));
        continue;
      }
      callbacks.startFunctionCall({
        callId,
        name,
        arguments: args,
        query: name === "web_search" ? extractGeminiSearchQuery(args) : "",
        runId: this.runId,
        turnId
      });
    }
  }

  private handleToolCallCancellation(
    cancellation: GeminiToolCallCancellationDto,
    callbacks: LiveWireRuntimeCallbacks
  ): void {
    const ids = cancellation.ids ?? [];
    for (const id of ids) {
      this.pendingSyncVideoTaskFacts.delete(id);
      if (this.activeVideoTaskCalls.delete(id)) {
        callbacks.cancelDelegation(id);
      }
    }
    if (ids.length > 0) {
      callbacks.cancelToolCallsByIds(ids);
    }
  }

  sendAudio(
    pcmBase64: string,
    _pcmBytes: Uint8Array<ArrayBuffer>,
    transport: LiveWireTransport
  ): boolean {
    return sendGeminiClientMessage(transport, {
      realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: pcmBase64 } }
    });
  }

  sendVideo(
    jpegBase64: string,
    _jpegBytes: Uint8Array<ArrayBuffer>,
    transport: LiveWireTransport
  ): boolean {
    return sendGeminiClientMessage(transport, {
      realtimeInput: { video: { mimeType: "image/jpeg", data: jpegBase64 } }
    });
  }

  sendRealtimeText(text: string, transport: LiveWireTransport): boolean {
    if (typeof text !== "string" || !text.trim()) return false;
    this.discardOutputUntilInput = false;
    this.awaitingInterruptedTurnSeal = false;
    this.pendingBargeInServerAck = false;
    this.currentTurn = null;
    return sendGeminiClientMessage(transport, {
      realtimeInput: { text }
    });
  }

  sendUserText(text: string, transport: LiveWireTransport): boolean {
    if (typeof text !== "string" || !text.trim()) return false;
    if (!supportsGeminiClientContentMidSession(this.model)) {
      return this.sendRealtimeText(text, transport);
    }
    this.discardOutputUntilInput = false;
    this.awaitingInterruptedTurnSeal = false;
    this.pendingBargeInServerAck = false;
    this.currentTurn = null;
    return sendGeminiClientMessage(transport, {
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: true
      }
    });
  }

  onMicStateChanged(
    enabled: boolean,
    previousEnabled: boolean,
    connected: boolean,
    transport: LiveWireTransport
  ): void {
    if (previousEnabled !== enabled && !enabled && connected) {
      sendGeminiClientMessage(transport, { realtimeInput: { audioStreamEnd: true } });
    }
  }

  onVideoContextUpdated(context: MossLiveSessionContext | null): void {
    const nextVideoKey = context?.kind === "video"
      ? `${context.bvid}:${context.cid}:${context.pageIndex}`
      : "";
    if (nextVideoKey !== this.delegationVideoKey) {
      this.activeVideoTaskCalls.clear();
      this.pendingSyncVideoTaskFacts.clear();
      this.delegationVideoKey = nextVideoKey;
    }
  }

  sendContextUpdate(_context: MossLiveSessionContext | null, _transport: LiveWireTransport): void {
  }

  private sendVideoTaskResponse(
    delegationId: string,
    response: GeminiToolResponsePayloadDto,
    scheduling: GeminiFunctionResponseScheduling,
    transport: LiveWireTransport
  ): boolean {
    const name = this.activeVideoTaskCalls.get(delegationId);
    if (!name) return false;
    if (scheduling === "WHEN_IDLE") this.activeVideoTaskCalls.delete(delegationId);
    return sendGeminiClientMessage(transport, {
      toolResponse: {
        functionResponses: [
          {
            id: delegationId,
            name,
            response,
            scheduling
          }
        ]
      }
    });
  }

  sendDelegationSilent(
    delegationId: string,
    content: string,
    transport: LiveWireTransport
  ): boolean {
    if (!this.activeVideoTaskCalls.has(delegationId)) return false;
    if (!supportsGeminiNonBlockingTools(this.model)) {
      const prev = this.pendingSyncVideoTaskFacts.get(delegationId);
      this.pendingSyncVideoTaskFacts.set(
        delegationId,
        prev ? `${prev}\n${content}` : content
      );
      return true;
    }
    return this.sendVideoTaskResponse(delegationId, { factText: content }, "SILENT", transport);
  }

  sendDelegationResult(
    delegationId: string,
    status: "in_progress" | "completed" | "failed",
    content: string,
    transport: LiveWireTransport
  ): boolean {
    if (status === "in_progress") return false;
    if (!supportsGeminiNonBlockingTools(this.model)) {
      const name = this.activeVideoTaskCalls.get(delegationId);
      if (!name) return false;
      this.activeVideoTaskCalls.delete(delegationId);
      const factText = this.pendingSyncVideoTaskFacts.get(delegationId);
      this.pendingSyncVideoTaskFacts.delete(delegationId);
      const response: GeminiToolResponsePayloadDto = status === "completed"
        ? { spokenBriefing: content, ...(factText ? { factText } : {}) }
        : { error: content };
      return sendGeminiClientMessage(transport, {
        toolResponse: {
          functionResponses: [
            {
              id: delegationId,
              name,
              response
            }
          ]
        }
      });
    }
    return this.sendVideoTaskResponse(
      delegationId,
      status === "completed" ? { spokenBriefing: content } : { error: content },
      "WHEN_IDLE",
      transport
    );
  }

  sendToolResponse(
    call: { callId: string; name: string },
    result: unknown,
    transport: LiveWireTransport
  ): boolean {
    const scheduling = resolveGeminiToolResponseScheduling(call.name, this.model);
    return sendGeminiClientMessage(transport, {
      toolResponse: {
        functionResponses: [
          {
            id: call.callId,
            name: call.name,
            response: { result },
            ...(scheduling ? { scheduling } : {})
          }
        ]
      }
    });
  }

  sendWebSearchResponse(
    call: { callId: string; name: string },
    outcome:
      | { ok: true; output: string }
      | { ok: false; error: string; emptyQuery?: boolean },
    transport: LiveWireTransport
  ): void {
    if (outcome.ok) {
      this.sendToolResponse(call, outcome.output, transport);
      return;
    }
    const text = outcome.emptyQuery
      ? `联网搜索失败：${outcome.error}。请明确告诉用户本次查证失败，不要编造。`
      : `联网搜索失败：${outcome.error}。请明确告诉用户本次查证失败，不要编造外部事实。`;
    this.sendToolResponse(call, text, transport);
  }
}

export class OffscreenGeminiLiveClient extends OffscreenLiveSessionRuntime {
  constructor(options: GeminiLiveClientOptions = {}) {
    super(
      new GeminiWireAdapter({
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.liveGeminiNativeSearch !== undefined
          ? { liveGeminiNativeSearch: options.liveGeminiNativeSearch }
          : {})
      }),
      options
    );
  }
}
