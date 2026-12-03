import { probeBiliAccountIdentity, type BiliAccountIdentity } from "../bilibili/account-probe.js";
import type {
  CollectionOrder,
  CollectionsQueryInput,
  CollectionsSource
} from "../bilibili/collections-api.js";
import { bgFetchJson, type JsonTransport } from "../bilibili/gateway-core.js";
import { extractBvid, extractPageIndex } from "../bilibili/video-id-shared.js";
import { ensureOffscreenDocument, withBiliMediaSessionRule } from "../core/offscreen-host.js";
import {
  parseBvid,
  parseCid,
  parseYoutubeVideoId,
  type Bvid,
  type Cid
} from "../shared/brand.js";
import { getErrorMessage, withTimeout } from "../shared/error-helpers.js";
import { createEvidenceProvenance } from "../shared/provenance.js";
import {
  buildVideoFrameProvenance,
  expandAndDedupeFrameTargets,
  isVideoFrameDetail,
  isVideoFrameQualityWarning,
  isVideoFrameResolution,
  parseVideoFrameDetail,
  type VideoFrameProvenance
} from "../shared/video-frame-detail.js";
import { normalizeHotCommentsStatus, type HotCommentsStatus } from "../shared/video-dto.js";
import type { ContentScriptMessage, ResponseOf } from "../shared/messaging-protocol.js";
import {
  detectSiteFromUrl,
  extractYoutubeVideoId,
  normalizeSiteId,
  resolveVideoStorageKey
} from "../shared/site.js";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef,
  toLegacyVideoStoragePair,
  type YoutubeVideoRef
} from "../shared/video-ref.js";
import { sendMessageToTab } from "../shared/tab-utils.js";
import {
  MAX_BRIDGE_FRAMES_PER_REQUEST,
  type AgentBridgeCollectionsOptions,
  type AgentBridgeCollectionsResult,
  type AgentBridgeComment,
  type AgentBridgeCommentsResult,
  type AgentBridgeContentSubtitlesResult,
  type AgentBridgeFetchResult,
  type AgentBridgeFramesResult,
  type AgentBridgeOffscreenCollectionsResponse,
  type AgentBridgeOffscreenFrameMessage,
  type AgentBridgeOffscreenFrameResponse,
  type AgentBridgeRequestOptions,
  type AgentBridgeSubtitlesResult,
  type AgentBridgeTabSnapshot,
  type AgentBridgeTabsResult,
  type AgentBridgeVideo
} from "./protocol.js";
import {
  openOrFocusVideoTab,
  type OpenVideoInput
} from "./open-video.js";
import {
  createAgentBridgeVideoService,
  filterSubtitleRange,
  validateSubtitleRange,
  type AgentBridgeVideoService
} from "./video-service.js";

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
const VIDEO_URL_PATTERNS = [
  "https://www.bilibili.com/video/*",
  "https://www.bilibili.com/list/*",
  "https://www.bilibili.com/festival/*",
  "https://www.youtube.com/watch*"
];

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

export interface AgentBridgeCommandRouterDeps {
  host?: Partial<AgentBridgeHostAdapter>;
  videoService?: AgentBridgeVideoService;
  transport?: JsonTransport;
  probeBiliAccount?: () => Promise<BiliAccountIdentity>;
}

export interface AgentBridgeCommandRouter {
  listTabs: () => Promise<AgentBridgeTabsResult>;
  execute: (command: unknown, options?: unknown) => Promise<unknown>;
}

type AgentBridgeCommand = "status" | "tabs" | "frame" | "fetch" | "subtitles" | "transcribe" | "comments" | "collections" | "open";
type AgentBridgeVideoCommand = Exclude<AgentBridgeCommand, "status" | "tabs" | "frame" | "collections" | "open">;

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
    case "open":
      return command;
    default:
      throw new Error(ERR_UNSUPPORTED_CMD);
  }
}

