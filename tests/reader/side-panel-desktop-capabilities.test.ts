// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import type { LiveTextToolHistoryEntry } from "@biliscript/core/settings/live-text-tool-history";
import { parseConversationId } from "@biliscript/core/shared/brand";
import { createChatInputImages } from "@biliscript/reader/chat/chat-input-images";
import { chatSessionStateForTests, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import { state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl, setupEnvironment } from "../setup.js";
import type {
  SidePanelBridgeContentMessage,
  SidePanelIntent,
  SidePanelLiveStatusSnapshot,
  SidePanelPlaybackState,
  SidePanelTabBridgeEvent,
  SidePanelTabUpdatedEvent,
  SidePanelTabVideoContext
} from "../../apps/extension/src/shared/side-panel-protocol.js";
import { isValidSidePanelTabBridgeEvent } from "../../apps/extension/src/shared/side-panel-protocol.js";
import type { SidePanelHostHandle } from "../../apps/extension/src/side-panel/host-bootstrap.js";
import { startSidePanelRuntime } from "../../apps/extension/src/side-panel/side-panel-runtime.js";
import {
  cancelActiveSidePanelScreenshot,
  handleSidePanelBridgeCancelScreenshot,
  handleSidePanelBridgeCaptureScreenshot,
  handleSidePanelBridgeCaptureVideoFrames,
  syncSidePanelTabBridgeOpenState
} from "../../apps/extension/src/reader/window/side-panel-tab-bridge.js";
import {
  createScreenshotCaptureSession,
  screenshotPayloadToImagePart
} from "../../apps/extension/src/screenshot/capture-session.js";
import { createChatLiveBridge } from "../../apps/extension/src/reader/chat/live-bridge.js";
import { createReaderChatLists } from "../../apps/extension/src/reader/chat/lists.js";
import {
  closeCommandPalette,
  resolveCommandPaletteItems
} from "../../apps/extension/src/reader/command-palette.js";
import { createHostPermissionRecovery } from "../../apps/extension/src/reader/host-permission-recovery.js";
import { createChatMcpMenu, ENABLE_AGENT_BRIDGE_STORAGE_KEY } from "../../apps/extension/src/reader/chat/mcp-menu.js";
import {
  bindReadingExplainEvents,
  buildExplainPopHtml,
  unbindReadingExplainEvents
} from "../../apps/extension/src/reader/explain-pop-ui.js";
import {
  clearPendingExplainIntent,
  createExplainIntentController,
  setPendingExplainIntent
} from "../../apps/extension/src/reader/explain-intent.js";
import {
  isDefaultChromeCommandCombo,
  setShortcutRecordingActive
} from "../../apps/extension/src/shared/shortcuts.js";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import {
  setSidePanelOpenForTab,
  syncSidePanelModePreference
} from "../../apps/extension/src/shared/side-panel-page-state.js";
import { subscribeUiCommand } from "../../apps/extension/src/reader/event-bus.js";
import { resolveNoteKeyframes } from "../../apps/extension/src/notes/keyframes.js";
import { openLiveCompanionSettings } from "../../apps/extension/src/live/live-companion-session.js";

const VIDEO_A_URL = "https://www.bilibili.com/video/BV1test221b01/?p=1";

function makeContext(overrides: Partial<SidePanelTabVideoContext> = {}): SidePanelTabVideoContext {
  const playback: SidePanelPlaybackState = {
    currentTime: 24,
    duration: 240,
    paused: false,
    playbackRate: 1,
    loopRange: null,
    ...overrides.playback
  };
  return {
    url: VIDEO_A_URL,
    site: "bilibili",
    clipKey: "bilibili:BV1test221b01:p1",
    title: "测试视频 221B",
    author: "测试UP主",
    duration: 240,
    bvid: "BV1test221b01",
    aid: "1001",
    cid: "2001",
    pageIndex: 1,
    totalPages: 1,
    playback,
    subtitleFetchState: "ready",
    subtitlesReady: true,
    ...overrides
  };
}

function createMockHost(tabId: number, initialUrl = VIDEO_A_URL) {
  const root = document.createElement("main");
  root.id = "biliscriptSidePanelRoot";
  document.body.appendChild(root);

  const intentListeners = new Set<(intent: SidePanelIntent) => void>();
  const tabUpdatedListeners = new Set<(event: SidePanelTabUpdatedEvent) => void>();
  const tabEventListeners = new Set<(event: SidePanelTabBridgeEvent) => void>();
  const closeListeners = new Set<(reason?: string) => void>();

  const host: SidePanelHostHandle = {
    root,
    tabId,
    windowId: 1,
    getCurrentUrl: () => initialUrl,
    onIntent(listener) {
      intentListeners.add(listener);
      return () => intentListeners.delete(listener);
    },
    onTabUpdated(listener) {
      tabUpdatedListeners.add(listener);
      return () => tabUpdatedListeners.delete(listener);
    },
    onTabEvent(listener) {
      tabEventListeners.add(listener);
      return () => tabEventListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    dispose: vi.fn(() => {
      intentListeners.clear();
      tabUpdatedListeners.clear();
      tabEventListeners.clear();
      closeListeners.clear();
    })
  };

  return {
    host,
    emitIntent(intent: SidePanelIntent) {
      for (const fn of [...intentListeners]) fn(intent);
    },
    emitTabEvent(event: SidePanelTabBridgeEvent) {
      for (const fn of [...tabEventListeners]) fn(event);
    }
  };
}

function createFakeVideo(pausedInitially = false): HTMLVideoElement {
  const video = document.createElement("video");
  let paused = pausedInitially;
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => paused
  });
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => 42
  });
  Object.defineProperty(video, "duration", {
    configurable: true,
    get: () => 240
  });
  video.pause = vi.fn(() => {
    paused = true;
  });
  video.play = vi.fn(async () => {
    paused = false;
  });
  document.body.appendChild(video);
  return video;
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("Task 221-B 桌面原生侧边栏高阶跨上下文能力", () => {
  beforeEach(() => {
    resetModuleState();
    setupEnvironment();
    resetChatSessionStateForTests();
    clearPendingExplainIntent();
    setShortcutRecordingActive(false);
    document.documentElement.removeAttribute("data-biliscript-side-panel");
    document.body.innerHTML = "";
    setLocationUrl(NORMAL_PAGE_URL);
  });

  afterEach(() => {
    cancelActiveSidePanelScreenshot();
    syncSidePanelTabBridgeOpenState(false);
    syncSidePanelModePreference(false);
    setSidePanelOpenForTab(false);
    unbindReadingExplainEvents();
    closeCommandPalette({ restoreFocus: false, immediate: true });
    setShortcutRecordingActive(false);
    document.documentElement.removeAttribute("data-biliscript-side-panel");
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  describe("1. 页内框选截图与批注回传及遮罩清理", () => {
    it("视频页桥接服务端执行框选批注并回传 dataUrl/mimeType/width/height，确认后恢复播放", async () => {
      const video = createFakeVideo(false);
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const mockBlob = {
        type: "image/png",
        arrayBuffer: async () => pngBytes.buffer
      } as unknown as Blob;

      const resp = await handleSidePanelBridgeCaptureScreenshot(
        { type: "side-panel-bridge-capture-screenshot", theme: "dark", palette: "editorial" },
        {
          getVideo: () => video,
          ensureStyles: async () => {},
          captureVisibleTab: async ({ activateTab }) => {
            expect(activateTab).toBe(false);
            return { ok: true, dataUrl: "data:image/png;base64,AAAA" };
          },
          loadImage: async () => document.createElement("img"),
          openOverlay: async (opts) => {
            expect(opts.theme).toBe("dark");
            expect(opts.palette).toBe("editorial");
            expect(video.pause).toHaveBeenCalledTimes(1);
            return {
              kind: "confirm",
              blob: mockBlob,
              rect: { x: 10, y: 20, width: 320, height: 180 },
              width: 640,
              height: 360
            };
          }
        }
      );

      expect(resp).toEqual({
        ok: true,
        result: {
          kind: "confirm",
          dataUrl: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
          mimeType: "image/png",
          width: 640,
          height: 360
        }
      });
      expect(video.play).toHaveBeenCalledTimes(1);
    });

    it("取消 RPC、换片（clip:switch-start）与侧栏关闭（side-panel:state-changed:false）均干净销毁页内截图遮罩", async () => {
      for (const trigger of ["cancel-rpc", "clip-switch", "panel-close"] as const) {
        const overlayCancelSpy = vi.fn();
        let resolveOverlay!: (res: { kind: "cancel"; reason: "user" }) => void;

        const capturePromise = handleSidePanelBridgeCaptureScreenshot(
          { type: "side-panel-bridge-capture-screenshot" },
          {
            getVideo: () => null,
            ensureStyles: async () => {},
            captureVisibleTab: async () => ({ ok: true, dataUrl: "data:image/png;base64,AAAA" }),
            loadImage: async () => document.createElement("img"),
            openOverlay: (opts) =>
              new Promise((resolve) => {
                resolveOverlay = resolve;
                opts.onMount?.({
                  cancel: (reason = "user") => {
                    overlayCancelSpy(reason);
                    resolveOverlay({ kind: "cancel", reason: "user" });
                  }
                });
              })
          }
        );

        await flushMicrotasks();

        if (trigger === "cancel-rpc") {
          expect(handleSidePanelBridgeCancelScreenshot()).toEqual({ ok: true, cancelled: true });
        } else if (trigger === "clip-switch") {
          contentEventBus.emit("clip:switch-start", {
            url: "https://www.bilibili.com/video/BV1other/",
            signature: "bilibili:BV1other:p1",
            runId: 2
          });
        } else {
          contentEventBus.emit("side-panel:state-changed", { open: false });
        }

        const result = await capturePromise;
        expect(overlayCancelSpy).toHaveBeenCalledWith("user");
        expect(result).toEqual({ ok: true, result: { kind: "cancel", reason: "user" } });
      }
    });

    it("侧栏截图会话将回传截图转为 ImagePart/File 回填至待发附件栏并支持预览删除与取消透传", async () => {
      document.documentElement.dataset.biliscriptSidePanel = "1";
      const strip = document.createElement("div");
      document.body.appendChild(strip);

      const inputImages = createChatInputImages({
        strip,
        compress: async (blob) => {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          return {
            part: { mime: blob.type || "image/png", data: bytesToBase64(bytes) },
            bytes: bytes.byteLength
          };
        },
        onReject: vi.fn()
      });

      const mockHost = createMockHost(77);
      const sentMessages: SidePanelBridgeContentMessage[] = [];
      const payloadDataUrl = `data:image/png;base64,${bytesToBase64(new Uint8Array([1, 2, 3, 4]))}`;
      const runtime = await startSidePanelRuntime({
        host: mockHost.host,
        loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
        enterReaderShell: async () => {
          transitionReaderShell("open");
        },
        bindSettingsWatcher: () => {},
        applyPrePaintTheme: async () => {},
        sendTabMessage: async (_tabId, message) => {
          sentMessages.push(message);
          if (message.type === "side-panel-bridge-get-context") {
            return { ok: true, context: makeContext() };
          }
          if (message.type === "side-panel-bridge-capture-screenshot") {
            return {
              ok: true,
              result: {
                kind: "confirm",
                dataUrl: payloadDataUrl,
                mimeType: "image/png",
                width: 400,
                height: 225
              }
            };
          }
          if (message.type === "side-panel-bridge-cancel-screenshot") {
            return { ok: true, cancelled: true };
          }
          return { ok: true };
        }
      });

      expect(screenshotPayloadToImagePart({ dataUrl: payloadDataUrl, mimeType: "image/png" })).toEqual({
        mime: "image/png",
        data: bytesToBase64(new Uint8Array([1, 2, 3, 4]))
      });

      const focusInput = vi.fn();
      const session = createScreenshotCaptureSession({
        isStreaming: () => false,
        getImageCount: () => inputImages.count(),
        onCaptured: (file) => inputImages.addFiles([file]),
        onNotice: vi.fn(),
        focusInput,
        getTheme: () => "light",
        getPalette: () => "flyme"
      });

      await session.start();
      await flushMicrotasks();

      expect(sentMessages.some((m) => m.type === "side-panel-bridge-capture-screenshot")).toBe(true);
      expect(inputImages.count()).toBe(1);
      expect(inputImages.getImages()).toEqual([
        { mime: "image/png", data: bytesToBase64(new Uint8Array([1, 2, 3, 4])) }
      ]);
      expect(strip.querySelector(".chat-image-preview")).not.toBeNull();
      expect(focusInput).toHaveBeenCalledTimes(1);

      inputImages.removeAt(0);
      expect(inputImages.count()).toBe(0);

      let releaseRemote!: () => void;
      const cancelSpy = vi.fn(async () => {});
      const pendingSession = createScreenshotCaptureSession({
        isStreaming: () => false,
        getImageCount: () => 0,
        onCaptured: vi.fn(),
        onNotice: vi.fn(),
        focusInput: vi.fn(),
        getTheme: () => "light",
        getPalette: () => "flyme",
        getSidePanelBridge: () => ({
          captureScreenshot: () =>
            new Promise((resolve) => {
              releaseRemote = () => resolve({ ok: true, result: { kind: "cancel", reason: "user" } });
            }),
          cancelScreenshot: cancelSpy
        })
      });
      const pendingRun = pendingSession.start();
      pendingSession.cancel();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      releaseRemote();
      await pendingRun;

      runtime.dispose();
    });
  });

  describe("2. AI 对话当前帧与多时间点视频画面抽帧跨上下文路由", () => {
    it("视频页服务端支持当前帧与 B 站/YouTube 多时间点历史抽帧并回传可序列化帧结果", async () => {
      const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const currentResp = await handleSidePanelBridgeCaptureVideoFrames(
        {
          type: "side-panel-bridge-capture-video-frames",
          request: { detail: "high" }
        },
        {
          captureCurrent: async () => ({
            jpegBytes: sampleBytes,
            currentTime: 35.5,
            detail: "high",
            sourceResolution: { width: 1920, height: 1080 },
            outputResolution: { width: 1280, height: 720 }
          })
        }
      );

      expect(currentResp.ok).toBe(true);
      if (currentResp.ok && "frame" in currentResp) {
        expect(currentResp.frame.currentTime).toBe(35.5);
        expect(currentResp.frame.image).toEqual({
          mime: "image/jpeg",
          data: bytesToBase64(sampleBytes)
        });
      }

      const captureHistoricalSpy = vi.fn(async () => [
        {
          jpegBytes: sampleBytes,
          currentTime: 10.1,
          targetTime: 10,
          anchorTime: 10,
          detail: "low" as const,
          sourceResolution: { width: 1280, height: 720 },
          outputResolution: { width: 640, height: 360 }
        },
        {
          jpegBytes: sampleBytes,
          currentTime: 65.2,
          targetTime: 65,
          anchorTime: 65,
          detail: "low" as const,
          sourceResolution: { width: 1280, height: 720 },
          outputResolution: { width: 640, height: 360 }
        }
      ]);

      const multiResp = await handleSidePanelBridgeCaptureVideoFrames(
        {
          type: "side-panel-bridge-capture-video-frames",
          site: "youtube",
          bvid: "dQw4w9WgXcQ",
          request: { times: [10, 65], spanSeconds: 0, detail: "low" }
        },
        { captureHistorical: captureHistoricalSpy }
      );

      expect(captureHistoricalSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          site: "youtube",
          bvid: "dQw4w9WgXcQ",
          times: [10, 65]
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
      expect(multiResp.ok).toBe(true);
      if (multiResp.ok && "frames" in multiResp) {
        expect(multiResp.frames).toHaveLength(2);
        expect(multiResp.frames[0]?.targetTime).toBe(10);
        expect(multiResp.frames[1]?.targetTime).toBe(65);
      }
    });

    it("侧栏运行时 captureVideoFrames 支持当前帧、多帧、AbortSignal 中止以及笔记关键帧抽帧", async () => {
      const mockHost = createMockHost(88);
      const sampleBase64 = bytesToBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));

      const runtime = await startSidePanelRuntime({
        host: mockHost.host,
        loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
        enterReaderShell: async () => {
          transitionReaderShell("open");
        },
        bindSettingsWatcher: () => {},
        applyPrePaintTheme: async () => {},
        sendTabMessage: async (_tabId, message) => {
          if (message.type === "side-panel-bridge-get-context") {
            return { ok: true, context: makeContext() };
          }
          if (message.type === "side-panel-bridge-capture-video-frames") {
            if (message.request && typeof message.request === "object" && "times" in message.request) {
              return {
                ok: true,
                frames: message.request.times.map((t) => ({
                  image: { mime: "image/jpeg", data: sampleBase64 },
                  currentTime: t,
                  targetTime: t,
                  anchorTime: t
                }))
              };
            }
            return {
              ok: true,
              frame: {
                image: { mime: "image/jpeg", data: sampleBase64 },
                currentTime: 24
              }
            };
          }
          return { ok: true };
        }
      });

      const currentFrame = await runtime.bridge!.captureVideoFrames({});
      expect(Array.isArray(currentFrame)).toBe(false);
      if (!Array.isArray(currentFrame)) {
        expect(currentFrame.currentTime).toBe(24);
      }

      const multiFrames = await runtime.bridge!.captureVideoFrames({
        site: "bilibili",
        bvid: "BV1test221b01",
        cid: "2001",
        request: { times: [15, 90], spanSeconds: 0 }
      });
      expect(Array.isArray(multiFrames)).toBe(true);
      if (Array.isArray(multiFrames)) {
        expect(multiFrames.map((f) => f.targetTime)).toEqual([15, 90]);
      }

      const abortedController = new AbortController();
      abortedController.abort();
      await expect(
        runtime.bridge!.captureVideoFrames({}, abortedController.signal)
      ).rejects.toThrow("视频截帧已中止");

      const hydrated = await resolveNoteKeyframes(
        "{{frame:00:30 | 重点架构图}}",
        {
          site: "bilibili",
          bvid: "BV1test221b01",
          videoId: "BV1test221b01",
          cid: "2001",
          pageUrl: VIDEO_A_URL,
          includeKeyframes: true
        },
        {
          reencodeDataUrl: async () => "data:image/webp;base64,REENCODED"
        }
      );
      expect(hydrated).toContain("data:image/webp;base64,REENCODED");

      runtime.dispose();
    });
  });

  describe("3. 实时伴看状态同步、只读伴看记录与伴看浮窗跳设置直达", () => {
    it("侧栏对话区实时伴看状态条跨上下文同步状态/工具记录、发送控制动作并支持打开设置与只读伴看记录", async () => {
      document.documentElement.dataset.biliscriptSidePanel = "1";
      const uiCommands: Array<{ name: string; payload: unknown }> = [];
      subscribeUiCommand((name, payload) => {
        uiCommands.push({ name, payload });
      });

      const mockHost = createMockHost(99);
      const liveActions: unknown[] = [];
      let remoteLiveStatus: SidePanelLiveStatusSnapshot = {
        state: "connected",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: [
          {
            callId: "call-1",
            source: "gemini",
            status: "completed",
            objective: "总结关键公式",
            summary: "已完成公式拆解",
            markdown: "## 公式拆解\n- 关键推导",
            startedAt: 1000,
            endedAt: 3000,
            durationMs: 2000
          }
        ]
      };

      const runtime = await startSidePanelRuntime({
        host: mockHost.host,
        loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
        enterReaderShell: async () => {
          transitionReaderShell("open");
        },
        bindSettingsWatcher: () => {},
        applyPrePaintTheme: async () => {},
        sendTabMessage: async (_tabId, message) => {
          if (message.type === "side-panel-bridge-get-context") {
            return { ok: true, context: makeContext() };
          }
          if (message.type === "side-panel-bridge-live-action") {
            liveActions.push(message.payload);
            if (message.payload.action === "stop") {
              remoteLiveStatus = { ...remoteLiveStatus, state: "idle" };
            } else if (message.payload.action === "toggle-mute") {
              remoteLiveStatus = { ...remoteLiveStatus, muted: !remoteLiveStatus.muted };
            }
            return { ok: true, status: remoteLiveStatus };
          }
          return { ok: true };
        }
      });

      const liveStatusRoot = document.createElement("div");
      liveStatusRoot.innerHTML = `
        <span class="chat-live-status-text"></span>
        <button type="button" data-live-status-action="restore">展开浮窗</button>
        <button type="button" data-live-status-action="stop">结束</button>
        <button type="button" data-live-status-action="retry">重试</button>
        <button type="button" data-live-status-action="settings">设置</button>
        <div class="chat-live-tool-records"></div>
      `;
      document.body.appendChild(liveStatusRoot);

      const updateSendBtnState = vi.fn();
      const liveBridge = createChatLiveBridge({
        liveStatusRoot,
        getTimestampNavDeps: () => ({ seek: vi.fn(() => 0) }),
        showNotice: vi.fn(),
        stopSpeech: vi.fn(),
        isTurnActive: () => false,
        stopActiveStream: vi.fn(),
        updateSendBtnState,
        hideHistoryPopover: vi.fn(),
        hideMoreMenu: vi.fn()
      });

      liveBridge.initEvents();
      await flushMicrotasks();

      expect(liveActions[0]).toEqual({ action: "get-status" });
      expect(liveBridge.isActive()).toBe(true);
      expect(liveStatusRoot.hidden).toBe(false);
      expect(liveStatusRoot.dataset.state).toBe("connected");
      expect(liveStatusRoot.querySelector(".chat-live-tool-records")?.textContent).toContain("总结关键公式");

      const mutedResp = await runtime.bridge!.sendLiveAction({ action: "toggle-mute" });
      expect(mutedResp?.muted).toBe(true);

      liveStatusRoot.querySelector<HTMLButtonElement>('[data-live-status-action="restore"]')?.click();
      await flushMicrotasks();
      expect(liveActions).toContainEqual({ action: "restore-overlay" });

      const failureEvent: SidePanelTabBridgeEvent = {
        kind: "live-status-changed",
        status: {
          state: "failure",
          reconnecting: false,
          muted: false,
          outputMuted: false,
          error: "Gemini Key 无效",
          failureKind: "gemini-credential",
          textToolRecords: []
        }
      };
      expect(isValidSidePanelTabBridgeEvent(failureEvent)).toBe(true);
      mockHost.emitTabEvent(failureEvent);
      expect(liveStatusRoot.dataset.state).toBe("failure");

      liveStatusRoot.querySelector<HTMLButtonElement>('[data-live-status-action="settings"]')?.click();
      expect(uiCommands).toContainEqual({ name: "open-settings", payload: { target: "gemini-key" } });

      const liveHistoryId = parseConversationId("live-history-1")!;
      const liveContextRef = {
        site: "bilibili" as const,
        bvid: "BV1test221b01",
        cid: "2001",
        pageIndex: 1,
        title: "测试视频 221B",
        url: VIDEO_A_URL
      };
      const liveHistoryEntry: LiveTextToolHistoryEntry = {
        id: liveHistoryId,
        kind: "live-text-tool",
        title: "测试视频 221B",
        contextTitle: "测试视频 221B",
        createdAt: 1000,
        updatedAt: 2000,
        site: "bilibili",
        bvid: "BV1test221b01",
        contextKey: "video:bilibili:BV1test221b01|2001",
        contextUrl: VIDEO_A_URL,
        contextRef: liveContextRef,
        isVideoContext: true,
        messages: [],
        records: [
          {
            callId: "hist-1",
            source: "moss",
            status: "completed",
            objective: "解释实验结论",
            summary: "实验验证了线性收敛",
            markdown: "实验验证了**线性收敛**",
            startedAt: 1000,
            endedAt: 2000,
            durationMs: 1000
          }
        ]
      };
      chatSessionStateForTests.savedConversations = [
        {
          id: liveHistoryId,
          kind: "live-text-tool",
          title: "测试视频 221B",
          contextTitle: "测试视频 221B",
          createdAt: 1000,
          updatedAt: 2000,
          site: "bilibili",
          bvid: "BV1test221b01",
          contextKey: "video:bilibili:BV1test221b01|2001",
          contextUrl: VIDEO_A_URL,
          contextRef: liveContextRef,
          isVideoContext: true,
          recordCount: 1
        }
      ];

      const historyList = document.createElement("div");
      document.body.appendChild(historyList);
      const lists = createReaderChatLists({
        historyList,
        historyClearBtn: null,
        applyById: vi.fn(),
        deleteById: vi.fn(async () => null),
        isTurnActive: () => false,
        confirmDeleteCurrent: () => true,
        startNewConversation: () => true,
        hideHistoryPopover: vi.fn(),
        loadLiveHistoryById: async (id) => (id === liveHistoryId ? liveHistoryEntry : null)
      });

      lists.renderHistoryList();
      historyList.querySelector<HTMLElement>(".chat-history-item")?.click();
      await flushMicrotasks();
      expect(historyList.querySelector(".chat-live-history-detail")?.textContent).toContain("解释实验结论");

      lists.dispose();
      liveBridge.closeSession();
      runtime.dispose();
    });

    it("伴看浮窗点击「打开设置」在侧边栏模式下零前置异步同步发 side-panel-open-request(open-settings)，侧栏精准定位目标设置", async () => {
      syncSidePanelModePreference(true);
      const sendSpy = vi.mocked(chrome.runtime.sendMessage);
      sendSpy.mockClear();

      const livePromise = openLiveCompanionSettings("live");
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(
        {
          type: "side-panel-open-request",
          intent: { action: "open-settings", section: "live" }
        },
        expect.any(Function)
      );
      await livePromise;

      sendSpy.mockClear();
      const geminiPromise = openLiveCompanionSettings("gemini-key");
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(
        {
          type: "side-panel-open-request",
          intent: { action: "open-settings", section: "gemini-key" }
        },
        expect.any(Function)
      );
      await geminiPromise;

      const uiCommands: Array<{ name: string; payload: unknown }> = [];
      subscribeUiCommand((name, payload) => {
        uiCommands.push({ name, payload });
      });
      const mockHost = createMockHost(101);
      const runtime = await startSidePanelRuntime({
        host: mockHost.host,
        loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
        enterReaderShell: async () => {
          transitionReaderShell("open");
        },
        bindSettingsWatcher: () => {},
        applyPrePaintTheme: async () => {},
        sendTabMessage: async (_tabId, message) => {
          if (message.type === "side-panel-bridge-get-context") {
            return { ok: true, context: makeContext() };
          }
          return { ok: true };
        }
      });

      mockHost.emitIntent({ action: "open-settings", section: "live" });
      mockHost.emitIntent({ action: "open-settings", section: "gemini-key" });
      await flushMicrotasks(12);

      expect(uiCommands).toContainEqual({ name: "open-settings", payload: { target: "live" } });
      expect(uiCommands).toContainEqual({ name: "open-settings", payload: { target: "gemini-key" } });

      runtime.dispose();
    });
  });

  describe("4. 桌面高阶交互与网页/侧栏双焦点快捷键协同", () => {
    it("侧栏内划词悬浮胶囊定位与待解释意图消费正常工作", async () => {
      document.documentElement.dataset.biliscriptSidePanel = "1";
      document.body.innerHTML = `
        <div id="${ids.readingScriptPanel}" style="position:relative;width:420px;height:600px;">
          ${buildExplainPopHtml()}
          <div id="${ids.readingExplainCard}" hidden></div>
          <div id="${ids.readingSubtitleList}">
            <div class="biliscript-reading-item" data-index="0" data-seconds="42">
              <span class="biliscript-reading-time">00:42</span>
              <span class="biliscript-reading-text">侧边栏划词解释测试句</span>
            </div>
          </div>
          <div id="${ids.readingTabBodyOverview}">
            <div id="${ids.readingOverviewBody}"></div>
          </div>
        </div>
        <div id="intentCard" hidden>
          <span class="biliscript-reading-chat-intent-title"></span>
          <span class="biliscript-reading-chat-intent-quote"></span>
          <span class="biliscript-reading-chat-intent-time"></span>
          <button type="button" data-chat-intent-action="send"></button>
          <button type="button" data-chat-intent-action="cancel"></button>
        </div>
      `;

      bindReadingExplainEvents();

      const textNode = document.querySelector(".biliscript-reading-text")!.firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 5);
      range.getBoundingClientRect = () => new DOMRect(40, 120, 80, 20);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      const rafSpy = vi
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        });

      document.dispatchEvent(new Event("selectionchange"));
      const pop = document.getElementById(ids.readingExplainPop)!;
      expect(pop.hidden).toBe(false);
      expect(pop.dataset.source).toBe("subtitle");
      rafSpy.mockRestore();

      const sendPrompt = vi.fn(async () => true);
      const controller = createExplainIntentController({
        card: document.getElementById("intentCard"),
        sendPrompt,
        isTurnActive: () => false
      });
      setPendingExplainIntent({
        from: 42,
        content: "侧边栏划词解释测试句",
        selection: "侧边栏划词",
        createdAt: Date.now()
      });
      await controller.consumeIfPending();
      expect(sendPrompt).toHaveBeenCalledWith(
        expect.stringContaining("侧边栏划词"),
        expect.objectContaining({
          interactionAnchor: expect.objectContaining({ kind: "explain-selection", from: 42 })
        })
      );
    });

    it("命令面板在原生侧边栏下自动过滤独立窗口命令，且收起命令调用 window.close()", async () => {
      transitionReaderShell("open");
      document.documentElement.removeAttribute("data-biliscript-side-panel");
      const overlayCommands = resolveCommandPaletteItems("");
      expect(overlayCommands.some((item) => item.id === "toggle-detached-window")).toBe(true);

      document.documentElement.dataset.biliscriptSidePanel = "1";
      const sidePanelCommands = resolveCommandPaletteItems("");
      expect(sidePanelCommands.some((item) => item.id === "toggle-detached-window")).toBe(false);

      const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
      const toggleReaderItem = sidePanelCommands.find((item) => item.id === "toggle-reader");
      expect(toggleReaderItem).toBeDefined();
      await toggleReaderItem!.run();
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("侧栏扩展页中动态域名权限申请与可见性切换自动复检均正常工作", async () => {
      document.documentElement.dataset.biliscriptSidePanel = "1";
      const onGranted = vi.fn();
      const requestHostPermissions = vi.fn(async () => ({ ok: false, error: "用户取消" }));
      const checkHostPermission = vi.fn(async () => ({ granted: true as const, status: "granted" as const }));

      const recovery = createHostPermissionRecovery({
        isCurrent: () => true,
        resolveCurrentOrigin: () => "https://custom.llm.example/*",
        onGranted,
        onGrantDenied: vi.fn(),
        onOriginChanged: vi.fn(),
        onTerminalError: vi.fn(),
        onOriginUnresolved: vi.fn(),
        requestHostPermissions,
        checkHostPermission
      });

      recovery.arm("https://custom.llm.example/v1", { id: 1 });
      recovery.grant();
      await flushMicrotasks();
      expect(requestHostPermissions).toHaveBeenCalledWith(["https://custom.llm.example/*"]);
      expect(onGranted).not.toHaveBeenCalled();

      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
      await flushMicrotasks();

      expect(checkHostPermission).toHaveBeenCalledWith("https://custom.llm.example/*");
      expect(onGranted).toHaveBeenCalledWith({ id: 1 }, { trigger: "recheck" });
      recovery.dispose();
    });

    it("侧栏内外部 MCP 菜单可查询本地 Agent 桥接状态并展示与切换服务", async () => {
      document.documentElement.dataset.biliscriptSidePanel = "1";
      const container = document.createElement("div");
      document.body.appendChild(container);
      const localStore: Record<string, unknown> = {};
      const syncStore: Record<string, unknown> = { [ENABLE_AGENT_BRIDGE_STORAGE_KEY]: true };
      const makeArea = (backing: Record<string, unknown>) => ({
        get: async (keys: unknown) => {
          const list = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(backing);
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (typeof k === "string" && k in backing) out[k] = backing[k];
          }
          return out;
        },
        set: async (patch: Record<string, unknown>) => {
          Object.assign(backing, patch);
        }
      });

      const menu = createChatMcpMenu({
        container,
        storage: makeArea(localStore),
        syncStorage: makeArea(syncStore),
        checkBridgeStatus: async () => ({ connected: true, paired: true }),
        hostClient: {
          getCapabilities: vi.fn(),
          getMcpConfig: async () => ({
            path: "/tmp/mcp.json",
            exists: true,
            secretMask: "***",
            mcpServers: {},
            servers: [
              {
                name: "docs",
                transport: "stdio",
                enabled: true,
                command: "node",
                args: [],
                maskedEnvKeys: [],
                maskedHeaderKeys: []
              }
            ],
            statuses: [{ name: "docs", transport: "stdio", enabled: true, status: "connected", toolCount: 3 }]
          }),
          importMcpConfig: vi.fn(),
          upsertMcpServer: vi.fn(),
          deleteMcpServer: vi.fn(),
          toggleMcpServer: vi.fn(),
          checkMcpHealth: vi.fn(),
          listMcpTools: async () => ({
            tools: [],
            servers: [{ name: "docs", transport: "stdio", status: "connected", toolCount: 3 }]
          }),
          callMcpTool: vi.fn(),
          fetchExternalWebPage: vi.fn(),
          fetchPublicVideoSubtitles: vi.fn()
        },
        onOpenSettings: vi.fn()
      });

      await menu.reloadPrefs();
      await menu.refresh({ discoverTools: true });
      expect(container.hidden).toBe(false);
      expect(container.querySelector('[data-mcp-server-name="docs"]')).not.toBeNull();
      menu.dispose();
    });

    it("网页与侧栏双焦点快捷键协同：避免默认全局命令重复触发，支持自定义键、命令面板、单句循环与输入框放行", async () => {
      expect(isDefaultChromeCommandCombo("toggleReader", "Alt+B", false)).toBe(true);
      expect(isDefaultChromeCommandCombo("generateOverview", "Alt+G", false)).toBe(true);
      expect(isDefaultChromeCommandCombo("toggleReader", "Alt+Shift+B", false)).toBe(false);

      document.documentElement.dataset.biliscriptSidePanel = "1";
      const sideRoot = document.createElement("div");
      sideRoot.id = "biliscriptSidePanelRoot";
      document.body.appendChild(sideRoot);

      const { ensureUiReady } = await import("../../apps/extension/src/ui/ui-renderer.js");
      const freshStateMod = await import("@biliscript/reader/state/page-state");
      const freshShortcutsMod = await import("../../apps/extension/src/shared/shortcuts.js");
      ensureUiReady({ forceRecreate: true });
      freshStateMod.transitionReaderShell("entering");
      freshStateMod.transitionReaderShell("open");

      const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

      freshStateMod.state.setSettings({
        ...DEFAULT_SETTINGS,
        readerSplitLayout: true,
        shortcuts: { ...DEFAULT_SETTINGS.shortcuts }
      });

      const defaultToggleEvent = new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        altKey: true,
        bubbles: true,
        cancelable: true
      });
      document.dispatchEvent(defaultToggleEvent);
      expect(defaultToggleEvent.defaultPrevented).toBe(false);
      expect(closeSpy).not.toHaveBeenCalled();

      const defaultOverviewEvent = new KeyboardEvent("keydown", {
        key: "g",
        code: "KeyG",
        altKey: true,
        bubbles: true,
        cancelable: true
      });
      document.dispatchEvent(defaultOverviewEvent);
      expect(defaultOverviewEvent.defaultPrevented).toBe(false);

      freshStateMod.state.setSettings({
        ...DEFAULT_SETTINGS,
        readerSplitLayout: true,
        shortcuts: {
          ...DEFAULT_SETTINGS.shortcuts,
          toggleReader: "Alt+Shift+B",
          toggleDetachedWindow: "Alt+Shift+D"
        }
      });

      const editable = document.createElement("textarea");
      document.body.appendChild(editable);
      const editableEvent = new KeyboardEvent("keydown", {
        key: "B",
        code: "KeyB",
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      });
      editable.dispatchEvent(editableEvent);
      expect(closeSpy).not.toHaveBeenCalled();

      freshShortcutsMod.setShortcutRecordingActive(true);
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "B",
          code: "KeyB",
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
      expect(closeSpy).not.toHaveBeenCalled();
      freshShortcutsMod.setShortcutRecordingActive(false);

      const detachEvent = new KeyboardEvent("keydown", {
        key: "D",
        code: "KeyD",
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      });
      document.dispatchEvent(detachEvent);
      expect(detachEvent.defaultPrevented).toBe(false);

      const customToggleEvent = new KeyboardEvent("keydown", {
        key: "B",
        code: "KeyB",
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      });
      document.dispatchEvent(customToggleEvent);
      expect(customToggleEvent.defaultPrevented).toBe(true);
      expect(closeSpy).toHaveBeenCalledTimes(1);

      const toggleLoopSpy = vi.fn(async () => ({ status: "started" as const, message: "已开启复读" }));
      const mockHost = createMockHost(105);
      const runtime = await startSidePanelRuntime({
        host: mockHost.host,
        loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
        enterReaderShell: async () => {
          transitionReaderShell("open");
        },
        ensureReaderDomain: async () => ({
          focusReadingView: vi.fn(),
          toggleCurrentSubtitleLoop: toggleLoopSpy
        }),
        bindSettingsWatcher: () => {},
        applyPrePaintTheme: async () => {},
        sendTabMessage: async (_tabId, message) => {
          if (message.type === "side-panel-bridge-get-context") {
            return { ok: true, context: makeContext() };
          }
          return { ok: true };
        }
      });

      const shortcutEvent: SidePanelTabBridgeEvent = {
        kind: "shortcut-action",
        action: "toggleSubtitleLoop"
      };
      expect(isValidSidePanelTabBridgeEvent(shortcutEvent)).toBe(true);
      mockHost.emitTabEvent(shortcutEvent);
      await flushMicrotasks();
      expect(toggleLoopSpy).toHaveBeenCalledTimes(1);

      runtime.dispose();
    });
  });
});
