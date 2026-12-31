import { probeBiliAccountIdentity, type BiliAccountIdentity } from "@biliscript/core/bilibili/account-probe";
import { executePartCommand } from "./parts.js";
import { executeWithBinding, readRemoteIdentity } from "./remote-binding.js";
import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import { queryBiliCollections } from "@biliscript/core/bilibili/collections-api";
import { fetchBiliArticle, parseBiliArticleTarget } from "@biliscript/core/bilibili/article";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import type { VideoMeta } from "@biliscript/core/bilibili/video-api";
import {
  extractPageIndex,
  extractVideoId,
  parseBiliUrlTarget,
  type BiliResolvedTarget
} from "../bilibili/video-id-shared.js";
import { withBiliMediaSessionRule } from "../core/offscreen-host.js";
import {
  parseCid,
  type Cid
} from "@biliscript/core/shared/brand";
import { getErrorMessage, withTimeout } from "@biliscript/core/shared/error-helpers";
import { createEvidenceProvenance } from "@biliscript/core/shared/provenance";
import {
  buildVideoFrameProvenance,
  expandAndDedupeFrameTargets,
  isVideoFrameDetail,
  isVideoFrameQualityWarning,
  isVideoFrameResolution,
  parseVideoFrameDetail,
  type VideoFrameProvenance
} from "@biliscript/core/shared/video-frame-detail";
import { normalizeHotCommentsStatus, type HotCommentsStatus } from "@biliscript/core/shared/video-dto";
import type { ContentScriptMessage, ResponseOf } from "../shared/messaging-protocol.js";
import {
  detectSiteFromUrl,
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  extractYoutubeVideoIdFromTarget,
  normalizeSiteId,
  resolveVideoStorageKey,
  type BiliContentKind
} from "@biliscript/reader/shared/site";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef,
  toLegacyVideoStoragePair,
  type YoutubeVideoRef
} from "@biliscript/core/shared/video-ref";
import { sendMessageToTab } from "../shared/tab-utils.js";
import {
  MAX_BRIDGE_FRAMES_PER_REQUEST,
  type AgentBridgeAsrDiagnostics,
  type AgentBridgeAsrProgress,
  type AgentBridgeCollectionsOptions,
  type AgentBridgeCollectionsResult,
  type AgentBridgeComment,
  type AgentBridgeCommentsResult,
  type AgentBridgeContentSubtitlesResult,
  type AgentBridgeFetchResult,
  type AgentBridgeFramesResult,
  type AgentBridgeOffscreenFrameMessage,
  type AgentBridgeOffscreenFrameResponse,
  type AgentBridgeRemotePermissions,
  type AgentBridgeRemoteTarget,
  type AgentBridgeRequestOptions,
  type AgentBridgeSubtitlesResult,
  type AgentBridgeTabSnapshot,
  type AgentBridgeTabsResult,
  type AgentBridgeVideo
} from "./protocol.js";
import {
  attachBridgeErrorMeta,
  createBridgeError,
  createErrorFromBridgeResponse,
  extractBridgeErrorMeta,
  unknownTranscriptionError,
  type AgentBridgeErrorCode
} from "./error-meta.js";
import {
  openOrFocusVideoTab,
  parseOpenVideoInput,
  VIDEO_TAB_URL_PATTERNS
} from "./open-video.js";
import {
  createAgentBridgeVideoService,
  filterSubtitleRange,
  validateSubtitleRange,
  type AgentBridgeVideoService,
  type AgentBridgeVideoServiceDeps
} from "./video-service.js";
import {
  parseRemoteVideoRequest,
  resolveRemoteBiliVideo,
  verifyRemoteTabResult
} from "./remote-video.js";

const TAB_SNAPSHOT_TIMEOUT_MS = 2000;
const ERR_UNSUPPORTED_CMD = "不支持的桥接命令";
const ERR_UNSUPPORTED_TAB = "目标标签页不是支持的视频页（B 站 / YouTube）";
const ERR_YT_TAB_REQUIRED = "目标 YouTube 视频未在浏览器标签页中打开，请先在浏览器打开该视频页后重试";
const ERR_EXT_NOT_LOADED = "目标标签页尚未加载扩展，请刷新页面后重试";
const ERR_FRAME_CAPTURE = "页内视频截帧失败";
const ERR_SUBTITLE_FETCH = "页内字幕抓取失败";
const ERR_COMMENTS_FETCH = "页内热门评论抓取失败";
const ERR_NON_EMPTY_TIMES = "--times 必须是非空的时间点数组";
const ERR_NON_NEG_SECONDS = "大于或等于 0 的有限秒数";

export type AgentBridgeTabMessage = Extract<
  ContentScriptMessage,
  {
    type:
      | "agent-bridge-snapshot"
      | "agent-bridge-subtitles"
      | "agent-bridge-transcribe"
      | "agent-bridge-comments"
      | "agent-bridge-frame";
  }
>;

type AgentBridgeTabResultMessage = Exclude<AgentBridgeTabMessage, { type: "agent-bridge-snapshot" }>;

export type AgentBridgeOffscreenFrameInput = Omit<AgentBridgeOffscreenFrameMessage, "type">;

