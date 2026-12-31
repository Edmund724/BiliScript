import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import { prepareAsrTrack } from "@biliscript/core/asr/spacing";
import { fetchBiliOfficialSummary } from "@biliscript/core/bilibili/official-summary";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import { buildCanonicalVideoUrl, type BiliResolvedTarget } from "../bilibili/video-id-shared.js";
import {
  fetchBiliTargetMeta,
  fetchSubtitleBundle,
  resolveBiliSubtitleAccessBlocker,
  resolveBiliTargetUnit,
  type BiliSubtitleAccessBlocker,
  type Chapter,
  type FetchSubtitleBundleParams,
  type SubtitleTrack,
  type VideoMeta,
  type VideoPage
} from "@biliscript/core/bilibili/video-api";
import {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsResultJson
} from "@biliscript/core/bilibili/hot-comments";
import { getSettingsSnapshot, getProviderStore } from "../core/settings-snapshot.js";
import { resolveAsrRuntimeSnapshot } from "../core/provider-handlers.js";
import { hasHostPermission } from "../core/host-permissions.js";
import { isOffscreenDocumentSender, withBiliMediaSessionRule } from "../core/offscreen-host.js";
import type { PlayurlRestrictedNoSubtitleReason } from "../asr/audio-source.js";
import { normalizeAsrVideoMetadata } from "../asr/protocol.js";
import type { AsrProvider } from "../asr/asr-provider-store.js";
import { bridgeAsrConfigHash, bridgeAsrConfigKey } from "./asr-config.js";
import { isKeylessAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { shouldBlockSiliconFlowAutoFallback } from "@biliscript/core/asr/siliconflow-billing-guard";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  createEvidenceProvenance,
  resolveEvidenceSubtitleSource,
  type EvidenceSubtitleSource
} from "@biliscript/core/shared/provenance";
import type { BiliContentKind } from "@biliscript/reader/shared/site";
import {
  normalizeVideoTags,
  normalizeVideoTagsStatus,
  type HotCommentsStatus
} from "@biliscript/core/shared/video-dto";
import { createBiliVideoRef, type BiliVideoRef } from "@biliscript/core/shared/video-ref";
import { beginAsrRecovery } from "../asr/recovery.js";
import { defaultAsrRecovery } from "../subtitle/subtitle-cache-handler.js";
import {
  buildDirectSubtitleCacheKey as getSubtitleCacheKey,
  clearDirectSubtitleCacheByKey as clearSubtitleCacheByKey,
  loadDirectPreferredNativeSubtitle as loadPreferredNativeSubtitle,
  loadDirectSubtitleFromCache as loadSubtitleFromCache,
  persistDirectAsrSubtitleToCache as persistAsrSubtitleToCache
} from "../subtitle/direct-subtitle-cache.js";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { shouldAutoTranscribeOnVideoOpen } from "@biliscript/core/settings/validators";
import { buildAsrSubtitleLabel } from "@biliscript/core/subtitle/labels";
import type { TrackIdentity } from "@biliscript/core/subtitle/source-key";
import {
  attachBridgeErrorMeta,
  classifyExtensionBridgeError,
  createBridgeError,
  createErrorFromBridgeResponse,
  extractBridgeErrorMeta,
  unknownTranscriptionError,
  type AgentBridgeErrorCode
} from "./error-meta.js";
import type {
  AgentBridgeAsrDiagnostics,
  AgentBridgeAsrProgress,
  AgentBridgeComment,
  AgentBridgeCommentsResult,
  AgentBridgeContentSubtitlesResult,
  AgentBridgeFetchResult,
  AgentBridgeOffscreenAsrMessage,
  AgentBridgeOffscreenAsrResponse,
  AgentBridgeRemotePermissions,
  AgentBridgeSubtitle,
  AgentBridgeSubtitleItem,
  AgentBridgeSubtitlesResult,
  AgentBridgeVideo
} from "./protocol.js";

type ReportProgress = (progress: AgentBridgeAsrProgress) => void;

export interface AgentBridgeSubtitleQuery {
  onProgress?: ReportProgress;
  bvid: string;
  remote?: AgentBridgeRemotePermissions;
  remoteMeta?: VideoMeta;
  biliTarget?: BiliResolvedTarget;
  pageIndex?: number;
  cid?: string;
  from?: number;
  to?: number;
  force?: boolean;
}

interface ResolvedVideo {
  ref: BiliVideoRef;
  realBvid: string;
  contentKind: BiliContentKind;
  epId: string;
  seasonId: string;
  isPreview: boolean;
  subtitleBundleParams: FetchSubtitleBundleParams;
  meta: VideoMeta;
  page: VideoPage;
  video: AgentBridgeVideo;
}

export type AgentBridgeTranscribeOptions = Omit<AgentBridgeOffscreenAsrMessage, "type" | "bvid" | "cid"> & {
  onProgress?: ReportProgress;
};

