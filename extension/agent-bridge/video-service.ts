import { bgFetchJson, type JsonTransport } from "../bilibili/gateway-core.js";
import { parseBiliTargetInput } from "../bilibili/target-input.js";
import { buildCanonicalVideoUrl, type BiliResolvedTarget } from "../bilibili/video-id-shared.js";
import {
  fetchBiliTargetMeta,
  fetchSubtitleBundle,
  resolveBiliSubtitleAccessBlocker,
  resolveVideoPageFromMeta,
  type BiliSubtitleAccessBlocker,
  type Chapter,
  type SubtitleTrack,
  type VideoMeta,
  type VideoPage
} from "../bilibili/video-api.js";
import {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsResultJson
} from "../bilibili/hot-comments.js";
import { getSettingsSnapshot, getProviderStore } from "../core/settings-snapshot.js";
import { resolveAiCredentialKey } from "../core/ai-credential-reference.js";
import { hasHostPermission } from "../core/host-permissions.js";
import { withBiliMediaSessionRule } from "../core/offscreen-host.js";
import { isDeepSeekAsrProvider } from "../asr/asr-provider-normalize.js";
import type { PlayurlRestrictedNoSubtitleReason } from "../asr/audio-source.js";
import { resolveActiveAsrProviderId, type AsrProvider } from "../asr/asr-provider-store.js";
import { parseBvid } from "../shared/brand.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import {
  createEvidenceProvenance,
  resolveEvidenceSubtitleSource,
  type EvidenceSubtitleSource
} from "../shared/provenance.js";
import {
  encodeBiliEpisodeStorageKey,
  type BiliContentKind
} from "../shared/site.js";
import {
  normalizeVideoTags,
  normalizeVideoTagsStatus,
  type HotCommentsStatus
} from "../shared/video-dto.js";
import { createBiliVideoRef, type BiliVideoRef } from "../shared/video-ref.js";
import {
  buildDirectSubtitleCacheKey as getSubtitleCacheKey,
  clearDirectSubtitleCacheByKey as clearSubtitleCacheByKey,
  loadDirectPreferredNativeSubtitle as loadPreferredNativeSubtitle,
  loadDirectSubtitleFromCache as loadSubtitleFromCache,
  persistDirectAsrSubtitleToCache as persistAsrSubtitleToCache
} from "../subtitle/direct-subtitle-cache.js";
import { normalizeSubtitleItems } from "../subtitle/signature.js";
import { validateSubtitleByDuration } from "../subtitle/duration-validation.js";
import { buildAsrSubtitleLabel } from "../subtitle/labels.js";
import type { TrackIdentity } from "../subtitle/source-key.js";
import type {
  AgentBridgeAsrDiagnostics,
  AgentBridgeComment,
  AgentBridgeCommentsResult,
  AgentBridgeContentSubtitlesResult,
  AgentBridgeFetchResult,
  AgentBridgeOffscreenAsrResponse,
  AgentBridgeSubtitle,
  AgentBridgeSubtitleItem,
  AgentBridgeSubtitlesResult,
  AgentBridgeVideo
} from "./protocol.js";

export interface AgentBridgeSubtitleQuery {
  bvid: string;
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
  meta: VideoMeta;
  page: VideoPage;
  video: AgentBridgeVideo;
}

export interface AgentBridgeTranscribeOptions {
  trigger?: "auto" | "manual";
  realBvid?: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
}

interface AsrRuntime {
  enabled: boolean;
  provider: AsrProvider | null;
  providerCount?: number;
  hasApiKey?: boolean;
  hostPermissionGranted?: boolean;
  language: string;
}

const ASR_SETTINGS_UI = "请在浏览器扩展「设置 → 语音识别」";
const ASR_KEY_SCOPE_SUFFIX = "，而非 DSH 或 AI 模型平台）。";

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
  transport?: JsonTransport;
  getAsrRuntime?: () => Promise<AsrRuntime>;
  transcribe?: (
    bvid: string,
    cid: string,
    options?: AgentBridgeTranscribeOptions
  ) => Promise<AgentBridgeSubtitleItem[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
  return {
    ok: false,
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(typeof raw.reason === "string" ? { reason: raw.reason } : {})
  };
}

