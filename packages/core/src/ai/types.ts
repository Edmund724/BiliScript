import type { AiProtocol } from "./protocol-adapter.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";
import type { SiteId } from "../shared/site.js";
import type { TextAttachmentPart } from "../shared/text-attachments.js";
import type { ContactSheetLayoutKind, ContactSheetMode } from "../shared/contact-sheet.js";
import type {
  HistoricalFrameRequestSpec,
  VideoFrameDetail,
  VideoFrameQualityWarning,
  VideoFrameResolution
} from "../shared/video-frame-detail.js";
import type {
  ChapterItem,
  DanmakuDigest,
  DanmakuDigestItem,
  DanmakuResult,
  DanmakuStatus,
  EvidenceCommentsStatus,
  EvidenceProvenance,
  EvidenceSubtitleSource,
  HotComment,
  HotCommentsResult,
  HotCommentsStatus,
  NoSubtitleReason,
  StaticEvidenceProvenance,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption,
  SubtitleTrack,
  VideoTagsStatus
} from "../shared/video-dto.js";

export type NativeVideoProcessingMode = "STATIC" | "AGENTIC";

export type NativeVideoMediaResolution =
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH";

export interface NativeVideoContextPayload {
  enabled: boolean;
  videoUrl: string;
  durationSeconds?: number;
  mode?: NativeVideoProcessingMode;
  mediaResolution?: NativeVideoMediaResolution;
}

export interface ConversationSummaryAnchor {
  coveredMessageCount: number;
  text?: string;
  summaryText?: string;
  upToIndex?: number;
  updatedAt?: number;
  coveredMessageIds?: string[];
  boundaryHash?: string;
}

export type {
  ChapterItem,
  DanmakuDigest,
  DanmakuDigestItem,
  DanmakuResult,
  DanmakuStatus,
  EvidenceCommentsStatus,
  EvidenceProvenance,
  EvidenceSubtitleSource,
  HotComment,
  HotCommentsResult,
  HotCommentsStatus,
  NoSubtitleReason,
  StaticEvidenceProvenance,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption,
  SubtitleTrack,
  VideoTagsStatus
} from "../shared/video-dto.js";

export type ChatMessageRole = "user" | "assistant" | "system" | "tool";

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ImagePart {
  mime: string;
  data: string;
}

export interface CapturedVideoFrame {
  image: ImagePart;
  currentTime: number;
  targetTime?: number;
  anchorTime?: number;
  detail?: VideoFrameDetail;
  sourceResolution?: VideoFrameResolution;
  outputResolution?: VideoFrameResolution;
  qualityWarning?: VideoFrameQualityWarning;
  contactSheet?: boolean;
  sheetMode?: ContactSheetMode;
  layoutKind?: ContactSheetLayoutKind;
  sheetTimestamps?: number[];
  sheetFallback?: boolean;
}

export interface CurrentVideoFrameRequestSpec {
  detail?: VideoFrameDetail;
}

export type VideoFrameCaptureRequest =
  | HistoricalFrameRequestSpec
  | CurrentVideoFrameRequestSpec
  | number;

export type CaptureCurrentVideoFrame = (
  request?: VideoFrameCaptureRequest,
  signal?: AbortSignal
) => Promise<CapturedVideoFrame | CapturedVideoFrame[]>;

export type ThinkingBlock =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type ChatMessagePart =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | {
      functionCall: { name: string; args?: Record<string, unknown>; id?: string };
      thoughtSignature?: string;
    }
  | { functionResponse: { name: string; response: Record<string, unknown>; id?: string } }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType?: string }; mediaProcessing?: NativeVideoProcessingMode }
  | { thoughtSignature: string; text?: string; thought?: boolean };

export interface SystemChatMessage {
  role: "system";
  content: string;
}

export interface UserChatMessage {
  role: "user";
  content: string;
  images?: ImagePart[];
  attachments?: TextAttachmentPart[];
  thoughtSignature?: string;
  parts?: ChatMessagePart[];
}

export interface AssistantChatMessage {
  role: "assistant";
  content: string;
  responseItems?: Record<string, unknown>[];
  tool_calls?: ChatToolCall[];
  thoughtSignature?: string;
  thinkingBlocks?: ThinkingBlock[];
  parts?: ChatMessagePart[];
  thinking?: string;
  stopped?: boolean;
}

export interface ToolChatMessage {
  role: "tool";
  content: string;
  tool_call_id?: string;
}

export type ChatMessage =
  | SystemChatMessage
  | UserChatMessage
  | AssistantChatMessage
  | ToolChatMessage;

