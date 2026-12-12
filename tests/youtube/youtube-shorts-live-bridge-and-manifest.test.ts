// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveFirefoxManifest } from "../../scripts/firefox-manifest.js";
import {
  openOrFocusVideoTab,
  VIDEO_TAB_URL_PATTERNS,
  type OpenVideoHostAdapter
} from "../../apps/extension/src/agent-bridge/open-video.js";
import { YOUTUBE_BROADCAST_RESTRICTED_MESSAGE } from "../../apps/extension/src/shared/content-error-sentinels.js";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const VIDEO_ID = "dQw4w9WgXcQ";
const SHORTS_URL = `https://www.youtube.com/shorts/${VIDEO_ID}`;
const LIVE_URL = `https://www.youtube.com/live/${VIDEO_ID}`;

function setTestUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
  setLocationUrl(url);
}

function createTabHost(initialTabs: chrome.tabs.Tab[] = []) {
  let nextTabId = 300;
  const tabs = [...initialTabs];
  const createdUrls: string[] = [];
  const updatedCalls: Array<{ tabId: number; props: chrome.tabs.UpdateProperties }> = [];
  const seekCalls: Array<{ tabId: number; timeSeconds: number }> = [];

  const host: OpenVideoHostAdapter = {
    queryTabs: async () => [...tabs],
    createTab: async (props) => {
      createdUrls.push(String(props.url || ""));
      const tab = {
        id: nextTabId++,
        windowId: 1,
        url: props.url,
        active: props.active !== false
      } as chrome.tabs.Tab;
      tabs.push(tab);
      return tab;
    },
    updateTab: async (tabId, props) => {
      updatedCalls.push({ tabId, props });
      const existing = tabs.find((item) => item.id === tabId);
      if (existing && props.url !== undefined) existing.url = props.url;
      return (existing ?? { id: tabId, windowId: 1, url: props.url }) as chrome.tabs.Tab;
    },
    focusWindow: async () => {},
    seekTabVideo: async (tabId, timeSeconds) => {
      seekCalls.push({ tabId, timeSeconds });
      return true;
    }
  };

  return { host, createdUrls, updatedCalls, seekCalls };
}

