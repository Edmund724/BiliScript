import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, setupEnvironment } from "../setup.js";
import { sendMessageToTab } from "../../apps/extension/src/shared/tab-utils.js";

vi.mock("../../apps/extension/src/shared/tab-utils.js", () => ({
  sendMessageToTab: vi.fn(async () => ({ ok: true })),
  waitForTabComplete: vi.fn(async () => true)
}));

const shellMocks = vi.hoisted(() => ({
  enterReaderShell: vi.fn(async () => {}),
  exitReaderShell: vi.fn(async () => {})
}));

const interpretMocks = vi.hoisted(() => ({
  togglePlayerSubtitleFromShortcut: vi.fn(async () => ({ ok: true as const, active: true }))
}));

vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => shellMocks)
}));

vi.mock("../../apps/extension/src/live/player-interpret.js", () => interpretMocks);

const VIDEO_URL = "https://www.bilibili.com/video/BV1cmd000001/?p=1&spm_id_from=333.1";
const VIDEO_READER_URL = "https://www.bilibili.com/video/BV1cmd000001/?p=1&biliscript_reader=1";

describe("manifest commands 声明", () => {
  it("apps/extension/public/manifest.json 注册 toggle-reader 且默认建议 Alt+B", () => {
    const manifestPath = resolve(process.cwd(), "apps", "extension", "public", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(manifest.commands?.["toggle-reader"]).toBeDefined();
    expect(manifest.commands["toggle-reader"].suggested_key?.default).toBe("Alt+B");
    expect(manifest.commands["toggle-reader"].description).toBeTruthy();
  });

  it("apps/extension/public/manifest.json 注册 generate-overview 且默认建议 Alt+G", () => {
    const manifestPath = resolve(process.cwd(), "apps", "extension", "public", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(manifest.commands?.["generate-overview"]).toBeDefined();
    expect(manifest.commands["generate-overview"].suggested_key?.default).toBe("Alt+G");
    expect(manifest.commands["generate-overview"].description).toBeTruthy();
  });

  it("apps/extension/public/manifest.json 注册 toggle-player-subtitles 且默认建议 Alt+C", () => {
    const manifestPath = resolve(process.cwd(), "apps", "extension", "public", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(manifest.commands?.["toggle-player-subtitles"]).toBeDefined();
    expect(manifest.commands["toggle-player-subtitles"].suggested_key?.default).toBe("Alt+C");
    expect(manifest.commands["toggle-player-subtitles"].description).toBeTruthy();
  });
});

describe("SW 端 chrome.commands.onCommand 接线冒烟", () => {
  let onCommandListener: (command: string, tab?: chrome.tabs.Tab) => void;
  const onCommandAddListener = vi.fn();

  beforeAll(async () => {
    setupEnvironment();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        lastError: null,
        getURL: (p: string) => `chrome-extension://test/${p}`,
        sendMessage: vi.fn(),
        getManifest: () => ({ version: "9.9.9" }),
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() }
      },
      tabs: {
        ...globalThis.chrome.tabs,
        onUpdated: { addListener: vi.fn() },
        query: vi.fn(async () => [{ id: 12, url: VIDEO_URL }])
      },
      action: {
        ...globalThis.chrome.action,
        onClicked: { addListener: vi.fn() },
        setBadgeText: vi.fn(async () => {}),
        setBadgeBackgroundColor: vi.fn(async () => {}),
        setTitle: vi.fn(async () => {})
      },
      commands: {
        ...globalThis.chrome.commands,
        onCommand: { addListener: onCommandAddListener },
        getAll: vi.fn(async () => [
          { name: "toggle-reader", shortcut: "Alt+B" },
          { name: "generate-overview", shortcut: "Alt+G" }
        ])
      },
      scripting: { executeScript: vi.fn(async () => []) },
      storage: {
        ...globalThis.chrome.storage,
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
      }
    });
    await import("../../apps/extension/src/entry/background.js");
    onCommandListener = onCommandAddListener.mock.calls[0]?.[0] as typeof onCommandListener;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.mocked(sendMessageToTab).mockClear();
    vi.mocked(sendMessageToTab).mockImplementation(async () => ({ ok: true }));
  });

  it("background.ts 将 onCommand 接到 orchestrator.handleCommand 并派发 reader-toggle 与 toggle-player-subtitles", async () => {
    onCommandListener("toggle-reader", { id: 12, url: VIDEO_URL } as chrome.tabs.Tab);

    await vi.waitFor(() => expect(sendMessageToTab).toHaveBeenCalledTimes(1));
    expect(sendMessageToTab).toHaveBeenCalledWith(12, {
      type: "reader-toggle",
      readerUrl: VIDEO_READER_URL
    });

    vi.mocked(sendMessageToTab).mockClear();
    onCommandListener("toggle-player-subtitles", {
      id: 15,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    } as chrome.tabs.Tab);

    await vi.waitFor(() => expect(sendMessageToTab).toHaveBeenCalledTimes(1));
    expect(sendMessageToTab).toHaveBeenCalledWith(15, {
      type: "toggle-player-subtitles"
    });
  });
});

