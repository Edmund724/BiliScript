import { createRuntimeAgentBridgeHostClient } from "../agent-bridge/host-client.js";
import { createReadBiliCollectionsToolDescriptor } from "../ai/bili-collections-tool.js";
import { createCrossVideoToolRuntime } from "../ai/cross-video-tools.js";
import type { OffscreenCrossVideoTools } from "./offscreen-chat-port.js";
import { prepareLinkedBiliVideos, type LinkedVideoTranscriber } from "./offscreen-linked-video.js";
import { createOpenVideoToolDescriptor } from "../ai/open-video-tool.js";
import type { AiProvider } from "@biliscript/core/ai/types";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import { YOUTUBE_BROADCAST_RESTRICTED_MESSAGE } from "@biliscript/core/shared/content-error-sentinels";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import type { OffscreenChatMessage } from "../shared/messaging-protocol.js";
import { detectSiteFromUrl, normalizeSiteId } from "@biliscript/reader/shared/site";
import { resolveOffscreenLibraryStore } from "../subtitle/store-client.js";

let tempTabReqSeq = 0;

export async function buildOffscreenCrossVideoRuntime(input: {
  msg: OffscreenChatMessage;
  provider: AiProvider;
  signal: AbortSignal;
  onNotice: (text: string) => void;
  transcribe: LinkedVideoTranscriber;
}): Promise<OffscreenCrossVideoTools> {
  const ctx = input.msg.context;
  const inputs = input.msg.biliVideos ?? [];
  const linked = {
    inputs,
    excludedBiliArticles: input.msg.excludedBiliArticles,
    context: ctx,
    onNotice: input.onNotice,
    signal: input.signal,
    transport: bgFetchJson,
    transcribe: input.transcribe
  };
  if (ctx?.isVideoContext === false) {
    return { descriptors: [], ...await prepareLinkedBiliVideos(linked) };
  }
  const site = normalizeSiteId(ctx?.site ?? (ctx?.url ? detectSiteFromUrl(ctx.url) : undefined));
  const rawPage = (ctx as { pageIndex?: unknown; page?: unknown } | undefined)?.pageIndex
    ?? (ctx as { page?: unknown } | undefined)?.page;
  const currentPageIndex = typeof rawPage === "number" && Number.isFinite(rawPage) && rawPage >= 1
    ? Math.floor(rawPage)
    : undefined;
  const hostClient = createRuntimeAgentBridgeHostClient((message) =>
    sendRuntimeMessagePromise(message as Parameters<typeof sendRuntimeMessagePromise>[0])
  );
  let strategyPromise: Promise<string> | null = null;
  const readSegmentationStrategy = (): Promise<string> => {
    if (!strategyPromise) {
      strategyPromise = sendRuntimeMessagePromise({ type: "get-settings" })
        .then((resp) => String(resp?.ok ? resp.settings?.subtitleSegmentationStrategy ?? "auto" : "auto"))
        .catch(() => "auto");
    }
    return strategyPromise;
  };

  const crossVideo = createCrossVideoToolRuntime({
    store: resolveOffscreenLibraryStore(),
    biliTransport: bgFetchJson,
    hostClient,
    provider: input.provider,
    subtitleSegmentationStrategy: readSegmentationStrategy,
    signal: input.signal,
    currentSite: site,
    ...(ctx?.bvid ? { currentBvid: ctx.bvid } : {}),
    ...(ctx?.cid ? { currentCid: ctx.cid } : {}),
    ...(ctx?.url ? { currentUrl: ctx.url } : {}),
    ...(ctx?.title ? { currentTitle: ctx.title } : {}),
    ...(currentPageIndex !== undefined ? { currentPageIndex } : {}),
    ...(Array.isArray(ctx?.subtitleBody) ? { currentSubtitleBody: ctx.subtitleBody } : {}),
    tabBridge: {
      async listTabs() {
        const resp = await sendRuntimeMessagePromise({ type: "cross-video-tab", op: "list" });
        return resp?.ok && Array.isArray(resp.tabs) ? resp.tabs : [];
      },
      async getTabSubtitles(tabId) {
        const resp = await sendRuntimeMessagePromise({ type: "cross-video-tab", op: "subtitles", tabId });
        if (!resp?.ok) {
          if (resp?.error === YOUTUBE_BROADCAST_RESTRICTED_MESSAGE) {
            throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
          }
          return null;
        }
        return resp.subtitles ?? null;
      },
      async collectYoutubeTempTab(url, options) {
        const signal = options?.signal;
        if (signal?.aborted) {
          throw new Error("临时标签页采集已取消");
        }
        const requestId = `yt-temp-${Date.now()}-${++tempTabReqSeq}`;
        const onAbort = () => {
          void sendRuntimeMessagePromise({
            type: "cross-video-tab",
            op: "yt-temp-cancel",
            requestId
          }).catch(() => {});
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const resp = await sendRuntimeMessagePromise({
            type: "cross-video-tab",
            op: "yt-temp",
            url,
            ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            requestId
          });
          if (!resp?.ok) {
            throw new Error(resp?.error || "临时标签页采集失败");
          }
          return resp.contentSubtitles ?? null;
        } finally {
          signal?.removeEventListener("abort", onAbort);
        }
      }
    }
  });

  return {
    descriptors: [
      ...crossVideo.descriptors,
      createReadBiliCollectionsToolDescriptor({ transport: bgFetchJson }),
      createOpenVideoToolDescriptor({
        async execute(openInput) {
          const resp = await sendRuntimeMessagePromise({
            type: "cross-video-tab",
            op: "open",
            video: openInput.video,
            ...(openInput.page !== undefined ? { page: openInput.page } : {}),
            ...(openInput.time !== undefined ? { time: openInput.time } : {}),
            ...(openInput.active !== undefined ? { active: openInput.active } : {})
          });
          if (!resp?.ok || !resp.opened) {
            throw new Error(resp && !resp.ok && resp.error ? resp.error : "打开视频失败");
          }
          return resp.opened;
        }
      })
    ],
    readTranscriptRange: crossVideo.readTranscriptRange,
    ...(inputs.length ? await prepareLinkedBiliVideos({ ...linked, fallback: crossVideo.readTranscriptRange }) : {})
  };
}
