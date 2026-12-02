import { bgFetchJson, type JsonTransport } from "../bilibili/gateway-core.js";
import {
  fetchSubtitleBundle,
  fetchVideoMeta,
  resolveBiliSubtitleAccessBlocker,
  resolveVideoPageFromMeta,
  type BiliSubtitleAccessBlocker,
  type Chapter,
  type SubtitleTrack,
  type VideoMeta,
  type VideoPage
} from "../bilibili/video-api.js";
import { fetchHotCommentsResultJson } from "../bilibili/hot-comments.js";
import { getSettingsSnapshot, getProviderStore } from "../core/settings-snapshot.js";
import { resolveAiCredentialKey } from "../core/ai-credential-reference.js";
import { hasHostPermission } from "../core/host-permissions.js";
import { withBiliMediaSessionRule } from "../core/offscreen-host.js";
import { isDeepSeekAsrProvider } from "../asr/asr-provider-normalize.js";
import { resolveActiveAsrProviderId, type AsrProvider } from "../asr/asr-provider-store.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import {
  createEvidenceProvenance,
  resolveEvidenceSubtitleSource,
  type EvidenceSubtitleSource
} from "../shared/provenance.js";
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
  pageIndex?: number;
  cid?: string;
  from?: number;
  to?: number;
  force?: boolean;
}

interface ResolvedVideo {
  ref: BiliVideoRef;
  meta: VideoMeta;
  page: VideoPage;
  video: AgentBridgeVideo;
}

interface AsrRuntime {
  enabled: boolean;
  provider: AsrProvider | null;
  providerCount?: number;
  hasApiKey?: boolean;
  hostPermissionGranted?: boolean;
  language: string;
}

