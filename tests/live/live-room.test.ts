// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { isLiveRoomPage, parseLiveRoomId } from "../../apps/extension/src/bilibili/video-id-shared.js";
import {
  buildMinimalSessionUpdatePayload,
  buildVideoInstructions,
  toolCallVideoIdentity,
  type MossLiveVideoContext
} from "../../apps/extension/src/live/moss-live-protocol.js";
import { buildGeminiSetupTools } from "../../apps/extension/src/live/offscreen-gemini-live-client.js";
import { buildPlayerLiveQuickActionIconSvg } from "../../packages/reader/src/ui/icons.js";
import {
  createLiveRoomBridge,
  startLiveRoomCompanion,
  stopLiveRoomCompanion
} from "../../apps/extension/src/live/live-room-entry.js";

const ROOM_URL = "https://live.bilibili.com/21452505?broadcast_type=0";

describe("parseLiveRoomId / isLiveRoomPage", () => {
  it("只认 live.bilibili.com/<数字房间号>", () => {
    expect(parseLiveRoomId("https://live.bilibili.com/21452505")).toBe("21452505");
    expect(parseLiveRoomId("https://live.bilibili.com/21452505/")).toBe("21452505");
    expect(parseLiveRoomId(ROOM_URL)).toBe("21452505");
  });

  it("排除嵌入页、活动页、首页与其他域名", () => {
    expect(isLiveRoomPage("https://live.bilibili.com/blanc/21452505")).toBe(false);
    expect(isLiveRoomPage("https://live.bilibili.com/")).toBe(false);
    expect(isLiveRoomPage("https://live.bilibili.com/p/eden/area-tags")).toBe(false);
    expect(isLiveRoomPage("https://www.bilibili.com/21452505")).toBe(false);
    expect(isLiveRoomPage("not a url")).toBe(false);
  });
});

describe("createLiveRoomBridge", () => {
  it("以房间号为身份投影上下文，标题与主播名取注入值", () => {
    const bridge = createLiveRoomBridge({
      getUrl: () => ROOM_URL,
      getTitle: () => "深夜杂谈",
      getAnchorName: () => "某主播"
    });
    expect(bridge.getVideoContext()).toEqual({
      kind: "live-room",
      url: ROOM_URL,
      roomId: "21452505",
      title: "深夜杂谈",
      anchorName: "某主播"
    });
  });

  it("非直播间页面没有上下文", () => {
    const bridge = createLiveRoomBridge({ getUrl: () => "https://live.bilibili.com/" });
    expect(bridge.getVideoContext()).toBeNull();
  });

  it("页面工具一律拒绝执行", async () => {
    const bridge = createLiveRoomBridge({ getUrl: () => ROOM_URL });
    await expect(
      bridge.executeTool({ callId: "c1", name: "search_video_subtitles", arguments: "{}" })
    ).rejects.toThrow("直播间不支持页面工具：search_video_subtitles");
  });
});

