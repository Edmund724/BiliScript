import type { AsrVideoMetadata } from "../asr/protocol.js";
import type {
  BiliAccountIdentity,
  CollectionsQueryInput,
  CollectionsQueryResult
} from "@biliscript/core/bilibili/collections-api";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import type { EvidenceProvenance, EvidenceSubtitleSource } from "@biliscript/core/shared/provenance";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import type { BiliOfficialSummary } from "@biliscript/core/bilibili/official-summary";
import type { HotComment, HotCommentsStatus, VideoTagsStatus } from "@biliscript/core/shared/video-dto";
import type { ContactSheetLayoutKind, ContactSheetMode, DanmakuPeakInputItem } from "@biliscript/core/shared/contact-sheet";
import type {
  VideoFrameDetail,
  VideoFrameProvenance,
  VideoFrameQualityWarning,
  VideoFrameResolution
} from "@biliscript/core/shared/video-frame-detail";
export {
  AGENT_BRIDGE_CLIENT_PROOF_PREFIX,
  AGENT_BRIDGE_ORIGIN_PATTERN,
  AGENT_BRIDGE_TOKEN_STORAGE_KEY
} from "./auth.js";
export type {
  AgentBridgeErrorCode,
  AgentBridgeErrorFields,
  AgentBridgeErrorMeta
} from "./error-meta.js";
import type { AgentBridgeErrorCode } from "./error-meta.js";

export const AGENT_BRIDGE_URL = DEFAULT_SETTINGS.agentBridgeUrl;
export const AGENT_BRIDGE_PROTOCOL = "biliscript-extension-v1";
export const AGENT_BRIDGE_PROTOCOL_VERSION = 1;
export const AGENT_BRIDGE_ALARM = "biliscript-agent-bridge-reconnect";
export const MAX_BRIDGE_FRAMES_PER_REQUEST = 12;

export interface AgentBridgeWireHello {
  type: "hello";
  role: "extension";
  version: 1;
  nonce: string;
  clientProof: string;
}

export interface AgentBridgeWireHelloAck {
  type: "hello-ack";
  nonce: string;
  hmac: string;
  capabilities?: string[];
  bridgeVersion?: string;
  protocolVersion?: number;
}

export interface AgentBridgeWireAuthRequired {
  type: "auth-required";
  reason?: string;
  pairingWindowOpen?: boolean;
}

export interface AgentBridgeWirePairChallenge {
  type: "pair-challenge";
  serverPub: string;
  serverNonce: string;
}

export interface AgentBridgeWirePairComplete {
  type: "pair-complete";
  serverProof: string;
  iv: string;
  ciphertext: string;
}

export interface AgentBridgeWirePairError {
  type: "pair-error";
  reason?: string;
  attemptsLeft?: number;
}

export type AgentBridgeConnectResult =
  | {
      connected: true;
      bridgeVersion?: string;
      protocolVersion?: number;
    }
  | {
      connected: false;
      needsPairing?: boolean;
      pairingWindowOpen?: boolean;
      bridgeOutdated?: boolean;
      bridgeVersion?: string;
      protocolVersion?: number;
    };

export type AgentBridgePairErrorReason =
  | "invalid-code"
  | "no-active-pairing"
  | "expired"
  | "permission-denied"
  | "unreachable"
  | "verification-failed";

export type AgentBridgePairResult =
  | { connected: true }
  | {
      connected: false;
      reason: AgentBridgePairErrorReason;
      attemptsLeft?: number;
      error: string;
    };

export interface AgentBridgeTabSnapshot {
  site?: SiteId;
  tabId: number;
  bvid: string;
  cid: string;
  title: string;
  currentTime: number;
  duration: number;
  subtitlesReady: boolean;
  active?: boolean;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
}

export interface AgentBridgeTabsResult {
  tabs: AgentBridgeTabSnapshot[];
}

export type AgentBridgeAsrDiagnosticIssue =
  | "no-provider"
  | "missing-key"
  | "permission-denied"
  | "auto-fallback-disabled";

export interface AgentBridgeAsrDiagnostics {
  configured: boolean;
  ready: boolean;
  autoFallback: boolean;
  providerCount: number;
  providerName?: string;
  providerType?: string;
  model?: string;
  hasApiKey: boolean;
  hostPermissionGranted?: boolean;
  issue?: AgentBridgeAsrDiagnosticIssue;
  hint?: string;
}

export interface AgentBridgeStatusResult {
  asr?: AgentBridgeAsrDiagnostics;
  biliAccount?: BiliAccountIdentity;
}

export type { OpenVideoInput, OpenVideoResult } from "./open-video.js";
export type AgentBridgeCollectionsOptions = CollectionsQueryInput | Record<string, unknown>;
export type AgentBridgeCollectionsResult = CollectionsQueryResult;

export type AgentBridgeFrameMode = "single" | ContactSheetMode;

