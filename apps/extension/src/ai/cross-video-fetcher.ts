import {
  createCrossVideoFetcher as coreCreateCrossVideoFetcher,
  fetchYoutubeOembedWithHttp,
  formatCrossVideoContextForTool,
  type CrossVideoAiArtifactRecord,
  type CrossVideoChapterInfo,
  type CrossVideoContentSubtitlesResult,
  type CrossVideoConversationMetaRecord,
  type CrossVideoFetcherDeps,
  type CrossVideoFetchResult,
  type CrossVideoPageInfo,
  type CrossVideoPublicSubtitlesCallOptions,
  type CrossVideoPublicSubtitlesPort,
  type CrossVideoPublicSubtitlesRequest,
  type CrossVideoPublicSubtitlesResult,
  type CrossVideoStoreLike,
  type CrossVideoSubtitlePageRecord,
  type CrossVideoSubtitlePayload,
  type CrossVideoSubtitlesResult,
  type CrossVideoSubtitleTrackEntry,
  type CrossVideoTabBridge,
  type CrossVideoTabSnapshot,
  type CrossVideoVideoInfo,
  type FetchCrossVideoOptions,
  type YoutubePublicOembedInfo
} from "@biliscript/core/ai/cross-video-fetcher";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";

export { fetchYoutubeOembedWithHttp, formatCrossVideoContextForTool };

export type {
  CrossVideoAiArtifactRecord,
  CrossVideoChapterInfo,
  CrossVideoContentSubtitlesResult,
  CrossVideoConversationMetaRecord,
  CrossVideoFetcherDeps,
  CrossVideoFetchResult,
  CrossVideoPageInfo,
  CrossVideoPublicSubtitlesCallOptions,
  CrossVideoPublicSubtitlesPort,
  CrossVideoPublicSubtitlesRequest,
  CrossVideoPublicSubtitlesResult,
  CrossVideoStoreLike,
  CrossVideoSubtitlePageRecord,
  CrossVideoSubtitlePayload,
  CrossVideoSubtitlesResult,
  CrossVideoSubtitleTrackEntry,
  CrossVideoTabBridge,
  CrossVideoTabSnapshot,
  CrossVideoVideoInfo,
  FetchCrossVideoOptions,
  YoutubePublicOembedInfo
};

const defaultCrossVideoHttpPort = createBrowserHttpStreamPort();

export function createCrossVideoFetcher(deps: CrossVideoFetcherDeps) {
  return coreCreateCrossVideoFetcher({
    ...deps,
    ...(deps.http === undefined && deps.fetchYoutubeOembed === undefined
      ? { http: defaultCrossVideoHttpPort }
      : {})
  });
}