async function defaultTranscribe(
  bvid: string,
  cid: string,
  options?: AgentBridgeTranscribeOptions
): Promise<AgentBridgeSubtitleItem[]> {
  return withBiliMediaSessionRule("audio-xhr", async () => {
    const response = parseOffscreenAsrResponse(
      await chrome.runtime.sendMessage({
        type: "agent-bridge-offscreen-asr",
        bvid,
        ...(options?.realBvid !== undefined ? { realBvid: options.realBvid } : {}),
        cid,
        ...(options?.contentKind !== undefined ? { contentKind: options.contentKind } : {}),
        ...(options?.aid !== undefined ? { aid: options.aid } : {}),
        ...(options?.epId !== undefined ? { epId: options.epId } : {}),
        ...(options?.expectedDurationSec !== undefined ? { expectedDurationSec: options.expectedDurationSec } : {}),
        ...(options?.isPreviewHint !== undefined ? { isPreviewHint: options.isPreviewHint } : {}),
        ...(options?.trigger ? { trigger: options.trigger } : {})
      })
    );
    if (!response?.ok) {
      const error: Error & { reason?: string } = new Error(
        response?.error || "Offscreen 文档未完成语音转写"
      );
      if (response?.reason) {
        error.reason = response.reason;
      }
      throw error;
    }
    return response.items;
  });
}