describe("直播间提示词与工具声明", () => {
  const room = {
    kind: "live-room" as const,
    url: ROOM_URL,
    roomId: "21452505",
    title: "深夜杂谈",
    anchorName: "某主播"
  };

  it("提示词带房间标题与主播名，不含字幕/概览/跳转教学", () => {
    const text = buildVideoInstructions(room);
    expect(text).toContain("直播间");
    expect(text).toContain("突然被压低");
    expect(text).toContain("当前直播间：深夜杂谈");
    expect(text).toContain("主播：某主播");
    expect(text).not.toContain("search_video_subtitles");
    expect(text).not.toContain("BV：");
  });

  it("没有主播名时不写主播行", () => {
    expect(buildVideoInstructions({ ...room, anchorName: "" })).not.toContain("主播：");
  });

  it("session.update 载荷接受直播间上下文", () => {
    const payload = buildMinimalSessionUpdatePayload(room);
    expect(payload.session.instructions).toBe(buildVideoInstructions(room));
  });

  it("工具调用的视频身份：直播间与空上下文为 null，视频页保持三元组", () => {
    const video: MossLiveVideoContext = {
      kind: "video",
      url: "https://www.bilibili.com/video/BV1xx",
      bvid: "BV1xx",
      cid: "7",
      title: "t",
      pageIndex: 2,
      pageCount: 3,
      pageTitle: "",
      chapters: []
    };
    expect(toolCallVideoIdentity(room)).toBeNull();
    expect(toolCallVideoIdentity(null)).toBeNull();
    expect(toolCallVideoIdentity(video)).toEqual({ bvid: "BV1xx", cid: "7", pageIndex: 2 });
  });

  it("直播间只声明联网搜索（按 Gemini 模型门控 NON_BLOCKING），绝不声明点播控制工具并安全拦截执行", async () => {
    for (const model of [
      "gemini-3.8-live",
      "gemini-3.8-live-extended-thinking",
      "gemini-3.1-flash-live-preview"
    ]) {
      const roomTools = JSON.stringify(buildGeminiSetupTools(false, room, model));
      expect(roomTools).toContain("web_search");
      expect(roomTools).not.toContain("get_subtitles_around_time");
      expect(roomTools).not.toContain("control_bilibili_player");
      expect(roomTools).not.toContain("seekBy");
    }
    expect(JSON.stringify(buildGeminiSetupTools(true, room))).toBe(JSON.stringify([{ googleSearch: {} }]));
    expect(JSON.stringify(buildGeminiSetupTools(false, null))).toContain("get_subtitles_around_time");

    const bridge = createLiveRoomBridge({ getUrl: () => ROOM_URL });
    await expect(
      bridge.executeTool({ callId: "room-seek", name: "control_bilibili_player", arguments: { command: "seek", time: 10 } })
    ).rejects.toThrow("直播间不支持页面工具：control_bilibili_player");
  });
});

