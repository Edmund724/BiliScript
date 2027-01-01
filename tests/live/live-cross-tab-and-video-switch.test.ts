// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { LiveSessionTracker } from "../../apps/extension/src/live/live-session-tracker.js";
import { createLiveChatController, type LiveChatControllerDeps } from "../../apps/extension/src/live/live-chat-controller.js";
import { resetActiveLiveSessionForTests } from "../../apps/extension/src/live/offscreen-moss-port.js";
import type { MossLiveVideoContext } from "../../apps/extension/src/live/moss-live-protocol.js";
import { createContextLoad } from "../../apps/extension/src/chat/context-load.js";
import { chatSessionState, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import { createConversationStore } from "../../apps/extension/src/chat/conversation-store.js";
import type { AiContext } from "@biliscript/core/ai/types";
import type { ContextFetchOutcome } from "../../apps/extension/src/core/context-assembly.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";

type SendRuntimeMessageFn = NonNullable<LiveChatControllerDeps["sendRuntimeMessage"]>;
type RuntimeMessageInput = Parameters<SendRuntimeMessageFn>[0];

function makeRuntimeSender(
  handler: (msg: RuntimeMessageInput) => unknown | Promise<unknown>
): SendRuntimeMessageFn {
  return (async (msg: RuntimeMessageInput) => handler(msg)) as SendRuntimeMessageFn;
}

class FakePort implements chrome.runtime.Port {
  name = "moss-live";
  messageListeners: ((msg: unknown) => void)[] = [];
  disconnectListeners: (() => void)[] = [];
  postedMessages: unknown[] = [];

  get onMessage() {
    return {
      addListener: (fn: (msg: unknown) => void) => {
        this.messageListeners.push(fn);
      },
      removeListener: (fn: (msg: unknown) => void) => {
        const index = this.messageListeners.indexOf(fn);
        if (index !== -1) this.messageListeners.splice(index, 1);
      }
    };
  }

  get onDisconnect() {
    return {
      addListener: (fn: () => void) => {
        this.disconnectListeners.push(fn);
      },
      removeListener: (fn: () => void) => {
        const index = this.disconnectListeners.indexOf(fn);
        if (index !== -1) this.disconnectListeners.splice(index, 1);
      }
    };
  }

  postMessage(msg: unknown) {
    this.postedMessages.push(msg);
  }

  simulateMessage(msg: unknown) {
    for (const fn of this.messageListeners) {
      fn(msg);
    }
  }

  disconnect() {
    for (const fn of this.disconnectListeners) {
      fn();
    }
  }
}

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  url: string;
  readyState = 0;
  sentData: Array<string | Uint8Array | ArrayBufferLike> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string | Uint8Array | ArrayBufferLike) {
    this.sentData.push(data);
  }

  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  simulateOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  simulateMessage(data: unknown) {
    this.onmessage?.({ data });
  }
}

beforeEach(() => {
  resetModuleState();
  resetChatSessionStateForTests();
  resetActiveLiveSessionForTests();
  vi.unstubAllGlobals();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
});