export interface ChatUsage {
  inputTokens?: number;
  contextInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

export interface AiProvider {
  id?: string;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  models?: string[];
  presetId?: string;
  sessionId?: string;
  requiresKey?: boolean;
  hasSavedKey?: boolean;
  enabled?: boolean;
  protocol?: AiProtocol;
}

export type ProviderListEntry = AiProvider & { hasSavedKey: boolean };

export type ProviderRequest = Pick<
  AiProvider,
  "baseUrl" | "apiKey" | "model" | "presetId" | "protocol" | "sessionId"
>;

export type ResolvedAiProvider = Omit<AiProvider, "baseUrl" | "model"> & {
  baseUrl: string;
  model: string;
};

export interface AiContext {
  site?: SiteId;
  title?: string;
  url?: string;
  author?: string;
  authorMid?: string;
  coverUrl?: string;
  uploadDate?: string;
  tags?: string[];
  tagsStatus?: VideoTagsStatus;
  description?: string;
  videoDescription?: string;
  bvid?: string;
  cid?: string;
  aid?: string;
  pageIndex?: number;
  pageCount?: number;
  pageTitle?: string;
  subtitleFetchState?: SubtitleFetchState;
  noSubtitleReason?: NoSubtitleReason;
  subtitleSource?: EvidenceSubtitleSource;
  timestampsReliable?: boolean;
  subtitleLang?: string;
  selectedSubtitleLang?: string;
  selectedSubtitleId?: string;
  selectedSubtitleUrl?: string;
  chapters?: ChapterItem[] | undefined;
  videoDuration?: number;
  rawSubtitleBody?: SubtitleBodyItem[];
  subtitleBody?: SubtitleBodyItem[];
  subtitleOptions?: SubtitleOption[];
  hotComments?: HotComment[];
  hotCommentsStatus?: HotCommentsStatus;
  hotCommentsError?: string;
  hotCommentsDisabled?: boolean;
  summaryIncludeComments?: boolean;
  danmakuDigest?: DanmakuDigest | null;
  danmakuStatus?: DanmakuStatus;
  danmakuError?: string;
  summaryIncludeDanmaku?: boolean;
  isVideoContext?: boolean;
  supportsHtmlWidgets?: boolean;
  signature?: string;
  compressedSummaryMarkdown?: string;
  staticDirectoryMarkdown?: string;
  displayedOverview?: string;
  suggestQuestions?: boolean;
  summarizeAllChapters?: boolean;
  hybridRetrievalMarkdown?: string;
  frameContextNote?: string;
  l1Index?: L1VideoIndexCacheRecord | null;
  aiSystemPrompt?: string;
  personalMemories?: ReadonlyArray<{ id: string; text: string; createdAt: number; updatedAt: number }>;
  generalRecallNote?: string;
  nativeVideo?: NativeVideoContextPayload;
}

export interface BudgetPlanSegment {
  index: number;
  from: number;
  to: number;
  chars: number;
  items: SubtitleBodyItem[];
}

export interface SingleBudgetPlan {
  mode: "single";
  totalChars: number;
  estimatedTokens: number;
  segments: readonly [];
  estimatedCalls: 1;
  needsReduce: false;
  reduceGroupInputChars: number;
}

export interface MapReduceBudgetPlan {
  mode: "map-reduce";
  totalChars: number;
  estimatedTokens: number;
  segments: BudgetPlanSegment[];
  estimatedCalls: number;
  needsReduce: boolean;
  reduceGroupInputChars: number;
}

export type BudgetPlan = SingleBudgetPlan | MapReduceBudgetPlan;

export interface SseEvent {
  type: "reasoning" | "content";
  data: string;
}

export interface SseToolCallFragmentEvent {
  type: "tool-call-fragment";
  index: number;
  id?: string;
  name?: string;
  argsFragment: string;
}

export interface SseFinishEvent {
  type: "finish";
  reason: string;
}

export interface StreamToolCallEvent {
  type: "tool-call";
  name: string;
  args: { query: string };
}

export type VideoNavigationPhase = "transcript" | "frames" | "general";

export interface StreamVideoNavigationEvent {
  type: "video-navigation";
  status: "running" | "done";
  callId?: string;
  phase: VideoNavigationPhase;
  label: string;
  detail?: string;
}

export interface StreamTokenEvent {
  type: "token";
  data: string;
}

export interface StreamReasoningEvent {
  type: "reasoning";
  data: string;
}

export interface StreamNoticeEvent {
  type: "notice";
  data: string;
}

export interface StreamResetEvent {
  type: "stream-reset";
}

export interface StreamDoneEvent {
  type: "done";
}

export interface StreamStoppedEvent {
  type: "stopped";
  reason: string;
}

export interface StreamErrorEvent {
  type: "error";
  error: string;
}

export type StreamChatEvent =
  | StreamTokenEvent
  | StreamReasoningEvent
  | StreamNoticeEvent
  | StreamResetEvent
  | StreamToolCallEvent
  | StreamVideoNavigationEvent
  | StreamDoneEvent
  | StreamStoppedEvent
  | StreamErrorEvent;
