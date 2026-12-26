import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isLiveRoomPage, parseLiveRoomId } from "../../apps/extension/src/bilibili/video-id-shared.js";
import {
  createLiveRoomScriptRegistrar,
  LIVE_ROOM_ENABLED,
  LIVE_ROOM_CONTENT_SCRIPT,
  LIVE_ROOM_ORIGIN_PATTERN,
  LIVE_ROOM_SCRIPT_ID
} from "../../apps/extension/src/live/live-room-script-registration.js";

const PLAYER_FRAME_URL = "https://live.bilibili.com/blanc/23612045?liteVersion=true";

describe("直播间内嵌播放器与按需内容脚本注册", () => {
  it("blanc 框架保留房间号，只在嵌入时作为直播间启动", () => {
    expect(parseLiveRoomId(PLAYER_FRAME_URL)).toBe("23612045");
    expect(isLiveRoomPage(PLAYER_FRAME_URL, true)).toBe(true);
    expect(isLiveRoomPage(PLAYER_FRAME_URL, false)).toBe(false);
  });

  it("manifest 直播页仅静态声明独立音量脚本，实时伴看脚本仍按权限动态注册进入同源框架", () => {
    const manifest = JSON.parse(readFileSync("apps/extension/public/manifest.json", "utf8")) as {
      content_scripts: { matches: string[]; js: string[]; all_frames: boolean; run_at: string }[];
    };
    const liveScripts = manifest.content_scripts.filter((entry) =>
      entry.matches.includes(LIVE_ROOM_ORIGIN_PATTERN)
    );
    const video = manifest.content_scripts.find((entry) => entry.matches.includes("https://www.bilibili.com/video/*"));
    expect(liveScripts).toEqual([
      {
        matches: [LIVE_ROOM_ORIGIN_PATTERN],
        js: ["entry/live-volume-boost.iife.js"],
        run_at: "document_idle",
        all_frames: true
      }
    ]);
    expect(liveScripts.some((entry) => entry.js.includes("entry/content-resident.iife.js"))).toBe(false);
    expect(video?.all_frames).toBe(false);
    expect(LIVE_ROOM_CONTENT_SCRIPT).toEqual({
      id: LIVE_ROOM_SCRIPT_ID,
      matches: [LIVE_ROOM_ORIGIN_PATTERN],
      js: ["entry/content-resident.iife.js", "entry/live-caption.iife.js"],
      runAt: "document_idle",
      allFrames: true,
      persistAcrossSessions: true
    });
  });

  it("全站授权不自动打开直播，单独关闭直播后仍保留全站权限", async () => {
    const state: Record<string, unknown> = {};
    const scripts = new Set<string>();
    const registrar = createLiveRoomScriptRegistrar({
      preferences: {
        get: async () => state,
        set: async items => { Object.assign(state, items); }
      },
      permissions: { contains: async () => true },
      scripting: {
        getRegisteredContentScripts: async () => Array.from(scripts, id => ({ id })),
        registerContentScripts: async entries => { entries.forEach(entry => scripts.add(entry.id)); },
        unregisterContentScripts: async filter => { filter?.ids?.forEach(id => scripts.delete(id)); }
      }
    });
    await registrar.sync();
    expect(scripts.size).toBe(0);
    state[LIVE_ROOM_ENABLED] = true;
    await registrar.sync();
    expect(scripts.has(LIVE_ROOM_SCRIPT_ID)).toBe(true);
    state[LIVE_ROOM_ENABLED] = false;
    await registrar.sync();
    expect(scripts.size).toBe(0);
  });

  it("直播间脚本仅在授权后注册，权限撤销时注销", async () => {
    let granted = false;
    const registered = new Map<string, chrome.scripting.RegisteredContentScript>();
    const addedListeners: Array<(perms: chrome.permissions.Permissions) => void> = [];
    const removedListeners: Array<(perms: chrome.permissions.Permissions) => void> = [];

    const registerContentScripts = vi.fn(async (scripts: chrome.scripting.RegisteredContentScript[]) => {
      for (const script of scripts) registered.set(script.id, script);
    });
    const updateContentScripts = vi.fn(async (scripts: chrome.scripting.RegisteredContentScript[]) => {
      for (const script of scripts) registered.set(script.id, script);
    });
    const unregisterContentScripts = vi.fn(async (filter?: { ids?: string[] }) => {
      for (const id of filter?.ids ?? []) registered.delete(id);
    });
    const getRegisteredContentScripts = vi.fn(async (filter?: { ids?: string[] }) => {
      const ids = filter?.ids ?? [...registered.keys()];
      return ids.filter((id) => registered.has(id)).map((id) => ({ id }));
    });

    const registrar = createLiveRoomScriptRegistrar({
      permissions: {
        contains: vi.fn(async () => granted),
        onAdded: { addListener: (fn) => addedListeners.push(fn) },
        onRemoved: { addListener: (fn) => removedListeners.push(fn) }
      },
      scripting: {
        registerContentScripts,
        updateContentScripts,
        unregisterContentScripts,
        getRegisteredContentScripts
      }
    });
    const onChanged = vi.fn();
    registrar.attachPermissionListeners(onChanged);

    expect(await registrar.sync()).toEqual({ supported: true, granted: false, registered: false });
    expect(registerContentScripts).not.toHaveBeenCalled();

    granted = true;
    addedListeners.forEach((fn) => fn({ origins: [LIVE_ROOM_ORIGIN_PATTERN] }));
    await vi.waitFor(() => expect(registerContentScripts).toHaveBeenCalledTimes(1));
    expect(registered.get(LIVE_ROOM_SCRIPT_ID)).toEqual(LIVE_ROOM_CONTENT_SCRIPT);
    expect(onChanged).toHaveBeenCalledTimes(1);

    expect(await registrar.sync()).toEqual({ supported: true, granted: true, registered: true });
    expect(updateContentScripts).toHaveBeenCalledTimes(1);

    granted = false;
    removedListeners.forEach((fn) => fn({ origins: [LIVE_ROOM_ORIGIN_PATTERN] }));
    await vi.waitFor(() => expect(unregisterContentScripts).toHaveBeenCalledWith({ ids: [LIVE_ROOM_SCRIPT_ID] }));
    expect(registered.has(LIVE_ROOM_SCRIPT_ID)).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
