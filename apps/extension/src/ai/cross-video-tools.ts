import { isAbortedMarkerError, isAbortNamedError } from "@biliscript/core/shared/error-helpers";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ToolDescriptor, ToolExecutionContext, ToolExecutionOutcome } from "@biliscript/core/ai/tool-registry";
import type { ToolStatusPayload } from "./tool-loop.js";
import {
  readTranscriptRangeFromBody,
  type ParsedTranscriptRangeArgs,
  type ReadTranscriptRangeFn,
  type ReadTranscriptRangeResult
} from "@biliscript/core/ai/transcript-range-tool";
import { buildYoutubeNativeVideoPart } from "@biliscript/core/ai/youtube-native-video";
import {
  createCrossVideoFetcher,
  formatCrossVideoContextForTool,
  type CrossVideoFetcherDeps
} from "./cross-video-fetcher.js";
import { parseCrossVideoTarget } from "@biliscript/core/ai/cross-video-types";
import { parseBvid } from "@biliscript/core/shared/brand";
import { createPartSearchTool } from "./part-search-tool.js";
import {
  searchWatchedLibrary,
  type WatchedLibraryStoreLike
} from "./watched-library-search.js";

export const SEARCH_WATCHED_LIBRARY_TOOL_NAME = "search_watched_library";
export const FETCH_VIDEO_CONTEXT_TOOL_NAME = "fetch_video_context";

export const MAX_SEARCH_WATCHED_LIBRARY_CALLS_PER_TURN = 3;
export const MAX_FETCH_VIDEO_CONTEXT_CALLS_PER_TURN = 3;
const MAX_EXPANSION_TERMS = 4;

export const SEARCH_WATCHED_LIBRARY_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
    description:
      "跨本地已缓存的历史观看视频（字幕逐字稿语义块、L1 章节索引、概览摘要）与用户全量高亮批注执行混合检索（连续向量相似度 + 词法 BM25 融合）。当用户回忆之前看过的视频、跨片对照知识点或查找自己划过的批注时调用。返回来源视频标题、标识、时间戳、可跳转深链与证据片段。",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "保留用户原词、数字和型号的检索关键词"
        },
        expansionTerms: {
          type: "array",
          items: { type: "string" },
          description: `有明确别名、同义词或常用译名时，在本次调用中补充最多 ${MAX_EXPANSION_TERMS} 个短词。不要猜测答案。`
        },
        limit: {
          type: "number",
          description: "可选返回条数上限（默认 8，最大 15）"
        },
        includeHighlights: {
          type: "boolean",
          description: "是否包含用户的全量高亮批注（默认 true）"
        },
        videoFilter: {
          type: "string",
          description: "可选按标题、BV 号或 YouTube ID 过滤限定特定视频"
        }
      },
      required: ["query"]
    }
  }
};

export const FETCH_VIDEO_CONTEXT_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
    description:
      "按标识拉取另一支视频（本地历史库视频、当前 B 站稿件的其他分 P 如 P2、已打开的视频标签页 tab:<id>，或未打开的 B 站/YouTube 视频链接与 BV 号）的元信息、分 P 目录、章节目录与字幕预览。获取后可配合 read_transcript_range(from, to, video) 精读该目标视频任意时间段的原始逐字稿。",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description:
            "目标视频标识：支持 BV 号、B 站链接、YouTube 链接或 11 位视频 ID、bvid:cid、tab:<tabId>、或 B 站同稿件分 P（如 P2）"
        }
      },
      required: ["target"]
    }
  }
};

export interface CreateCrossVideoToolRuntimeDeps extends CrossVideoFetcherDeps {
  store: WatchedLibraryStoreLike & CrossVideoFetcherDeps["store"];
  currentSubtitleBody?: readonly SubtitleBodyItem[];
  currentSite?: SiteId;
  currentBvid?: string;
  currentCid?: string;
  currentUrl?: string;
  currentTitle?: string;
  currentPageIndex?: number;
  signal?: AbortSignal;
}

export interface CrossVideoToolRuntime {
  descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
  readTranscriptRange: ReadTranscriptRangeFn;
}