describe("直播间伴看开关按钮", () => {
  async function seedReadyLiveCredential(): Promise<void> {
    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-room", type: "moss-live", enabled: true }]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "moss-room": "sk-room-valid" }
    });
  }

  it("未配妥实时伴看凭证时直播间不挂载伴看按钮，保存密钥后热挂载，清空后即时卸载", async () => {
    await chrome.storage.sync.set({ liveProviders: [] });
    await chrome.storage.local.set({ liveProviderKeys: {} });

    const host = document.createElement("div");
    host.id = "live-player";
    const controller = document.createElement("div");
    controller.className = "live-web-player-controller";
    const rightArea = document.createElement("div");
    rightArea.className = "right-area";
    const controls = document.createElement("div");
    controls.className = "ext-nodes";
    rightArea.appendChild(controls);
    controller.appendChild(rightArea);
    host.appendChild(controller);
    document.body.appendChild(host);

    await startLiveRoomCompanion();
    expect(host.querySelector(".biliscript-live-room-toggle")).toBeNull();

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;

    await seedReadyLiveCredential();
    storageListener({ liveProviderKeys: { newValue: { "moss-room": "sk-room-valid" } } }, "local");
    await vi.waitFor(() => {
      expect(host.querySelector(".biliscript-live-room-toggle")).not.toBeNull();
    });

    await chrome.storage.local.set({ liveProviderKeys: {} });
    storageListener({ liveProviderKeys: { newValue: {} } }, "local");
    await vi.waitFor(() => {
      expect(host.querySelector(".biliscript-live-room-toggle")).toBeNull();
    });

    stopLiveRoomCompanion();
    host.remove();
  });

  it("挂载到现行直播控制栏扩展位，复用伴看图标与无障碍标签", async () => {
    await seedReadyLiveCredential();
    const host = document.createElement("div");
    host.id = "live-player";
    const controller = document.createElement("div");
    controller.className = "live-web-player-controller";
    const rightArea = document.createElement("div");
    rightArea.className = "right-area";
    const controls = document.createElement("div");
    controls.className = "ext-nodes";
    rightArea.appendChild(controls);
    controller.appendChild(rightArea);
    host.appendChild(controller);
    document.body.appendChild(host);

    await startLiveRoomCompanion();

    const btn = host.querySelector<HTMLButtonElement>(".biliscript-live-room-toggle");
    expect(btn).not.toBeNull();
    expect(btn?.parentElement).toBe(controls);
    expect(btn?.innerHTML).toBe(buildPlayerLiveQuickActionIconSvg());
    expect(btn?.getAttribute("aria-label")).toBe("实时伴看");
    expect(btn?.getAttribute("data-tooltip")).toBe("实时伴看");
    expect(btn?.title).toBe("实时伴看");

    btn?.dispatchEvent(new MouseEvent("mouseenter"));
    expect(btn?.hasAttribute("title")).toBe(false);
    btn?.dispatchEvent(new MouseEvent("mouseleave"));
    expect(btn?.title).toBe("实时伴看");

    btn?.remove();
    expect(host.querySelector(".biliscript-live-room-toggle")).toBeNull();
    const sibling = document.createElement("span");
    controls.appendChild(sibling);
    await Promise.resolve();
    expect(host.querySelector(".biliscript-live-room-toggle")?.parentElement).toBe(controls);

    stopLiveRoomCompanion();
    host.remove();
  });

  it("enablePlayerLiveQuickAction 关闭时直播间不挂载伴看按钮，storage 变更即时移除与恢复", async () => {
    await seedReadyLiveCredential();
    const host = document.createElement("div");
    host.id = "live-player";
    const controllerBar = document.createElement("div");
    controllerBar.className = "live-web-player-controller";
    const rightArea = document.createElement("div");
    rightArea.className = "right-area";
    const controls = document.createElement("div");
    controls.className = "ext-nodes";
    rightArea.appendChild(controls);
    controllerBar.appendChild(rightArea);
    host.appendChild(controllerBar);
    document.body.appendChild(host);

    let settingEnabled = false;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((rawMessage: unknown, callback?: (resp: unknown) => void) => {
      const message = rawMessage as { type?: string } | null;
      if (message?.type === "get-settings") {
        callback?.({ ok: true, settings: { enablePlayerLiveQuickAction: settingEnabled } });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    await startLiveRoomCompanion();
    expect(host.querySelector(".biliscript-live-room-toggle")).toBeNull();
    stopLiveRoomCompanion();

    settingEnabled = true;
    await startLiveRoomCompanion();
    expect(host.querySelector(".biliscript-live-room-toggle")).not.toBeNull();

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue: unknown }>,
      areaName: string
    ) => void;
    storageListener({ enablePlayerLiveQuickAction: { newValue: false } }, "sync");
    expect(host.querySelector(".biliscript-live-room-toggle")).toBeNull();

    storageListener({ enablePlayerLiveQuickAction: { newValue: true } }, "sync");
    expect(host.querySelector(".biliscript-live-room-toggle")).not.toBeNull();

    stopLiveRoomCompanion();
    host.remove();
  });

  it("直播间伴看开关 250ms 防连点节流，且 aria-label 与 data-tooltip 随连接状态同步", async () => {
    await seedReadyLiveCredential();
    vi.useFakeTimers();
    try {
      const host = document.createElement("div");
      host.id = "live-player";
      const controllerBar = document.createElement("div");
      controllerBar.className = "live-web-player-controller";
      const rightArea = document.createElement("div");
      rightArea.className = "right-area";
      const controls = document.createElement("div");
      controls.className = "ext-nodes";
      rightArea.appendChild(controls);
      controllerBar.appendChild(rightArea);
      host.appendChild(controllerBar);
      document.body.appendChild(host);

      const originalSendMessage = chrome.runtime.sendMessage;
      vi.mocked(chrome.runtime.sendMessage).mockImplementation((rawMessage: unknown, callback?: (resp: unknown) => void) => {
        const message = rawMessage as { type?: string } | null;
        if (message?.type === "live-session-prepare") {
          return undefined;
        }
        callback?.({ ok: true });
        return undefined;
      });
      vi.stubGlobal("chrome", {
        ...chrome,
        permissions: {
          request: vi.fn(async () => true)
        }
      });

      await startLiveRoomCompanion();
      const btn = host.querySelector<HTMLButtonElement>(".biliscript-live-room-toggle")!;
      expect(btn.getAttribute("aria-label")).toBe("实时伴看");
      expect(btn.getAttribute("data-tooltip")).toBe("实时伴看");

      btn.click();
      btn.click();
      await Promise.resolve();
      expect(btn.getAttribute("aria-label")).toBe("正在连接伴看，点击取消");
      expect(btn.getAttribute("data-tooltip")).toBe("正在连接伴看，点击取消");

      vi.advanceTimersByTime(260);
      btn.click();
      await Promise.resolve();
      expect(btn.getAttribute("aria-label")).toBe("实时伴看");
      expect(btn.getAttribute("data-tooltip")).toBe("实时伴看");

      chrome.runtime.sendMessage = originalSendMessage;
      stopLiveRoomCompanion();
      host.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
