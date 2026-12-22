// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.doUnmock("../../apps/extension/src/reader/lazy-shell.js");
  vi.restoreAllMocks();
});

describe("视频页伴看设置入口", () => {
  it("打开文摘面板并把 Gemini Key 定位目标交给阅读壳", async () => {
    const enterReaderShell = vi.fn(async () => {});
    vi.doMock("../../apps/extension/src/reader/lazy-shell.js", () => ({
      ensureReaderShell: async () => ({ enterReaderShell })
    }));
    const session = await import("../../apps/extension/src/live/live-companion-session.js");

    await session.openLiveCompanionSettings("gemini-key");

    expect(enterReaderShell).toHaveBeenCalledWith({
      readerUrl: "",
      intent: "open",
      settingsTarget: "gemini-key"
    });
  });

  it("直播字幕切换平台目标 asr-settings 交给阅读壳", async () => {
    const enterReaderShell = vi.fn(async () => {});
    vi.doMock("../../apps/extension/src/reader/lazy-shell.js", () => ({
      ensureReaderShell: async () => ({ enterReaderShell })
    }));
    const session = await import("../../apps/extension/src/live/live-companion-session.js");

    await session.openLiveCompanionSettings("asr-settings");

    expect(enterReaderShell).toHaveBeenCalledWith({
      readerUrl: "",
      intent: "open",
      settingsTarget: "asr-settings"
    });
  });

  it("浏览器全屏中先退出全屏，再打开可见的阅读设置", async () => {
    const fullscreenHost = document.createElement("div");
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: fullscreenHost });
    const exitFullscreen = vi.fn(async () => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFullscreen });
    const enterReaderShell = vi.fn(async () => {});
    vi.doMock("../../apps/extension/src/reader/lazy-shell.js", () => ({
      ensureReaderShell: async () => ({ enterReaderShell })
    }));
    const session = await import("../../apps/extension/src/live/live-companion-session.js");

    await session.openLiveCompanionSettings("live");

    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(enterReaderShell).toHaveBeenCalledWith({
      readerUrl: "",
      intent: "open",
      settingsTarget: "live"
    });
    expect(exitFullscreen.mock.invocationCallOrder[0]).toBeLessThan(enterReaderShell.mock.invocationCallOrder[0]);
  });

  it("网页全屏中先点击退出网页全屏按钮，再打开阅读设置", async () => {
    const player = document.createElement("div");
    player.className = "bpx-player-container";
    player.setAttribute("data-screen", "web");
    const webBtn = document.createElement("button");
    webBtn.className = "bpx-player-ctrl-web";
    const clicked: string[] = [];
    webBtn.addEventListener("click", () => {
      clicked.push("web-exit");
      player.setAttribute("data-screen", "normal");
    });
    player.appendChild(webBtn);
    document.body.appendChild(player);

    const enterReaderShell = vi.fn(async () => {
      clicked.push("enter-shell");
    });
    vi.doMock("../../apps/extension/src/reader/lazy-shell.js", () => ({
      ensureReaderShell: async () => ({ enterReaderShell })
    }));
    const session = await import("../../apps/extension/src/live/live-companion-session.js");

    await session.openLiveCompanionSettings("live");

    expect(clicked).toEqual(["web-exit", "enter-shell"]);
    expect(enterReaderShell).toHaveBeenCalledWith({
      readerUrl: "",
      intent: "open",
      settingsTarget: "live"
    });
  });
});