function resolveCurrentPageIndex(current?: { url?: string; pageIndex?: number }): number | undefined {
  if (typeof current?.pageIndex === "number" && Number.isFinite(current.pageIndex) && current.pageIndex >= 1) {
    return Math.floor(current.pageIndex);
  }
  const rawUrl = String(current?.url ?? "").trim();
  if (!rawUrl) return undefined;
  try {
    const parsedUrl = new URL(rawUrl);
    const p = Number(parsedUrl.searchParams.get("p") ?? "");
    if (Number.isFinite(p) && p >= 1) {
      return Math.floor(p);
    }
  } catch {
  }
  return undefined;
}

function isSameAsCurrentVideo(
  rawVideo: string,
  current?: { site?: SiteId; bvid?: string; cid?: string; url?: string; pageIndex?: number }
): boolean {
  const parsed = parseCrossVideoTarget(rawVideo, current);
  if (!parsed || !current) return false;
  const currentSite = normalizeSiteId(
    current.site ?? (current.url ? detectSiteFromUrl(current.url) : undefined)
  );
  if (parsed.kind === "youtube") {
    return currentSite === "youtube" && (parsed.storageBvid === current.bvid || parsed.videoId === current.bvid);
  }
  if (parsed.kind === "bilibili" || parsed.kind === "current-bili-part") {
    if (currentSite !== "bilibili" || parsed.bvid !== current.bvid) return false;
    if (parsed.kind === "bilibili" && parsed.cid && current.cid && parsed.cid !== current.cid) return false;
    if (parsed.pageIndex !== undefined) {
      const curPage = resolveCurrentPageIndex(current);
      if (curPage === undefined || curPage !== parsed.pageIndex) return false;
    }
    return true;
  }
  return false;
}