interface AsrRuntime {
  enabled: boolean;
  provider: AsrProvider | null;
  providerCount?: number;
  hasApiKey?: boolean;
  hostPermissionGranted?: boolean;
  siliconFlowPaidConfirmed?: boolean;
  language: string;
}

const ASR_SETTINGS_UI = "请在浏览器扩展「设置 → 语音识别」";
const ASR_KEY_SCOPE_SUFFIX = "，而非 DSH 或 AI 模型平台）。";
const ASR_SILICONFLOW_PAID_BLOCKED_CLI_ERROR =
  "当前激活的硅基流动语音转写模型已转为按量计费，已阻止静默扣费。请在浏览器扩展内手动触发一次转写以确认按量计费，或在「设置 → 语音识别」中切换为免费平台（阿里云百炼 / Groq / 腾讯云 ASR）。";

type BridgeAccessBlocker = BiliSubtitleAccessBlocker | PlayurlRestrictedNoSubtitleReason;

const ACCESS_BLOCKER_CLI_ERRORS: Record<BridgeAccessBlocker, string> = {
  "upower-exclusive": "该视频为充电专属视频，当前账号无法获取完整音轨，不能进行 ASR 转写",
  "bili-login-required": "未登录 B 站，无法获取视频自带字幕。请在浏览器登录 B 站后重试。",
  "bili-vip-required": "该剧集或课程需开通大会员或付费购买后才能获取完整音轨，无法进行 ASR 转写。",
  "bili-preview-only": "该剧集或课程当前仅可试看（非完整音轨），已中止 ASR 转写以避免污染字幕缓存。",
  "bili-region-limited": "该剧集受版权地区限制，当前账号无法获取音轨，无法进行 ASR 转写。"
};

const ASR_DISABLED_CLI_ERROR =
  "该视频没有可用字幕，且扩展「无字幕自动语音转写」未开启。如需自动转写请在扩展设置中开启「语音识别 → 无字幕自动转写」，或直接调用 biliscript_transcribe（CLI: transcribe）按需转写。";