function parseOpenCommandOptions(rawOptions: unknown): OpenVideoInput {
  const o = parseBridgeRequestOptions(rawOptions);
  return {
    video: typeof o.video === "string" ? o.video : typeof o.bvid === "string" ? o.bvid : "",
    ...(o.page !== undefined ? { page: o.page as number } : {}),
    ...(o.time !== undefined ? { time: o.time as number | string } : {}),
    ...(o.active !== undefined ? { active: o.active as boolean } : {})
  };
}

function parseCollectionsCommandOptions(rawOptions: unknown): CollectionsQueryInput {
  const options = parseBridgeRequestOptions(rawOptions);
  const input: CollectionsQueryInput = {};
  if (typeof options.source === "string" && options.source.trim()) {
    input.source = options.source.trim() as CollectionsSource;
  }
  if (typeof options.folder === "string" && options.folder.trim()) {
    input.folder = options.folder.trim();
  }
  if (typeof options.keyword === "string" && options.keyword.trim()) {
    input.keyword = options.keyword.trim();
  }
  if (typeof options.order === "string" && options.order.trim()) {
    input.order = options.order.trim() as CollectionOrder;
  }
  if (options.page !== undefined) {
    const page = Number(options.page);
    if (Number.isFinite(page) && page >= 1) {
      input.page = Math.floor(page);
    }
  }
  if (options.pageSize !== undefined) {
    const pageSize = Number(options.pageSize);
    if (Number.isFinite(pageSize) && pageSize >= 1) {
      input.pageSize = Math.floor(pageSize);
    }
  }
  if (options.includeInvalid === true) {
    input.includeInvalid = true;
  }
  return input;
}

type ParsedTarget =
  | {
      readonly site: "bilibili";
      readonly bvid: Bvid;
      readonly pageIndex: number;
      readonly cid?: Cid;
    }
  | {
      readonly site: "youtube";
      readonly ref: YoutubeVideoRef;
      readonly pageIndex: 1;
    };

type BridgeQueryRangeOptions = Omit<AgentBridgeRequestOptions, "tabId" | "bvid">;

type ResolvedBiliTarget = BridgeQueryRangeOptions & {
  readonly site: "bilibili";
  readonly bvid: Bvid;
  readonly pageIndex: number;
  readonly cid?: Cid;
  readonly tabId?: number;
};

type ResolvedYoutubeTarget = BridgeQueryRangeOptions & {
  readonly site: "youtube";
  readonly ref: YoutubeVideoRef;
  readonly pageIndex: 1;
  readonly tabId?: number;
};

type ResolvedTarget = ResolvedBiliTarget | ResolvedYoutubeTarget;

function extractYoutubeTargetId(value: string): string {
  const input = value.trim();
  if (!input) return "";
  const directWatch = extractYoutubeVideoId(input);
  if (directWatch) return directWatch;
  const bareId = parseYoutubeVideoId(input);
  if (bareId) return bareId;
  if (detectSiteFromUrl(input) !== "youtube") return "";
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      return parseYoutubeVideoId(parsed.pathname.replace(/^\/+/, "").split("/")[0] || "") ?? "";
    }
    if (parsed.pathname.replace(/\/+$/, "") === "/watch") {
      return parseYoutubeVideoId(parsed.searchParams.get("v") || "") ?? "";
    }
  } catch {
  }
  return "";
}