export interface AgentBridgeRequestOptions {
  tabId?: number;
  bvid?: string;
  from?: number;
  to?: number;
  force?: boolean;
  targetTime?: number;
  times?: number[];
  spanSeconds?: number;
  detail?: VideoFrameDetail;
  mode?: AgentBridgeFrameMode;
}

export interface AgentBridgeFrame {
  data: string;
  anchorTime?: number;
  targetTime: number;
  currentTime: number;
  detail?: VideoFrameDetail;
  sourceResolution?: VideoFrameResolution;
  outputResolution?: VideoFrameResolution;
  qualityWarning?: VideoFrameQualityWarning;
}

export interface AgentBridgeFramesResult {
  site?: SiteId;
  bvid: string;
  cid: string;
  frames: AgentBridgeFrame[];
  provenance?: VideoFrameProvenance;
  contactSheet?: boolean;
  mode?: ContactSheetMode;
  layoutKind?: ContactSheetLayoutKind;
  timestamps?: number[];
  usedFallback?: boolean;
  droppedDarkCount?: number;
  droppedDuplicateCount?: number;
}

export interface AgentBridgeOffscreenFrameMessage {
  type: "agent-bridge-offscreen-frame";
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  targetTime?: number;
  times?: number[];
  spanSeconds?: number;
  detail?: VideoFrameDetail;
  mode?: AgentBridgeFrameMode;
  durationSec?: number;
  peakItems?: DanmakuPeakInputItem[];
}

export type AgentBridgeOffscreenFrameResponse =
  | { ok: true; result: AgentBridgeFramesResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };

export interface AgentBridgeOffscreenAsrMessage {
  type: "agent-bridge-offscreen-asr";
  bvid: string;
  realBvid?: string;
  cid: string;
  trigger?: "auto" | "manual";
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
  videoMeta?: AsrVideoMetadata;
}

export type AgentBridgeOffscreenAsrResponse =
  | { ok: true; items: AgentBridgeSubtitleItem[] }
  | { ok: false; error?: string; reason?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };

export interface AgentBridgeOffscreenCollectionsMessage {
  type: "agent-bridge-offscreen-collections";
  options: AgentBridgeCollectionsOptions;
}

export type AgentBridgeOffscreenCollectionsResponse =
  | { ok: true; result: AgentBridgeCollectionsResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };

export interface AgentBridgeSubtitleItem {
  from: number;
  to: number;
  content: string;
}

export interface AgentBridgeVideo {
  site?: SiteId;
  bvid: string;
  aid: string;
  cid: string;
  url?: string;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
  isPreview?: boolean;
  title: string;
  author: string;
  description: string;
  uploadDate: string;
  duration: number;
  page: number;
  pageCount: number;
  tags: string[];
  tagsStatus: VideoTagsStatus;
}

export interface AgentBridgePage {
  cid: string;
  page: number;
  part: string;
  duration: number;
  epId?: string;
  aid?: string;
  bvid?: string;
  isPreview?: boolean;
  sectionTitle?: string;
}

export interface AgentBridgeChapter {
  title: string;
  from: number;
  to: number;
  source: string;
}

export interface AgentBridgeSubtitle {
  source: string;
  trackId: string;
  language: string;
  items: AgentBridgeSubtitleItem[];
}

export interface AgentBridgeSubtitlesResult {
  video: AgentBridgeVideo;
  pages: AgentBridgePage[];
  chapters: AgentBridgeChapter[];
  subtitle: AgentBridgeSubtitle;
  provenance: EvidenceProvenance;
}

export type AgentBridgeComment = HotComment;

export interface AgentBridgeCommentsResult {
  video: AgentBridgeVideo;
  comments: AgentBridgeComment[];
  commentsStatus: HotCommentsStatus;
  commentsError?: string;
  provenance: EvidenceProvenance;
}

export interface AgentBridgeFetchResult {
  officialSummary?: BiliOfficialSummary;
  video: AgentBridgeVideo;
  pages: AgentBridgePage[];
  chapters: AgentBridgeChapter[];
  subtitle: AgentBridgeSubtitle;
  comments: AgentBridgeComment[];
  commentsStatus: HotCommentsStatus;
  commentsError?: string;
  provenance: EvidenceProvenance;
}

export interface AgentBridgeContentSubtitlesResult {
  site?: SiteId;
  bvid: string;
  cid: string;
  pageIndex: number;
  video?: AgentBridgeVideo;
  chapters: AgentBridgeChapter[];
  subtitle: AgentBridgeSubtitle;
  subtitleSource?: EvidenceSubtitleSource;
}

export interface AgentBridgeContentCommentsResult {
  site?: SiteId;
  video: AgentBridgeVideo;
  comments: AgentBridgeComment[];
  commentsStatus?: HotCommentsStatus;
  commentsError?: string;
}