async function defaultAsrRuntime(): Promise<AsrRuntime> {
  const [settings, store] = await Promise.all([
    getSettingsSnapshot(),
    getProviderStore("asr")
  ]);
  const enabledProviders = store.providers.filter((provider) => provider.enabled !== false);
  const activeId = resolveActiveAsrProviderId(store.providers, settings.activeAsrProviderId);
  const provider = enabledProviders.find((item) => item.id === activeId) || null;
  let savedKey = provider ? String(store.keys?.[provider.id] || "").trim() : "";
  if (provider && isDeepSeekAsrProvider(provider)) {
    const aiStore = await getProviderStore("ai");
    savedKey = resolveAiCredentialKey("deepseek-asr", aiStore.providers, aiStore.keys).key;
  }
  const hasApiKey = Boolean(savedKey || String(provider?.apiKey || "").trim());
  let hostPermissionGranted: boolean | undefined;
  if (provider?.baseUrl && typeof chrome !== "undefined" && typeof chrome.permissions?.contains === "function") {
    try {
      hostPermissionGranted = await hasHostPermission(provider.baseUrl);
    } catch {
      hostPermissionGranted = undefined;
    }
  }
  return {
    enabled: settings.asrAutoFallback === true,
    provider,
    providerCount: enabledProviders.length,
    hasApiKey,
    ...(hostPermissionGranted !== undefined ? { hostPermissionGranted } : {}),
    language: String(settings.asrLanguage || "").trim() || "auto"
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
    throw new Error(parsed.message);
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
  const contentKind: BiliContentKind =
    meta.contentKind === "bangumi" || meta.contentKind === "cheese"
      ? meta.contentKind
      : target.kind === "bangumi" || target.kind === "cheese"
        ? target.kind
        : "ugc";
  const resolved = resolveVideoPageFromMeta(meta, {
    ...(cid ? { cid } : {}),
    ...(pageIndex !== undefined ? { pageIndex } : {}),
    ...(pageIndex === undefined && !cid && meta.epId ? { epId: meta.epId } : {})
  });
  if (!resolved.cid) throw new Error("视频信息缺少 cid，无法获取字幕或评论");
  const epId = String(resolved.page?.epId || meta.epId || "").trim();
  const seasonId = String(meta.seasonId || "").trim();
  const aid = String(resolved.page?.aid || meta.aid || "").trim();
  const realBvid =
    parseBvid(resolved.page?.bvid) ??
    parseBvid(meta.bvid) ??
    (target.kind === "ugc" ? parseBvid(target.bvid) ?? "" : "");
  const storageBvid =
    contentKind === "bangumi" || contentKind === "cheese"
      ? encodeBiliEpisodeStorageKey(contentKind, epId) || String(meta.storageBvid || "").trim()
      : realBvid || String(meta.storageBvid || "").trim();
  const isPreview = Boolean(resolved.page?.isPreview ?? meta.isPreview);
  const ref = createBiliVideoRef({ bvid: storageBvid, cid: resolved.cid });
  if (!ref) throw new Error("视频信息缺少有效的视频标识或 cid，无法获取字幕或评论");
  const resolvedPage: VideoPage = resolved.page
    ? { ...resolved.page, cid: ref.cid }
    : {
        cid: ref.cid,
        page: resolved.pageIndex,
        part: resolved.pageTitle,
        duration: resolved.duration
      };
  const tags = normalizeVideoTags(meta.tags);
  const tagsStatus = normalizeVideoTagsStatus(meta.tagsStatus, "bilibili", tags);
  const canonicalUrl = buildCanonicalVideoUrl(
    ref.bvid,
    contentKind === "ugc" ? resolved.pageIndex : 1,
    "bilibili"
  );
  return {
    ref,
    realBvid,
    contentKind,
    epId,
    seasonId,
    isPreview,
    meta,
    page: resolvedPage,
    video: {
      bvid: ref.bvid,
      aid,
      cid: ref.cid,
      ...(canonicalUrl ? { url: canonicalUrl } : {}),
      ...(contentKind !== "ugc" ? { contentKind } : {}),
      ...(epId ? { epId } : {}),
      ...(seasonId ? { seasonId } : {}),
      ...(isPreview ? { isPreview: true } : {}),
      title: meta.title,
      author: meta.author,
      description: meta.description,
      uploadDate: meta.uploadDate,
      duration: resolved.duration,
      page: resolved.pageIndex,
      pageCount: resolved.pageCount,
      tags,
      tagsStatus
    }
  };
}

export function validateSubtitleRange(from = 0, to = Number.POSITIVE_INFINITY): void {
  if (!Number.isFinite(from) || from < 0 || (!(to === Number.POSITIVE_INFINITY) && (!Number.isFinite(to) || to < 0))) {
    throw new Error("--from 与 --to 必须是非负秒数");
  }
  if (to < from) throw new Error("--to 不能小于 --from");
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

export function createAgentBridgeVideoService(deps: AgentBridgeVideoServiceDeps = {}) {
  const transport = deps.transport || bgFetchJson;
  const getAsrRuntime = deps.getAsrRuntime || defaultAsrRuntime;
  const transcribe = deps.transcribe || defaultTranscribe;
  const activeAsr = new Map<string, Promise<AgentBridgeSubtitleItem[]>>();

  async function resolve(query: AgentBridgeSubtitleQuery, overridePageIndex?: number, overrideCid?: string): Promise<ResolvedVideo> {
    const parsed = parseQueryTarget(query);
    const effectiveCid = overrideCid ?? query.cid;
    const effectivePageIndex = overridePageIndex ?? parsed.pageIndex;
    const meta = await fetchBiliTargetMeta(transport, parsed.target, {
      ...(effectiveCid ? { activeCid: effectiveCid } : {})
    });
    return resolveVideo(parsed.target, meta, effectivePageIndex, effectiveCid);
  }

  async function loadNativeSubtitle(resolved: ResolvedVideo): Promise<{
    track: SubtitleTrack;
    chapters: Chapter[];
    items: AgentBridgeSubtitleItem[];
  } | null> {
    const { bvid, cid, site } = resolved.ref;
    const { aid, duration } = resolved.video;
    const bundle = await fetchSubtitleBundle(transport, {
      ...(resolved.realBvid ? { bvid: resolved.realBvid } : {}),
      cid,
      ...(aid ? { aid } : {}),
      ...(resolved.epId ? { epId: resolved.epId } : {})
    });
    const loaded = await loadPreferredNativeSubtitle({
      site,
      tracks: bundle.tracks,
      bvid,
      cid,
      videoDuration: duration,
      isPreview: resolved.isPreview,
      transport
    });
    if (!loaded) {
      const accessBlocker = resolveBiliSubtitleAccessBlocker(resolved.meta, bundle);
      if (accessBlocker) {
        throw new Error(ACCESS_BLOCKER_CLI_ERRORS[accessBlocker]);
      }
      return null;
    }
    const items = normalizeItems(loaded.body);
    if (!items.length) {
      throw new Error("字幕文件为空。");
    }
    return { track: loaded.track, chapters: bundle.chapters, items };
  }

  async function loadAsrSubtitle(
    resolved: ResolvedVideo,
    options: { manual?: boolean; force?: boolean } = {}
  ): Promise<{
    items: AgentBridgeSubtitleItem[];
    language: string;
    supportsTimestamps: boolean;
  }> {
    const manual = options.manual === true;
    const force = options.force === true;
    const runtime = await getAsrRuntime();
    if (!manual && !runtime.enabled) {
      throw new Error(ASR_DISABLED_CLI_ERROR);
    }
    if (!runtime.provider) {
      throw new Error(
        manual
          ? `未配置可用的语音识别平台。${ASR_SETTINGS_UI}中添加并选中平台（如硅基流动），填写 API Key 并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内${ASR_KEY_SCOPE_SUFFIX}`
          : `该视频没有可用字幕，且未配置可用的语音识别平台。${ASR_SETTINGS_UI}中配置并选中平台后重试。`
      );
    }
    const isExplicitlyMissingKey =
      runtime.hasApiKey === false ||
      (runtime.hasApiKey === undefined &&
        typeof runtime.provider.apiKey === "string" &&
        runtime.provider.apiKey.trim() === "");
    const providerLabel = String(runtime.provider.name || runtime.provider.id || "当前平台").trim();
    if (isExplicitlyMissingKey && !isLocalhostBaseUrl(runtime.provider.baseUrl)) {
      throw new Error(
        `当前激活的语音识别平台「${providerLabel}」缺少 API Key。${ASR_SETTINGS_UI}中填写 API Key 并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内${ASR_KEY_SCOPE_SUFFIX}`
      );
    }
    if (runtime.hostPermissionGranted === false) {
      throw new Error(
        `当前激活的语音识别平台「${providerLabel}」尚未获得浏览器域名访问权限。${ASR_SETTINGS_UI}中打开该平台并点击「测试」或「保存」完成授权后重试。`
      );
    }

    const supportsTimestamps = runtime.provider.supportsTimestamps !== false;
    const { bvid, cid, site } = resolved.ref;
    const model = String(runtime.provider.model || "").trim();
    const identity: TrackIdentity = {
      kind: "asr",
      providerId: runtime.provider.id,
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
        await clearSubtitleCacheByKey(cacheKey);
      }
    }

    let task = activeAsr.get(cacheKey);
    if (!task) {
      task = (async () => {
        const items = normalizeItems(
          await transcribe(bvid, cid, {
            trigger: manual ? "manual" : "auto",
            ...(resolved.realBvid ? { realBvid: resolved.realBvid } : {}),
            contentKind: resolved.contentKind,
            ...(resolved.video.aid ? { aid: resolved.video.aid } : {}),
            ...(resolved.epId ? { epId: resolved.epId } : {}),
            ...(resolved.video.duration > 0 ? { expectedDurationSec: resolved.video.duration } : {}),
            ...(resolved.isPreview ? { isPreviewHint: true } : {})
          })
        );
        if (!items.length) throw new Error("ASR 转写完成，但未识别到语音内容。");
        await persistAsrSubtitleToCache({
          site,
          bvid,
          cid,
          identity,
          body: items,
          isPreview: resolved.isPreview
        });
        return items;
      })();
      activeAsr.set(cacheKey, task);
      task.catch(() => {}).finally(() => activeAsr.delete(cacheKey));
    }

    try {
      return { items: await task, language: buildAsrSubtitleLabel(runtime.language), supportsTimestamps };
    } catch (error) {
      const restrictedReason = resolveRestrictedReason(error);
      if (restrictedReason) {
        throw new Error(ACCESS_BLOCKER_CLI_ERRORS[restrictedReason]);
      }
      const reason =
        typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
      if (!manual && reason === "asr-disabled") {
        throw new Error(ASR_DISABLED_CLI_ERROR);
      }
      if (reason === "no-asr-config") {
        throw new Error("语音识别平台不可用。请在扩展设置中检查平台、模型与域名授权后重试。");
      }
      throw new Error(`ASR 转写失败：${getErrorMessage(error)}`);
    }
  }

  async function loadSubtitleForResolved(resolved: ResolvedVideo): Promise<{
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

    const asr = await loadAsrSubtitle(resolved);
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
          hint: `未在浏览器扩展中配置或激活语音识别平台。${ASR_SETTINGS_UI}添加平台（如硅基流动）、填写 API Key、点击「测试」并保存（ASR Key 需填在扩展内${ASR_KEY_SCOPE_SUFFIX}`
        };
      }
      const hasApiKey =
        runtime.hasApiKey !== undefined ? runtime.hasApiKey : Boolean(String(provider.apiKey || "").trim());
      const needsKey = !isLocalhostBaseUrl(provider.baseUrl);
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
      const { chapters, subtitle, subtitleSource, timestampsReliable } = await loadSubtitleForResolved(resolved);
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
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query);
      const asr = await loadAsrSubtitle(resolved, {
        manual: true,
        force: query.force === true
      });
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
      const metaTask = fetchBiliTargetMeta(transport, parsed.target, {
        ...(query.cid ? { activeCid: query.cid } : {})
      });
      const contentTask = loadContentSubtitles ? loadContentSubtitles() : Promise.resolve(null);
      type CommentsOutcome = {
        comments: AgentBridgeComment[];
        commentsStatus: HotCommentsStatus;
        commentsError: string | undefined;
      };
      const commentsTask: Promise<CommentsOutcome> = metaTask.then(
        (meta) => {
          const previewResolved = resolveVideoPageFromMeta(meta, {
            ...(query.cid ? { cid: query.cid } : {}),
            ...(parsed.pageIndex !== undefined ? { pageIndex: parsed.pageIndex } : {}),
            ...(parsed.pageIndex === undefined && !query.cid && meta.epId ? { epId: meta.epId } : {})
          });
          const contentKind: BiliContentKind =
            meta.contentKind === "bangumi" || meta.contentKind === "cheese"
              ? meta.contentKind
              : parsed.target.kind === "bangumi" || parsed.target.kind === "cheese"
                ? parsed.target.kind
                : "ugc";
          const { oid, replyType } = resolveCommentsParams({
            contentKind,
            aid: String(previewResolved.page?.aid || meta.aid || "").trim(),
            epId: String(previewResolved.page?.epId || meta.epId || "").trim()
          });
          return fetchHotCommentsResultJson(transport, oid, 20, {
            includeHighLikedReplies: true,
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

      const [meta, content] = await Promise.all([metaTask, contentTask]);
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
        : loadSubtitleForResolved(resolved);
      const [{ chapters, subtitle, subtitleSource, timestampsReliable }, { comments, commentsStatus, commentsError }] = await Promise.all([
        subtitleTask,
        commentsTask
      ]);

      return {
        ...buildBiliSubtitleResult(resolved, chapters, subtitle, subtitleSource, query, {
          ...(timestampsReliable !== undefined ? { timestampsReliable } : {}),
          commentsStatus,
          comments,
          ...(commentsError !== undefined ? { commentsError } : {})
        }),
        comments,
        commentsStatus,
        ...(commentsError ? { commentsError } : {})
      };
    }
  };
}
