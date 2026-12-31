// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { encodeVideoStorageBvid } from "@biliscript/reader/shared/site";
import {
  IDLE_VIDEO_DISPOSE_MS,
  MAX_CLAMP_DRIFT_SECONDS,
  YT_MAX_CLUSTERS_PER_CALL,
  captureHistoricalVideoFrame,
  clampTargetToBufferedWithDriftGuard,
  clusterYoutubeFrameWindows,
  createBiliHistoricalVideoFrameSession,
  createHistoricalVideoFrameSession
} from "../../apps/extension/src/chat/historical-video-frame.js";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";

function makeVideo(duration = 120) {
  const video = document.createElement("video");
  let currentTime = 0;
  let readyState = 0;
  const seeks: number[] = [];
  Object.defineProperties(video, {
    currentTime: {
      configurable: true,
      get: () => currentTime,
      set: (value: number) => {
        seeks.push(value);
        currentTime = Math.max(0, value - 0.05);
        queueMicrotask(() => video.dispatchEvent(new Event("seeked")));
      }
    },
    readyState: { configurable: true, get: () => readyState },
    duration: { configurable: true, get: () => duration },
    videoWidth: { configurable: true, get: () => 640 },
    videoHeight: { configurable: true, get: () => 360 }
  });
  video.load = vi.fn();
  video.pause = vi.fn();
  return {
    video,
    seeks,
    metadataReady() {
      readyState = 1;
      video.dispatchEvent(new Event("loadedmetadata"));
    },
    canPlay() {
      readyState = 2;
      video.dispatchEvent(new Event("canplay"));
    }
  };
}

function makeCanvas() {
  const canvas = document.createElement("canvas");
  const context = { drawImage: vi.fn() };
  canvas.getContext = vi.fn(() => context) as unknown as typeof canvas.getContext;
  canvas.toBlob = vi.fn((callback: BlobCallback) => {
    callback(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
  });
  return { canvas, context };
}

function makeFakeMediaSource(opts: { autoOpen?: boolean; hangAppend?: boolean } = {}) {
  const { autoOpen = true, hangAppend = false } = opts;
  const msTarget = new EventTarget();
  const sbTarget = new EventTarget();
  const appended: ArrayBuffer[] = [];
  let readyState: MediaSource["readyState"] = autoOpen ? "open" : "closed";
  let ended = false;
  let addedMimeType = "";

  const sourceBuffer = Object.assign(sbTarget, {
    updating: false,
    appendBuffer: vi.fn((data: ArrayBuffer) => {
      appended.push(data);
      if (!hangAppend) {
        queueMicrotask(() => sbTarget.dispatchEvent(new Event("updateend")));
      }
    })
  }) as unknown as SourceBuffer;

  const mediaSource = Object.assign(msTarget, {
    addSourceBuffer: vi.fn((mimeType: string) => {
      addedMimeType = mimeType;
      return sourceBuffer;
    }),
    endOfStream: vi.fn(() => {
      ended = true;
      readyState = "ended";
    })
  }) as unknown as MediaSource;
  Object.defineProperty(mediaSource, "readyState", {
    configurable: true,
    get: () => readyState
  });

  return {
    mediaSource,
    sourceBuffer,
    appended,
    get addedMimeType() {
      return addedMimeType;
    },
    get ended() {
      return ended;
    },
    open() {
      readyState = "open";
      msTarget.dispatchEvent(new Event("sourceopen"));
    }
  };
}

function makeBufferedRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start: (index: number) => ranges[index][0],
    end: (index: number) => ranges[index][1]
  };
}

describe("YouTube 窗口聚类与缓冲漂移守卫纯函数", () => {
  it("clusterYoutubeFrameWindows 按 <=10s 间隔与 <=20s 总跨度双阈值聚类，超 6 簇抛出可读错误", () => {
    const merged = clusterYoutubeFrameWindows([
      { anchorTime: 118, targetTime: 118 },
      { anchorTime: 123, targetTime: 123 },
      { anchorTime: 128, targetTime: 128 }
    ]);
    expect(merged).toEqual([
      {
        startMs: 117_400,
        endMs: 128_600,
        targets: [
          { anchorTime: 118, targetTime: 118 },
          { anchorTime: 123, targetTime: 123 },
          { anchorTime: 128, targetTime: 128 }
        ]
      }
    ]);

    const spanSplit = clusterYoutubeFrameWindows([
      { anchorTime: 10, targetTime: 10 },
      { anchorTime: 20, targetTime: 20 },
      { anchorTime: 30, targetTime: 30 }
    ]);
    expect(spanSplit).toHaveLength(2);
    expect(spanSplit[0]).toMatchObject({ startMs: 9_400, endMs: 20_600 });
    expect(spanSplit[1]).toMatchObject({ startMs: 29_400, endMs: 30_600 });

    const tooMany = Array.from({ length: YT_MAX_CLUSTERS_PER_CALL + 1 }, (_, i) => ({
      anchorTime: i * 60 + 10,
      targetTime: i * 60 + 10
    }));
    expect(() => clusterYoutubeFrameWindows(tooMany)).toThrow("最多支持 6 个分散时间窗口");
  });

  it("clampTargetToBufferedWithDriftGuard 超过 2.5s 漂移返回 null，拒绝跨簇错夹", () => {
    const video = document.createElement("video");
    Object.defineProperty(video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[29.4, 30.6], [390, 392]])
    });

    expect(MAX_CLAMP_DRIFT_SECONDS).toBe(2.5);
    expect(clampTargetToBufferedWithDriftGuard(video, 30)).toBe(30);
    expect(clampTargetToBufferedWithDriftGuard(video, 394.5)).toBe(392);
    expect(clampTargetToBufferedWithDriftGuard(video, 400)).toBeNull();
  });
});