describe("YouTube Shorts / Live 清单声明、Agent Bridge 路由与三态受限边界", () => {
  beforeEach(() => {
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
  });

  afterEach(() => {
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
  });

  it("Chromium 与 Firefox 派生清单均覆盖 /shorts/* 与 /live/*，且不扩张 host_permissions 与 web_accessible_resources", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(process.cwd(), "apps/extension/public/manifest.json"), "utf8")
    ) as {
      content_scripts: Array<{ matches: string[] }>;
      host_permissions: string[];
      web_accessible_resources: Array<{ resources: string[]; matches: string[] }>;
    };
    const firefoxManifest = deriveFirefoxManifest(manifest) as typeof manifest;

    expect(manifest.content_scripts[0]?.matches).toEqual(
      expect.arrayContaining([
        "https://www.youtube.com/watch*",
        "https://www.youtube.com/shorts/*",
        "https://www.youtube.com/live/*"
      ])
    );
    expect(firefoxManifest.content_scripts[0]?.matches).toEqual(
      expect.arrayContaining([
        "https://www.youtube.com/watch*",
        "https://www.youtube.com/shorts/*",
        "https://www.youtube.com/live/*"
      ])
    );
    expect(manifest.host_permissions.filter((origin) => origin.includes("youtube"))).toEqual([
      "https://www.youtube.com/*"
    ]);
    expect(firefoxManifest.host_permissions.filter((origin) => origin.includes("youtube"))).toEqual([
      "https://www.youtube.com/*"
    ]);
    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ["entry/chunks/pcm-capture-worklet.mjs"],
        matches: ["https://www.bilibili.com/*", "https://live.bilibili.com/*"]
      },
      {
        resources: ["entry/widget-sandbox.html"],
        matches: ["https://www.bilibili.com/*", "https://www.youtube.com/*"]
      }
    ]);
    expect(firefoxManifest.web_accessible_resources).toBeUndefined();
  });

  it("open-video 覆盖 /shorts/* 与 /live/*，复用已打开标签页，并将带时间戳的 Shorts 链接规范化为 /watch?v=<id>&t=<sec>s", async () => {
    expect(VIDEO_TAB_URL_PATTERNS).toEqual(
      expect.arrayContaining([
        "https://www.youtube.com/watch*",
        "https://www.youtube.com/shorts/*",
        "https://www.youtube.com/live/*"
      ])
    );

    const mockUrlTime = createTabHost();
    const openedFromUrlTime = await openOrFocusVideoTab(
      { video: `${SHORTS_URL}?t=42` },
      { host: mockUrlTime.host }
    );
    expect(openedFromUrlTime.url).toBe(`https://www.youtube.com/watch?v=${VIDEO_ID}&t=42s`);
    expect(mockUrlTime.createdUrls).toEqual([`https://www.youtube.com/watch?v=${VIDEO_ID}&t=42s`]);

    const mockExplicitTime = createTabHost();
    const openedFromExplicit = await openOrFocusVideoTab(
      { video: SHORTS_URL, time: "01:15" },
      { host: mockExplicitTime.host }
    );
    expect(openedFromExplicit.url).toBe(`https://www.youtube.com/watch?v=${VIDEO_ID}&t=75s`);

    const mockReuseLive = createTabHost([
      { id: 88, windowId: 1, url: LIVE_URL, active: false } as chrome.tabs.Tab
    ]);
    const reusedLive = await openOrFocusVideoTab(
      { video: LIVE_URL, time: 30 },
      { host: mockReuseLive.host }
    );
    expect(reusedLive.tabId).toBe(88);
    expect(reusedLive.reusedExistingTab).toBe(true);
    expect(reusedLive.seekAppliedInPage).toBe(true);
    expect(mockReuseLive.seekCalls).toEqual([{ tabId: 88, timeSeconds: 30 }]);
  });

  it("Agent Bridge 页内命令放行 /shorts/* 与 live-replay 的 /live/*，对 live-now 与 upcoming 返回统一受限错误", async () => {
    const { clipState } = await import("../../apps/extension/src/core/state.js");
    const {
      getAgentBridgeComments,
      getAgentBridgeSubtitles,
      transcribeAgentBridgeSubtitles
    } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");

    setTestUrl(SHORTS_URL);
    clipState.setSite("youtube");
    clipState.setBvid(VIDEO_ID);
    clipState.setCid("yt");
    clipState.setTitle("Shorts Bridge Clip");
    clipState.setAuthor("Creator");
    clipState.setVideoDuration(35);
    clipState.setYoutubeBroadcastPhase("vod");
    clipState.setSelectedSubtitleId("track-1");
    clipState.setSelectedSubtitleLang("中文");
    clipState.setSubtitleBody([{ from: 0, to: 5, content: "短视频字幕" }]);
    clipState.setSubtitleFetchState("ready");
    clipState.setHotComments([{ uname: "alice", like: 9, message: "好短片" }]);

    await expect(getAgentBridgeSubtitles()).resolves.toMatchObject({
      site: "youtube",
      bvid: VIDEO_ID,
      subtitle: { items: [{ from: 0, to: 5, content: "短视频字幕" }] }
    });
    await expect(getAgentBridgeComments()).resolves.toMatchObject({
      site: "youtube",
      comments: [{ uname: "alice", like: 9, message: "好短片" }]
    });

    setTestUrl(LIVE_URL);
    clipState.setYoutubeBroadcastPhase("live-replay");
    await expect(getAgentBridgeSubtitles()).resolves.toMatchObject({
      site: "youtube",
      bvid: VIDEO_ID
    });

    clipState.setYoutubeBroadcastPhase("live-now");
    await expect(getAgentBridgeSubtitles()).rejects.toThrow(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
    await expect(getAgentBridgeComments()).rejects.toThrow(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
    await expect(transcribeAgentBridgeSubtitles()).rejects.toThrow(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);

    clipState.setYoutubeBroadcastPhase("upcoming");
    await expect(getAgentBridgeSubtitles()).rejects.toThrow(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
    await expect(getAgentBridgeComments()).rejects.toThrow(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
  });

  it("跨视频 @ 引用命中 live-now/upcoming 的 /live/* 标签页时直接返回受限错误且不回退临时页；命中 /shorts/* 或 live-replay 正常返回", async () => {
    const { createCrossVideoFetcher } = await import("../../apps/extension/src/ai/cross-video-fetcher.js");
    const emptyStore = {
      getPageRecord: async () => null,
      listPageRecords: async () => [],
      listAllAiArtifacts: async () => [],
      listConversationMetas: async () => [],
      listNoteHighlights: async () => []
    } as unknown as import("../../apps/extension/src/subtitle/idb-store.js").SubtitleIdbStore;
    const collectYoutubeTempTab = async () => {
      throw new Error("should not fallback to temp tab");
    };
    const tempTabSpy = vi.fn(collectYoutubeTempTab);

    const restrictedFetcher = createCrossVideoFetcher({
      store: emptyStore,
      biliTransport: vi.fn(),
      tabBridge: {
        listTabs: async () => [
          {
            tabId: 77,
            windowId: 1,
            active: false,
            site: "youtube",
            bvid: VIDEO_ID,
            cid: "yt",
            url: LIVE_URL,
            title: "Live Now",
            currentTime: 0,
            duration: 0,
            subtitlesReady: false
          }
        ],
        getTabSubtitles: async () => {
          throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
        },
        collectYoutubeTempTab: tempTabSpy
      }
    });

    await expect(restrictedFetcher.fetchVideoContext(LIVE_URL)).rejects.toThrow(
      YOUTUBE_BROADCAST_RESTRICTED_MESSAGE
    );
    expect(tempTabSpy).not.toHaveBeenCalled();

    const shortsFetcher = createCrossVideoFetcher({
      store: emptyStore,
      biliTransport: vi.fn(),
      tabBridge: {
        listTabs: async () => [
          {
            tabId: 88,
            windowId: 1,
            active: false,
            site: "youtube",
            bvid: VIDEO_ID,
            cid: "yt",
            url: SHORTS_URL,
            title: "Shorts Clip",
            currentTime: 5,
            duration: 30,
            subtitlesReady: true
          }
        ],
        getTabSubtitles: async () => ({
          site: "youtube",
          bvid: VIDEO_ID,
          cid: "yt",
          video: {
            site: "youtube",
            bvid: VIDEO_ID,
            aid: "",
            cid: "yt",
            title: "Shorts Clip",
            author: "Creator",
            description: "",
            uploadDate: "2026-01-01",
            duration: 30,
            page: 1,
            pageCount: 1,
            tags: [],
            tagsStatus: "unsupported"
          },
          pages: [],
          chapters: [],
          subtitle: {
            source: "youtube",
            trackId: "t1",
            language: "中文",
            items: [{ from: 0, to: 5, content: "跨视频 Shorts 字幕" }]
          },
          subtitleSource: "native_cc",
          provenance: {
            subtitleSource: "native_cc",
            timestampsReliable: true,
            tagsStatus: "unsupported",
            commentsStatus: "empty"
          }
        }),
        collectYoutubeTempTab: tempTabSpy
      }
    });

    const resolved = await shortsFetcher.fetchVideoContext(SHORTS_URL);
    expect(resolved.tiersAttempted).toEqual(["open-tab"]);
    expect(resolved.record.subtitleItems).toEqual([{ from: 0, to: 5, content: "跨视频 Shorts 字幕" }]);
  });
});