export function createCrossVideoToolRuntime(deps: CreateCrossVideoToolRuntimeDeps): CrossVideoToolRuntime {
  const currentHint = deps.currentContext ?? {
    ...(deps.currentSite !== undefined ? { site: deps.currentSite } : {}),
    ...(deps.currentBvid !== undefined ? { bvid: deps.currentBvid } : {}),
    ...(deps.currentCid !== undefined ? { cid: deps.currentCid } : {}),
    ...(deps.currentUrl !== undefined ? { url: deps.currentUrl } : {}),
    ...(deps.currentPageIndex !== undefined ? { pageIndex: deps.currentPageIndex } : {})
  };
  const fetcher = createCrossVideoFetcher({
    ...deps,
    currentContext: currentHint
  });
  const mainBody = Array.isArray(deps.currentSubtitleBody) ? deps.currentSubtitleBody : [];

  let searchCallsUsed = 0;
  let fetchCallsUsed = 0;

  const searchDescriptor: ToolDescriptor<ToolStatusPayload> = {
    name: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
    definition: SEARCH_WATCHED_LIBRARY_TOOL,
    unavailableActionLabel: "跨视频检索",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      if (searchCallsUsed >= MAX_SEARCH_WATCHED_LIBRARY_CALLS_PER_TURN) {
        return {
          content: `本轮跨视频记忆检索次数已达上限（${MAX_SEARCH_WATCHED_LIBRARY_CALLS_PER_TURN} 次），请基于已召回结果作答。`
        };
      }
      const query = typeof ctx.parsedArgs?.query === "string" ? ctx.parsedArgs.query.trim() : "";
      if (!query) {
        return { content: "search_watched_library 缺少有效的检索关键词 query。" };
      }
      const limit = typeof ctx.parsedArgs?.limit === "number" ? ctx.parsedArgs.limit : undefined;
      const rawTerms = ctx.parsedArgs?.expansionTerms;
      const expansionTerms = Array.isArray(rawTerms)
        ? rawTerms.slice(0, MAX_EXPANSION_TERMS)
          .filter((term): term is string => typeof term === "string" && term.length <= 32)
        : [];
      const includeHighlights =
        typeof ctx.parsedArgs?.includeHighlights === "boolean" ? ctx.parsedArgs.includeHighlights : true;
      const videoFilter =
        typeof ctx.parsedArgs?.videoFilter === "string" ? ctx.parsedArgs.videoFilter.trim() : undefined;

      searchCallsUsed += 1;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
        label: "检索观看记录",
        status: "searching",
        query,
        callId: ctx.call.id
      });
      try {
        const strategy =
          typeof deps.subtitleSegmentationStrategy === "function"
            ? await deps.subtitleSegmentationStrategy()
            : deps.subtitleSegmentationStrategy;
        const result = await searchWatchedLibrary(query, deps.store, {
          expansionTerms,
          ...(limit !== undefined ? { limit } : {}),
          includeHighlights,
          ...(videoFilter ? { videoFilter } : {}),
          ...(strategy !== undefined ? { subtitleSegmentationStrategy: strategy } : {})
        });
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
          label: "检索观看记录",
          status: "done",
          query,
          callId: ctx.call.id,
          resultCount: result.hits.length,
          meta: `${result.hits.length} 条相关片段`
        });
        return { content: result.formattedContent };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
            label: "检索观看记录",
            status: "cancelled",
            query,
            callId: ctx.call.id
          });
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
          label: "检索观看记录",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        throw error;
      }
    }
  };

  const fetchDescriptor: ToolDescriptor<ToolStatusPayload> = {
    name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
    definition: FETCH_VIDEO_CONTEXT_TOOL,
    unavailableActionLabel: "拉取跨视频上下文",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      if (fetchCallsUsed >= MAX_FETCH_VIDEO_CONTEXT_CALLS_PER_TURN) {
        return {
          content: `本轮跨视频上下文拉取次数已达上限（${MAX_FETCH_VIDEO_CONTEXT_CALLS_PER_TURN} 次），请基于已拉取内容作答。`
        };
      }
      const target = typeof ctx.parsedArgs?.target === "string" ? ctx.parsedArgs.target.trim() : "";
      if (!target) {
        return { content: "fetch_video_context 缺少目标视频标识 target。" };
      }

      fetchCallsUsed += 1;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: FETCH_VIDEO_CONTEXT_TOOL_NAME,
        label: "拉取跨片上下文",
        status: "searching",
        query: target,
        callId: ctx.call.id
      });
      try {
        const { record } = await fetcher.fetchVideoContext(target, {
          ...(ctx.signal !== undefined ? { signal: ctx.signal } : {})
        });
        const formatted = formatCrossVideoContextForTool(record);
        const meta = record.nativeVideoPart
          ? "原生视频通道"
          : record.subtitleItems.length > 0
            ? `${record.subtitleItems.length} 条字幕`
            : "仅元信息";
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: FETCH_VIDEO_CONTEXT_TOOL_NAME,
          label: "拉取跨片上下文",
          status: "done",
          query: record.title || target,
          callId: ctx.call.id,
          resultCount: record.subtitleItems.length || 1,
          meta
        });
        if (record.nativeVideoPart) {
          const videoPromptText = `以下是 fetch_video_context 为你附带的公开 YouTube 视频「${record.title}」（${record.url}），请直接结合该视频内容与当前主视频回答用户问题。`;
          return {
            content: formatted,
            extraMessages: [
              {
                role: "user",
                content: videoPromptText,
                parts: [
                  buildYoutubeNativeVideoPart(record.nativeVideoPart.fileUri, record.nativeVideoPart.mode),
                  { text: videoPromptText }
                ]
              }
            ]
          };
        }
        return { content: formatted };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: FETCH_VIDEO_CONTEXT_TOOL_NAME,
            label: "拉取跨片上下文",
            status: "cancelled",
            query: target,
            callId: ctx.call.id
          });
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: FETCH_VIDEO_CONTEXT_TOOL_NAME,
          label: "拉取跨片上下文",
          status: "failed",
          query: target,
          callId: ctx.call.id
        });
        throw error;
      }
    }
  };

  const readTranscriptRange: ReadTranscriptRangeFn = async (
    range: ParsedTranscriptRangeArgs,
    options
  ): Promise<ReadTranscriptRangeResult> => {
    const rawVideo = String(range.video ?? "").trim();
    if (!rawVideo || isSameAsCurrentVideo(rawVideo, currentHint)) {
      return readTranscriptRangeFromBody(mainBody, range, options);
    }
    const { record } = await fetcher.fetchVideoContext(rawVideo, {
      preferSubtitles: true,
      ...(deps.signal ? { signal: deps.signal } : {})
    });
    return readTranscriptRangeFromBody(record.subtitleItems, range, {
      ...options,
      videoLabel: record.title || rawVideo
    });
  };

  const bvid = currentHint.site === "bilibili" && parseBvid(currentHint.bvid);
  return {
    descriptors: [searchDescriptor, fetchDescriptor, ...(bvid ? [createPartSearchTool(bvid, deps)] : [])],
    readTranscriptRange
  };
}