describe("04: 跨标签页伴看自动接管", () => {
  it("用户切换到另一个视频标签页并开启伴看时，自动通知旧标签页关闭伴看，新标签页直接接管", async () => {
    const tracker = new LiveSessionTracker();
    const setAuthRule = vi.fn(async () => {});
    const clearAuthRule = vi.fn(async () => {});
    const isTabAlive = vi.fn(async (_id: number) => true);
    const notifyTabTakeover = vi.fn(async () => {});

    const fakeDeps = {
      getSettings: async () => ({ activeLiveProviderId: "p1" }),
      loadProviders: async () => [{ id: "p1", name: "MOSS", type: "moss-live" as const, presetId: "moss-live", baseUrl: "https://api.moss.cn", model: "moss-1", enabled: true, hasSavedKey: true }],
      loadKeys: async () => ({ p1: "key1" }),
      hasPermission: async () => true,
      setAuthRule,
      clearAuthRule,
      ensureOffscreen: async () => {},
      resolveActiveId: () => "p1",
      isTabAlive,
      notifyTabTakeover
    };

    const res1 = await tracker.prepare("session-tab-101", fakeDeps, 101);
    expect(res1.ok).toBe(true);
    expect(tracker.getOwnerTabId()).toBe(101);
    expect(tracker.getActiveRuleOwner()).toBe("session-tab-101");

    const res2 = await tracker.prepare("session-tab-202", fakeDeps, 202);
    expect(res2.ok).toBe(true);
    expect(notifyTabTakeover).toHaveBeenCalledWith(101, "companion");
    expect(tracker.getOwnerTabId()).toBe(202);
    expect(tracker.getActiveRuleOwner()).toBe("session-tab-202");
    expect(setAuthRule).toHaveBeenCalledTimes(2);
  });

  it("默认接管通知经 chrome.tabs 发送并携带被接管的会话通道", async () => {
    const tracker = new LiveSessionTracker();
    const sendMessage = vi.fn(async () => ({}));
    vi.stubGlobal("chrome", { tabs: { sendMessage } });

    const deps = {
      getSettings: async () => ({ activeLiveProviderId: "p1" }),
      loadProviders: async () => [
        { id: "p1", name: "MOSS", type: "moss-live" as const, presetId: "moss-live", baseUrl: "https://api.moss.cn", model: "moss-1", enabled: true, hasSavedKey: true }
      ],
      loadKeys: async () => ({ p1: "key1" }),
      hasPermission: async () => true,
      setAuthRule: vi.fn(async () => {}),
      clearAuthRule: vi.fn(async () => {}),
      ensureOffscreen: async () => {},
      resolveActiveId: () => "p1",
      isTabAlive: async () => true
    };

    await tracker.prepare("companion-tab-101", deps, 101);
    await tracker.prepare("companion-tab-202", deps, 202);

    expect(sendMessage).toHaveBeenCalledWith(101, { type: "live-session-takeover" });
  });

  it("旧标签页收到接管通知时，停止音画采集并收起伴看状态条", async () => {
    let audioStopped = false;
    let videoStopped = false;
    let liveState = "idle";
    const fakePort = new FakePort();

    const controller = createLiveChatController({
      connectPort: () => fakePort,
      requestOrigins: async () => ({ ok: true }),
      sendRuntimeMessage: makeRuntimeSender(() => ({
        ok: true,
        provider: { baseUrl: "https://api.moss.cn", model: "moss-1" }
      })),
      startAudioCapture: async () => ({
        setMuted: () => {},
        isMuted: () => false,
        stop: () => { audioStopped = true; },
        setShareVideoAudio: () => {},
        isSharingVideoAudio: () => true,
        getVideoAudioStatus: () => "已获取音轨",
        isMicVadActive: () => false,
        isVoiceRecentlyActive: () => true
      }),
      startVideoCapture: () => ({
        stop: () => { videoStopped = true; },
        configure: () => {}
      }),
      onStateChange: (state) => {
        liveState = state;
      }
    });

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");
    expect(liveState).toBe("connected");

    await controller.stop();

    expect(controller.getState()).toBe("idle");
    expect(liveState).toBe("idle");
    expect(audioStopped).toBe(true);
    expect(videoStopped).toBe(true);
  });

});