export interface AgentBridgeHostAdapter {
  queryTabs: (queryInfo: Parameters<typeof chrome.tabs.query>[0]) => Promise<chrome.tabs.Tab[]>;
  getTab: (tabId: number) => Promise<chrome.tabs.Tab>;
  sendTabMessage: <M extends AgentBridgeTabMessage>(
    tabId: number,
    message: M
  ) => Promise<ResponseOf<M> | undefined>;
  captureOffscreenFrames: (input: AgentBridgeOffscreenFrameInput) => Promise<AgentBridgeFramesResult>;
  queryCollections: (options: AgentBridgeCollectionsOptions) => Promise<AgentBridgeCollectionsResult>;
  createTab: (createProperties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
  updateTab: (tabId: number, updateProperties: chrome.tabs.UpdateProperties) => Promise<chrome.tabs.Tab>;
  focusWindow: (windowId: number) => Promise<void>;
  seekTabVideo: (tabId: number, timeSeconds: number) => Promise<boolean>;
}

export interface AgentBridgeCommandRouterDeps extends Pick<AgentBridgeVideoServiceDeps, "transport" | "readPublicTrack"> {
  host?: Partial<AgentBridgeHostAdapter>;
  videoService?: AgentBridgeVideoService;
  probeBiliAccount?: () => Promise<BiliAccountIdentity>;
}

export interface AgentBridgeCommandRouter {
  listTabs: () => Promise<AgentBridgeTabsResult>;
  execute(command: unknown, options?: unknown): Promise<unknown>;
  execute(command: unknown, options: unknown, report: (progress: AgentBridgeAsrProgress) => void): Promise<unknown>;
  getAsrDiagnostics?: () => Promise<AgentBridgeAsrDiagnostics | undefined>;
}

type AgentBridgeVideoCommand = "fetch" | "subtitles" | "transcribe" | "comments";
type AgentBridgeCommand = AgentBridgeVideoCommand | "status" | "tabs" | "frame" | "collections" | "open" | "parts" | "search-parts";

function parseBridgeCommand(command: unknown): AgentBridgeCommand {
  switch (command) {
    case "status":
    case "tabs":
    case "frame":
    case "fetch":
    case "subtitles":
    case "transcribe":
    case "comments":
    case "collections":
    case "parts":
    case "search-parts":
    case "open":
      return command;
    default:
      throw createBridgeError(ERR_UNSUPPORTED_CMD, "INVALID_URL");
  }
}

type ParsedTarget =
  | {
      readonly site: "bilibili";
      readonly biliTarget: BiliResolvedTarget;
      readonly bvid: string;
      readonly pageIndex: number;
      readonly cid?: Cid;
    }
  | {
      readonly site: "youtube";
      readonly ref: YoutubeVideoRef;
      readonly pageIndex: 1;
    };

type BridgeQueryRangeOptions = Omit<AgentBridgeRequestOptions, "tabId" | "bvid"> & {
  readonly remote?: AgentBridgeRemoteTarget;
};

type ResolvedBiliTarget = BridgeQueryRangeOptions & {
  readonly site: "bilibili";
  readonly biliTarget: BiliResolvedTarget;
  readonly remoteMeta?: VideoMeta;
  readonly bvid: string;
  readonly pageIndex: number;
  readonly cid?: Cid;
  readonly tabId?: number;
};

type ResolvedYoutubeTarget = BridgeQueryRangeOptions & {
  readonly site: "youtube";
  readonly ref: YoutubeVideoRef;
  readonly duration?: number;
  readonly pageIndex: 1;
  readonly tabId?: number;
};

type ResolvedTarget = ResolvedBiliTarget | ResolvedYoutubeTarget;

function biliTargetIdentifier(target: BiliResolvedTarget): string {
  switch (target.kind) {
    case "ugc":
      return target.bvid;
    case "ugc-av":
      return `av${target.aid}`;
    case "bangumi":
    case "cheese":
      if (target.targetType === "ep") {
        return encodeBiliEpisodeStorageKey(target.kind, target.id) || `${target.kind}:ep${target.id}`;
      }
      return `${target.kind}:ss${target.id}`;
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

function parseTargetInput(value: unknown): ParsedTarget {
  const input = String(value || "").trim();
  const parsedBili = parseBiliTargetInput(input);
  if (parsedBili.ok) {
    const target = parsedBili.target;
    const pageIndex =
      target.kind === "ugc" || target.kind === "ugc-av"
        ? (target.pageIndex ?? extractPageIndex(input))
        : 1;
    return {
      site: "bilibili",
      biliTarget: target,
      bvid: biliTargetIdentifier(target),
      pageIndex
    };
  }
  if (parsedBili.code === "ambiguous-episode-id") {
    throw createBridgeError(parsedBili.message, "INVALID_URL", {
      repair_hint: "裸 ep/ss 编号存在歧义，请改传完整播放页链接或带 bangumi:/cheese: 前缀的目标标识后重试。"
    });
  }
  if (parsedBili.code === "medialist-requires-item") {
    throw createBridgeError(parsedBili.message, "INVALID_URL", {
      repair_hint: "单视频命令需传入具体视频链接或带 bvid/oid 的播单链接；若要检索片单请改用 biliscript_collections（CLI: collections）。"
    });
  }
  const youtubeRef = createYoutubeVideoRef(extractYoutubeVideoIdFromTarget(input) ?? "");
  if (youtubeRef) {
    return { site: "youtube", ref: youtubeRef, pageIndex: 1 };
  }
  throw createBridgeError(
    "请传入有效的 BV 号、av 号、bangumi:ep|ss<id>、cheese:ep|ss<id>、YouTube 视频 ID 或视频链接",
    "INVALID_URL",
    {
      repair_hint: "请检查视频链接、BV/av 号或工具参数格式，仅支持 B 站与 YouTube 标准视频目标及合法参数范围。"
    }
  );
}

function tabMatchesBiliTarget(
  tabUrl: string,
  parsed: ResolvedBiliTarget
): boolean {
  const tabTarget = parseBiliUrlTarget(tabUrl);
  if (parsed.remoteMeta && (parsed.biliTarget.kind === "ugc" || parsed.biliTarget.kind === "ugc-av")) {
    return extractPageIndex(tabUrl) === parsed.pageIndex && (
      (tabTarget?.kind === "ugc" && tabTarget.bvid === parsed.bvid) ||
      (tabTarget?.kind === "ugc-av" && tabTarget.aid === parsed.remoteMeta.aid)
    );
  }
  if (!tabTarget || tabTarget.kind !== parsed.biliTarget.kind) return false;
  switch (parsed.biliTarget.kind) {
    case "ugc":
      return (
        tabTarget.kind === "ugc" &&
        tabTarget.bvid === parsed.biliTarget.bvid &&
        extractPageIndex(tabUrl) === parsed.pageIndex
      );
    case "ugc-av":
      return (
        tabTarget.kind === "ugc-av" &&
        tabTarget.aid === parsed.biliTarget.aid &&
        extractPageIndex(tabUrl) === parsed.pageIndex
      );
    case "bangumi":
    case "cheese":
      return (
        (tabTarget.kind === "bangumi" || tabTarget.kind === "cheese") &&
        tabTarget.targetType === parsed.biliTarget.targetType &&
        tabTarget.id === parsed.biliTarget.id
      );
    default: {
      const _exhaustive: never = parsed.biliTarget;
      return _exhaustive;
    }
  }
}

function fallbackTabSnapshot(tab: chrome.tabs.Tab): AgentBridgeTabSnapshot {
  const url = tab.url || "";
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube": {
      const ref = createYoutubeVideoRef(extractYoutubeVideoId(url));
      const pair = ref ? toLegacyVideoStoragePair(ref) : null;
      return {
        site: "youtube",
        tabId: tab.id || 0,
        bvid: pair ? pair.bvid : "",
        cid: pair ? pair.cid : resolveVideoStorageKey("youtube", "").cid,
        title: tab.title || "",
        currentTime: 0,
        duration: 0,
        subtitlesReady: false
      };
    }
    case "bilibili": {
      const parsedTarget = parseBiliUrlTarget(url);
      const bvid = parsedTarget ? biliTargetIdentifier(parsedTarget) : extractVideoId(url);
      const contentKind: BiliContentKind | undefined =
        parsedTarget?.kind === "bangumi" || parsedTarget?.kind === "cheese"
          ? parsedTarget.kind
          : undefined;
      const epId =
        parsedTarget && (parsedTarget.kind === "bangumi" || parsedTarget.kind === "cheese") && parsedTarget.targetType === "ep"
          ? parsedTarget.id
          : undefined;
      const seasonId =
        parsedTarget && (parsedTarget.kind === "bangumi" || parsedTarget.kind === "cheese") && parsedTarget.targetType === "ss"
          ? parsedTarget.id
          : undefined;
      return {
        site: "bilibili",
        tabId: tab.id || 0,
        bvid,
        cid: "",
        ...(contentKind ? { contentKind } : {}),
        ...(epId ? { epId } : {}),
        ...(seasonId ? { seasonId } : {}),
        title: tab.title || "",
        currentTime: 0,
        duration: 0,
        subtitlesReady: false
      };
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

function resolveYoutubeVideo(
  ref: YoutubeVideoRef,
  content: AgentBridgeContentSubtitlesResult
): AgentBridgeVideo {
  const pair = toLegacyVideoStoragePair(ref);
  if (content.video) {
    const contentRef = fromLegacyVideoStoragePair({
      site: "youtube",
      bvid: content.video.bvid,
      cid: content.video.cid
    });
    const resolvedPair = contentRef ? toLegacyVideoStoragePair(contentRef) : pair;
    return {
      ...content.video,
      site: "youtube",
      bvid: resolvedPair.bvid,
      aid: "",
      cid: resolvedPair.cid,
      page: 1,
      pageCount: 1,
      tags: [],
      tagsStatus: "unsupported"
    };
  }
  return {
    site: "youtube",
    bvid: pair.bvid,
    aid: "",
    cid: pair.cid,
    title: "",
    author: "",
    description: "",
    uploadDate: "",
    duration: 0,
    page: 1,
    pageCount: 1,
    tags: [],
    tagsStatus: "unsupported"
  };
}

function parseAgentBridgeFrameMode(value: unknown): "single" | "storyboard" | "slides" | "peaks" {
  if (value === "single" || value === "storyboard" || value === "slides" || value === "peaks") {
    return value;
  }
  throw createBridgeError('mode 必须是 "single"、"storyboard"、"slides" 或 "peaks"', "INVALID_URL");
}

function attachRequestOptions(
  target: ResolvedTarget,
  options: Record<string, unknown>
): ResolvedTarget {
  const rawTimes = options.times;
  const times = Array.isArray(rawTimes)
    ? rawTimes.map((item) => Number(item))
    : rawTimes !== undefined
      ? []
      : undefined;
  const extra: BridgeQueryRangeOptions = {
    ...(options.from !== undefined ? { from: Number(options.from) } : {}),
    ...(options.to !== undefined ? { to: Number(options.to) } : {}),
    ...(options.force !== undefined ? { force: options.force === true } : {}),
    ...(options.targetTime !== undefined ? { targetTime: Number(options.targetTime) } : {}),
    ...(times !== undefined ? { times } : {}),
    ...(options.spanSeconds !== undefined ? { spanSeconds: Number(options.spanSeconds) } : {}),
    ...(options.detail !== undefined ? { detail: parseVideoFrameDetail(options.detail) } : {}),
    ...(options.mode !== undefined ? { mode: parseAgentBridgeFrameMode(options.mode) } : {})
  };
  switch (target.site) {
    case "youtube":
      return { ...target, ...extra };
    case "bilibili":
      return { ...target, ...extra };
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

function normalizeHistoricalFrameRequest(
  target: ResolvedTarget
): { times: number[]; targetTime: number; spanSeconds: number } | null {
  if (target.times === undefined && target.targetTime === undefined) {
    return null;
  }
  let times: number[];
  if (target.times !== undefined) {
    if (!Array.isArray(target.times) || target.times.length === 0) {
      throw createBridgeError(ERR_NON_EMPTY_TIMES, "INVALID_URL");
    }
    times = target.times.map((raw) => {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw createBridgeError(`--times 必须包含${ERR_NON_NEG_SECONDS}`, "INVALID_URL");
      }
      return value;
    });
  } else {
    const targetTime = Number(target.targetTime);
    if (!Number.isFinite(targetTime) || targetTime < 0) {
      throw createBridgeError(`--time 必须是${ERR_NON_NEG_SECONDS}`, "INVALID_URL");
    }
    times = [targetTime];
  }
  const spanSeconds = target.spanSeconds === undefined ? 0 : Number(target.spanSeconds);
  if (!Number.isFinite(spanSeconds) || spanSeconds < 0) {
    throw createBridgeError(`--span 必须是${ERR_NON_NEG_SECONDS}`, "INVALID_URL");
  }
  const totalFrames = expandAndDedupeFrameTargets({ times, spanSeconds }).targets.length;
  if (totalFrames > MAX_BRIDGE_FRAMES_PER_REQUEST) {
    throw createBridgeError(
      `单次截帧最多支持 ${MAX_BRIDGE_FRAMES_PER_REQUEST} 帧（当前展开后为 ${totalFrames} 帧），请分批请求或减小 spanSeconds`,
      "INVALID_URL"
    );
  }
  const firstTime = times[0];
  if (firstTime === undefined) {
    throw createBridgeError(ERR_NON_EMPTY_TIMES, "INVALID_URL");
  }
  return {
    times,
    targetTime: firstTime,
    spanSeconds
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasValidOptionalFrameMeta(value: Record<string, unknown>): boolean {
  return (
    (value.sourceResolution === undefined || isVideoFrameResolution(value.sourceResolution)) &&
    (value.outputResolution === undefined || isVideoFrameResolution(value.outputResolution)) &&
    (value.qualityWarning === undefined || isVideoFrameQualityWarning(value.qualityWarning))
  );
}

function isAgentBridgeFrame(value: unknown): value is AgentBridgeFramesResult["frames"][number] {
  return (
    isRecord(value) &&
    typeof value.data === "string" &&
    typeof value.targetTime === "number" &&
    typeof value.currentTime === "number" &&
    (value.anchorTime === undefined || typeof value.anchorTime === "number") &&
    (value.detail === undefined || isVideoFrameDetail(value.detail)) &&
    hasValidOptionalFrameMeta(value)
  );
}

function isVideoFrameProvenance(value: unknown): value is VideoFrameProvenance {
  return isRecord(value) && isVideoFrameDetail(value.detail) && hasValidOptionalFrameMeta(value);
}

function isAgentBridgeFramesResult(value: unknown): value is AgentBridgeFramesResult {
  return (
    isRecord(value) &&
    (value.site === undefined || value.site === "bilibili" || value.site === "youtube") &&
    typeof value.bvid === "string" &&
    typeof value.cid === "string" &&
    Array.isArray(value.frames) &&
    value.frames.every(isAgentBridgeFrame) &&
    (value.provenance === undefined || isVideoFrameProvenance(value.provenance))
  );
}

function parseOffscreenFrameResponse(raw: unknown): AgentBridgeOffscreenFrameResponse | undefined {
  if (!isRecord(raw) || typeof raw.ok !== "boolean") {
    return undefined;
  }
  if (raw.ok) {
    return isAgentBridgeFramesResult(raw.result) ? { ok: true, result: raw.result } : undefined;
  }
  const meta = extractBridgeErrorMeta(raw);
  return {
    ok: false,
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(meta ?? {})
  };
}

function parseBridgeRequestOptions(rawOptions: unknown): Record<string, unknown> {
  return isRecord(rawOptions) ? rawOptions : {};
}

async function defaultCaptureOffscreenFrames(
  input: AgentBridgeOffscreenFrameInput
): Promise<AgentBridgeFramesResult> {
  return withBiliMediaSessionRule("video-media", async () => {
    try {
      const response = parseOffscreenFrameResponse(
        await chrome.runtime.sendMessage({
          type: "agent-bridge-offscreen-frame",
          ...input
        })
      );
      if (!response?.ok) {
        throw createErrorFromBridgeResponse(response, "Offscreen 文档未完成视频截帧");
      }
      return response.result;
    } catch (error) {
      const meta = extractBridgeErrorMeta(error);
      const wrapped = new Error(getErrorMessage(error));
      throw meta ? attachBridgeErrorMeta(wrapped, meta) : wrapped;
    }
  });
}

async function defaultSeekTabVideo(tabId: number, timeSeconds: number): Promise<boolean> {
  if (!chrome.scripting?.executeScript) return false;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: (t: number): boolean => {
        const list = Array.from(document.querySelectorAll("video"));
        const v = list.find((e) => e.readyState >= 1 && (e.currentSrc || e.src)) ?? list.find((e) => e.readyState >= 1) ?? list[0];
        if (!v) return false;
        v.currentTime = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(Math.max(0, t), v.duration) : Math.max(0, t);
        return true;
      },
      args: [timeSeconds]
    });
    return Boolean(res?.[0]?.result);
  } catch {
    return false;
  }
}

function createDefaultHostAdapter(transport: JsonTransport): AgentBridgeHostAdapter {
  return {
    queryTabs: (queryInfo) => chrome.tabs.query(queryInfo),
    getTab: (tabId) => chrome.tabs.get(tabId),
    sendTabMessage: (tabId, message) => sendMessageToTab(tabId, message),
    captureOffscreenFrames: defaultCaptureOffscreenFrames,
    queryCollections: (options) => queryBiliCollections(transport, options),
    createTab: (createProperties) => chrome.tabs.create(createProperties),
    updateTab: (tabId, updateProperties) => chrome.tabs.update(tabId, updateProperties),
    focusWindow: async (windowId) => {
      await chrome.windows.update(windowId, { focused: true });
    },
    seekTabVideo: defaultSeekTabVideo
  };
}

export function createAgentBridgeCommandRouter(
  deps: AgentBridgeCommandRouterDeps = {}
): AgentBridgeCommandRouter {
  const transport = deps.transport || bgFetchJson;
  const defaultHost = createDefaultHostAdapter(transport);
  const host: AgentBridgeHostAdapter = {
    queryTabs: deps.host?.queryTabs || defaultHost.queryTabs,
    getTab: deps.host?.getTab || defaultHost.getTab,
    sendTabMessage: deps.host?.sendTabMessage || defaultHost.sendTabMessage,
    captureOffscreenFrames: deps.host?.captureOffscreenFrames || defaultHost.captureOffscreenFrames,
    queryCollections: deps.host?.queryCollections || defaultHost.queryCollections,
    createTab: deps.host?.createTab || defaultHost.createTab,
    updateTab: deps.host?.updateTab || defaultHost.updateTab,
    focusWindow: deps.host?.focusWindow || defaultHost.focusWindow,
    seekTabVideo: deps.host?.seekTabVideo || defaultHost.seekTabVideo
  };
  const videoService = deps.videoService || createAgentBridgeVideoService(deps);
  const probeBiliAccount = deps.probeBiliAccount || (() => probeBiliAccountIdentity(transport));

  const requestSnapshot = async (tabId: number) => {
    const response = await withTimeout(
      host.sendTabMessage(tabId, { type: "agent-bridge-snapshot" }).catch(() => undefined),
      TAB_SNAPSHOT_TIMEOUT_MS
    );
    return response?.ok ? response.snapshot : undefined;
  };

  const readTabSnapshot = async (tab: chrome.tabs.Tab): Promise<AgentBridgeTabSnapshot> => {
    const fallback = fallbackTabSnapshot(tab);
    if (!tab.id) return fallback;
    const snapshot = await requestSnapshot(tab.id);
    if (!snapshot) return fallback;
    const site = snapshot.site ? normalizeSiteId(snapshot.site) : fallback.site;
    const rawBvid = String(snapshot.bvid || fallback.bvid);
    const rawCid = String(snapshot.cid || "");
    const ref = fromLegacyVideoStoragePair({
      ...(site !== undefined ? { site } : {}),
      bvid: rawBvid,
      cid: rawCid
    });
    const pair = ref ? toLegacyVideoStoragePair(ref) : null;
    const contentKind = snapshot.contentKind ?? fallback.contentKind;
    const epId = snapshot.epId || fallback.epId;
    const seasonId = snapshot.seasonId || fallback.seasonId;
    return {
      ...(site !== undefined ? { site } : {}),
      tabId: fallback.tabId,
      bvid: pair ? pair.bvid : rawBvid,
      cid: pair ? pair.cid : rawCid || (site === "youtube" ? fallback.cid : ""),
      ...(contentKind ? { contentKind } : {}),
      ...(epId ? { epId } : {}),
      ...(seasonId ? { seasonId } : {}),
      title: String(snapshot.title || fallback.title),
      currentTime: Number.isFinite(snapshot.currentTime) ? Number(snapshot.currentTime) : 0,
      duration: Number.isFinite(snapshot.duration) ? Number(snapshot.duration) : 0,
      subtitlesReady: snapshot.subtitlesReady === true
    };
  };

  const listTabs = async (): Promise<AgentBridgeTabsResult> => {
    const [tabs, activeTabs] = await Promise.all([
      host.queryTabs({ url: VIDEO_TAB_URL_PATTERNS }),
      host.queryTabs({ active: true, currentWindow: true, url: VIDEO_TAB_URL_PATTERNS }).catch((): chrome.tabs.Tab[] => [])
    ]);
    const activeTabId = activeTabs.find((tab) => tab.id && tab.active === true)?.id;
    const snapshots = await Promise.all(
      tabs
        .filter((tab) => tab.id)
        .map(async (tab) => {
          const snapshot = await readTabSnapshot(tab);
          return tab.id === activeTabId ? { ...snapshot, active: true } : snapshot;
        })
    );
    return {
      tabs: snapshots.filter((snapshot) => snapshot.site !== "youtube" || Boolean(snapshot.bvid))
    };
  };

  const snapshotTarget = async (tab: chrome.tabs.Tab): Promise<ResolvedTarget> => {
    const snapshot = await readTabSnapshot(tab);
    const site = snapshot.site || detectSiteFromUrl(tab.url || "");
    if (!snapshot.bvid) {
      throw createBridgeError(ERR_UNSUPPORTED_TAB, "INVALID_URL");
    }
    switch (site) {
      case "youtube": {
        const ref = fromLegacyVideoStoragePair({
          site: "youtube",
          bvid: snapshot.bvid,
          cid: snapshot.cid
        });
        if (!ref || ref.site !== "youtube") {
          throw createBridgeError(ERR_UNSUPPORTED_TAB, "INVALID_URL");
        }
        return {
          site: "youtube",
          ref,
          pageIndex: 1,
          tabId: snapshot.tabId
        };
      }
      case "bilibili": {
        const parsedFromSnapshot = parseBiliTargetInput(snapshot.bvid);
        const parsedFromUrl = !parsedFromSnapshot.ok && tab.url ? parseBiliTargetInput(tab.url) : parsedFromSnapshot;
        if (!parsedFromUrl.ok) {
          throw createBridgeError(ERR_UNSUPPORTED_TAB, "INVALID_URL");
        }
        const biliTarget = parsedFromUrl.target;
        const cid = parseCid(snapshot.cid);
        const pageIndex =
          biliTarget.kind === "ugc" || biliTarget.kind === "ugc-av"
            ? extractPageIndex(tab.url || "")
            : 1;
        return {
          site: "bilibili",
          biliTarget,
          bvid: biliTargetIdentifier(biliTarget),
          pageIndex,
          ...(cid ? { cid } : {}),
          tabId: snapshot.tabId
        };
      }
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  };

  const findTargetTab = async (parsed: ResolvedTarget) => {
    const tabs = await host.queryTabs({ url: VIDEO_TAB_URL_PATTERNS });
    if (parsed.site === "bilibili") {
      return tabs.find((tab) => tabMatchesBiliTarget(tab.url || "", parsed));
    }
    return tabs.find((tab) => {
      const tabRef = createYoutubeVideoRef(extractYoutubeVideoId(tab.url || ""));
      return tabRef !== null && isSameVideoRef(tabRef, parsed.ref);
    });
  };

  const resolveRemoteTarget = async (
    options: Record<string, unknown>,
    permissions: AgentBridgeRemotePermissions
  ): Promise<ResolvedTarget> => {
    const explicitTab = typeof options.tabId === "number" ? await host.getTab(options.tabId) : undefined;
    const input = parseTargetInput(explicitTab ? explicitTab.url : options.bvid);
    const parsed = input.site === "youtube" ? input : {
      ...input,
      ...await resolveRemoteBiliVideo(transport, input.biliTarget, input.pageIndex, permissions)
    };
    const tab = explicitTab ?? await findTargetTab(parsed);
    const snapshot = tab?.id ? await requestSnapshot(tab.id) : undefined;
    if (parsed.site === "youtube") {
      if (!tab?.id) throw createBridgeError(ERR_YT_TAB_REQUIRED, "INVALID_URL");
      if (snapshot?.remoteVideo !== true) throw createBridgeError(ERR_EXT_NOT_LOADED, "INVALID_URL");
      const remote = { ...permissions, site: parsed.site, ...toLegacyVideoStoragePair(parsed.ref), pageIndex: 1 };
      verifyRemoteTabResult(remote, snapshot);
      return { ...parsed, tabId: tab.id, duration: snapshot.duration, remote };
    }
    if (!tab?.id || snapshot?.remoteVideo !== true) {
      if (explicitTab) throw createBridgeError(ERR_EXT_NOT_LOADED, "INVALID_URL");
      return parsed;
    }
    if (!explicitTab && !snapshot.cid && snapshot.subtitlesReady === false &&
        snapshot.site === "bilibili" && (!snapshot.bvid || snapshot.bvid === parsed.bvid)) {
      return parsed;
    }
    verifyRemoteTabResult(parsed.remote, snapshot);
    return { ...parsed, tabId: tab.id };
  };

  const resolveTarget = async (rawOptions: unknown, remote?: AgentBridgeRemotePermissions): Promise<ResolvedTarget> => {
    const options = parseBridgeRequestOptions(rawOptions);
    if (remote) return attachRequestOptions(await resolveRemoteTarget(options, remote), options);
    let target: ResolvedTarget;
    if (options.tabId !== undefined) {
      const tabId = Number(options.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) throw createBridgeError("--tab 必须是正整数标签页 ID", "INVALID_URL");
      target = await snapshotTarget(await host.getTab(tabId));
    } else if (String(options.bvid || "").trim()) {
      const parsed = parseTargetInput(options.bvid);
      const match = await findTargetTab(parsed);
      switch (parsed.site) {
        case "youtube": {
          if (!match?.id) {
            throw createBridgeError(ERR_YT_TAB_REQUIRED, "INVALID_URL");
          }
          const tabTarget = await snapshotTarget(match);
          target = tabTarget.site === "youtube" ? { ...parsed, ...tabTarget } : { ...parsed, tabId: match.id };
          break;
        }
        case "bilibili": {
          if (match?.id) {
            const tabTarget = await snapshotTarget(match);
            target = tabTarget.site === "bilibili" ? { ...parsed, ...tabTarget } : { ...parsed, tabId: match.id };
          } else {
            target = parsed;
          }
          break;
        }
        default: {
          const _exhaustive: never = parsed;
          return _exhaustive;
        }
      }
    } else {
      const [tab] = await host.queryTabs({ active: true, currentWindow: true, url: VIDEO_TAB_URL_PATTERNS });
      if (!tab) throw createBridgeError("当前活动标签页不是支持的视频页（B 站 / YouTube），请使用 --tab 或 --bvid 指定目标", "INVALID_URL");
      target = await snapshotTarget(tab);
    }
    return attachRequestOptions(target, options);
  };

  const unwrapTabResult = <T>(
    response:
      | { ok: true; result: T }
      | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string }
      | undefined,
    fallbackError: string
  ): T | null => {
    if (!response) return null;
    if (!response.ok) {
      throw createErrorFromBridgeResponse(response, fallbackError);
    }
    if (!response.result) {
      throw new Error(fallbackError);
    }
    return response.result;
  };

  const requestTabResult = async <M extends AgentBridgeTabResultMessage>(
    target: ResolvedTarget,
    message: M,
    fallbackError: string
  ): Promise<Extract<ResponseOf<M>, { ok: true }>["result"] | null> => {
    if (!target.tabId) return null;
    let response: ResponseOf<M> | undefined;
    try {
      response = await host.sendTabMessage(target.tabId, target.remote ? { ...message, remote: target.remote } : message);
    } catch (error) {
      if (/Receiving end does not exist|No tab with id/i.test(getErrorMessage(error))) return null;
    }
    const mayTranscribe = message.type === "agent-bridge-transcribe" ||
      (message.type === "agent-bridge-subtitles" && target.remote?.allowTranscribe !== false);
    const missingReply = !response || (!response.ok && !response.error && !response.error_code);
    const timedOut = response && !response.ok && response.error_code === "TIMEOUT";
    if (mayTranscribe && (missingReply || timedOut)) {
      throw unknownTranscriptionError();
    }
    const result = unwrapTabResult<Extract<ResponseOf<M>, { ok: true }>["result"]>(response, fallbackError);
    if (target.remote && result) verifyRemoteTabResult(target.remote, result);
    return result;
  };

  const captureFrames = async (target: ResolvedTarget): Promise<AgentBridgeFramesResult> => {
    const explicitDetail = target.detail !== undefined ? parseVideoFrameDetail(target.detail) : undefined;
    const detailField = explicitDetail !== undefined ? { detail: explicitDetail } : {};
    const sheetMode =
      target.mode === "storyboard" || target.mode === "slides" || target.mode === "peaks"
        ? target.mode
        : undefined;
    const modeField = sheetMode ? { mode: sheetMode } : {};
    const finalizeFrameResult = (result: AgentBridgeFramesResult): AgentBridgeFramesResult => {
      const normalized = buildVideoFrameProvenance(
        [
          ...(result.provenance ? [result.provenance] : []),
          ...result.frames,
          ...(result.contactSheet
            ? [
                {
                  contactSheet: true,
                  ...(result.mode ? { sheetMode: result.mode } : {}),
                  ...(result.layoutKind ? { layoutKind: result.layoutKind } : {}),
                  ...(result.timestamps ? { timestamps: result.timestamps } : {}),
                  ...(result.usedFallback !== undefined ? { usedFallback: result.usedFallback } : {})
                }
              ]
            : [])
        ],
        explicitDetail ?? "low"
      );
      return {
        ...result,
        provenance: normalized
      };
    };
    const historical = normalizeHistoricalFrameRequest(target);
    if (!historical && !sheetMode) {
      if (!target.tabId) {
        throw createBridgeError(
          "目标视频未在标签页中打开；未打开视频请使用 --time <sec> 截取历史帧",
          "INVALID_URL",
          {
            repair_hint: "请先在已连接的浏览器中打开该视频标签页，或传入 --time <sec> / --times <t1,t2,...> 截取历史帧。"
          }
        );
      }
      let framePair: { bvid: string; cid: string };
      switch (target.site) {
        case "youtube":
          framePair = toLegacyVideoStoragePair(target.ref);
          break;
        case "bilibili":
          framePair = { bvid: target.bvid, cid: target.cid || "" };
          break;
        default: {
          const _exhaustive: never = target;
          return _exhaustive;
        }
      }
      const result = await requestTabResult(
        target,
        { type: "agent-bridge-frame", bvid: framePair.bvid, cid: framePair.cid, ...detailField },
        ERR_FRAME_CAPTURE
      );
      if (!result) throw new Error(`${ERR_EXT_NOT_LOADED}当前帧截取`);
      return finalizeFrameResult(result);
    }

    switch (target.site) {
      case "youtube": {
        if (!target.tabId) {
          throw new Error("未在浏览器标签页中找到该 YouTube 视频，请先打开视频页后重试");
        }
        const pair = toLegacyVideoStoragePair(target.ref);
        let durationSec = target.duration;
        if (!historical && sheetMode && !target.remote) {
          try {
            const snapResp = await host.sendTabMessage(target.tabId, { type: "agent-bridge-snapshot" });
            if (snapResp?.ok && typeof snapResp.snapshot?.duration === "number" && snapResp.snapshot.duration > 0) {
              durationSec = snapResp.snapshot.duration;
            }
          } catch {
          }
        }
        const result = await requestTabResult(
          target,
          {
            type: "agent-bridge-frame",
            bvid: pair.bvid,
            cid: pair.cid,
            ...(historical
              ? {
                  targetTime: historical.targetTime,
                  times: historical.times,
                  spanSeconds: historical.spanSeconds
                }
              : durationSec !== undefined
                ? { durationSec }
                : {}),
            ...detailField,
            ...modeField
          },
          ERR_FRAME_CAPTURE
        );
        if (!result) throw new Error(`${ERR_EXT_NOT_LOADED}历史截帧`);
        return finalizeFrameResult(result);
      }
      case "bilibili": {
        let frameBvid = target.bvid;
        let cid = target.cid || "";
        let contentKind: BiliContentKind | undefined;
        let aid: string | undefined;
        let epId: string | undefined;
        let durationSec: number | undefined;
        if (!cid || target.biliTarget.kind !== "ugc" || (!historical && sheetMode)) {
          const info = await videoService.resolveVideoInfo(target);
          frameBvid = info.bvid || frameBvid;
          cid = cid || info.cid;
          if (typeof info.duration === "number" && info.duration > 0) {
            durationSec = info.duration;
          }
          if (info.contentKind === "bangumi" || info.contentKind === "cheese") {
            contentKind = info.contentKind;
            aid = info.aid || undefined;
            epId = info.epId || undefined;
          }
        }
        const input: AgentBridgeOffscreenFrameInput = {
          bvid: frameBvid,
          cid,
          ...(contentKind !== undefined ? { contentKind } : {}),
          ...(aid !== undefined ? { aid } : {}),
          ...(epId !== undefined ? { epId } : {}),
          ...(historical
            ? {
                targetTime: historical.targetTime,
                times: historical.times,
                spanSeconds: historical.spanSeconds
              }
            : durationSec !== undefined
              ? { durationSec }
              : {}),
          ...detailField,
          ...modeField
        };
        let contextTabId = target.tabId;
        if (!contextTabId && !target.remote) {
          const tabs = await host.queryTabs({ url: VIDEO_TAB_URL_PATTERNS });
          contextTabId = tabs.find((tab) => tab.id && detectSiteFromUrl(tab.url || "") === "bilibili")?.id;
        }
        if (contextTabId && !(sheetMode === "peaks" && !historical)) {
          const result = await requestTabResult(
            { ...target, tabId: contextTabId },
            { type: "agent-bridge-frame", ...input },
            ERR_FRAME_CAPTURE
          );
          if (result) return finalizeFrameResult(result);
        }
        const result = await host.captureOffscreenFrames(input);
        if (target.remote) verifyRemoteTabResult(target.remote, result);
        return finalizeFrameResult(result);
      }
      default: {
        const _exhaustive: never = target;
        return _exhaustive;
      }
    }
  };

  type CommentsOutcome = {
    comments: AgentBridgeComment[];
    commentsStatus: HotCommentsStatus;
    commentsError: string | undefined;
  };

  const buildYoutubeSubtitleResult = (
    target: ResolvedYoutubeTarget,
    content: AgentBridgeContentSubtitlesResult,
    subtitleSource: unknown,
    commentsOutcome?: CommentsOutcome
  ): AgentBridgeSubtitlesResult => {
    const provenance = createEvidenceProvenance({
      site: "youtube",
      subtitleSource,
      trackId: content.subtitle.trackId,
      language: content.subtitle.language,
      hasSubtitles: content.subtitle.items.length > 0,
      items: content.subtitle.items,
      tags: [],
      tagsStatus: "unsupported",
      ...(commentsOutcome
        ? {
            commentsStatus: commentsOutcome.commentsStatus,
            comments: commentsOutcome.comments,
            commentsError: commentsOutcome.commentsError
          }
        : { commentsEnabled: false })
    });
    return {
      video: resolveYoutubeVideo(target.ref, content),
      pages: [],
      chapters: content.chapters,
      subtitle: {
        ...content.subtitle,
        items: filterSubtitleRange(content.subtitle.items, target.from, target.to)
      },
      provenance
    };
  };

  const executeYoutube = async (
    command: AgentBridgeVideoCommand,
    target: ResolvedYoutubeTarget
  ): Promise<AgentBridgeFetchResult | AgentBridgeSubtitlesResult | AgentBridgeCommentsResult> => {
    const tabId = target.tabId;
    if (!tabId) {
      throw new Error(ERR_YT_TAB_REQUIRED);
    }
    switch (command) {
      case "comments": {
        const result = await requestTabResult(target, { type: "agent-bridge-comments" }, ERR_COMMENTS_FETCH);
        if (!result) throw new Error(ERR_EXT_NOT_LOADED);
        const comments = result.comments ?? [];
        const commentsStatus = normalizeHotCommentsStatus(
          result.commentsStatus,
          comments,
          result.commentsError
        );
        const provenance = createEvidenceProvenance({
          site: "youtube",
          hasSubtitles: false,
          tags: [],
          tagsStatus: "unsupported",
          commentsStatus,
          comments,
          commentsError: result.commentsError
        });
        return {
          video: result.video,
          comments,
          commentsStatus,
          ...(result.commentsError ? { commentsError: result.commentsError } : {}),
          provenance
        };
      }
      case "subtitles":
      case "transcribe": {
        validateSubtitleRange(target.from, target.to);
        const content =
          command === "transcribe"
            ? await requestTabResult(
                target,
                {
                  type: "agent-bridge-transcribe",
                  ...(target.force ? { force: true } : {})
                },
                "页内语音转写失败"
              )
            : await requestTabResult(target, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH);
        if (!content) throw new Error(ERR_EXT_NOT_LOADED);
        const subtitleSource =
          command === "transcribe"
            ? content.subtitle.items.length > 0
              ? "offscreen_asr"
              : "none"
            : content.subtitleSource ?? content.subtitle.source;
        return buildYoutubeSubtitleResult(target, content, subtitleSource);
      }
      case "fetch": {
        validateSubtitleRange(target.from, target.to);
        const [content, commentsOutcome] = await Promise.all([
          requestTabResult(target, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH),
          requestTabResult(target, { type: "agent-bridge-comments" }, ERR_COMMENTS_FETCH).then(
            (res): CommentsOutcome => {
              if (!res) {
                return {
                  comments: [],
                  commentsStatus: "fetch_failed",
                  commentsError: "目标标签页尚未加载扩展，无法获取热门评论"
                };
              }
              const comments = res.comments ?? [];
              const commentsStatus = normalizeHotCommentsStatus(
                res.commentsStatus,
                comments,
                res.commentsError
              );
              return {
                comments,
                commentsStatus,
                commentsError: res.commentsError
              };
            },
            (error): CommentsOutcome => {
              if (target.remote && extractBridgeErrorMeta(error)?.error_code === "INVALID_URL") throw error;
              return { comments: [], commentsStatus: "fetch_failed", commentsError: getErrorMessage(error) };
            }
          )
        ]);
        if (!content) throw new Error(ERR_EXT_NOT_LOADED);
        return {
          ...buildYoutubeSubtitleResult(
            target,
            content,
            content.subtitleSource ?? content.subtitle.source,
            commentsOutcome
          ),
          comments: commentsOutcome.comments,
          commentsStatus: commentsOutcome.commentsStatus,
          ...(commentsOutcome.commentsError ? { commentsError: commentsOutcome.commentsError } : {})
        };
      }
      default: {
        const _exhaustive: never = command;
        void _exhaustive;
        throw new Error(ERR_UNSUPPORTED_CMD);
      }
    }
  };

  const requestBiliSubtitles = async (target: ResolvedBiliTarget) => {
    try {
      return await requestTabResult(target, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH);
    } catch (error) {
      if (target.remote && !target.remote.allowTranscribe && extractBridgeErrorMeta(error)?.error_code === "NO_SUBTITLE") {
        return null;
      }
      throw error;
    }
  };

  const executeDirect = async (command: unknown, options: unknown, report?: (progress: AgentBridgeAsrProgress) => void) => {
    const requestInfo = command === "remote-video" ? parseRemoteVideoRequest(parseBridgeRequestOptions(options)) : undefined;
    const parsedCommand = requestInfo?.command ?? parseBridgeCommand(command);
    if (parsedCommand === "fetch" && !requestInfo) {
      const request = parseBridgeRequestOptions(options);
      const target = typeof request.bvid === "string" && parseBiliArticleTarget(request.bvid);
      if (target) {
        if (request.tabId !== undefined || request.from !== undefined || request.to !== undefined) {
          throw createBridgeError("读取 B 站图文时请只传链接，去掉标签页和视频时间范围。", "INVALID_URL");
        }
        const { comments, commentsError, ...article } = await fetchBiliArticle(transport, target);
        return {
          article, comments, untrusted_content: true,
          commentsStatus: normalizeHotCommentsStatus(undefined, comments, commentsError),
          ...(commentsError ? { commentsError } : {})
        };
      }
    }
    switch (parsedCommand) {
      case "status": {
        const [asr, biliAccount] = await Promise.all([
          typeof videoService.getAsrDiagnostics === "function"
            ? videoService.getAsrDiagnostics()
            : Promise.resolve(undefined),
          probeBiliAccount().catch((): BiliAccountIdentity => ({ isLogin: false }))
        ]);
        return {
          ...(asr !== undefined ? { asr } : {}),
          biliAccount
        };
      }
      case "tabs":
        return listTabs();
      case "collections":
        return host.queryCollections(parseBridgeRequestOptions(options));
      case "parts":
      case "search-parts":
        return executePartCommand(transport, parsedCommand, parseBridgeRequestOptions(options), deps.readPublicTrack);
      case "open":
        return openOrFocusVideoTab(
          parseOpenVideoInput(parseBridgeRequestOptions(options), { allowBvidAlias: true }),
          { host, transport }
        );
      case "frame":
        return captureFrames(await resolveTarget(options, requestInfo?.remote));
      case "fetch":
      case "subtitles":
      case "transcribe":
      case "comments": {
        const onProgress = parsedCommand === "transcribe" && typeof report === "function" ? report : undefined;
        onProgress?.({ stage: "preparing" });
        const target = await resolveTarget(options, requestInfo?.remote);
        switch (target.site) {
          case "youtube":
            onProgress?.({ stage: "transcribing" });
            return executeYoutube(parsedCommand, target);
          case "bilibili":
            switch (parsedCommand) {
              case "comments":
                return videoService.getComments(target);
              case "fetch": {
                return videoService.getVideoBundle(target, target.tabId ? () => requestBiliSubtitles(target) : undefined);
              }
              case "subtitles": {
                if (target.tabId) {
                  const content = await requestBiliSubtitles(target);
                  if (content) return videoService.completeContentSubtitles(target, content);
                }
                return videoService.getSubtitles(target);
              }
              case "transcribe":
                return videoService.transcribeVideo(onProgress ? { ...target, onProgress } : target);
              default: {
                const _exhaustive: never = parsedCommand;
                void _exhaustive;
                throw new Error(ERR_UNSUPPORTED_CMD);
              }
            }
          default: {
            const _exhaustive: never = target;
            return _exhaustive;
          }
        }
      }
      default: {
        const _exhaustive: never = parsedCommand;
        void _exhaustive;
        throw new Error(ERR_UNSUPPORTED_CMD);
      }
    }
  };

  const execute = async (command: unknown, options?: unknown, report?: (progress: AgentBridgeAsrProgress) => void) => {
    if (command === "remote-identity") return readRemoteIdentity(transport, parseBridgeRequestOptions(options).profileOnly === true);
    if (command !== "bound-request") return executeDirect(command, options, report);

    const { binding, command: inner, options: raw } = parseBridgeRequestOptions(options);
    if (inner !== "remote-video" && inner !== "tabs" && inner !== "collections" &&
        inner !== "parts" && inner !== "search-parts") {
      throw createBridgeError(ERR_UNSUPPORTED_CMD, "INVALID_URL");
    }
    const request = parseBridgeRequestOptions(raw);
    const explicitYoutube = inner === "remote-video" && request.tabId === undefined &&
      typeof request.bvid === "string" && parseTargetInput(request.bvid).site === "youtube";
    return executeWithBinding(binding, transport, explicitYoutube, () => executeDirect(inner, request, report));
  };

  return {
    listTabs,
    execute,
    getAsrDiagnostics: () =>
      typeof videoService.getAsrDiagnostics === "function"
        ? videoService.getAsrDiagnostics()
        : Promise.resolve(undefined)
  };
}
