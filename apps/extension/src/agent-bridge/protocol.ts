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

export interface AgentBridgeRemotePermissions {
  readonly allowPrivate: boolean;
  readonly allowTranscribe: boolean;
}

export interface AgentBridgeRemoteTarget extends AgentBridgeRemotePermissions {
  site: SiteId;
  bvid: string;
  cid: string;
  pageIndex: number;
}

export interface AgentBridgeTabSnapshot {
  remoteVideo?: boolean;
  pageIndex?: number;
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

export type AgentBridgeDiagnosticStatus = "ok" | "warn" | "error" | "skip";

export type AgentBridgeDiagnosticId =
  | "port"
  | "daemon"
  | "pairing"
  | "extension"
  | "asr";

export interface AgentBridgeDiagnosticCheck {
  id: AgentBridgeDiagnosticId;
  group: string;
  label: string;
  status: AgentBridgeDiagnosticStatus;
  summary: string;
  repairHint?: string;
}

export interface AgentBridgeDiagnosticContext {
  url?: string;
  permissionGranted?: boolean;
  hasToken?: boolean;
  asr?: AgentBridgeAsrDiagnostics;
}

const DIAG_BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const DIAG_AUTH_HEADER_RE = /\b(Authorization\s*:\s*)(?:Bearer\s+|Basic\s+)?[^\s,;'"}\]]+/gi;
const DIAG_COOKIE_RE = /\b((?:SESSDATA|bili_jct|DedeUserID__ckMd5|ac_time_value)=)[^;\s&"']+/gi;
const DIAG_API_KEY_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g;
const DIAG_KV_SECRET_RE = /\b((?:api[_-]?key|agent[_-]?token|pairing[_-]?token|access[_-]?token|auth[_-]?token|ws[_-]?token|client[_-]?secret|secret|cookie|password|passwd|pwd)\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',}\]]+/gi;

export function redactAgentBridgeDiagnosticText(text: string): string {
  return text
    .replace(DIAG_AUTH_HEADER_RE, "$1[redacted]")
    .replace(DIAG_BEARER_RE, "$1[redacted]")
    .replace(DIAG_COOKIE_RE, "$1[redacted]")
    .replace(DIAG_API_KEY_RE, "[redacted]")
    .replace(DIAG_KV_SECRET_RE, "$1[redacted]");
}

export function sanitizeAgentBridgeAsrDiagnostics(
  asr: AgentBridgeAsrDiagnostics
): AgentBridgeAsrDiagnostics {
  const providerName = typeof asr.providerName === "string" && asr.providerName.trim()
    ? redactAgentBridgeDiagnosticText(asr.providerName.trim())
    : undefined;
  const providerType = typeof asr.providerType === "string" && asr.providerType.trim()
    ? asr.providerType.trim()
    : undefined;
  const model = typeof asr.model === "string" && asr.model.trim()
    ? redactAgentBridgeDiagnosticText(asr.model.trim())
    : undefined;
  const hint = typeof asr.hint === "string" && asr.hint.trim()
    ? redactAgentBridgeDiagnosticText(asr.hint.trim())
    : undefined;
  return {
    configured: asr.configured === true,
    ready: asr.ready === true,
    autoFallback: asr.autoFallback === true,
    providerCount: typeof asr.providerCount === "number" ? asr.providerCount : 0,
    ...(providerName ? { providerName } : {}),
    ...(providerType ? { providerType } : {}),
    ...(model ? { model } : {}),
    hasApiKey: asr.hasApiKey === true,
    ...(typeof asr.hostPermissionGranted === "boolean" ? { hostPermissionGranted: asr.hostPermissionGranted } : {}),
    ...(asr.issue ? { issue: asr.issue } : {}),
    ...(hint ? { hint } : {})
  };
}

function extractPortLabel(url: string | undefined): string {
  if (!url) return "18492";
  try {
    const parsed = new URL(url);
    return parsed.port || "18492";
  } catch {
    return "18492";
  }
}

export function buildAgentBridgeDiagnostics(
  status: AgentBridgeConnectResult,
  context: AgentBridgeDiagnosticContext = {}
): AgentBridgeDiagnosticCheck[] {
  const port = extractPortLabel(context.url);
  const needsPairing = !status.connected && status.needsPairing === true;
  const pairingWindowOpen = !status.connected && status.pairingWindowOpen === true;
  const bridgeOutdated = !status.connected && status.bridgeOutdated === true;
  const versionLabel = status.bridgeVersion && status.protocolVersion !== undefined
    ? `v${status.bridgeVersion}（协议 v${status.protocolVersion}）`
    : status.bridgeVersion
      ? `v${status.bridgeVersion}`
      : status.protocolVersion !== undefined
        ? `协议 v${status.protocolVersion}`
        : "";

  const portCheck: AgentBridgeDiagnosticCheck = status.connected
    ? {
        id: "port",
        group: "连接与进程",
        label: "端口状态",
        status: "ok",
        summary: `端口 ${port} 已连接 BiliScript Bridge`
      }
    : needsPairing
      ? {
          id: "port",
          group: "连接与进程",
          label: "端口状态",
          status: "ok",
          summary: `端口 ${port} 已发现 BiliScript Bridge（待配对）`
        }
      : bridgeOutdated
        ? {
            id: "port",
            group: "连接与进程",
            label: "端口状态",
            status: "warn",
            summary: `端口 ${port} 运行的是旧版 Bridge`,
            repairHint: "运行新版 CLI 或完全重启客户端以自动替换为当前版本。"
          }
        : context.permissionGranted === false
          ? {
              id: "port",
              group: "连接与进程",
              label: "端口状态",
              status: "skip",
              summary: `未授予本机权限，未探测端口 ${port}`,
              repairHint: "点击「去连接」并在浏览器弹窗中允许访问本机地址。"
            }
          : {
              id: "port",
              group: "连接与进程",
              label: "端口状态",
              status: "skip",
              summary: `未连接到端口 ${port}`,
              repairHint: `若本地服务已启动仍无法连接，请在终端运行 biliscript doctor --port ${port} 排查端口冲突。`
            };

  const daemonCheck: AgentBridgeDiagnosticCheck = status.connected
    ? {
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: "ok",
        summary: versionLabel ? `运行中，${versionLabel}` : "运行中"
      }
    : bridgeOutdated
      ? {
          id: "daemon",
          group: "连接与进程",
          label: "Daemon 与版本",
          status: "error",
          summary: versionLabel
            ? `检测到旧版 Bridge（${versionLabel}），协议不兼容`
            : "检测到旧版 Bridge，协议不兼容",
          repairHint: "运行新版 CLI（如 biliscript doctor）或完全重启客户端以自动替换旧版 Daemon。"
        }
      : needsPairing
        ? {
            id: "daemon",
            group: "连接与进程",
            label: "Daemon 与版本",
            status: "ok",
            summary: "本地 Bridge Daemon 已就绪"
          }
        : {
            id: "daemon",
            group: "连接与进程",
            label: "Daemon 与版本",
            status: "warn",
            summary: "未连接到本地 Bridge Daemon",
            repairHint: "点击「去连接」查看安装与启动引导，或在终端运行 biliscript doctor 排查。"
          };

  const pairingCheck: AgentBridgeDiagnosticCheck = context.permissionGranted === false
    ? {
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "error",
        summary: "尚未授予本机连接权限",
        repairHint: "点击「去连接」并在浏览器弹窗中允许访问本机地址。"
      }
    : needsPairing
      ? {
          id: "pairing",
          group: "鉴权与扩展",
          label: "配对凭据",
          status: "warn",
          summary: pairingWindowOpen ? "等待输入 4 位配对码" : "尚未与本地 Bridge 配对",
          repairHint: "运行 biliscript pair 获取 4 位配对码，再点击「去连接」完成配对。"
        }
      : status.connected || context.hasToken === true
        ? {
            id: "pairing",
            group: "鉴权与扩展",
            label: "配对凭据",
            status: "ok",
            summary: "本地配对凭据已就绪（已脱敏）"
          }
        : {
            id: "pairing",
            group: "鉴权与扩展",
            label: "配对凭据",
            status: "warn",
            summary: "尚未保存本地配对凭据",
            repairHint: "点击「去连接」并通过 4 位配对码完成配对。"
          };

  const extensionCheck: AgentBridgeDiagnosticCheck = status.connected
    ? {
        id: "extension",
        group: "鉴权与扩展",
        label: "扩展连接",
        status: "ok",
        summary: "扩展已连接到本地 Bridge"
      }
    : {
        id: "extension",
        group: "鉴权与扩展",
        label: "扩展连接",
        status: "warn",
        summary: "扩展未连接",
        repairHint: "开启「启用本地 Agent 连接」并点击「去连接」。"
      };

  const asr = context.asr ? sanitizeAgentBridgeAsrDiagnostics(context.asr) : undefined;
  const asrLabel = asr?.providerName || asr?.providerType || "当前平台";
  const asrCheck: AgentBridgeDiagnosticCheck = !asr
    ? {
        id: "asr",
        group: "能力与外部服务",
        label: "语音识别 (ASR)",
        status: "skip",
        summary: "未获取语音识别诊断"
      }
    : !asr.configured || asr.issue === "no-provider"
      ? {
          id: "asr",
          group: "能力与外部服务",
          label: "语音识别 (ASR)",
          status: "warn",
          summary: "未配置语音识别平台",
          repairHint: asr.hint || "请在「设置 → 语音识别」添加并启用语音识别平台。"
        }
      : asr.issue === "missing-key"
        ? {
            id: "asr",
            group: "能力与外部服务",
            label: "语音识别 (ASR)",
            status: "warn",
            summary: `已选「${asrLabel}」，但未保存 API Key`,
            repairHint: asr.hint || "请在「设置 → 语音识别」填写 API Key 并点击「测试」保存。"
          }
        : asr.issue === "permission-denied"
          ? {
              id: "asr",
              group: "能力与外部服务",
              label: "语音识别 (ASR)",
              status: "warn",
              summary: `「${asrLabel}」域名访问权限未授予`,
              repairHint: asr.hint || "请在「设置 → 语音识别」点击「测试」或「保存」触发授权弹窗。"
            }
          : asr.issue === "auto-fallback-disabled"
            ? {
                id: "asr",
                group: "能力与外部服务",
                label: "语音识别 (ASR)",
                status: "ok",
                summary: `已就绪（${asrLabel}，仅按需转写）`,
                repairHint: asr.hint || "未开启「无字幕自动语音转写」，可按需调用 transcribe。"
              }
            : asr.ready
              ? {
                  id: "asr",
                  group: "能力与外部服务",
                  label: "语音识别 (ASR)",
                  status: "ok",
                  summary: `已就绪（${asrLabel}${asr.autoFallback ? "，已开启自动转写" : ""}）`
                }
              : {
                  id: "asr",
                  group: "能力与外部服务",
                  label: "语音识别 (ASR)",
                  status: "warn",
                  summary: `语音识别平台「${asrLabel}」尚未就绪`,
                  repairHint: asr.hint || "请在「设置 → 语音识别」检查配置并点击「测试」。"
                };

  return [portCheck, daemonCheck, pairingCheck, extensionCheck, asrCheck].map((item) => ({
    ...item,
    summary: redactAgentBridgeDiagnosticText(item.summary),
    ...(item.repairHint ? { repairHint: redactAgentBridgeDiagnosticText(item.repairHint) } : {})
  }));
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

export interface AgentBridgeAsrProgress {
  stage: "preparing" | "transcribing" | "saving";
  checkpointFailed?: true;
  completed?: number;
  total?: number;
}

export interface AgentBridgeOffscreenAsrMessage {
  type: "agent-bridge-offscreen-asr";
  recoveryId?: string;
  asrConfigHash: string;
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