describe("隐藏视频历史帧截取（B 站）", () => {
  it("默认单帧收敛：targetTime: 40 与 times: [40] 均仅执行 1 次 seek 并返回单帧，显式 spanSeconds=2 返回三帧", async () => {
    const mediaSingle = makeVideo();
    const { canvas: canvasSingle, context: contextSingle } = makeCanvas();
    const transport = vi.fn(async () => ({
      code: 0,
      data: { durl: [{ url: "https://upos.example.com/video.mp4" }] }
    }));

    const pendingSingle = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", targetTime: 40 },
      { transport, createVideo: () => mediaSingle.video, createCanvas: () => canvasSingle }
    );
    await vi.waitFor(() => expect(mediaSingle.video.isConnected).toBe(true));
    expect(mediaSingle.video.crossOrigin).toBe("anonymous");
    expect(mediaSingle.video.preload).toBe("metadata");
    expect(mediaSingle.video.dataset.biliscriptHistoricalFrame).toBe("");
    expect(mediaSingle.video.muted).toBe(true);
    expect(mediaSingle.video.src).toBe("https://upos.example.com/video.mp4");
    mediaSingle.metadataReady();
    mediaSingle.canPlay();

    const singleFrames = await pendingSingle;
    expect(transport).toHaveBeenCalledWith(expect.stringContaining("bvid=BV1history&cid=101"));
    expect(mediaSingle.seeks).toEqual([40]);
    expect(singleFrames.map((frame) => frame.anchorTime)).toEqual([40]);
    expect(singleFrames.map((frame) => frame.targetTime)).toEqual([40]);
    expect(singleFrames.map((frame) => frame.currentTime)).toEqual([39.95]);
    expect(contextSingle.drawImage).toHaveBeenCalledTimes(1);
    expect(mediaSingle.video.isConnected).toBe(false);
    expect(mediaSingle.video.getAttribute("src")).toBeNull();
    expect(mediaSingle.video.pause).toHaveBeenCalledTimes(1);

    const mediaTimesSingle = makeVideo();
    const { canvas: canvasTimesSingle } = makeCanvas();
    mediaTimesSingle.canPlay();
    const timesSingleFrames = await captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", times: [40] },
      { transport, createVideo: () => mediaTimesSingle.video, createCanvas: () => canvasTimesSingle }
    );
    expect(mediaTimesSingle.seeks).toEqual([40]);
    expect(timesSingleFrames.map((frame) => frame.targetTime)).toEqual([40]);

    const mediaSpan = makeVideo();
    const { canvas: canvasSpan, context: contextSpan } = makeCanvas();
    mediaSpan.canPlay();
    const spanFrames = await captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", times: [40], spanSeconds: 2 },
      { transport, createVideo: () => mediaSpan.video, createCanvas: () => canvasSpan }
    );
    expect(mediaSpan.seeks).toEqual([38, 40, 42]);
    expect(spanFrames.map((frame) => frame.anchorTime)).toEqual([40, 40, 40]);
    expect(spanFrames.map((frame) => frame.targetTime)).toEqual([38, 40, 42]);
    expect(contextSpan.drawImage).toHaveBeenCalledTimes(3);
  });

  it("times: [0], spanSeconds: 2 经 0.25s 去重仅返回 [0, 2] 两帧，零重复 0s 帧", async () => {
    const media = makeVideo(120);
    media.canPlay();
    const { canvas, context } = makeCanvas();
    const frames = await captureHistoricalVideoFrame(
      { bvid: "BV1zero", cid: "101", times: [0], spanSeconds: 2 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    expect(media.seeks).toEqual([0, 2]);
    expect(frames.map((frame) => frame.anchorTime)).toEqual([0, 0]);
    expect(frames.map((frame) => frame.targetTime)).toEqual([0, 2]);
    expect(context.drawImage).toHaveBeenCalledTimes(2);
  });

  it("离散多点 times: [90, 15, 45] 自动按升序 [15, 45, 90] 单向 seek 同一隐藏 video 并携带准确 anchorTime", async () => {
    const media = makeVideo(120);
    media.canPlay();
    const { canvas } = makeCanvas();
    const createVideo = vi.fn(() => media.video);
    const frames = await captureHistoricalVideoFrame(
      { bvid: "BV1multi", cid: "101", times: [90, 15, 45] },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo,
        createCanvas: () => canvas
      }
    );
    expect(createVideo).toHaveBeenCalledTimes(1);
    expect(media.seeks).toEqual([15, 45, 90]);
    expect(frames.map((frame) => ({ anchorTime: frame.anchorTime, targetTime: frame.targetTime }))).toEqual([
      { anchorTime: 15, targetTime: 15 },
      { anchorTime: 45, targetTime: 45 },
      { anchorTime: 90, targetTime: 90 }
    ]);
  });

  it("B 站显式 anchorTime 超出视频 duration 时立即抛错", async () => {
    const media = makeVideo(100);
    media.canPlay();
    const { canvas } = makeCanvas();
    await expect(
      captureHistoricalVideoFrame(
        { bvid: "BV1oob", cid: "101", times: [20, 120] },
        {
          transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      )
    ).rejects.toThrow("目标时间点 120 秒超出视频时长 100.0 秒");
    expect(media.seeks).toEqual([]);
  });

  it("离屏会话遇到 YouTube 视频标识时不尝试取流", async () => {
    const transport = vi.fn();
    const session = createBiliHistoricalVideoFrameSession(
      { bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "yt" },
      { transport }
    );
    try {
      await expect(session.capture(30)).rejects.toThrow("YouTube 历史帧需在视频页截取");
      expect(transport).not.toHaveBeenCalled();
    } finally {
      session.close();
    }
  });

  it.each([
    { host: "页面", createSession: createHistoricalVideoFrameSession },
    { host: "离屏", createSession: createBiliHistoricalVideoFrameSession }
  ])("$host 会话内连续取帧复用视频，关闭时才清理媒体", async ({ createSession }) => {
    const media = makeVideo();
    const { canvas } = makeCanvas();
    const transport = vi.fn(async () => ({
      code: 0,
      data: { durl: [{ url: "https://upos.example.com/video.mp4" }] }
    }));
    const createVideo = vi.fn(() => media.video);
    const session = createSession(
      { bvid: "BV1history", cid: "101" },
      { transport, createVideo, createCanvas: () => canvas }
    );
    try {
      const first = session.capture(90);
      await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
      media.metadataReady();
      media.canPlay();
      await first;
      expect(media.video.isConnected).toBe(true);

      await session.capture({ times: [30], spanSeconds: 2 });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(createVideo).toHaveBeenCalledTimes(1);
      expect(media.seeks).toEqual([90, 28, 30, 32]);
    } finally {
      session.close();
    }
    expect(media.video.isConnected).toBe(false);
    expect(media.video.pause).toHaveBeenCalledTimes(1);
  });

  it("元数据就绪后直接 seek 首个目标，不等待起始位置缓冲", async () => {
    const media = makeVideo();
    const { canvas } = makeCanvas();
    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", times: [90], spanSeconds: 2 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
    media.metadataReady();
    try {
      await vi.waitFor(() => expect(media.seeks).toEqual([88]));
    } finally {
      media.canPlay();
    }

    const frames = await pending;
    expect(frames.map((frame) => frame.targetTime)).toEqual([88, 90, 92]);
  });

  it("DASH 请求不返回 MP4 时改用显式 MP4 请求截帧", async () => {
    const media = makeVideo();
    const { canvas } = makeCanvas();
    media.canPlay();
    const transport = vi.fn(async (url: string) => {
      if (new URL(url).searchParams.get("fnval") === "16") {
        return { code: 0, data: { dash: { video: [] } } };
      }
      return { code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } };
    });

    const frames = await captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", targetTime: 90 },
      { transport, createVideo: () => media.video, createCanvas: () => canvas }
    );

    const request = new URL(transport.mock.calls[0][0]);
    expect(request.searchParams.get("qn")).toBe("16");
    expect(request.searchParams.get("fnval")).toBe("1");
    expect(request.searchParams.has("platform")).toBe(false);
    expect(frames.map((frame) => frame.targetTime)).toEqual([90]);
  });

  it("优先选用 backup_url 中的 upos 节点，首节点报错时自动回退到其余候选节点", async () => {
    const first = makeVideo();
    const second = makeVideo();
    const { canvas } = makeCanvas();
    const createdVideos = [first, second];
    const requestedSrcs: string[] = [];
    const createVideo = vi.fn(() => {
      const next = createdVideos.shift()!;
      return next.video;
    });

    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1fallback", cid: "101", targetTime: 30 },
      {
        transport: async () => ({
          code: 0,
          data: {
            durl: [
              {
                url: "https://cn-sh-fx-01-03.bilivideo.com/video.mp4",
                backup_url: ["https://upos-sz-mirrorcos.bilivideo.com/video.mp4"]
              }
            ]
          }
        }),
        createVideo,
        createCanvas: () => canvas
      }
    );

    await vi.waitFor(() => expect(first.video.isConnected).toBe(true));
    requestedSrcs.push(first.video.src);
    expect(first.video.src).toBe("https://upos-sz-mirrorcos.bilivideo.com/video.mp4");
    Object.defineProperty(first.video, "error", {
      configurable: true,
      get: () => ({ code: 4, message: "MEDIA_ELEMENT_ERROR: Format error" })
    });
    first.video.dispatchEvent(new Event("error"));

    await vi.waitFor(() => expect(second.video.isConnected).toBe(true));
    requestedSrcs.push(second.video.src);
    expect(second.video.src).toBe("https://cn-sh-fx-01-03.bilivideo.com/video.mp4");
    second.metadataReady();
    second.canPlay();

    const frames = await pending;
    expect(requestedSrcs).toEqual([
      "https://upos-sz-mirrorcos.bilivideo.com/video.mp4",
      "https://cn-sh-fx-01-03.bilivideo.com/video.mp4"
    ]);
    expect(frames.map((frame) => frame.targetTime)).toEqual([30]);
    expect(first.video.isConnected).toBe(false);
    expect(second.video.isConnected).toBe(false);
  });

  it("视频首尾边界内的展开时间点被夹紧到有效范围", async () => {
    async function seekTimesAt(targetTime: number) {
      const media = makeVideo(10);
      const { canvas } = makeCanvas();
      const pending = captureHistoricalVideoFrame(
        { bvid: "BV1history", cid: "101", times: [targetTime], spanSeconds: 2 },
        {
          transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      );
      await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
      media.metadataReady();
      media.canPlay();
      await pending;
      return media.seeks;
    }

    await expect(seekTimesAt(0.5)).resolves.toEqual([0, 0.5, 2.5]);
    await expect(seekTimesAt(9.5)).resolves.toEqual([7.5, 9.5, 10]);
  });

  it("中间帧编码失败时保留前后成功帧并继续按序截取", async () => {
    const media = makeVideo();
    const { canvas, context } = makeCanvas();
    vi.mocked(canvas.toBlob).mockImplementation((callback) => {
      callback(context.drawImage.mock.calls.length === 2
        ? null
        : new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    });
    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", times: [90], spanSeconds: 2 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
    media.metadataReady();
    media.canPlay();

    const frames = await pending;
    expect(media.seeks).toEqual([88, 90, 92]);
    expect(frames.map((frame) => frame.currentTime)).toEqual([87.95, 91.95]);
    expect(media.video.isConnected).toBe(false);
  });

  it("隐藏媒体失败时抛出真实错误并清理，不操作页面播放器", async () => {
    const player = document.createElement("video");
    player.pause = vi.fn();
    player.load = vi.fn();
    document.body.appendChild(player);
    const media = makeVideo();
    const { canvas, context } = makeCanvas();
    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", targetTime: 90 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
    media.video.dispatchEvent(new Event("error"));

    await expect(pending).rejects.toThrow("隐藏视频 loadedmetadata 失败：未知媒体错误");
    expect(media.video.isConnected).toBe(false);
    expect(media.video.getAttribute("src")).toBeNull();
    expect(media.video.pause).toHaveBeenCalledTimes(1);
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.load).not.toHaveBeenCalled();
    player.remove();
  });

  it("等待隐藏媒体就绪时中止会立即结束并释放媒体", async () => {
    const media = makeVideo();
    const controller = new AbortController();
    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", targetTime: 90 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        signal: controller.signal
      }
    );
    await vi.waitFor(() => expect(media.video.isConnected).toBe(true));

    controller.abort();
    media.video.dispatchEvent(new Event("error"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(media.video.isConnected).toBe(false);
    expect(media.video.getAttribute("src")).toBeNull();
    expect(media.video.pause).toHaveBeenCalledTimes(1);
  });

  it("整次取帧超时返回可读错误并清理，即使画面编码一直不回调", async () => {
    const media = makeVideo();
    const { canvas } = makeCanvas();
    canvas.toBlob = vi.fn();
    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1history", cid: "101", targetTime: 90 },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas,
        timeoutMs: 100
      }
    );
    const observed = pending.catch((error) => error);
    await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
    media.metadataReady();
    media.canPlay();

    const outcome = await Promise.race([
      observed,
      new Promise((resolve) => setTimeout(() => resolve("still-pending"), 300))
    ]);

    expect(outcome).toEqual(expect.objectContaining({ message: expect.stringContaining("历史帧截取超时") }));
    expect(media.video.isConnected).toBe(false);
    expect(media.video.getAttribute("src")).toBeNull();
  });

  it("B 站会话静置 20000ms 自动卸载移除隐藏 video，连续抽帧顺延计时且销毁后可按需重建", async () => {
    vi.useFakeTimers();
    try {
      const firstMedia = makeVideo();
      const secondMedia = makeVideo();
      const created = [firstMedia, secondMedia];
      let createIdx = 0;
      const { canvas } = makeCanvas();
      const transport = vi.fn(async () => ({
        code: 0,
        data: { durl: [{ url: "https://upos.example.com/video.mp4" }] }
      }));
      const createVideo = vi.fn(() => created[createIdx++].video);
      const session = createHistoricalVideoFrameSession(
        { bvid: "BV1idle", cid: "202" },
        { transport, createVideo, createCanvas: () => canvas }
      );
      try {
        const firstCapture = session.capture(90);
        await Promise.resolve();
        await Promise.resolve();
        expect(firstMedia.video.isConnected).toBe(true);
        expect(firstMedia.video.preload).toBe("metadata");
        firstMedia.metadataReady();
        firstMedia.canPlay();
        await firstCapture;

        await vi.advanceTimersByTimeAsync(15_000);
        expect(firstMedia.video.isConnected).toBe(true);

        await session.capture(30);
        expect(createVideo).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(15_000);
        expect(firstMedia.video.isConnected).toBe(true);

        await vi.advanceTimersByTimeAsync(IDLE_VIDEO_DISPOSE_MS - 15_000);
        expect(firstMedia.video.isConnected).toBe(false);
        expect(firstMedia.video.getAttribute("src")).toBeNull();
        expect(firstMedia.video.pause).toHaveBeenCalledTimes(1);
        expect(firstMedia.video.load).toHaveBeenCalledTimes(1);

        const rebuildCapture = session.capture(50);
        await Promise.resolve();
        await Promise.resolve();
        expect(createVideo).toHaveBeenCalledTimes(2);
        expect(secondMedia.video.isConnected).toBe(true);
        secondMedia.metadataReady();
        secondMedia.canPlay();
        await rebuildCapture;
      } finally {
        session.close();
      }
      expect(secondMedia.video.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("换片事件 clip:switch-start 立即销毁闲置隐藏 video", async () => {
    const media = makeVideo();
    const { canvas } = makeCanvas();
    const session = createHistoricalVideoFrameSession(
      { bvid: "BV1switch", cid: "303" },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    try {
      const first = session.capture(40);
      await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
      media.metadataReady();
      media.canPlay();
      await first;
      expect(media.video.isConnected).toBe(true);

      contentEventBus.emit("clip:switch-start", {
        url: "https://www.bilibili.com/",
        signature: "home",
        runId: 2
      });

      expect(media.video.isConnected).toBe(false);
      expect(media.video.getAttribute("src")).toBeNull();
      expect(media.video.pause).toHaveBeenCalledTimes(1);
      expect(media.video.load).toHaveBeenCalledTimes(1);
    } finally {
      session.close();
    }
  });
});

describe("YouTube 离屏 MSE/SABR 多时间点聚类与漂移守卫", () => {
  it("近距多点 times: [118, 123, 128] 合并为 1 次窗口拉取 [117400, 128600]，解码存储键并在 finally 清理", async () => {
    const media = makeVideo(200);
    media.canPlay();
    const { canvas, context } = makeCanvas();
    const fakeMs = makeFakeMediaSource({ autoOpen: false });
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-frame-1");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const rawVideoId = "ab_cd-12345";
    const storageBvid = encodeVideoStorageBvid("youtube", rawVideoId);
    const initSeg = new Uint8Array([1, 2]).buffer;
    const seg1 = new Uint8Array([3, 4]).buffer;
    const seg2 = new Uint8Array([5, 6]).buffer;
    const fetchYoutubeWindow = vi.fn(async () => ({
      mimeType: 'video/mp4; codecs="avc1.4d401f"',
      durationMs: 200_000,
      initSegment: initSeg,
      mediaSegments: [seg1, seg2]
    }));

    try {
      const pending = captureHistoricalVideoFrame(
        { site: "youtube", bvid: storageBvid, cid: "1", times: [118, 123, 128] },
        {
          fetchYoutubeWindow,
          createMediaSource: () => fakeMs.mediaSource,
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      );

      await vi.waitFor(() => expect(media.video.isConnected).toBe(true));
      expect(media.video.src).toBe("blob:yt-frame-1");
      fakeMs.open();

      const frames = await pending;
      expect(fetchYoutubeWindow).toHaveBeenCalledTimes(1);
      expect(fetchYoutubeWindow).toHaveBeenCalledWith(
        expect.objectContaining({ videoId: rawVideoId, startMs: 117_400, endMs: 128_600 })
      );
      expect(fakeMs.addedMimeType).toBe('video/mp4; codecs="avc1.4d401f"');
      expect(fakeMs.appended).toEqual([initSeg, seg1, seg2]);
      expect(fakeMs.ended).toBe(true);
      expect(media.seeks).toEqual([118, 123, 128]);
      expect(frames.map((frame) => ({ anchorTime: frame.anchorTime, targetTime: frame.targetTime }))).toEqual([
        { anchorTime: 118, targetTime: 118 },
        { anchorTime: 123, targetTime: 123 },
        { anchorTime: 128, targetTime: 128 }
      ]);
      expect(context.drawImage).toHaveBeenCalledTimes(3);
      expect(media.video.isConnected).toBe(false);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-frame-1");
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("远距多点 times: [30, 400] 拆为 2 次严格串行拉取并复用同一 MediaSource，同编码只写入一次 initSegment", async () => {
    const media = makeVideo(600);
    media.canPlay();
    Object.defineProperty(media.video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[29.4, 30.6], [399.4, 400.6]])
    });
    const { canvas } = makeCanvas();
    const fakeMs = makeFakeMediaSource();
    const createMediaSource = vi.fn(() => fakeMs.mediaSource);
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-reuse");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const init1 = new Uint8Array([1]).buffer;
    const seg1 = new Uint8Array([2]).buffer;
    const init2 = new Uint8Array([3]).buffer;
    const seg2 = new Uint8Array([4]).buffer;
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchYoutubeWindow = vi.fn(async ({ startMs }: { startMs: number }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return startMs < 100_000
        ? {
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 600_000,
            initSegment: init1,
            mediaSegments: [seg1]
          }
        : {
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 600_000,
            initSegment: init2,
            mediaSegments: [seg2]
          };
    });

    try {
      const frames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [30, 400] },
        {
          fetchYoutubeWindow,
          createMediaSource,
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      );

      expect(maxInFlight).toBe(1);
      expect(fetchYoutubeWindow).toHaveBeenCalledTimes(2);
      expect(fetchYoutubeWindow).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ startMs: 29_400, endMs: 30_600 })
      );
      expect(fetchYoutubeWindow).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ startMs: 399_400, endMs: 400_600 })
      );
      expect(createMediaSource).toHaveBeenCalledTimes(1);
      expect(fakeMs.appended).toEqual([init1, seg1, seg2]);
      expect(media.seeks).toEqual([30, 400]);
      expect(frames.map((frame) => frame.targetTime)).toEqual([30, 400]);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-reuse");
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("第 2 簇缓冲仅覆盖 [390, 392]（距 400s 漂移 8s > 2.5s）时跳过 400s，绝不跨簇错夹到 30.6s 或 392s", async () => {
    const media = makeVideo(600);
    media.canPlay();
    Object.defineProperty(media.video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[29.4, 30.6], [390, 392]])
    });
    const { canvas } = makeCanvas();
    const fakeMs = makeFakeMediaSource();
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-drift");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      const frames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [30, 400] },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 600_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          }),
          createMediaSource: () => fakeMs.mediaSource,
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      );

      expect(media.seeks).toEqual([30]);
      expect(frames.map((frame) => ({ anchorTime: frame.anchorTime, targetTime: frame.targetTime }))).toEqual([
        { anchorTime: 30, targetTime: 30 }
      ]);
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("整批目标均因缓冲漂移超 2.5s 跳过导致 0 帧命中时抛出可读错误", async () => {
    const media = makeVideo(600);
    media.canPlay();
    Object.defineProperty(media.video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[390, 392]])
    });
    const { canvas } = makeCanvas();
    const fakeMs = makeFakeMediaSource();
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-empty");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      await expect(
        captureHistoricalVideoFrame(
          { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [400] },
          {
            fetchYoutubeWindow: async () => ({
              mimeType: 'video/mp4; codecs="avc1.4d401f"',
              durationMs: 600_000,
              initSegment: new Uint8Array([1]).buffer,
              mediaSegments: [new Uint8Array([2]).buffer]
            }),
            createMediaSource: () => fakeMs.mediaSource,
            createVideo: () => media.video,
            createCanvas: () => canvas
          }
        )
      ).rejects.toThrow("未截取到可用画面");
      expect(media.seeks).toEqual([]);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-empty");
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("后续簇 mimeType 变化时降级新建 MediaSource 并统一释放两套离屏媒体", async () => {
    const media1 = makeVideo(600);
    media1.canPlay();
    const media2 = makeVideo(600);
    media2.canPlay();
    const medias = [media1, media2];
    let mediaIdx = 0;
    const ms1 = makeFakeMediaSource();
    const ms2 = makeFakeMediaSource();
    const sources = [ms1, ms2];
    let msIdx = 0;
    const { canvas } = makeCanvas();
    let urlIdx = 0;
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => `blob:yt-mime-${++urlIdx}`);
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    let callIdx = 0;
    try {
      const frames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [30, 400] },
        {
          fetchYoutubeWindow: async () => {
            callIdx += 1;
            return {
              mimeType: callIdx === 1 ? 'video/mp4; codecs="avc1.4d401f"' : 'video/webm; codecs="vp9"',
              durationMs: 600_000,
              initSegment: new Uint8Array([callIdx]).buffer,
              mediaSegments: [new Uint8Array([callIdx + 10]).buffer]
            };
          },
          createMediaSource: () => sources[msIdx++].mediaSource,
          createVideo: () => medias[mediaIdx++].video,
          createCanvas: () => canvas
        }
      );

      expect(frames.map((frame) => frame.targetTime)).toEqual([30, 400]);
      expect(ms1.addedMimeType).toBe('video/mp4; codecs="avc1.4d401f"');
      expect(ms2.addedMimeType).toBe('video/webm; codecs="vp9"');
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-mime-1");
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-mime-2");
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("缓冲区间窄于 [t-2, t+2] 且漂移在 2.5s 内时夹紧至最近有效缓冲点", async () => {
    const media = makeVideo(120);
    media.canPlay();
    Object.defineProperty(media.video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[39, 41]])
    });
    const { canvas } = makeCanvas();
    const fakeMs = makeFakeMediaSource();
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-frame-2");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      const frames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [40], spanSeconds: 2 },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 120_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          }),
          createMediaSource: () => fakeMs.mediaSource,
          createVideo: () => media.video,
          createCanvas: () => canvas
        }
      );

      expect(media.seeks).toEqual([39, 40, 41]);
      expect(frames.map((frame) => frame.targetTime)).toEqual([39, 40, 41]);
      expect(frames.map((frame) => frame.anchorTime)).toEqual([40, 40, 40]);
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("缓冲区间边界与锚点重合或在 0.25s 内时夹紧后按中心锚点优先去重，消除重复 seek 与重复帧", async () => {
    const mediaExact = makeVideo(120);
    mediaExact.canPlay();
    Object.defineProperty(mediaExact.video, "buffered", {
      configurable: true,
      get: () => makeBufferedRanges([[40, 41]])
    });
    const { canvas: canvasExact, context: contextExact } = makeCanvas();
    const fakeMsExact = makeFakeMediaSource();
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-frame-dedupe");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      const exactFrames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [40], spanSeconds: 2 },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 120_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          }),
          createMediaSource: () => fakeMsExact.mediaSource,
          createVideo: () => mediaExact.video,
          createCanvas: () => canvasExact
        }
      );

      expect(mediaExact.seeks).toEqual([40, 41]);
      expect(exactFrames.map((frame) => ({ anchorTime: frame.anchorTime, targetTime: frame.targetTime }))).toEqual([
        { anchorTime: 40, targetTime: 40 },
        { anchorTime: 40, targetTime: 41 }
      ]);
      expect(contextExact.drawImage).toHaveBeenCalledTimes(2);

      const mediaNear = makeVideo(120);
      mediaNear.canPlay();
      Object.defineProperty(mediaNear.video, "buffered", {
        configurable: true,
        get: () => makeBufferedRanges([[40, 41]])
      });
      const { canvas: canvasNear } = makeCanvas();
      const fakeMsNear = makeFakeMediaSource();

      const nearFrames = await captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", times: [40.1], spanSeconds: 2 },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 120_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          }),
          createMediaSource: () => fakeMsNear.mediaSource,
          createVideo: () => mediaNear.video,
          createCanvas: () => canvasNear
        }
      );

      expect(mediaNear.seeks).toEqual([40.1, 41]);
      expect(nearFrames.map((frame) => ({ anchorTime: frame.anchorTime, targetTime: frame.targetTime }))).toEqual([
        { anchorTime: 40.1, targetTime: 40.1 },
        { anchorTime: 40.1, targetTime: 41 }
      ]);
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("目标时间超出 YouTube 视频时长时立即抛出可读错误", async () => {
    await expect(
      captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", targetTime: 130 },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 120_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          })
        }
      )
    ).rejects.toThrow("目标时间点 130 秒超出视频时长 120.0 秒");
  });

  it("YouTube MSE 写入阶段中止时抛出 AbortError 并清理隐藏视频与 objectURL", async () => {
    const media = makeVideo(120);
    const fakeMs = makeFakeMediaSource({ autoOpen: true, hangAppend: true });
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:yt-frame-abort");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const controller = new AbortController();

    try {
      const pending = captureHistoricalVideoFrame(
        { site: "youtube", bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"), cid: "1", targetTime: 20 },
        {
          fetchYoutubeWindow: async () => ({
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            durationMs: 120_000,
            initSegment: new Uint8Array([1]).buffer,
            mediaSegments: [new Uint8Array([2]).buffer]
          }),
          createMediaSource: () => fakeMs.mediaSource,
          createVideo: () => media.video,
          signal: controller.signal
        }
      );

      await vi.waitFor(() => expect(fakeMs.appended).toHaveLength(1));
      controller.abort();

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(media.video.isConnected).toBe(false);
      expect(media.video.pause).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:yt-frame-abort");
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it("历史截帧透传 detail=high 并在源视频高度低于 720p 时附带 source_below_720p 且不放大原图", async () => {
    const media = makeVideo(120);
    const { canvas } = makeCanvas();
    const transport = vi.fn(async () => ({
      code: 0,
      data: { durl: [{ url: "https://upos.example.com/v.mp4" }] }
    }));

    const pending = captureHistoricalVideoFrame(
      { bvid: "BV1detail0001", cid: "1001", times: [20], detail: "high" },
      {
        transport,
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    media.metadataReady();
    media.canPlay();
    const frames = await pending;

    expect(frames).toHaveLength(1);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.9);
    expect(frames[0]).toMatchObject({
      detail: "high",
      sourceResolution: { width: 640, height: 360 },
      outputResolution: { width: 640, height: 360 },
      qualityWarning: "source_below_720p"
    });
  });
});

function buildSolidOrGradientImageData(
  width: number,
  height: number,
  mode: "black" | "dim" | "ramp_asc" | "ramp_desc"
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let val = 0;
      if (mode === "black") {
        val = 2;
      } else if (mode === "dim") {
        val = 8 + (x % 4);
      } else if (mode === "ramp_asc") {
        val = Math.round((x / Math.max(1, width - 1)) * 240);
      } else {
        val = Math.round(((width - 1 - x) / Math.max(1, width - 1)) * 240);
      }
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  return { data, width, height } as ImageData;
}

describe("历史多帧采样 dHash 去重、暗帧过滤与稀疏回退", () => {
  it("按像素指纹自动剔除黑屏与视觉重复帧，保留不同画面并保持时间序", async () => {
    const media = makeVideo(120);
    media.canPlay();
    const modes: Array<"black" | "ramp_asc" | "ramp_asc" | "ramp_desc"> = [
      "black",
      "ramp_asc",
      "ramp_asc",
      "ramp_desc"
    ];
    let frameIndex = 0;
    const canvas = document.createElement("canvas");
    const context = {
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        const mode = modes[frameIndex] ?? "ramp_desc";
        frameIndex += 1;
        return buildSolidOrGradientImageData(Math.max(9, Math.min(w, 18)), Math.max(8, Math.min(h, 16)), mode);
      })
    };
    canvas.getContext = vi.fn(() => context) as unknown as typeof canvas.getContext;
    canvas.toBlob = vi.fn((callback: BlobCallback) => {
      callback(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    });

    const frames = await captureHistoricalVideoFrame(
      { bvid: "BV1dedupe01", cid: "101", times: [10, 20, 30, 40] },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );

    expect(frames.map((frame) => frame.targetTime)).toEqual([20, 40]);
    expect(frames[0]?.fingerprint?.dhash).toBe("ffffffffffffffff");
    expect(frames[1]?.fingerprint?.dhash).toBe("0000000000000000");
  });

  it("所有采样帧均为暗帧时触发稀疏回退，保留对比度最高的一帧", async () => {
    const media = makeVideo(120);
    media.canPlay();
    const modes: Array<"black" | "dim" | "black"> = ["black", "dim", "black"];
    let frameIndex = 0;
    const canvas = document.createElement("canvas");
    const context = {
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        const mode = modes[frameIndex] ?? "black";
        frameIndex += 1;
        return buildSolidOrGradientImageData(Math.max(9, Math.min(w, 18)), Math.max(8, Math.min(h, 16)), mode);
      })
    };
    canvas.getContext = vi.fn(() => context) as unknown as typeof canvas.getContext;
    canvas.toBlob = vi.fn((callback: BlobCallback) => {
      callback(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    });

    const frames = await captureHistoricalVideoFrame(
      { bvid: "BV1alldark", cid: "101", times: [10, 20, 30] },
      {
        transport: async () => ({ code: 0, data: { durl: [{ url: "https://upos.example.com/video.mp4" }] } }),
        createVideo: () => media.video,
        createCanvas: () => canvas
      }
    );

    expect(frames).toHaveLength(1);
    expect(frames[0]?.targetTime).toBe(20);
  });
});