describe("04: 同一标签页内换片/分P会话隔离与底层连接保留", () => {
  it("换片/分P时保留 MOSS Live 连接并通过 context_update 刷新新视频上下文", async () => {
    const fakePort = new FakePort();
    let latestContext: MossLiveVideoContext = {
      kind: "video",
      url: "https://www.bilibili.com/video/BV1",
      bvid: "BV1",
      cid: "101",
      title: "第一片",
      pageIndex: 1,
      pageCount: 1,
      pageTitle: "",
      chapters: []
    };
    const contextNotifier: { trigger: (() => void) | null } = { trigger: null };

    const controller = createLiveChatController({
      connectPort: () => fakePort,
      requestOrigins: async () => ({ ok: true }),
      sendRuntimeMessage: makeRuntimeSender(() => ({
        ok: true,
        provider: { baseUrl: "https://api.moss.cn", model: "moss-1" }
      })),
      startAudioCapture: async () => ({
        setMuted: () => {},
        isMuted: () => false,
        stop: () => {},
        setShareVideoAudio: () => {},
        isSharingVideoAudio: () => true,
        getVideoAudioStatus: () => "已获取音轨",
        isMicVadActive: () => false,
        isVoiceRecentlyActive: () => true
      }),
      startVideoCapture: () => ({ stop: () => {}, configure: () => {} }),
      getVideoContext: () => latestContext,
      subscribeVideoContextChanges: (listener) => {
        contextNotifier.trigger = listener;
        return () => {};
      }
    });

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");

    latestContext = {
      kind: "video",
      url: "https://www.bilibili.com/video/BV2",
      bvid: "BV2",
      cid: "202",
      title: "第二片",
      pageIndex: 1,
      pageCount: 1,
      pageTitle: "",
      chapters: []
    };
    contextNotifier.trigger?.();

    expect(controller.getState()).toBe("connected");

    const lastMsg = fakePort.postedMessages.at(-1);
    expect(lastMsg).toEqual({
      action: "context_update",
      videoContext: latestContext
    });
  });

  it("换片时切换对话视图到新视频对应的本地对话历史，切换回原片时恢复原片历史", async () => {
    const storageMap = new Map<string, unknown>();
    const fakeStorage = createMemoryStorageArea(storageMap);

    let fetchPayload: AiContext & { signature: string } = {
      signature: "sig-v1",
      bvid: "BV1",
      cid: "101",
      title: "视频一",
      url: "https://www.bilibili.com/video/BV1"
    };

    const showStateMessage = vi.fn();
    const onContextChanged = vi.fn();
    const renderInitialState = vi.fn();
    const renderHistoryList = vi.fn();
    const renderSuggestions = vi.fn();

    const store = createConversationStore({
      loadContextState: async () => true,
      resolveAiConversationRef: async () => ({}),
      onConversationChanged: () => {},
      onStreamInterrupted: () => {},
      onContextNotice: () => {},
      storage: fakeStorage
    });

    const contextLoad = createContextLoad({
      fetchContext: async (): Promise<ContextFetchOutcome> => ({
        kind: "payload",
        tabUrl: fetchPayload.url ?? "",
        payload: fetchPayload
      }),
      renderHistoryList,
      renderInitialState,
      renderSuggestions,
      showStateMessage,
      onContextChanged,
      restoreLatest: () => store.restoreLatest(),
      isStreaming: () => false,
      hasPendingUserPrompt: () => false,
      isLiveActive: () => true
    });

    await contextLoad.loadContextState();
    expect(chatSessionState.currentContextKey).toBe("video:BV1|101");

    const conv1 = {
      id: "conv-video-1",
      title: "视频一的伴看对话",
      createdAt: 1000,
      updatedAt: 1000,
      contextKey: "video:BV1|101",
      messages: [
        { role: "user", content: "第一片讲了什么？" },
        { role: "assistant", content: "第一片讲了计算机基础。" }
      ]
    };
    const conversations = [conv1];
    storageMap.set("biliscript_ai_conversations_v1", conversations);
    await store.loadAll();
    await store.restoreLatest();
    expect(chatSessionState.currentConversationId).toBe("conv-video-1");

    fetchPayload = {
      signature: "sig-v2",
      bvid: "BV2",
      cid: "202",
      title: "视频二",
      url: "https://www.bilibili.com/video/BV2"
    };
    await contextLoad.loadContextState();

    expect(chatSessionState.currentContextKey).toBe("video:BV2|202");
    expect(onContextChanged).toHaveBeenCalledWith({ preserveInput: false });
    expect(renderInitialState).toHaveBeenCalled();
    expect(chatSessionState.currentConversationId).toBe("");

    const conv2 = {
      id: "conv-video-2",
      title: "视频二的对话",
      createdAt: 2000,
      updatedAt: 2000,
      contextKey: "video:BV2|202",
      messages: [
        { role: "user", content: "第二片讲了什么？" },
        { role: "assistant", content: "第二片讲了操作系统。" }
      ]
    };
    conversations.unshift(conv2);
    await store.loadAll();

    fetchPayload = {
      signature: "sig-v1",
      bvid: "BV1",
      cid: "101",
      title: "视频一",
      url: "https://www.bilibili.com/video/BV1"
    };
    await contextLoad.loadContextState();

    expect(chatSessionState.currentContextKey).toBe("video:BV1|101");
    expect(chatSessionState.currentConversationId).toBe("conv-video-1");
    expect(chatSessionState.chatHistory).toEqual(conv1.messages.map(item => ({ ...item, segmentId: "video:" + conv1.id })));
  });
});
