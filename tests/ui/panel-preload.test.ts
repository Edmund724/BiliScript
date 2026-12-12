import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

function clearPreloadGlobals(): void {
  const host = globalThis as Record<string, unknown>;
  delete host.__BILISCRIPT_CORE_READY__;
  delete host.__BILISCRIPT_SHARED_READY__;
  delete host.__BILISCRIPT_SUBTITLE_READY__;
  delete host.__BILISCRIPT_CHUNKS__;
  delete host.__BILISCRIPT_CHUNK_INFLIGHT__;
}

describe("ui/panel-preload: 按钮交互预注入 g-core + g-shared + g-subtitle + g-app", () => {
  beforeEach(() => {
    resetModuleState();
    clearPreloadGlobals();
    document.body.innerHTML = "";
    setLocationUrl(NORMAL_PAGE_URL);
  });

  afterEach(() => {
    clearPreloadGlobals();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("g-core 与 g-subtitle 已就绪时，pointerenter 与 focus 仅预注入 g-shared 与 g-app 并复用 inflight 去重", async () => {
    (globalThis as Record<string, unknown>).__BILISCRIPT_CORE_READY__ = true;
    (globalThis as Record<string, unknown>).__BILISCRIPT_SUBTITLE_READY__ = true;
    const sentChunkIds: string[] = [];
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(((
      message: { type?: string; chunkId?: string },
      callback?: (resp: unknown) => void
    ) => {
      if (message?.type === "content-chunk-load" && message.chunkId) {
        sentChunkIds.push(message.chunkId);
      }
      callback?.({ ok: true });
    }) as typeof chrome.runtime.sendMessage);

    const { bindPanelPreloadOnButton } = await import("../../apps/extension/src/ui/panel-preload.js");
    const button = document.createElement("button");
    document.body.appendChild(button);

    bindPanelPreloadOnButton(button);
    bindPanelPreloadOnButton(button);
    expect(sentChunkIds).toEqual([]);

    button.dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(sentChunkIds).toEqual(["g-shared", "g-app"]));

    button.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(sentChunkIds).toEqual(["g-shared", "g-app"]);
    expect(document.head.querySelectorAll('link[rel="modulepreload"]')).toHaveLength(0);
  });

  it("未就绪时先注入 g-core，再并行补齐 g-shared 与 g-subtitle 最后注入 g-app；失败清理 inflight 允许重试", async () => {
    const sentChunkIds: string[] = [];
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(((
      message: { type?: string; chunkId?: string },
      callback?: (resp: unknown) => void
    ) => {
      if (message?.type === "content-chunk-load" && message.chunkId) {
        sentChunkIds.push(message.chunkId);
        if (message.chunkId === "g-shared" && sentChunkIds.filter((id) => id === "g-shared").length === 1) {
          callback?.({ ok: false, error: "transient error" });
          return;
        }
      }
      callback?.({ ok: true });
    }) as typeof chrome.runtime.sendMessage);

    setLocationUrl("https://www.bilibili.com/");
    const mod = await import("../../apps/extension/src/ui/panel-preload.js");
    mod.preloadReaderPanelChunks();
    expect(sentChunkIds).toEqual([]);

    setLocationUrl(NORMAL_PAGE_URL);
    mod.preloadReaderPanelChunks();
    await vi.waitFor(() => expect(sentChunkIds).toEqual(["g-core", "g-shared", "g-subtitle"]));

    const host = globalThis as Record<string, unknown>;
    await vi.waitFor(() => {
      const inflight = host.__BILISCRIPT_CHUNK_INFLIGHT__ as Record<string, unknown>;
      expect(inflight["g-shared"]).toBeUndefined();
      expect(inflight["g-app"]).toBeUndefined();
    });

    mod.preloadReaderPanelChunks();
    await vi.waitFor(() =>
      expect(sentChunkIds).toEqual(["g-core", "g-shared", "g-subtitle", "g-shared", "g-app"])
    );

    (host.__BILISCRIPT_CHUNKS__ as Record<string, unknown>)["ui/ui-renderer.ts"] = {};
    mod.preloadReaderPanelChunks();
    await Promise.resolve();
    expect(sentChunkIds).toEqual(["g-core", "g-shared", "g-subtitle", "g-shared", "g-app"]);
  });
});