const ACCESS_BLOCKER_CLI_ERRORS: Record<BiliSubtitleAccessBlocker, string> = {
  "upower-exclusive": "该视频为充电专属视频，当前账号无法获取完整音轨，不能进行 ASR 转写",
  "bili-login-required": "未登录 B 站，无法获取视频自带字幕。请在浏览器登录 B 站后重试。"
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
    options?: { trigger?: "auto" | "manual" }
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
  options?: { trigger?: "auto" | "manual" }
): Promise<AgentBridgeSubtitleItem[]> {
  return withBiliMediaSessionRule("audio-xhr", async () => {
    const response = parseOffscreenAsrResponse(
      await chrome.runtime.sendMessage({
        type: "agent-bridge-offscreen-asr",
        bvid,
        cid,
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

function resolveVideo(bvid: string, meta: VideoMeta, pageIndex = 1, cid = ""): ResolvedVideo {
  const resolved = resolveVideoPageFromMeta(meta, { cid, pageIndex });
  if (!resolved.cid) throw new Error("视频信息缺少 cid，无法获取字幕或评论");
  const ref = createBiliVideoRef({ bvid, cid: resolved.cid });
  if (!ref) throw new Error("视频信息缺少有效的 BV 号或 cid，无法获取字幕或评论");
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
  return {
    ref,
    meta,
    page: resolvedPage,
    video: {
      bvid: ref.bvid,
      aid: meta.aid,
      cid: ref.cid,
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

  async function resolve(bvid: string, pageIndex?: number, cid?: string): Promise<ResolvedVideo> {
    const meta = await fetchVideoMeta(transport, bvid);
    return resolveVideo(bvid, meta, pageIndex, cid);
  }

  async function loadNativeSubtitle(resolved: ResolvedVideo): Promise<{
    track: SubtitleTrack;
    chapters: Chapter[];
    items: AgentBridgeSubtitleItem[];
  } | null> {
    const { bvid, cid, site } = resolved.ref;
    const { aid, duration } = resolved.video;
    const bundle = await fetchSubtitleBundle(transport, { bvid, cid, aid });
    const loaded = await loadPreferredNativeSubtitle({
      site,
      tracks: bundle.tracks,
      bvid,
      cid,
      videoDuration: duration,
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
          ? "未配置可用的语音识别平台。请在浏览器扩展「设置 → 语音识别」中添加并选中平台（如硅基流动），填写 API Key 并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内，而非 DSH 或 AI 模型平台）。"
          : "该视频没有可用字幕，且未配置可用的语音识别平台。请在浏览器扩展「设置 → 语音识别」中配置并选中平台后重试。"
      );
    }
    const isExplicitlyMissingKey =
      runtime.hasApiKey === false ||
      (runtime.hasApiKey === undefined &&
        typeof runtime.provider.apiKey === "string" &&
        runtime.provider.apiKey.trim() === "");
    if (isExplicitlyMissingKey && !isLocalhostBaseUrl(runtime.provider.baseUrl)) {
      const providerLabel = String(runtime.provider.name || runtime.provider.id || "当前平台").trim();
      throw new Error(
        `当前激活的语音识别平台「${providerLabel}」缺少 API Key。请在浏览器扩展「设置 → 语音识别」中填写 API Key 并点击「测试」保存后重试（ASR Key 配置在浏览器扩展内，而非 DSH 或 AI 模型平台）。`
      );
    }
    if (runtime.hostPermissionGranted === false) {
      const providerLabel = String(runtime.provider.name || runtime.provider.id || "当前平台").trim();
      throw new Error(
        `当前激活的语音识别平台「${providerLabel}」尚未获得浏览器域名访问权限。请在浏览器扩展「设置 → 语音识别」中打开该平台并点击「测试」或「保存」完成授权后重试。`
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
        const items = normalizeItems(await transcribe(bvid, cid, { trigger: manual ? "manual" : "auto" }));
        if (!items.length) throw new Error("ASR 转写完成，但未识别到语音内容。");
        await persistAsrSubtitleToCache({ site, bvid, cid, identity, body: items });
        return items;
      })();
      activeAsr.set(cacheKey, task);
      task.catch(() => {}).finally(() => activeAsr.delete(cacheKey));
    }

    try {
      return { items: await task, language: buildAsrSubtitleLabel(runtime.language), supportsTimestamps };
    } catch (error) {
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
          hint: "未在浏览器扩展中配置或激活语音识别平台。请在浏览器扩展「设置 → 语音识别」添加平台（如硅基流动）、填写 API Key、点击「测试」并保存（ASR Key 需填在扩展内，而非 DSH 或 AI 模型平台）。"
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
          hint: `扩展中已选中语音识别平台「${providerName || "当前平台"}」，但尚未保存 API Key。请在浏览器扩展「设置 → 语音识别」中填写 Key 并点击「测试」保存（ASR Key 需填在扩展内，而非 DSH 或 AI 模型平台）。`
        };
      }
      if (runtime.hostPermissionGranted === false) {
        return {
          ...baseFields,
          ready: false,
          issue: "permission-denied",
          hint: `语音识别平台「${providerName || "当前平台"}」尚未授予浏览器域名访问权限。请在浏览器扩展「设置 → 语音识别」点击「测试」或「保存」触发授权弹窗并允许。`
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
      return (await resolve(query.bvid, query.pageIndex, query.cid)).video;
    },

    async completeContentSubtitles(
      query: AgentBridgeSubtitleQuery,
      content: AgentBridgeContentSubtitlesResult
    ): Promise<AgentBridgeSubtitlesResult> {
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query.bvid, content.pageIndex, content.cid);
      const provenance = createEvidenceProvenance({
        site: "bilibili",
        subtitleSource: content.subtitleSource ?? content.subtitle.source,
        trackId: content.subtitle.trackId,
        language: content.subtitle.language,
        hasSubtitles: content.subtitle.items.length > 0,
        items: content.subtitle.items,
        tags: resolved.video.tags,
        tagsStatus: resolved.video.tagsStatus,
        commentsEnabled: false
      });
      return {
        video: resolved.video,
        pages: resolved.meta.pages,
        chapters: content.chapters,
        subtitle: {
          ...content.subtitle,
          items: filterSubtitleRange(content.subtitle.items, query.from, query.to)
        },
        provenance
      };
    },

    async getSubtitles(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeSubtitlesResult> {
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query.bvid, query.pageIndex, query.cid);
      const { chapters, subtitle, subtitleSource, timestampsReliable } = await loadSubtitleForResolved(resolved);
      const provenance = createEvidenceProvenance({
        site: "bilibili",
        subtitleSource,
        trackId: subtitle.trackId,
        language: subtitle.language,
        hasSubtitles: subtitle.items.length > 0,
        items: subtitle.items,
        ...(timestampsReliable !== undefined ? { timestampsReliable } : {}),
        tags: resolved.video.tags,
        tagsStatus: resolved.video.tagsStatus,
        commentsEnabled: false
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
    },

    async transcribeVideo(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeSubtitlesResult> {
      validateSubtitleRange(query.from, query.to);
      const resolved = await resolve(query.bvid, query.pageIndex, query.cid);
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
      const subtitleSource: EvidenceSubtitleSource = asr.items.length > 0 ? "offscreen_asr" : "none";
      const provenance = createEvidenceProvenance({
        site: "bilibili",
        subtitleSource,
        trackId: subtitle.trackId,
        language: subtitle.language,
        hasSubtitles: subtitle.items.length > 0,
        items: subtitle.items,
        ...(!asr.supportsTimestamps ? { timestampsReliable: false } : {}),
        tags: resolved.video.tags,
        tagsStatus: resolved.video.tagsStatus,
        commentsEnabled: false
      });
      return {
        video: resolved.video,
        pages: resolved.meta.pages,
        chapters: [],
        subtitle: {
          ...subtitle,
          items: filterSubtitleRange(subtitle.items, query.from, query.to)
        },
        provenance
      };
    },

    async getComments(query: AgentBridgeSubtitleQuery): Promise<AgentBridgeCommentsResult> {
      const resolved = await resolve(query.bvid, query.pageIndex, query.cid);
      const outcome = await fetchHotCommentsResultJson(transport, resolved.video.aid, 20, {
        includeHighLikedReplies: true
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
      const metaTask = fetchVideoMeta(transport, query.bvid);
      const contentTask = loadContentSubtitles ? loadContentSubtitles() : Promise.resolve(null);
      type CommentsOutcome = {
        comments: AgentBridgeComment[];
        commentsStatus: HotCommentsStatus;
        commentsError: string | undefined;
      };
      const commentsTask: Promise<CommentsOutcome> = metaTask.then(
        (meta) =>
          fetchHotCommentsResultJson(transport, meta.aid, 20, { includeHighLikedReplies: true }).then(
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
          ),
        (): CommentsOutcome => ({
          comments: [],
          commentsStatus: "fetch_failed",
          commentsError: undefined
        })
      );

      const [meta, content] = await Promise.all([metaTask, contentTask]);
      const resolved = content
        ? resolveVideo(query.bvid, meta, content.pageIndex, content.cid)
        : resolveVideo(query.bvid, meta, query.pageIndex, query.cid);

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

      const provenance = createEvidenceProvenance({
        site: "bilibili",
        subtitleSource,
        trackId: subtitle.trackId,
        language: subtitle.language,
        hasSubtitles: subtitle.items.length > 0,
        items: subtitle.items,
        ...(timestampsReliable !== undefined ? { timestampsReliable } : {}),
        tags: resolved.video.tags,
        tagsStatus: resolved.video.tagsStatus,
        commentsStatus,
        comments,
        commentsError
      });

      return {
        video: resolved.video,
        pages: resolved.meta.pages,
        chapters,
        subtitle: {
          ...subtitle,
          items: filterSubtitleRange(subtitle.items, query.from, query.to)
        },
        comments,
        commentsStatus,
        ...(commentsError ? { commentsError } : {}),
        provenance
      };
    }
  };
}