function parseTargetInput(value: unknown): ParsedTarget {
  const input = String(value || "").trim();
  const bvid = parseBvid(input) ?? parseBvid(extractBvid(input));
  if (bvid) {
    return { site: "bilibili", bvid, pageIndex: extractPageIndex(input) };
  }
  const youtubeRef = createYoutubeVideoRef(extractYoutubeTargetId(input));
  if (youtubeRef) {
    return { site: "youtube", ref: youtubeRef, pageIndex: 1 };
  }
  throw new Error("请传入有效的 BV 号、YouTube 视频 ID 或视频链接");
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
    case "bilibili":
      return {
        site: "bilibili",
        tabId: tab.id || 0,
        bvid: extractBvid(url),
        cid: "",
        title: tab.title || "",
        currentTime: 0,
        duration: 0,
        subtitlesReady: false
      };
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
    ...(options.detail !== undefined ? { detail: parseVideoFrameDetail(options.detail) } : {})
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
      throw new Error(ERR_NON_EMPTY_TIMES);
    }
    times = target.times.map((raw) => {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`--times 必须包含${ERR_NON_NEG_SECONDS}`);
      }
      return value;
    });
  } else {
    const targetTime = Number(target.targetTime);
    if (!Number.isFinite(targetTime) || targetTime < 0) {
      throw new Error(`--time 必须是${ERR_NON_NEG_SECONDS}`);
    }
    times = [targetTime];
  }
  const spanSeconds = target.spanSeconds === undefined ? 0 : Number(target.spanSeconds);
  if (!Number.isFinite(spanSeconds) || spanSeconds < 0) {
    throw new Error(`--span 必须是${ERR_NON_NEG_SECONDS}`);
  }
  const totalFrames = expandAndDedupeFrameTargets({ times, spanSeconds }).targets.length;
  if (totalFrames > MAX_BRIDGE_FRAMES_PER_REQUEST) {
    throw new Error(
      `单次截帧最多支持 ${MAX_BRIDGE_FRAMES_PER_REQUEST} 帧（当前展开后为 ${totalFrames} 帧），请分批请求或减小 spanSeconds`
    );
  }
  const firstTime = times[0];
  if (firstTime === undefined) {
    throw new Error(ERR_NON_EMPTY_TIMES);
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
  return {
    ok: false,
    ...(typeof raw.error === "string" ? { error: raw.error } : {})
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
        throw new Error(response?.error || "Offscreen 文档未完成视频截帧");
      }
      return response.result;
    } catch (error) {
      throw new Error(getErrorMessage(error));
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

async function defaultQueryOffscreenCollections(
  options: AgentBridgeCollectionsOptions
): Promise<AgentBridgeCollectionsResult> {
  await ensureOffscreenDocument();
  const raw = (await chrome.runtime.sendMessage({
    type: "agent-bridge-offscreen-collections",
    options
  })) as AgentBridgeOffscreenCollectionsResponse | undefined;
  if (!isRecord(raw) || raw.ok !== true) {
    throw new Error((isRecord(raw) && typeof raw.error === "string" && raw.error) || "Offscreen 文档未完成片单查询");
  }
  return raw.result as AgentBridgeCollectionsResult;
}

function createDefaultHostAdapter(): AgentBridgeHostAdapter {
  return {
    queryTabs: (queryInfo) => chrome.tabs.query(queryInfo),
    getTab: (tabId) => chrome.tabs.get(tabId),
    sendTabMessage: (tabId, message) => sendMessageToTab(tabId, message),
    captureOffscreenFrames: defaultCaptureOffscreenFrames,
    queryCollections: defaultQueryOffscreenCollections,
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
  const defaultHost = createDefaultHostAdapter();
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
  const videoService = deps.videoService || createAgentBridgeVideoService();
  const transport = deps.transport || bgFetchJson;
  const probeBiliAccount = deps.probeBiliAccount || (() => probeBiliAccountIdentity(transport));

  const readTabSnapshot = async (tab: chrome.tabs.Tab): Promise<AgentBridgeTabSnapshot> => {
    const fallback = fallbackTabSnapshot(tab);
    if (!tab.id) return fallback;
    const response = await withTimeout(
      host.sendTabMessage(tab.id, { type: "agent-bridge-snapshot" }).catch(() => undefined),
      TAB_SNAPSHOT_TIMEOUT_MS
    );
    const snapshot = response?.ok && response.snapshot ? response.snapshot : null;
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
    return {
      ...(site !== undefined ? { site } : {}),
      tabId: fallback.tabId,
      bvid: pair ? pair.bvid : rawBvid,
      cid: pair ? pair.cid : rawCid || (site === "youtube" ? fallback.cid : ""),
      title: String(snapshot.title || fallback.title),
      currentTime: Number.isFinite(snapshot.currentTime) ? Number(snapshot.currentTime) : 0,
      duration: Number.isFinite(snapshot.duration) ? Number(snapshot.duration) : 0,
      subtitlesReady: snapshot.subtitlesReady === true
    };
  };

  const listTabs = async (): Promise<AgentBridgeTabsResult> => {
    const [tabs, activeTabs] = await Promise.all([
      host.queryTabs({ url: VIDEO_URL_PATTERNS }),
      host.queryTabs({ active: true, currentWindow: true, url: VIDEO_URL_PATTERNS }).catch((): chrome.tabs.Tab[] => [])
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
      throw new Error(ERR_UNSUPPORTED_TAB);
    }
    switch (site) {
      case "youtube": {
        const ref = fromLegacyVideoStoragePair({
          site: "youtube",
          bvid: snapshot.bvid,
          cid: snapshot.cid
        });
        if (!ref || ref.site !== "youtube") {
          throw new Error(ERR_UNSUPPORTED_TAB);
        }
        return {
          site: "youtube",
          ref,
          pageIndex: 1,
          tabId: snapshot.tabId
        };
      }
      case "bilibili": {
        const bvid = parseBvid(snapshot.bvid);
        if (!bvid) {
          throw new Error(ERR_UNSUPPORTED_TAB);
        }
        const cid = parseCid(snapshot.cid);
        return {
          site: "bilibili",
          bvid,
          pageIndex: extractPageIndex(tab.url || ""),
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

  const resolveTarget = async (rawOptions: unknown): Promise<ResolvedTarget> => {
    const options = parseBridgeRequestOptions(rawOptions);
    let target: ResolvedTarget;
    if (options.tabId !== undefined) {
      const tabId = Number(options.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) throw new Error("--tab 必须是正整数标签页 ID");
      target = await snapshotTarget(await host.getTab(tabId));
    } else if (String(options.bvid || "").trim()) {
      const parsed = parseTargetInput(options.bvid);
      const tabs = await host.queryTabs({ url: VIDEO_URL_PATTERNS });
      switch (parsed.site) {
        case "youtube": {
          const match = tabs.find((tab) => {
            const tabRef = createYoutubeVideoRef(extractYoutubeVideoId(tab.url || ""));
            return tabRef !== null && isSameVideoRef(tabRef, parsed.ref);
          });
          if (!match?.id) {
            throw new Error(ERR_YT_TAB_REQUIRED);
          }
          const tabTarget = await snapshotTarget(match);
          target = tabTarget.site === "youtube" ? { ...parsed, ...tabTarget } : { ...parsed, tabId: match.id };
          break;
        }
        case "bilibili": {
          const match = tabs.find(
            (tab) =>
              extractBvid(tab.url || "") === parsed.bvid && extractPageIndex(tab.url || "") === parsed.pageIndex
          );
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
      const [tab] = await host.queryTabs({ active: true, currentWindow: true, url: VIDEO_URL_PATTERNS });
      if (!tab) throw new Error(`当前活动标签页不是支持的视频页（B 站 / YouTube），请使用 --tab 或 --bvid 指定目标`);
      target = await snapshotTarget(tab);
    }
    return attachRequestOptions(target, options);
  };

  const unwrapTabResult = <T>(
    response: { ok: true; result: T } | { ok: false; error?: string } | undefined,
    fallbackError: string
  ): T | null => {
    if (!response) return null;
    if (!response.ok) {
      throw new Error(response.error || fallbackError);
    }
    if (!response.result) {
      throw new Error(fallbackError);
    }
    return response.result;
  };

  const requestTabResult = async <M extends AgentBridgeTabResultMessage>(
    tabId: number,
    message: M,
    fallbackError: string
  ): Promise<Extract<ResponseOf<M>, { ok: true }>["result"] | null> => {
    let response: ResponseOf<M> | undefined;
    try {
      response = await host.sendTabMessage(tabId, message);
    } catch {
      return null;
    }
    return unwrapTabResult<Extract<ResponseOf<M>, { ok: true }>["result"]>(response, fallbackError);
  };

  const captureFrames = async (options: unknown): Promise<AgentBridgeFramesResult> => {
    const target = await resolveTarget(options);
    const explicitDetail = target.detail !== undefined ? parseVideoFrameDetail(target.detail) : undefined;
    const detailField = explicitDetail !== undefined ? { detail: explicitDetail } : {};
    const finalizeFrameResult = (result: AgentBridgeFramesResult): AgentBridgeFramesResult => {
      const normalized = buildVideoFrameProvenance(
        [
          ...(result.provenance ? [result.provenance] : []),
          ...result.frames
        ],
        explicitDetail ?? "low"
      );
      return {
        ...result,
        provenance: normalized
      };
    };
    const historical = normalizeHistoricalFrameRequest(target);
    if (!historical) {
      if (!target.tabId) {
        throw new Error("目标视频未在标签页中打开；未打开视频请使用 --time <sec> 截取历史帧");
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
        target.tabId,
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
        const result = await requestTabResult(
          target.tabId,
          {
            type: "agent-bridge-frame",
            bvid: pair.bvid,
            cid: pair.cid,
            targetTime: historical.targetTime,
            times: historical.times,
            spanSeconds: historical.spanSeconds,
            ...detailField
          },
          ERR_FRAME_CAPTURE
        );
        if (!result) throw new Error(`${ERR_EXT_NOT_LOADED}历史截帧`);
        return finalizeFrameResult(result);
      }
      case "bilibili": {
        const cid = target.cid || (await videoService.resolveVideoInfo(target)).cid;
        const input: AgentBridgeOffscreenFrameInput = {
          bvid: target.bvid,
          cid,
          targetTime: historical.targetTime,
          times: historical.times,
          spanSeconds: historical.spanSeconds,
          ...detailField
        };
        let contextTabId = target.tabId;
        if (!contextTabId) {
          const tabs = await host.queryTabs({ url: VIDEO_URL_PATTERNS });
          contextTabId = tabs.find((tab) => tab.id && detectSiteFromUrl(tab.url || "") === "bilibili")?.id;
        }
        if (contextTabId) {
          const result = await requestTabResult(
            contextTabId,
            { type: "agent-bridge-frame", ...input },
            ERR_FRAME_CAPTURE
          );
          if (result) return finalizeFrameResult(result);
        }
        return finalizeFrameResult(await host.captureOffscreenFrames(input));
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
        const result = await requestTabResult(tabId, { type: "agent-bridge-comments" }, ERR_COMMENTS_FETCH);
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
                tabId,
                {
                  type: "agent-bridge-transcribe",
                  ...(target.force ? { force: true } : {})
                },
                "页内语音转写失败"
              )
            : await requestTabResult(tabId, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH);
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
          requestTabResult(tabId, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH),
          requestTabResult(tabId, { type: "agent-bridge-comments" }, ERR_COMMENTS_FETCH).then(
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
            (error): CommentsOutcome => ({
              comments: [],
              commentsStatus: "fetch_failed",
              commentsError: getErrorMessage(error)
            })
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

  const execute = async (command: unknown, options?: unknown): Promise<unknown> => {
    const parsedCommand = parseBridgeCommand(command);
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
        return host.queryCollections(parseCollectionsCommandOptions(options));
      case "open":
        return openOrFocusVideoTab(parseOpenCommandOptions(options), { host, transport });
      case "frame":
        return captureFrames(options);
      case "fetch":
      case "subtitles":
      case "transcribe":
      case "comments": {
        const target = await resolveTarget(options);
        switch (target.site) {
          case "youtube":
            return executeYoutube(parsedCommand, target);
          case "bilibili":
            switch (parsedCommand) {
              case "comments":
                return videoService.getComments(target);
              case "fetch": {
                const tabId = target.tabId;
                return videoService.getVideoBundle(
                  target,
                  tabId
                    ? () => requestTabResult(tabId, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH)
                    : undefined
                );
              }
              case "subtitles": {
                if (target.tabId) {
                  const content = await requestTabResult(target.tabId, { type: "agent-bridge-subtitles" }, ERR_SUBTITLE_FETCH);
                  if (content) return videoService.completeContentSubtitles(target, content);
                }
                return videoService.getSubtitles(target);
              }
              case "transcribe":
                return videoService.transcribeVideo(target);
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

  return {
    listTabs,
    execute
  };
}
