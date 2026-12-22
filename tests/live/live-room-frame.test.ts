import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isLiveRoomPage, parseLiveRoomId } from "../../apps/extension/src/bilibili/video-id-shared.js";
import {
  createLiveRoomScriptRegistrar,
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
      js: ["entry/content-resident.iife.js"],
      runAt: "document_idle",
      allFrames: true,
      persistAcrossSessions: true
    });
  });

  it("仅在支持实时伴看且已授权时注册直播间脚本；未授权或撤销时注销；Firefox 短路", async () => {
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

    const firefoxRegistrar = createLiveRoomScriptRegistrar({
      supportsLive: () => false,
      permissions: { contains: vi.fn(async () => true) },
      scripting: { registerContentScripts, unregisterContentScripts, getRegisteredContentScripts }
    });
    expect(await firefoxRegistrar.sync()).toEqual({ supported: false, granted: false, registered: false });
    expect(registerContentScripts).not.toHaveBeenCalled();

    const registrar = createLiveRoomScriptRegistrar({
      supportsLive: () => true,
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
