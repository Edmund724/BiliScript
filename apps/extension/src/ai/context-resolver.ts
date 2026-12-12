import {
  createYoutubeCacheEvictedError,
  isYoutubeCacheEvictedError,
  resolveAiConversationContext as coreResolveAiConversationContext,
  resolveAiConversationPageRef as coreResolveAiConversationPageRef,
  YOUTUBE_CACHE_EVICTED,
  YOUTUBE_CACHE_EVICTED_MESSAGE,
  type ContextResolverArtifactRecord,
  type ContextResolverNativeSubtitleInput,
  type ContextResolverPageRecord,
  type ContextResolverRawTrackRecord,
  type ContextResolverSegmentedTrackRecord,
  type ContextResolverSubtitleStore,
  type ContextResolverTrackStorageKind,
  type ResolveAiConversationContextDeps,
  type ResolveAiConversationPageRefDeps,
  type YoutubeCacheEvictedError
} from "@biliscript/core/ai/context-resolver";
import type { AiContext, SubtitleBodyItem } from "@biliscript/core/ai/types";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import { getMergedSettings } from "../core/settings-store.js";
import { loadPreferredNativeSubtitle } from "../subtitle/body.js";
import { buildSegmentationSignature } from "../subtitle/cache.js";
import { buildSegmentedTrackMapKey } from "../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";

export {
  createYoutubeCacheEvictedError,
  isYoutubeCacheEvictedError,
  YOUTUBE_CACHE_EVICTED,
  YOUTUBE_CACHE_EVICTED_MESSAGE
};

export type {
  ContextResolverArtifactRecord,
  ContextResolverNativeSubtitleInput,
  ContextResolverPageRecord,
  ContextResolverRawTrackRecord,
  ContextResolverSegmentedTrackRecord,
  ContextResolverSubtitleStore,
  ContextResolverTrackStorageKind,
  ResolveAiConversationContextDeps,
  ResolveAiConversationPageRefDeps,
  YoutubeCacheEvictedError
};

const defaultContextResolverDeps: ResolveAiConversationContextDeps = {
  biliTransport: bgFetchJson,
  getSettings: getMergedSettings,
  resolveSubtitleStore: resolveActiveSubtitleStore,
  buildSegmentationSignature,
  buildSegmentedTrackMapKey,
  loadPreferredNativeSubtitle: (input) =>
    loadPreferredNativeSubtitle<SubtitleBodyItem>({
      tracks: input.tracks,
      ...(input.preferred !== undefined ? { preferred: input.preferred } : {}),
      bvid: input.bvid,
      cid: input.cid,
      videoDuration: input.videoDuration,
      ...(input.isPreview !== undefined ? { isPreview: input.isPreview } : {}),
      transport: input.transport
    })
};

export function resolveAiConversationContext(
  contextRef: unknown,
  deps?: Partial<ResolveAiConversationContextDeps>
): Promise<AiContext> {
  return coreResolveAiConversationContext(contextRef, {
    ...defaultContextResolverDeps,
    ...deps
  });
}

export function resolveAiConversationPageRef(
  contextRef: unknown,
  deps?: Partial<ResolveAiConversationPageRefDeps>
): Promise<{
  url: string;
  bvid: string;
  cid: string;
  pageIndex: number;
  pageTitle: string;
}> {
  return coreResolveAiConversationPageRef(contextRef, {
    biliTransport: deps?.biliTransport ?? bgFetchJson
  });
}