function isLocalhostBaseUrl(baseUrl: unknown): boolean {
  const raw = String(baseUrl || "").trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export interface AgentBridgeVideoServiceDeps {
  recover?: typeof defaultAsrRecovery;
  transport?: JsonTransport;
  readPublicTrack?: (aid: string, cid: string, trackPath: string) => Promise<unknown>;
  getAsrRuntime?: () => Promise<AsrRuntime>;
  transcribe?: (
    bvid: string,
    cid: string,
    options: AgentBridgeTranscribeOptions
  ) => Promise<AgentBridgeSubtitleItem[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createAccessBlockerError(blocker: BridgeAccessBlocker): Error {
  const code: AgentBridgeErrorCode = blocker === "bili-region-limited" ? "INTERNAL_ERROR" : "AUTH_REQUIRED";
  return createBridgeError(ACCESS_BLOCKER_CLI_ERRORS[blocker], code, { reason: blocker });
}

function canTranscribe({ remote }: AgentBridgeSubtitleQuery): boolean {
  return remote === undefined || remote.allowTranscribe === true;
}

function remoteTranscribeDisabledError(): Error {
  return createBridgeError("当前远程连接未获语音转写权限。", "NO_SUBTITLE", {
    reason: "remote-transcribe-disabled",
    repair_hint: "请先在浏览器扩展内手动转写，再读取字幕。"
  });
}

function parseOffscreenAsrResponse(raw: unknown): AgentBridgeOffscreenAsrResponse | undefined {
  if (!isRecord(raw) || typeof raw.ok !== "boolean") {
    return undefined;
  }
  if (raw.ok) {
    if (!Array.isArray(raw.items)) {
      return undefined;
    }
    const items = raw.items
      .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.content === "string")
      .map((item) => ({
        from: Number(item.from) || 0,
        to: Number(item.to) || Number(item.from) || 0,
        content: String(item.content)
      }));
    return { ok: true, items };
  }
  const meta = extractBridgeErrorMeta(raw);
  return {
    ok: false,
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
    ...(meta ?? {})
  };
}

async function defaultTranscribe(
  bvid: string,
  cid: string,
  { onProgress, ...options }: AgentBridgeTranscribeOptions
): Promise<AgentBridgeSubtitleItem[]> {
  return withBiliMediaSessionRule("audio-xhr", async () => {
    const receive = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (!isRecord(message) || message.type !== "agent-bridge-asr-progress" || message.recoveryId !== options.recoveryId ||
          sender.id !== chrome.runtime.id || !isOffscreenDocumentSender(sender)) return;
      const { completed, total } = message;
      if (typeof completed !== "number" || !Number.isSafeInteger(completed) || completed < 0) return;
      if (total !== undefined && (typeof total !== "number" || !Number.isSafeInteger(total) || total <= 0 || completed > total)) return;
      onProgress?.({
        stage: "transcribing", completed, ...(total !== undefined ? { total } : {}),
        ...(message.checkpointFailed === true ? { checkpointFailed: true } : {})
      });
    };
    if (onProgress) chrome.runtime.onMessage.addListener(receive);
    let response;
    try {
      response = parseOffscreenAsrResponse(
        await chrome.runtime.sendMessage({ type: "agent-bridge-offscreen-asr", bvid, cid, ...options })
      );
    } finally {
      if (onProgress) chrome.runtime.onMessage.removeListener(receive);
    }
    if (!response || (!response.ok && !response.error && !response.error_code && !response.reason)) {
      throw unknownTranscriptionError();
    }
    if (!response.ok) {
      throw createErrorFromBridgeResponse(response, "Offscreen 文档未完成语音转写");
    }
    return response.items;
  });
}

async function defaultAsrRuntime(): Promise<AsrRuntime> {
  const store = getProviderStore("asr");
  const snapshot = await resolveAsrRuntimeSnapshot({
    getMergedSettings: getSettingsSnapshot,
    loadProviders: async () => (await store).providers,
    getAsrProviderKey: async (providerId) => (await store).keys[providerId] || "",
    getAiStore: () => getProviderStore("ai")
  });
  const provider = snapshot.activeProvider?.enabled !== false ? snapshot.activeProvider : null;
  const hostPermissionGranted =
    provider &&
    snapshot.permissionOrigins.length > 0 &&
    typeof globalThis.chrome?.permissions?.contains === "function"
      ? (
          await Promise.all(snapshot.permissionOrigins.map((origin) => hasHostPermission(origin)))
        ).every(Boolean)
      : undefined;
  return {
    enabled: shouldAutoTranscribeOnVideoOpen(snapshot.asrAutoFallback),
    provider,
    providerCount: snapshot.providers.filter((item) => item.enabled !== false).length,
    hasApiKey: Boolean(provider && snapshot.activeKey),
    ...(hostPermissionGranted !== undefined ? { hostPermissionGranted } : {}),
    siliconFlowPaidConfirmed: snapshot.asrSiliconFlowPaidConfirmed,
    language: String(snapshot.asrLanguage || "").trim() || "auto"
  };
}

function normalizeItems(items: unknown): AgentBridgeSubtitleItem[] {
  return normalizeSubtitleItems(items)
    .map((item) => ({
      from: Number(item.from) || 0,
      to: Number(item.to) || Number(item.from) || 0,
      content: String(item.content || "").trim()
    }))
    .sort((a, b) => a.from - b.from);
}

function resolveRestrictedReason(error: unknown): PlayurlRestrictedNoSubtitleReason | null {
  if (!isRecord(error)) return null;
  const noSub = typeof error.noSubtitleReason === "string" ? error.noSubtitleReason : "";
  if (
    noSub === "bili-vip-required" ||
    noSub === "bili-preview-only" ||
    noSub === "bili-region-limited"
  ) {
    return noSub;
  }
  const reason = typeof error.reason === "string" ? error.reason : "";
  if (
    reason === "bili-vip-required" ||
    reason === "bili-preview-only" ||
    reason === "bili-region-limited"
  ) {
    return reason;
  }
  if (reason === "vip-or-paid-required") return "bili-vip-required";
  if (reason === "preview-only") return "bili-preview-only";
  if (reason === "region-limited") return "bili-region-limited";
  return null;
}

function parseQueryTarget(query: AgentBridgeSubtitleQuery): {
  target: BiliResolvedTarget;
  pageIndex?: number;
} {
  if (query.biliTarget) {
    const targetPage =
      (query.biliTarget.kind === "ugc" || query.biliTarget.kind === "ugc-av") && query.biliTarget.pageIndex
        ? query.biliTarget.pageIndex
        : undefined;
    const effectivePage = query.pageIndex ?? targetPage;
    return {
      target: query.biliTarget,
      ...(effectivePage !== undefined ? { pageIndex: effectivePage } : {})
    };
  }
  const parsed = parseBiliTargetInput(query.bvid);
  if (!parsed.ok) {
    throw createBridgeError(parsed.message, "INVALID_URL");
  }
  const targetPage =
    (parsed.target.kind === "ugc" || parsed.target.kind === "ugc-av") && parsed.target.pageIndex
      ? parsed.target.pageIndex
      : undefined;
  const effectivePage = query.pageIndex ?? targetPage;
  return {
    target: parsed.target,
    ...(effectivePage !== undefined ? { pageIndex: effectivePage } : {})
  };
}

function resolveCommentsParams(resolved: {
  contentKind: BiliContentKind;
  aid: string;
  epId: string;
}): { oid: string; replyType: number } {
  if (resolved.contentKind === "cheese") {
    return { oid: resolved.epId, replyType: CHEESE_REPLY_TYPE };
  }
  return { oid: resolved.aid, replyType: DEFAULT_REPLY_TYPE };
}

function resolveVideo(
  target: BiliResolvedTarget,
  meta: VideoMeta,
  pageIndex?: number,
  cid = ""
): ResolvedVideo {
  const unit = resolveBiliTargetUnit(target, meta, {
    ...(cid ? { cid } : {}),
    ...(pageIndex !== undefined ? { pageIndex } : {})
  });
  if (!unit.cid) throw new Error("视频信息缺少 cid，无法获取字幕或评论");
  const ref = createBiliVideoRef({ bvid: unit.storageBvid, cid: unit.cid });
  if (!ref) throw new Error("视频信息缺少有效的视频标识或 cid，无法获取字幕或评论");
  const resolvedPage: VideoPage = unit.page
    ? { ...unit.page, cid: ref.cid }
    : {
        cid: ref.cid,
        page: unit.pageIndex,
        part: unit.pageTitle,
        duration: unit.duration
      };
  const tags = normalizeVideoTags(meta.tags);
  const tagsStatus = normalizeVideoTagsStatus(meta.tagsStatus, "bilibili", tags);
  const canonicalUrl = buildCanonicalVideoUrl(
    ref.bvid,
    unit.contentKind === "ugc" ? unit.pageIndex : 1,
    "bilibili"
  );
  return {
    ref,
    realBvid: unit.realBvid,
    contentKind: unit.contentKind,
    epId: unit.epId,
    seasonId: unit.seasonId,
    isPreview: unit.isPreview,
    subtitleBundleParams: unit.subtitleBundleParams,
    meta,
    page: resolvedPage,
    video: {
      bvid: ref.bvid,
      aid: unit.aid,
      cid: ref.cid,
      ...(canonicalUrl ? { url: canonicalUrl } : {}),
      ...(unit.contentKind !== "ugc" ? { contentKind: unit.contentKind } : {}),
      ...(unit.epId ? { epId: unit.epId } : {}),
      ...(unit.seasonId ? { seasonId: unit.seasonId } : {}),
      ...(unit.isPreview ? { isPreview: true } : {}),
      title: meta.title,
      author: meta.author,
      description: meta.description,
      uploadDate: meta.uploadDate,
      duration: unit.duration,
      page: unit.pageIndex,
      pageCount: unit.pageCount,
      tags,
      tagsStatus
    }
  };
}

export function validateSubtitleRange(from = 0, to = Number.POSITIVE_INFINITY): void {
  if (!Number.isFinite(from) || from < 0 || (!(to === Number.POSITIVE_INFINITY) && (!Number.isFinite(to) || to < 0))) {
    throw createBridgeError("--from 与 --to 必须是非负秒数", "INVALID_URL");
  }
  if (to < from) throw createBridgeError("--to 不能小于 --from", "INVALID_URL");
}

export function filterSubtitleRange(
  items: AgentBridgeSubtitleItem[],
  from = 0,
  to = Number.POSITIVE_INFINITY
): AgentBridgeSubtitleItem[] {
  validateSubtitleRange(from, to);
  return items.filter((item) => item.to >= from && item.from <= to);
}

export type AgentBridgeVideoService = ReturnType<typeof createAgentBridgeVideoService>;

const activeAsr = new Map<string, {
  result: Promise<AgentBridgeSubtitleItem[]>;
  subscribe: (listener: ReportProgress) => void;
}>();

export function createAgentBridgeVideoService(deps: AgentBridgeVideoServiceDeps = {}) {
  const transport = deps.transport || bgFetchJson;
  const getAsrRuntime = deps.getAsrRuntime || defaultAsrRuntime;
  const transcribe = deps.transcribe || defaultTranscribe;

  async function loadTargetMeta(
    query: AgentBridgeSubtitleQuery,
    target: BiliResolvedTarget,
    activeCid?: string
  ): Promise<VideoMeta> {
    if (query.remote && query.remoteMeta) return query.remoteMeta;
    return fetchBiliTargetMeta(transport, target, activeCid ? { activeCid } : {});
  }

  async function resolve(query: AgentBridgeSubtitleQuery, overridePageIndex?: number, overrideCid?: string): Promise<ResolvedVideo> {
    const parsed = parseQueryTarget(query);
    const effectiveCid = overrideCid ?? query.cid;
    const effectivePageIndex = overridePageIndex ?? parsed.pageIndex;
    const meta = await loadTargetMeta(query, parsed.target, effectiveCid);
    return resolveVideo(parsed.target, meta, effectivePageIndex, effectiveCid);
  }

  async function loadNativeSubtitle(resolved: ResolvedVideo): Promise<{
    track: SubtitleTrack;
    chapters: Chapter[];
    items: AgentBridgeSubtitleItem[];
  } | null> {
    const { bvid, cid, site } = resolved.ref;
    const { duration } = resolved.video;
    const bundle = await fetchSubtitleBundle(transport, resolved.subtitleBundleParams);
    const readPublicTrack = deps.readPublicTrack;
    const loaded = await loadPreferredNativeSubtitle({
      site,
      tracks: bundle.tracks,
      bvid,
      cid,
      videoDuration: duration,
      isPreview: resolved.isPreview,
      transport: readPublicTrack && bundle.tracks[0]?.source === "dm-view"
        ? url => readPublicTrack(resolved.video.aid, cid, new URL(url).pathname)
        : transport
    });
    if (!loaded) {
      const accessBlocker = resolveBiliSubtitleAccessBlocker(resolved.meta, bundle);
      if (accessBlocker) {
        throw createAccessBlockerError(accessBlocker);
      }
      return null;
    }
    const items = normalizeItems(loaded.body);
    if (!items.length) {
      throw createBridgeError("字幕文件为空。", "NO_SUBTITLE");
    }
    return { track: loaded.track, chapters: bundle.chapters, items };
  }

  function requireTranscriptionProvider(runtime: AsrRuntime, manual: boolean): AsrProvider {
    if (!manual && !runtime.enabled) {
      throw createBridgeError(ASR_DISABLED_CLI_ERROR, "NO_SUBTITLE", { reason: "asr-disabled" });
    }
    if (!runtime.provider) {
      throw createBridgeError(
        manual
          ? `未配置可用的语音识别平台。${ASR_SETTINGS_UI}中添加并选中平台（如阿里云百炼、Groq［需国外网络］或腾讯云 ASR），填写凭据并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内${ASR_KEY_SCOPE_SUFFIX}`
          : `该视频没有可用字幕，且未配置可用的语音识别平台。${ASR_SETTINGS_UI}中配置并选中平台后重试。`,
        "NO_SUBTITLE",
        { reason: "no-asr-config" }
      );
    }
    const isExplicitlyMissingKey =
      runtime.hasApiKey === false ||
      (runtime.hasApiKey === undefined &&
        typeof runtime.provider.apiKey === "string" &&
        runtime.provider.apiKey.trim() === "");
    const providerLabel = String(runtime.provider.name || runtime.provider.id || "当前平台").trim();
    if (
      isExplicitlyMissingKey &&
      runtime.provider.type !== "bcut-asr" &&
      !isKeylessAsrProvider(runtime.provider) &&
      !isLocalhostBaseUrl(runtime.provider.baseUrl)
    ) {
      throw createBridgeError(
        `当前激活的语音识别平台「${providerLabel}」缺少 API Key。${ASR_SETTINGS_UI}中填写 API Key 并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内${ASR_KEY_SCOPE_SUFFIX}`,
        "NO_SUBTITLE",
        { reason: "no-asr-config" }
      );
    }
    if (runtime.hostPermissionGranted === false) {
      throw createBridgeError(
        `当前激活的语音识别平台「${providerLabel}」尚未获得浏览器域名访问权限。${ASR_SETTINGS_UI}中打开该平台并点击「测试」或「保存」完成授权后重试。`,
        "NO_SUBTITLE",
        { reason: "no-asr-config" }
      );
    }
    if (
      shouldBlockSiliconFlowAutoFallback(runtime.provider, {
        asrSiliconFlowPaidConfirmed: runtime.siliconFlowPaidConfirmed === true
      })
    ) {
      throw createBridgeError(ASR_SILICONFLOW_PAID_BLOCKED_CLI_ERROR, "NO_SUBTITLE", {
        reason: "asr-siliconflow-paid-blocked"
      });
    }

    return runtime.provider;
  }

  async function loadAsrSubtitle(
    resolved: ResolvedVideo,
    query: AgentBridgeSubtitleQuery,
    trigger: "auto" | "manual"
  ): Promise<{
    items: AgentBridgeSubtitleItem[];
    language: string;
    supportsTimestamps: boolean;
  }> {
    const manual = trigger === "manual";
    const force = manual && query.force === true;
    const cacheOnly = !canTranscribe(query);
    const runtime = await getAsrRuntime();
    const provider = cacheOnly ? runtime.provider : requireTranscriptionProvider(runtime, manual);
    if (!provider) throw remoteTranscribeDisabledError();

    const supportsTimestamps = provider.supportsTimestamps !== false;
    const { bvid, cid, site } = resolved.ref;
    const model = String(provider.model || "").trim();
    const identity: TrackIdentity = {
      kind: "asr",
      providerId: provider.id,
      model,
      lang: runtime.language
    };
    const cacheKey = getSubtitleCacheKey({ site, bvid, cid, identity });
    if (!force) {
      const cached = await loadSubtitleFromCache(cacheKey);
      if (cached?.length) {
        const items = normalizeItems(cached);
        if (validateSubtitleByDuration(items, resolved.video.duration).ok) {
          return { items, language: buildAsrSubtitleLabel(runtime.language), supportsTimestamps };
        }
        if (!cacheOnly) await clearSubtitleCacheByKey(cacheKey);
      }
    }
    if (cacheOnly) throw remoteTranscribeDisabledError();

    const configKey = bridgeAsrConfigKey(provider, runtime.language);
    const taskKey = JSON.stringify([site, bvid, cid, resolved.contentKind, resolved.epId, resolved.isPreview, configKey]);
    let task = activeAsr.get(taskKey);
    if (!task) {
      const videoMeta = normalizeAsrVideoMetadata({
        title: resolved.video.title,
        description: resolved.video.description
      });
      const listeners = new Set<ReportProgress>();
      let latest: AgentBridgeAsrProgress = { stage: "transcribing" };
      const publish: ReportProgress = progress => {
        latest = progress;
        for (const listener of listeners) listener(progress);
      };
      const result = (async () => {
        const recovery = query.onProgress && !resolved.isPreview ? await beginAsrRecovery({
          origin: query.remote ? "agent-bridge-remote" : "agent-bridge",
          site, bvid, cid, title: resolved.video.title, pageIndex: resolved.video.page,
          durationSec: resolved.video.duration, audioTrackId: ""
        }, true, undefined, deps.recover ?? defaultAsrRecovery) : undefined;
        let completed = false;
        try {
          const raw = normalizeItems(
            await transcribe(bvid, cid, {
              ...(recovery ? { recoveryId: recovery.id, onProgress: publish } : {}),
              asrConfigHash: await bridgeAsrConfigHash(configKey),
              trigger,
              ...(resolved.realBvid ? { realBvid: resolved.realBvid } : {}),
              contentKind: resolved.contentKind,
              ...(resolved.video.aid ? { aid: resolved.video.aid } : {}),
              ...(resolved.epId ? { epId: resolved.epId } : {}),
              ...(resolved.video.duration > 0 ? { expectedDurationSec: resolved.video.duration } : {}),
              ...(resolved.isPreview ? { isPreviewHint: true } : {}),
              ...(videoMeta !== undefined ? { videoMeta } : {})
            })
          );
          const items = prepareAsrTrack(raw);
          if (!items.length) throw createBridgeError("ASR 转写完成，但未识别到语音内容。", "NO_SUBTITLE");
          if (!resolved.isPreview) publish({ ...latest, stage: "saving" });
          completed = await persistAsrSubtitleToCache({
            site,
            bvid,
            cid,
            identity,
            body: items,
            isPreview: resolved.isPreview
          });
          return normalizeItems(items);
        } finally {
          await recovery?.finish(completed).catch(() => {});
        }
      })().finally(() => activeAsr.delete(taskKey));
      task = {
        result,
        subscribe(listener) {
          listeners.add(listener);
          listener(latest);
        }
      };
      activeAsr.set(taskKey, task);
    }

    try {
      if (query.onProgress) task.subscribe(query.onProgress);
      return { items: await task.result, language: buildAsrSubtitleLabel(runtime.language), supportsTimestamps };
    } catch (error) {
      const restrictedReason = resolveRestrictedReason(error);
      if (restrictedReason) {
        throw createAccessBlockerError(restrictedReason);
      }
      const reason =
        typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
      if (!manual && reason === "asr-disabled") {
        throw createBridgeError(ASR_DISABLED_CLI_ERROR, "NO_SUBTITLE", { reason: "asr-disabled" });
      }
      if (reason === "asr-siliconflow-paid-blocked") {
        throw createBridgeError(ASR_SILICONFLOW_PAID_BLOCKED_CLI_ERROR, "NO_SUBTITLE", {
          reason: "asr-siliconflow-paid-blocked"
        });
      }
      if (reason === "no-asr-config") {
        throw createBridgeError(
          "语音识别平台不可用。请在扩展设置中检查平台、模型与域名授权后重试。",
          "NO_SUBTITLE",
          { reason: "no-asr-config" }
        );
      }
      const meta = classifyExtensionBridgeError(error);
      if (meta.error_code === "TIMEOUT" || /message (?:port|channel) closed/i.test(getErrorMessage(error))) {
        throw unknownTranscriptionError();
      }
      throw attachBridgeErrorMeta(new Error(`ASR 转写失败：${getErrorMessage(error)}`), meta);
    }
  }

  async function loadSubtitleForResolved(resolved: ResolvedVideo, query: AgentBridgeSubtitleQuery): Promise<{
    chapters: Chapter[];
    subtitle: AgentBridgeSubtitle;
    subtitleSource: EvidenceSubtitleSource;
    timestampsReliable?: boolean;
  }> {
    const native = await loadNativeSubtitle(resolved);
    if (native) {
      return {
        chapters: native.chapters,
        subtitle: {
          source: native.track.source || "bilibili",
          trackId: native.track.id,
          language: native.track.lanDoc || native.track.lan || "unknown",
          items: native.items
        },
        subtitleSource: resolveEvidenceSubtitleSource({
          track: native.track,
          site: "bilibili",
          hasSubtitles: native.items.length > 0
        })
      };
    }

    const asr = await loadAsrSubtitle(resolved, query, "auto");
    return {
      chapters: [],
      subtitle: {
        source: "asr",
        trackId: "asr",
        language: asr.language,
        items: asr.items
      },
      subtitleSource: asr.items.length > 0 ? "offscreen_asr" : "none",
      ...(!asr.supportsTimestamps ? { timestampsReliable: false } : {})
    };
  }

  function buildBiliSubtitleResult(
    resolved: ResolvedVideo,
    chapters: Chapter[],
    subtitle: AgentBridgeSubtitle,
    subtitleSource: unknown,
    query: AgentBridgeSubtitleQuery,
    extra?: {
      timestampsReliable?: boolean;
      commentsStatus?: HotCommentsStatus;
      comments?: AgentBridgeComment[];
      commentsError?: string;
    }
  ): AgentBridgeSubtitlesResult {
    const provenance = createEvidenceProvenance({
      site: "bilibili",
      subtitleSource,
      trackId: subtitle.trackId,
      language: subtitle.language,
      hasSubtitles: subtitle.items.length > 0,
      items: subtitle.items,
      ...(extra?.timestampsReliable !== undefined ? { timestampsReliable: extra.timestampsReliable } : {}),
      tags: resolved.video.tags,
      tagsStatus: resolved.video.tagsStatus,
      ...(extra?.commentsStatus !== undefined
        ? {
            commentsStatus: extra.commentsStatus,
            comments: extra.comments,
            commentsError: extra.commentsError
          }
        : { commentsEnabled: false })
    });
    return {
      video: resolved.video,
      pages: resolved.meta.pages,
      chapters,
      subtitle: {
        ...subtitle,
        items: filterSubtitleRange(subtitle.items, query.from, query.to)
      },
      provenance
    };
  }

  return {
    async getAsrDiagnostics(): Promise<AgentBridgeAsrDiagnostics> {
      const runtime = await getAsrRuntime();
      const provider = runtime.provider;
      const providerCount = runtime.providerCount ?? (provider ? 1 : 0);
      const autoFallback = runtime.enabled === true;
      if (!provider) {
        return {
          configured: false,
          ready: false,
          autoFallback,
          providerCount,
          hasApiKey: false,
          issue: "no-provider",
          hint: `未在浏览器扩展中配置或激活语音识别平台。${ASR_SETTINGS_UI}添加平台（如阿里云百炼、Groq［需国外网络］或腾讯云 ASR）、填写凭据、点击「测试」并保存（ASR Key 需填在扩展内${ASR_KEY_SCOPE_SUFFIX}`
        };
      }
      const hasApiKey =
        runtime.hasApiKey !== undefined ? runtime.hasApiKey : Boolean(String(provider.apiKey || "").trim());
      const needsKey =
        provider.type !== "bcut-asr" &&
        !isKeylessAsrProvider(provider) &&
        !isLocalhostBaseUrl(provider.baseUrl);
      const providerName = String(provider.name || provider.id || "").trim() || undefined;
      const providerType = String(provider.type || "").trim() || undefined;
      const model = String(provider.model || "").trim() || undefined;
      const baseFields = {
        configured: true,
        autoFallback,
        providerCount,
        ...(providerName ? { providerName } : {}),
        ...(providerType ? { providerType } : {}),
        ...(model ? { model } : {}),
        hasApiKey,
        ...(runtime.hostPermissionGranted !== undefined ? { hostPermissionGranted: runtime.hostPermissionGranted } : {})
      };
      if (needsKey && !hasApiKey) {
        return {
          ...baseFields,
          ready: false,
          issue: "missing-key",
          hint: `扩展中已选中语音识别平台「${providerName || "当前平台"}」，但尚未保存 API Key。${ASR_SETTINGS_UI}中填写 Key 并点击「测试」保存（ASR Key 需填在扩展内${ASR_KEY_SCOPE_SUFFIX}`
        };
      }
      if (runtime.hostPermissionGranted === false) {
        return {
          ...baseFields,
          ready: false,
          issue: "permission-denied",
          hint: `语音识别平台「${providerName || "当前平台"}」尚未授予浏览器域名访问权限。${ASR_SETTINGS_UI}点击「测试」或「保存」触发授权弹窗并允许。`
        };
      }
      if (!autoFallback) {
        return {
          ...baseFields,
          ready: true,
          issue: "auto-fallback-disabled",
          hint: "语音识别平台已就绪，但扩展未开启「无字幕自动语音转写」：可直接调用 biliscript_transcribe（CLI: transcribe）按需转写，或在扩展「设置 → 语音识别」开启自动转写。"
        };
      }
      return {
        ...baseFields,
        ready: true
      };
    },

    async resolveVideoInfo(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeVideo> {
      return (await resolve(query)).video;
    },

    async completeContentSubtitles(
      query: AgentBridgeSubtitleQuery,
      content: AgentBridgeContentSubtitlesResult
    ): Promise<AgentBridgeSubtitlesResult> {
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query, content.pageIndex, content.cid);
      return buildBiliSubtitleResult(
        resolved,
        content.chapters,
        content.subtitle,
        content.subtitleSource ?? content.subtitle.source,
        query
      );
    },

    async getSubtitles(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeSubtitlesResult> {
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query);
      const { chapters, subtitle, subtitleSource, timestampsReliable } = await loadSubtitleForResolved(resolved, query);
      return buildBiliSubtitleResult(
        resolved,
        chapters,
        subtitle,
        subtitleSource,
        query,
        timestampsReliable !== undefined ? { timestampsReliable } : undefined
      );
    },

    async transcribeVideo(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeSubtitlesResult> {
      if (!canTranscribe(query)) throw remoteTranscribeDisabledError();
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query);
      const asr = await loadAsrSubtitle(resolved, query, "manual");
      const subtitle: AgentBridgeSubtitle = {
        source: "asr",
        trackId: "asr",
        language: asr.language,
        items: asr.items
      };
      return buildBiliSubtitleResult(
        resolved,
        [],
        subtitle,
        asr.items.length > 0 ? "offscreen_asr" : "none",
        query,
        !asr.supportsTimestamps ? { timestampsReliable: false } : undefined
      );
    },

    async getComments(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeCommentsResult> {
      const resolved = await resolve(query);
      const { oid, replyType } = resolveCommentsParams({
        contentKind: resolved.contentKind,
        aid: resolved.video.aid,
        epId: resolved.epId
      });
      const outcome = await fetchHotCommentsResultJson(transport, oid, 20, {
        includeHighLikedReplies: true,
        ...(resolved.meta.authorMid ? { authorMid: resolved.meta.authorMid } : {}),
        replyType
      });
      const provenance = createEvidenceProvenance({
        site: "bilibili",
        hasSubtitles: false,
        tags: resolved.video.tags,
        tagsStatus: resolved.video.tagsStatus,
        commentsStatus: outcome.status,
        comments: outcome.comments,
        commentsError: outcome.error
      });
      return {
        video: resolved.video,
        comments: outcome.comments,
        commentsStatus: outcome.status,
        ...(outcome.error ? { commentsError: outcome.error } : {}),
        provenance
      };
    },

    async getVideoBundle(
      query: AgentBridgeSubtitleQuery,
      loadContentSubtitles?: () => Promise<AgentBridgeContentSubtitlesResult | null>
    ): Promise<AgentBridgeFetchResult> {
      validateSubtitleRange(query.from, query.to);
      const parsed = parseQueryTarget(query);
      const metaTask = loadTargetMeta(query, parsed.target, query.cid);
      type CommentsOutcome = {
        comments: AgentBridgeComment[];
        commentsStatus: HotCommentsStatus;
        commentsError: string | undefined;
      };
      const commentsTask: Promise<CommentsOutcome> = metaTask.then(
        (meta) => {
          const previewUnit = resolveBiliTargetUnit(parsed.target, meta, {
            ...(query.cid ? { cid: query.cid } : {}),
            ...(parsed.pageIndex !== undefined ? { pageIndex: parsed.pageIndex } : {})
          });
          const { oid, replyType } = resolveCommentsParams(previewUnit);
          return fetchHotCommentsResultJson(transport, oid, 20, {
            includeHighLikedReplies: true,
            ...(meta.authorMid ? { authorMid: meta.authorMid } : {}),
            replyType
          }).then(
            (outcome): CommentsOutcome => ({
              comments: outcome.comments,
              commentsStatus: outcome.status,
              commentsError: outcome.error
            }),
            (error): CommentsOutcome => ({
              comments: [],
              commentsStatus: "fetch_failed",
              commentsError: getErrorMessage(error)
            })
          );
        },
        (): CommentsOutcome => ({
          comments: [],
          commentsStatus: "fetch_failed",
          commentsError: undefined
        })
      );

      const meta = await metaTask;
      const content = await loadContentSubtitles?.();
      const resolved = content
        ? resolveVideo(parsed.target, meta, content.pageIndex, content.cid)
        : resolveVideo(parsed.target, meta, parsed.pageIndex, query.cid);

      type SubtitleOutcome = Awaited<ReturnType<typeof loadSubtitleForResolved>>;
      const subtitleTask: Promise<SubtitleOutcome> = content
        ? Promise.resolve({
            chapters: content.chapters,
            subtitle: content.subtitle,
            subtitleSource:
              content.subtitleSource ??
              resolveEvidenceSubtitleSource({
                explicitSource: content.subtitle.source,
                trackId: content.subtitle.trackId,
                language: content.subtitle.language,
                site: "bilibili",
                hasSubtitles: content.subtitle.items.length > 0
              })
          })
        : loadSubtitleForResolved(resolved, query);
      const summaryTask = resolved.contentKind === "ugc" && !resolved.isPreview && !query.from && meta.authorMid
        ? fetchBiliOfficialSummary(transport, {
            bvid: resolved.realBvid,
            cid: resolved.video.cid,
            duration: resolved.video.duration,
            authorMid: meta.authorMid
          })
        : null;
      const [subtitleResult, { comments, commentsStatus, commentsError }, officialSummary] =
        await Promise.all([subtitleTask, commentsTask, summaryTask]);
      const { chapters, subtitle, subtitleSource, timestampsReliable } = subtitleResult;

      return {
        ...buildBiliSubtitleResult(resolved, chapters, subtitle, subtitleSource, query, {
          ...(timestampsReliable !== undefined ? { timestampsReliable } : {}),
          commentsStatus,
          comments,
          ...(commentsError !== undefined ? { commentsError } : {})
        }),
        ...(officialSummary ? { officialSummary } : {}),
        comments,
        commentsStatus,
        ...(commentsError ? { commentsError } : {})
      };
    }
  };
}