describe("content 端 reader-toggle 处理器：开/关双向切换", () => {
  beforeEach(() => {
    resetModuleState();
    shellMocks.enterReaderShell.mockClear();
    shellMocks.exitReaderShell.mockClear();
  });

  it("侧边栏未展开时调用 enterReaderShell，已展开时调用 exitReaderShell", async () => {
    const { transitionReaderShell } = await import("@biliscript/reader/state/page-state");
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");

    transitionReaderShell("closed");
    const openResp = await new Promise<Record<string, unknown>>((resolve) => {
      dispatchContentScriptMessage(
        { type: "reader-toggle", readerUrl: VIDEO_READER_URL },
        (resp) => resolve(resp as Record<string, unknown>)
      );
    });
    expect(openResp).toEqual({ ok: true, open: true });
    expect(shellMocks.enterReaderShell).toHaveBeenCalledWith({
      readerUrl: VIDEO_READER_URL,
      intent: "open"
    });

    transitionReaderShell("open");
    const closeResp = await new Promise<Record<string, unknown>>((resolve) => {
      dispatchContentScriptMessage(
        { type: "reader-toggle", readerUrl: VIDEO_READER_URL },
        (resp) => resolve(resp as Record<string, unknown>)
      );
    });
    expect(closeResp).toEqual({ ok: true, open: false });
    expect(shellMocks.exitReaderShell).toHaveBeenCalledTimes(1);
  });

  it("收到 reader-enter(overview.manual=true) 时以 intent=overview 进入侧边栏", async () => {
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");

    const resp = await new Promise<Record<string, unknown>>((resolve) => {
      dispatchContentScriptMessage(
        { type: "reader-enter", readerUrl: VIDEO_READER_URL, overview: { manual: true } },
        (r) => resolve(r as Record<string, unknown>)
      );
    });
    expect(resp).toEqual({ ok: true });
    expect(shellMocks.enterReaderShell).toHaveBeenCalledWith({
      readerUrl: VIDEO_READER_URL,
      intent: "overview",
      prompt: undefined,
      chatMode: undefined,
      chatTurnKind: undefined
    });
  });

  it("收到 toggle-player-subtitles 时调用 togglePlayerSubtitleFromShortcut", async () => {
    interpretMocks.togglePlayerSubtitleFromShortcut.mockClear();
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");

    const resp = await new Promise<Record<string, unknown>>((resolve) => {
      dispatchContentScriptMessage(
        { type: "toggle-player-subtitles" },
        (r) => resolve(r as Record<string, unknown>)
      );
    });
    expect(resp).toEqual({ ok: true, active: true });
    expect(interpretMocks.togglePlayerSubtitleFromShortcut).toHaveBeenCalledTimes(1);
  });
});
