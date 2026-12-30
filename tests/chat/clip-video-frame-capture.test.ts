import { describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  captureActiveClipVideoFrames,
  captureLocalClipVideoFrames,
  createActiveClipHistoricalFrameSession,
  isCurrentVideoFrameRequest,
  toCapturedVideoFrame
} from "../../apps/extension/src/chat/clip-video-frame-capture.js";
import type { HistoricalVideoFrameSnapshot } from "../../apps/extension/src/chat/historical-video-frame.js";
import type { PageVideoFrameSnapshot } from "../../apps/extension/src/live/page-video-frame-capture.js";

describe("clip-video-frame-capture 单源跨上下文截帧与历史会话", () => {
  it("captureLocalClipVideoFrames 统一分发当前帧与历史帧请求并编码 base64 JPEG", async () => {
    expect(isCurrentVideoFrameRequest(undefined)).toBe(true);
    expect(isCurrentVideoFrameRequest({ detail: "high" })).toBe(true);
    expect(isCurrentVideoFrameRequest(42)).toBe(false);
    expect(isCurrentVideoFrameRequest({ times: [10, 20] })).toBe(false);

    const sampleBytes = new Uint8Array([0xff, 0xd8, 0x01, 0xd9]);
    const currentSnapshot: PageVideoFrameSnapshot = {
      jpegBytes: sampleBytes,
      currentTime: 18.5,
      detail: "high",
      sourceResolution: { width: 1920, height: 1080 },
      outputResolution: { width: 1280, height: 720 },
      qualityWarning: "source_below_720p"
    };
    const captureCurrent = vi.fn(async () => currentSnapshot);
    const getVideo = vi.fn(() => null);

    const currentResult = await captureLocalClipVideoFrames({
      target: { site: "bilibili", bvid: "BV1frame0001", cid: "1001" },
      request: { detail: "high" },
      deps: { getVideo, captureCurrent }
    });

    expect(captureCurrent).toHaveBeenCalledWith({ getVideo, detail: "high" });
    expect(currentResult).toEqual(toCapturedVideoFrame(currentSnapshot));
    expect(currentResult).toEqual({
      image: { mime: "image/jpeg", data: bytesToBase64(sampleBytes) },
      currentTime: 18.5,
      detail: "high",
      sourceResolution: { width: 1920, height: 1080 },
      outputResolution: { width: 1280, height: 720 },
      qualityWarning: "source_below_720p"
    });

    const histSnapshot: HistoricalVideoFrameSnapshot = {
      jpegBytes: new Uint8Array([1, 2, 3]),
      currentTime: 41.8,
      targetTime: 42,
      anchorTime: 40,
      detail: "low",
      sourceResolution: { width: 1280, height: 720 },
      outputResolution: { width: 640, height: 360 }
    };
    const captureHistorical = vi.fn(async () => [histSnapshot]);
    const abortController = new AbortController();

    const singleNumberResult = await captureLocalClipVideoFrames({
      target: {
        site: "bilibili",
        bvid: "BV1pgc00001",
        cid: "2002",
        contentKind: "bangumi",
        aid: "888",
        epId: "999"
      },
      request: 42,
      signal: abortController.signal,
      deps: { captureHistorical }
    });

    expect(captureHistorical).toHaveBeenCalledWith(
      {
        site: "bilibili",
        bvid: "BV1pgc00001",
        cid: "2002",
        contentKind: "bangumi",
        aid: "888",
        epId: "999",
        times: [42],
        spanSeconds: 0
      },
      { signal: abortController.signal }
    );
    expect(singleNumberResult).toEqual([
      {
        image: { mime: "image/jpeg", data: bytesToBase64(new Uint8Array([1, 2, 3])) },
        currentTime: 41.8,
        targetTime: 42,
        anchorTime: 40,
        detail: "low",
        sourceResolution: { width: 1280, height: 720 },
        outputResolution: { width: 640, height: 360 }
      }
    ]);
  });

  it("captureActiveClipVideoFrames 按 side-panel bridge 存在与否自动路由远端与本地 adapter", async () => {
    const remoteResult = [
      {
        image: { mime: "image/jpeg", data: "UkVNT1RF" },
        currentTime: 30,
        targetTime: 30
      }
    ];
    const bridgeCapture = vi.fn(async () => remoteResult);
    const localCaptureHistorical = vi.fn();
    const signal = new AbortController().signal;

    const viaRemote = await captureActiveClipVideoFrames({
      target: {
        site: "bilibili",
        bvid: "BV1remote01",
        cid: "3003",
        contentKind: "cheese",
        aid: "4004",
        epId: "5005"
      },
      request: { times: [30], spanSeconds: 2, maxFrames: 3, detail: "high" },
      signal,
      deps: {
        getSidePanelBridge: () => ({ captureVideoFrames: bridgeCapture }),
        captureHistorical: localCaptureHistorical
      }
    });

    expect(viaRemote).toBe(remoteResult);
    expect(localCaptureHistorical).not.toHaveBeenCalled();
    expect(bridgeCapture).toHaveBeenCalledWith(
      {
        request: { times: [30], spanSeconds: 2, maxFrames: 3, detail: "high" },
        site: "bilibili",
        bvid: "BV1remote01",
        cid: "3003",
        contentKind: "cheese",
        aid: "4004",
        epId: "5005"
      },
      signal
    );

    const localSnapshot: PageVideoFrameSnapshot = {
      jpegBytes: new Uint8Array([9, 8, 7]),
      currentTime: 12,
      detail: "low",
      sourceResolution: { width: 640, height: 360 },
      outputResolution: { width: 640, height: 360 }
    };
    const localCaptureCurrent = vi.fn(async () => localSnapshot);
    const viaLocal = await captureActiveClipVideoFrames({
      target: { site: "youtube", bvid: "dQw4w9WgXcQ", cid: "yt" },
      deps: {
        getSidePanelBridge: () => null,
        captureCurrent: localCaptureCurrent
      }
    });

    expect(localCaptureCurrent).toHaveBeenCalledTimes(1);
    expect(viaLocal).toEqual(toCapturedVideoFrame(localSnapshot));
  });

  it("createActiveClipHistoricalFrameSession 统一本地与侧边栏远端历史帧会话并解码 JPEG 字节", async () => {
    const sampleBytes = new Uint8Array([0xff, 0xd8, 0xaa, 0xbb, 0xd9]);
    const bridgeCapture = vi.fn(async () => [
      {
        image: { mime: "image/jpeg", data: bytesToBase64(sampleBytes) },
        currentTime: 65.2
      },
      {
        image: { mime: "image/jpeg", data: "" },
        currentTime: 66
      }
    ]);
    const localFactory = vi.fn();
    const signal = new AbortController().signal;

    const remoteSession = createActiveClipHistoricalFrameSession(
      {
        site: "bilibili",
        bvid: "BV1note0001",
        cid: "7007",
        contentKind: "bangumi",
        epId: "8008"
      },
      { timeoutMs: 5000 },
      {
        getSidePanelBridge: () => ({ captureVideoFrames: bridgeCapture }),
        createLocalHistoricalSession: localFactory
      }
    );

    const remoteFrames = await remoteSession.capture(65, { signal });
    remoteSession.close();

    expect(localFactory).not.toHaveBeenCalled();
    expect(bridgeCapture).toHaveBeenCalledWith(
      {
        request: { times: [65], spanSeconds: 0 },
        site: "bilibili",
        bvid: "BV1note0001",
        cid: "7007",
        contentKind: "bangumi",
        epId: "8008"
      },
      signal
    );
    expect(remoteFrames).toEqual([
      {
        jpegBytes: sampleBytes,
        currentTime: 65.2,
        targetTime: 65
      }
    ]);

    const fakeLocalSession = {
      capture: vi.fn(async () => []),
      close: vi.fn()
    };
    const createLocalHistoricalSession = vi.fn(() => fakeLocalSession);
    const localSession = createActiveClipHistoricalFrameSession(
      { site: "youtube", bvid: "dQw4w9WgXcQ", cid: "yt" },
      { timeoutMs: 8000 },
      {
        getSidePanelBridge: () => null,
        createLocalHistoricalSession
      }
    );

    expect(localSession).toBe(fakeLocalSession);
    expect(createLocalHistoricalSession).toHaveBeenCalledWith(
      { site: "youtube", bvid: "dQw4w9WgXcQ", cid: "yt" },
      { timeoutMs: 8000 }
    );
  });

  it("captureLocalClipVideoFrames 在指定 sheetMode 时合成为单张 32px 对齐拼图并保留元信息", async () => {
    const renderContactSheetMock = vi.fn(async () => ({
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      mime: "image/jpeg" as const,
      width: 960,
      height: 384,
      mode: "slides" as const,
      layoutKind: "grid" as const,
      timestamps: [10, 40],
      cellCount: 2,
      droppedDarkCount: 0,
      droppedDuplicateCount: 1,
      usedDedupeFallback: false,
      layout: {
        mode: "slides" as const,
        layoutKind: "grid" as const,
        canvasWidth: 960,
        canvasHeight: 384,
        gapPx: 4,
        patchSize: 32,
        columns: 2,
        rows: 1,
        cells: []
      },
      quality: 0.84
    }));
    vi.doMock("../../apps/extension/src/live/contact-sheet-renderer.js", () => ({
      renderContactSheet: renderContactSheetMock
    }));
    try {
      const captureHistorical = vi.fn(async () => [
        {
          jpegBytes: new Uint8Array([1]),
          currentTime: 10,
          targetTime: 10,
          detail: "low" as const,
          sourceResolution: { width: 1280, height: 720 },
          outputResolution: { width: 960, height: 540 }
        },
        {
          jpegBytes: new Uint8Array([2]),
          currentTime: 40,
          targetTime: 40,
          detail: "low" as const,
          sourceResolution: { width: 1280, height: 720 },
          outputResolution: { width: 960, height: 540 }
        }
      ]);

      const sheetResult = await captureLocalClipVideoFrames({
        target: { site: "bilibili", bvid: "BV1sheet001", cid: "100" },
        request: { times: [10, 40], sheetMode: "slides" },
        deps: { captureHistorical }
      });

      expect(Array.isArray(sheetResult)).toBe(true);
      const list = sheetResult as Array<Record<string, unknown>>;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        contactSheet: true,
        sheetMode: "slides",
        layoutKind: "grid",
        sheetTimestamps: [10, 40],
        outputResolution: { width: 960, height: 384 }
      });
    } finally {
      vi.doUnmock("../../apps/extension/src/live/contact-sheet-renderer.js");
    }
  });
});
