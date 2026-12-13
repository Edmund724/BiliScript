import { afterEach, describe, expect, it, vi } from "vitest";
import { createYoutubeTempTabCollector } from "../../apps/extension/src/core/youtube-temp-tab.js";
import type { AgentBridgeContentSubtitlesResult } from "../../apps/extension/src/agent-bridge/protocol.js";
import { encodeVideoStorageBvid, YOUTUBE_UNIT_CID } from "../../packages/reader/src/shared/site.js";

function makeMemoryStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    get: vi.fn(async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (data.has(k)) out[k] = data.get(k);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) {
        data.set(k, v);
      }
    })
  };
}

function makeYoutubeSubtitlesResult(videoId: string): AgentBridgeContentSubtitlesResult {
  return {
    site: "youtube",
    bvid: encodeVideoStorageBvid("youtube", videoId),
    cid: YOUTUBE_UNIT_CID,
    pageIndex: 1,
    video: {
      site: "youtube",
      bvid: encodeVideoStorageBvid("youtube", videoId),
      aid: "",
      cid: YOUTUBE_UNIT_CID,
      title: `Title ${videoId}`,
      author: "Author",
      description: "",
      uploadDate: "",
      duration: 120,
      page: 1,
      pageCount: 1,
      tags: [],
      tagsStatus: "unsupported"
    },
    chapters: [],
    subtitle: {
      source: "youtube",
      trackId: "en",
      language: "English",
      items: [{ from: 1, to: 5, content: "Hello from temp tab" }]
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("YouTube 静音非激活临时标签页采集器防泄漏与回收", () => {
  it("以 active:false 创建、立即静音、采集完成后自动关闭标签页并清空活跃追踪", async () => {
    const storage = makeMemoryStorage();
    const createTab = vi.fn(async (props: chrome.tabs.CreateProperties): Promise<chrome.tabs.Tab> => ({
      id: 901,
      ...(props.url ? { url: props.url } : {})
    }));
    const updateTab = vi.fn(async () => ({ id: 901 }));
    const removeTab = vi.fn(async () => {});
    const collector = createYoutubeTempTabCollector({
      createTab,
      updateTab,
      removeTab,
      waitForTabComplete: vi.fn(async () => true),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("dQw4w9WgXcQ") })),
      storage
    });

    const res = await collector.collect("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30");
    expect(res.subtitle.items[0]?.content).toBe("Hello from temp tab");
    expect(createTab).toHaveBeenCalledWith({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      active: false
    });
    expect(updateTab).toHaveBeenCalledWith(901, { muted: true });
    expect(removeTab).toHaveBeenCalledWith(901);
    expect(collector.getActiveTabIds()).toEqual([]);
    expect(storage.data.get("biliscript_yt_temp_tabs_v1")).toEqual([]);
  });

  it("字幕提取失败时仍确保立即关闭临时标签页，不残留僵尸标签页", async () => {
    const storage = makeMemoryStorage();
    const removeTab = vi.fn(async () => {});
    const collector = createYoutubeTempTabCollector({
      createTab: vi.fn(async () => ({ id: 902 })),
      updateTab: vi.fn(async () => ({ id: 902 })),
      removeTab,
      waitForTabComplete: vi.fn(async () => true),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: false as const, error: "当前视频无可用字幕" })),
      storage
    });

    await expect(collector.collect("https://www.youtube.com/watch?v=abcDEF12345")).rejects.toThrow("当前视频无可用字幕");
    expect(removeTab).toHaveBeenCalledWith(902);
    expect(collector.getActiveTabIds()).toEqual([]);
  });

  it("超时与外部主动取消均立即回收临时标签页", async () => {
    vi.useFakeTimers();
    const removeTabTimeout = vi.fn(async () => {});
    const timeoutCollector = createYoutubeTempTabCollector({
      createTab: vi.fn(async () => ({ id: 903 })),
      updateTab: vi.fn(async () => ({ id: 903 })),
      removeTab: removeTabTimeout,
      waitForTabComplete: vi.fn(() => new Promise<boolean>(() => {})),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("t1234567890") })),
      storage: makeMemoryStorage()
    });

    const timeoutPromise = timeoutCollector.collect("https://www.youtube.com/watch?v=t1234567890", { timeoutMs: 500 });
    const timeoutHandled = expect(timeoutPromise).rejects.toThrow("超时");
    await vi.advanceTimersByTimeAsync(600);
    await timeoutHandled;
    expect(removeTabTimeout).toHaveBeenCalledWith(903);
    expect(timeoutCollector.getActiveTabIds()).toEqual([]);

    vi.useRealTimers();
    const removeTabCancel = vi.fn(async () => {});
    let markTabCreated!: () => void;
    const tabCreated = new Promise<void>((resolve) => {
      markTabCreated = resolve;
    });
    const cancelCollector = createYoutubeTempTabCollector({
      createTab: vi.fn(async () => ({ id: 904 })),
      updateTab: vi.fn(async () => {
        markTabCreated();
        return { id: 904 };
      }),
      removeTab: removeTabCancel,
      waitForTabComplete: vi.fn(() => new Promise<boolean>(() => {})),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("c1234567890") })),
      storage: makeMemoryStorage()
    });

    const cancelPromise = cancelCollector.collect("https://www.youtube.com/watch?v=c1234567890", {
      requestId: "req-cancel-1",
      timeoutMs: 10_000
    });
    await tabCreated;
    expect(cancelCollector.cancel("req-cancel-1")).toBe(true);
    await expect(cancelPromise).rejects.toThrow("已取消");
    expect(removeTabCancel).toHaveBeenCalledWith(904);
    expect(cancelCollector.getActiveTabIds()).toEqual([]);
  });

  it("同视频并发请求复用同一临时标签页，启动兜底清理器回收上次崩溃残留标签页，且拒收非 YouTube URL", async () => {
    const storage = makeMemoryStorage({ biliscript_yt_temp_tabs_v1: [701, 702] });
    const createTab = vi.fn(async () => ({ id: 905 }));
    const removeTab = vi.fn(async () => {});
    const collector = createYoutubeTempTabCollector({
      createTab,
      updateTab: vi.fn(async () => ({ id: 905 })),
      removeTab,
      waitForTabComplete: vi.fn(async () => true),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("dedup123456") })),
      storage
    });

    const reaped = await collector.reapZombieTabs();
    expect(reaped).toBe(2);
    expect(removeTab).toHaveBeenCalledWith(701);
    expect(removeTab).toHaveBeenCalledWith(702);

    const [r1, r2] = await Promise.all([
      collector.collect("https://www.youtube.com/watch?v=dedup123456"),
      collector.collect("https://www.youtube.com/watch?v=dedup123456")
    ]);
    expect(r1.video?.title).toBe("Title dedup123456");
    expect(r2.video?.title).toBe("Title dedup123456");
    expect(createTab).toHaveBeenCalledTimes(1);

    await expect(collector.collect("https://example.com/evil")).rejects.toThrow("无效的 YouTube 视频链接");
    expect(createTab).toHaveBeenCalledTimes(1);
  });

  it("createTab 挂起期间被取消或超时，resolve 后立即关闭临时标签页且不留活跃记录", async () => {
    const storageCancel = makeMemoryStorage();
    const removeTabCancel = vi.fn(async () => {});
    let resolveCreateCancel!: (tab: chrome.tabs.Tab) => void;
    const cancelCollector = createYoutubeTempTabCollector({
      createTab: vi.fn(() => new Promise<chrome.tabs.Tab>((resolve) => {
        resolveCreateCancel = resolve;
      })),
      updateTab: vi.fn(async () => ({ id: 911 })),
      removeTab: removeTabCancel,
      waitForTabComplete: vi.fn(async () => true),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("pendC123456") })),
      storage: storageCancel
    });

    const cancelPromise = cancelCollector.collect("https://www.youtube.com/watch?v=pendC123456", {
      requestId: "req-pending-create",
      timeoutMs: 10_000
    });
    await Promise.resolve();
    expect(cancelCollector.cancel("req-pending-create")).toBe(true);
    await expect(cancelPromise).rejects.toThrow("已取消");
    resolveCreateCancel({ id: 911 });
    await Promise.resolve();
    await Promise.resolve();
    expect(removeTabCancel).toHaveBeenCalledWith(911);
    expect(cancelCollector.getActiveTabIds()).toEqual([]);

    vi.useFakeTimers();
    const removeTabTimeout = vi.fn(async () => {});
    let resolveCreateTimeout!: (tab: chrome.tabs.Tab) => void;
    const ensureContentReady = vi.fn(async () => {});
    const timeoutCollector = createYoutubeTempTabCollector({
      createTab: vi.fn(() => new Promise<chrome.tabs.Tab>((resolve) => {
        resolveCreateTimeout = resolve;
      })),
      updateTab: vi.fn(async () => ({ id: 912 })),
      removeTab: removeTabTimeout,
      waitForTabComplete: vi.fn(async () => true),
      ensureContentReady,
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("pendT123456") })),
      storage: makeMemoryStorage()
    });

    const timeoutPromise = timeoutCollector.collect("https://www.youtube.com/watch?v=pendT123456", {
      timeoutMs: 300
    });
    const handled = expect(timeoutPromise).rejects.toThrow("超时");
    await vi.advanceTimersByTimeAsync(400);
    await handled;
    resolveCreateTimeout({ id: 912 });
    await Promise.resolve();
    await Promise.resolve();
    expect(removeTabTimeout).toHaveBeenCalledWith(912);
    expect(ensureContentReady).not.toHaveBeenCalled();
    expect(timeoutCollector.getActiveTabIds()).toEqual([]);
  });

  it("排队等待中的请求被外部取消时立即失败且轮到时不打开标签页", async () => {
    let releaseFirst!: () => void;
    const createTab = vi.fn(async (props: chrome.tabs.CreateProperties): Promise<chrome.tabs.Tab> => ({
      id: 921,
      ...(props.url ? { url: props.url } : {})
    }));
    const removeTab = vi.fn(async () => {});
    const collector = createYoutubeTempTabCollector({
      createTab,
      updateTab: vi.fn(async () => ({ id: 921 })),
      removeTab,
      waitForTabComplete: vi.fn(() => new Promise<boolean>((resolve) => {
        releaseFirst = () => resolve(true);
      })),
      ensureContentReady: vi.fn(async () => {}),
      requestSubtitles: vi.fn(async () => ({ ok: true as const, result: makeYoutubeSubtitlesResult("queueA12345") })),
      storage: makeMemoryStorage()
    });

    const firstPromise = collector.collect("https://www.youtube.com/watch?v=queueA12345", {
      requestId: "req-q-1",
      timeoutMs: 10_000
    });
    const secondPromise = collector.collect("https://www.youtube.com/watch?v=queueB12345", {
      requestId: "req-q-2",
      timeoutMs: 10_000
    });
    expect(collector.cancel("req-q-2")).toBe(true);
    await expect(secondPromise).rejects.toThrow("已取消");

    releaseFirst();
    const firstRes = await firstPromise;
    expect(firstRes.video?.title).toBe("Title queueA12345");
    expect(createTab).toHaveBeenCalledTimes(1);
    expect(removeTab).toHaveBeenCalledTimes(1);
  });
});
