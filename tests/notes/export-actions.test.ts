// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { createDetachedRealm, type DetachedRealm } from "../helpers/detached-realm.js";

let realm: DetachedRealm | null = null;

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
});

afterEach(() => {
  realm?.close();
  realm = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("notes/export-actions 与 subtitle/ui 独立窗口导出路由", () => {
  it("独立窗口聚焦时，笔记复制/下载与 Obsidian URI 触发走活跃宿主文档与窗口", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      title: string;
      bvid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.title = "测试视频";
    clip.bvid = "BV1detached";
    clip.currentUrl = "https://www.bilibili.com/video/BV1detached";
    clip.subtitleBody = [{ from: 0, to: 5, content: "第一句字幕" }];

    const openerClipboard = vi.fn().mockRejectedValue(new Error("Document is not focused"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: openerClipboard },
      configurable: true,
    });

    const createObjectURL = vi.fn(() => "blob:detached-note");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };
    const detachedAppendSpy = vi.spyOn(realm.doc.body, "appendChild");
    const openerAppendSpy = vi.spyOn(document.body, "appendChild");
    const clickSpy = vi.spyOn((realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    activeHost.setActiveReaderHost(realm.doc, realm.win);

    expect(await exportActions.copyCurrentVideoNote()).toBe(true);
    expect(realm.clipboardWriteText).toHaveBeenCalledTimes(1);
    expect(openerClipboard).not.toHaveBeenCalled();

    const dlRes = await exportActions.dispatchNoteExport({ target: "download" });
    expect(dlRes.ok).toBe(true);
    expect(dlRes.target).toBe("download");
    expect(dlRes.method).toBe("blob-download");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:detached-note");
    expect(detachedAppendSpy).toHaveBeenCalledTimes(1);
    expect(openerAppendSpy).not.toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const obRes = await exportActions.dispatchNoteExport({ target: "obsidian" });
    expect(obRes.ok).toBe(true);
    expect(obRes.target).toBe("obsidian");
    expect(detachedAppendSpy).toHaveBeenCalledTimes(2);
    expect(openerAppendSpy).not.toHaveBeenCalled();
  });

  it("独立窗口聚焦时，字幕复制与下载走活跃宿主剪贴板与文档", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const subtitleUi = await import("../../apps/extension/src/subtitle/ui.js");

    const clip = coreState.state.clip as unknown as {
      title: string;
      bvid: string;
      selectedSubtitleLang: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.title = "字幕导出测试";
    clip.bvid = "BV1detached";
    clip.selectedSubtitleLang = "zh-CN";
    clip.subtitleBody = [{ from: 1, to: 3, content: "你好世界" }];

    const createObjectURL = vi.fn(() => "blob:detached-sub");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };
    const detachedAppendSpy = vi.spyOn(realm.doc.body, "appendChild");
    const openerAppendSpy = vi.spyOn(document.body, "appendChild");
    vi.spyOn((realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    activeHost.setActiveReaderHost(realm.doc, realm.win);

    expect(await subtitleUi.copySubtitleTranscript()).toBe(true);
    expect(realm.clipboardWriteText).toHaveBeenCalledTimes(1);

    expect(await subtitleUi.downloadSubtitle({ format: "srt" })).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:detached-sub");
    expect(detachedAppendSpy).toHaveBeenCalledTimes(1);
    expect(openerAppendSpy).not.toHaveBeenCalled();
  });
});

describe("notes/export-actions dispatchNoteExport 统一导出路由器", () => {
  it("obsidian 模式下剥离 think 块、执行关键帧钩子、重写深链并支持超长剪贴板回退", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      cid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "Obsidian 路由测试";
    clip.bvid = "BV1obroute01";
    clip.cid = "778899";
    clip.currentUrl = "https://www.bilibili.com/video/BV1obroute01/?p=2";
    clip.subtitleBody = [{ from: 10, to: 15, content: "内容" }];

    const sendMessage = vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
      if (msg.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            ...DEFAULT_SETTINGS,
            noteExportTarget: "obsidian",
            obsidianVaultName: "Notes",
            obsidianFolder: "Videos",
            noteIncludeKeyframes: true
          }
        });
        return;
      }
      callback?.({ ok: true });
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        lastError: null
      }
    });

    const clickedHrefs: string[] = [];
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(function (this: HTMLAnchorElement) {
      clickedHrefs.push(this.href);
    });
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const seenContexts: Array<{ includeKeyframes: boolean }> = [];
    const resolveKeyframes = vi.fn(async (md: string, ctx: { includeKeyframes: boolean }) => {
      seenContexts.push({ includeKeyframes: ctx.includeKeyframes });
      return md.replace(
        "{{frame:02:25 | 架构图}}",
        "*▲ [02:25](https://www.bilibili.com/video/BV1obroute01/?p=2&t=145) 架构图*"
      );
    });

    const res = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "<think>内部推理</think>\n核心结论见 [02:25]。\n\n{{frame:02:25 | 架构图}}",
      resolveKeyframes
    });

    expect(res.ok).toBe(true);
    expect(res.target).toBe("obsidian");
    expect(res.method).toBe("obsidian");
    expect(res.usedClipboardFallback).toBe(false);
    expect(resolveKeyframes).toHaveBeenCalledTimes(1);
    expect(seenContexts[0]?.includeKeyframes).toBe(false);
    expect(res.markdown).not.toContain("内部推理");
    expect(res.markdown).not.toContain("{{frame:");
    expect(res.markdown).not.toContain("data:image/");
    expect(res.markdown).toContain(
      "*▲ [02:25](https://www.bilibili.com/video/BV1obroute01/?p=2&t=145) 架构图*"
    );
    expect(res.markdown).toContain("[02:25](https://www.bilibili.com/video/BV1obroute01/?p=2&t=145)");
    expect(clickedHrefs[0]).toContain("obsidian://new?vault=Notes");

    const longRes = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "超长视频笔记段落。".repeat(600)
    });
    expect(longRes.ok).toBe(true);
    expect(longRes.method).toBe("obsidian-clipboard");
    expect(longRes.usedClipboardFallback).toBe(true);
    expect(realm.clipboardWriteText).toHaveBeenCalledTimes(1);
    expect(clickedHrefs[1]).toContain("clipboard=true");
  });

  it("download 模式携带子目录或 autoTrigger 时优先走后台 download-note-artifact，未授权时无缝回退活跃宿主 Blob 下载", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "youtube";
    clip.title = "YouTube 落盘测试";
    clip.bvid = "_a-B1234567";
    clip.currentUrl = "https://www.youtube.com/watch?v=_a-B1234567";
    clip.subtitleBody = [{ from: 95, to: 100, content: "hello" }];

    let downloadResponse: Record<string, unknown> = { ok: true, downloadId: 42 };
    const sentMessages: Array<{ type: string; subdir?: string; markdown?: string; fileName?: string }> = [];
    const sendMessage = vi.fn(
      (
        msg: { type: string; subdir?: string; markdown?: string; fileName?: string },
        callback?: (res: unknown) => void
      ) => {
        sentMessages.push(msg);
        if (msg.type === "get-settings") {
          callback?.({
            ok: true,
            settings: {
              ...DEFAULT_SETTINGS,
              noteExportTarget: "download",
              noteDownloadSubdir: "BiliScript/Notes"
            }
          });
          return;
        }
        if (msg.type === "download-note-artifact") {
          callback?.(downloadResponse);
          return;
        }
        callback?.({ ok: true });
      }
    );
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        lastError: null
      }
    });

    const createObjectURL = vi.fn(() => "blob:detached-fallback");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };
    const detachedAppendSpy = vi.spyOn(realm.doc.body, "appendChild");
    const openerAppendSpy = vi.spyOn(document.body, "appendChild");
    const clickSpy = vi
      .spyOn(
        (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
        "click"
      )
      .mockImplementation(() => {});
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const bgOk = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "要点在 [01:35]。",
      autoTrigger: true
    });
    expect(bgOk).toMatchObject({
      ok: true,
      target: "download",
      method: "background-download",
      downloadId: 42
    });
    const dlMsg = sentMessages.find((m) => m.type === "download-note-artifact");
    expect(dlMsg?.subdir).toBe("BiliScript/Notes");
    expect(dlMsg?.markdown).toContain("[01:35](https://www.youtube.com/watch?v=_a-B1234567&t=95s)");
    expect(createObjectURL).not.toHaveBeenCalled();

    downloadResponse = { ok: false, fallbackRequired: true, error: "downloads permission not granted" };
    const fallbackRes = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "权限未授予回退 [01:35]。",
      autoTrigger: true
    });
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.target).toBe("download");
    expect(fallbackRes.method).toBe("blob-download");
    expect(fallbackRes.usedBlobFallback).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:detached-fallback");
    expect(detachedAppendSpy).toHaveBeenCalledTimes(1);
    expect(openerAppendSpy).not.toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalledTimes(1);

    downloadResponse = { ok: false, fallbackRequired: false, error: "磁盘写入失败" };
    const realErrorRes = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "真实下载错误不应静默回退 [01:35]。",
      autoTrigger: true
    });
    expect(realErrorRes).toMatchObject({
      ok: false,
      target: "download",
      method: "background-download",
      error: "磁盘写入失败"
    });
    expect(realErrorRes.usedBlobFallback).toBeUndefined();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    downloadResponse = { ok: false };
    const defaultErrorRes = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "无 fallbackRequired 默认报错 [01:35]。",
      autoTrigger: true
    });
    expect(defaultErrorRes).toMatchObject({
      ok: false,
      target: "download",
      method: "background-download",
      error: "下载失败"
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("dispatchNoteExport 支持 options.target 显式覆盖默认导出目标", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "显式目标覆盖测试";
    clip.bvid = "BV1override1";
    clip.currentUrl = "https://www.bilibili.com/video/BV1override1/";
    clip.subtitleBody = [{ from: 15, to: 20, content: "内容" }];

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          if (msg.type === "get-settings") {
            callback?.({
              ok: true,
              settings: {
                ...DEFAULT_SETTINGS,
                noteExportTarget: "download",
                obsidianVaultName: "VaultA",
                obsidianFolder: "Inbox",
                noteDownloadSubdir: "SubNotes"
              }
            });
            return;
          }
          if (msg.type === "download-note-artifact") {
            callback?.({ ok: true, downloadId: 77 });
            return;
          }
          callback?.({ ok: true });
        }),
        lastError: null
      }
    });

    const clickedHrefs: string[] = [];
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(function (this: HTMLAnchorElement) {
      clickedHrefs.push(this.href);
    });
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const obRes = await exportActions.dispatchNoteExport({
      target: "obsidian",
      aiNoteMarkdown: "切到 Obsidian [00:15]"
    });
    expect(obRes.ok).toBe(true);
    expect(obRes.target).toBe("obsidian");
    expect(obRes.method).toBe("obsidian");
    expect(clickedHrefs[0]).toContain("obsidian://new?vault=VaultA");

    const dlRes = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "切到下载 [00:15]"
    });
    expect(dlRes).toMatchObject({
      ok: true,
      target: "download",
      method: "background-download",
      downloadId: 77
    });
  });

  it("download 模式无子目录且非 autoTrigger 时直接走活跃宿主 Blob 下载不调用后台通道", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "零权限直下测试";
    clip.bvid = "BV1direct001";
    clip.currentUrl = "https://www.bilibili.com/video/BV1direct001/";
    clip.subtitleBody = [{ from: 12, to: 16, content: "字幕" }];

    const sentTypes: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          sentTypes.push(msg.type);
          if (msg.type === "get-settings") {
            callback?.({
              ok: true,
              settings: {
                ...DEFAULT_SETTINGS,
                noteExportTarget: "download",
                noteDownloadSubdir: ""
              }
            });
            return;
          }
          callback?.({ ok: true });
        }),
        lastError: null
      }
    });

    const createObjectURL = vi.fn(() => "blob:direct-note");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(() => {});
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const directRes = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "直接下载 [00:12]。"
    });
    expect(directRes.ok).toBe(true);
    expect(directRes.method).toBe("blob-download");
    expect(directRes.usedBlobFallback).toBe(false);
    expect(sentTypes.filter((type) => type !== "subtitle-cache")).toEqual(["get-settings"]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:direct-note");
  });

  it("关键帧截图仅在下载本地 .md 时内嵌，Obsidian（含自动导出）与复制笔记统一转为无图深链时刻行", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const {
      clearTurnCapturedFrameCache,
      setLatestCapturedFrames
    } = await import("../../apps/extension/src/notes/turn-frame-cache.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");
    clearTurnCapturedFrameCache();

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      cid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "关键帧单文件导出测试";
    clip.bvid = "BV1kfexport1";
    clip.cid = "889900";
    clip.currentUrl = "https://www.bilibili.com/video/BV1kfexport1/?p=3";
    clip.subtitleBody = [{ from: 195, to: 200, content: "核心架构" }];

    let includeKeyframesSetting = true;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          callback?.(
            msg.type === "get-settings"
              ? {
                  ok: true,
                  settings: {
                    ...DEFAULT_SETTINGS,
                    noteExportTarget: "obsidian",
                    obsidianVaultName: "Vault",
                    obsidianFolder: "VideoNotes",
                    noteIncludeKeyframes: includeKeyframesSetting
                  }
                }
              : { ok: true }
          );
        }),
        lastError: null
      }
    });

    const largeBase64 = "A".repeat(7200);
    const createImageBitmapMock = vi.fn(async () => ({
      width: 1280,
      height: 720,
      close: vi.fn()
    }));
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const drawImage = vi.fn();
    const toDataURL = vi.fn(() => `data:image/webp;base64,${largeBase64}`);
    const canvasProto = (
      realm.win as unknown as { HTMLCanvasElement: typeof HTMLCanvasElement }
    ).HTMLCanvasElement.prototype;
    vi.spyOn(canvasProto, "getContext").mockImplementation(
      (() => ({ drawImage })) as unknown as typeof canvasProto.getContext
    );
    vi.spyOn(canvasProto, "toDataURL").mockImplementation(toDataURL);

    const createObjectURL = vi.fn(() => "blob:kf-md");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };

    const clickedHrefs: string[] = [];
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(function (this: HTMLAnchorElement) {
      clickedHrefs.push(this.href);
    });
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    setLatestCapturedFrames([
      { seconds: 196, dataUrl: "data:image/jpeg;base64,AQIDBA==" }
    ]);

    realm.clipboardWriteText.mockRejectedValueOnce(new Error("Clipboard permission denied"));
    const obsidianAutoRes = await exportActions.dispatchNoteExport({
      target: "obsidian",
      autoTrigger: true,
      aiNoteMarkdown: "参见 [03:15]。\n\n{{frame:03:15 | [核心] 架构图}}"
    });

    expect(obsidianAutoRes.ok).toBe(true);
    expect(obsidianAutoRes.target).toBe("obsidian");
    expect(obsidianAutoRes.method).toBe("obsidian");
    expect(obsidianAutoRes.usedClipboardFallback).toBe(false);
    expect(createImageBitmapMock).not.toHaveBeenCalled();
    expect(realm.clipboardWriteText).not.toHaveBeenCalled();
    expect(clickedHrefs[0]).toContain("obsidian://new?vault=Vault");
    expect(clickedHrefs[0]).not.toContain("clipboard=true");
    expect(obsidianAutoRes.markdown).not.toContain("data:image/");
    expect(obsidianAutoRes.markdown).not.toContain("{{frame:");
    expect(obsidianAutoRes.markdown).toContain(
      "*▲ [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195) [核心] 架构图*"
    );
    expect(obsidianAutoRes.markdown).toContain(
      "参见 [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195)。"
    );

    realm.clipboardWriteText.mockReset();
    realm.clipboardWriteText.mockResolvedValueOnce(undefined);
    expect(
      await exportActions.copyCurrentVideoNote({
        aiNoteMarkdown: "参见 [03:15]。\n\n{{frame:03:15 | [核心] 架构图}}"
      })
    ).toBe(true);
    expect(createImageBitmapMock).not.toHaveBeenCalled();
    const copiedMarkdown = realm.clipboardWriteText.mock.calls[0][0] as string;
    expect(copiedMarkdown).not.toContain("data:image/");
    expect(copiedMarkdown).not.toContain("{{frame:");
    expect(copiedMarkdown).toContain(
      "*▲ [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195) [核心] 架构图*"
    );
    expect(copiedMarkdown).toContain(
      "参见 [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195)。"
    );

    const downloadRes = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "参见 [03:15]。\n\n{{frame:03:15 | [核心] 架构图}}"
    });

    expect(downloadRes.ok).toBe(true);
    expect(downloadRes.target).toBe("download");
    expect(createImageBitmapMock).toHaveBeenCalledTimes(1);
    expect(downloadRes.markdown).toContain(`![03:15 核心 架构图](data:image/webp;base64,${largeBase64})`);
    expect(downloadRes.markdown).toContain(
      "*▲ [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195) [核心] 架构图*"
    );
    expect(downloadRes.markdown).not.toContain("](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195)(");

    includeKeyframesSetting = false;
    createImageBitmapMock.mockClear();
    const disabledRes = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "{{frame:03:15 | 关闭开关降级}}"
    });

    expect(disabledRes.ok).toBe(true);
    expect(createImageBitmapMock).not.toHaveBeenCalled();
    expect(disabledRes.markdown).not.toContain("data:image/");
    expect(disabledRes.markdown).toContain(
      "*▲ [03:15](https://www.bilibili.com/video/BV1kfexport1/?p=3&t=195) 关闭开关降级*"
    );
    clearTurnCapturedFrameCache();
  });

  it("视频笔记文件名日期前缀由 noteIncludeDateInFilename 独立控制，与字幕导出 includeDateInFilename 解耦", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");
    const subtitleUi = await import("../../apps/extension/src/subtitle/ui.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      uploadDate: string;
      selectedSubtitleLang: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "独立日期开关测试";
    clip.bvid = "BV1date0001";
    clip.uploadDate = "2025-05-01";
    clip.selectedSubtitleLang = "zh-CN";
    clip.currentUrl = "https://www.bilibili.com/video/BV1date0001/";
    clip.subtitleBody = [{ from: 1, to: 4, content: "第一句字幕" }];

    let subtitleDateOn = false;
    let noteDateOn = true;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          callback?.(
            msg.type === "get-settings"
              ? {
                  ok: true,
                  settings: {
                    ...DEFAULT_SETTINGS,
                    includeDateInFilename: subtitleDateOn,
                    noteIncludeDateInFilename: noteDateOn,
                    obsidianVaultName: "Notes",
                    obsidianFolder: ""
                  }
                }
              : { ok: true }
          );
        }),
        lastError: null
      }
    });

    (realm.win as unknown as { URL: unknown }).URL = {
      createObjectURL: vi.fn(() => "blob:date-test"),
      revokeObjectURL: vi.fn()
    };
    const downloadedNames: string[] = [];
    const clickedHrefs: string[] = [];
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) downloadedNames.push(this.download);
      if (this.href) clickedHrefs.push(this.href);
    });
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    expect(await subtitleUi.downloadSubtitle({ format: "srt" })).toBe(true);
    expect(downloadedNames.at(-1)).toBe("独立日期开关测试.zh-CN.srt");

    const mdWithDate = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "笔记正文"
    });
    expect(mdWithDate.ok).toBe(true);
    expect(mdWithDate.fileName).toBe("2025-05-01-独立日期开关测试.md");

    const obWithDate = await exportActions.dispatchNoteExport({
      target: "obsidian",
      aiNoteMarkdown: "笔记正文"
    });
    expect(obWithDate.ok).toBe(true);
    expect(obWithDate.fileName).toBe("2025-05-01-独立日期开关测试.md");
    expect(clickedHrefs.at(-1)).toContain(
      `name=${encodeURIComponent("2025-05-01-独立日期开关测试")}`
    );

    subtitleDateOn = true;
    noteDateOn = false;

    expect(await subtitleUi.downloadSubtitle({ format: "srt" })).toBe(true);
    expect(downloadedNames.at(-1)).toBe("2025-05-01-独立日期开关测试.zh-CN.srt");

    const mdWithoutDate = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "笔记正文"
    });
    expect(mdWithoutDate.ok).toBe(true);
    expect(mdWithoutDate.fileName).toBe("独立日期开关测试.md");

    const obWithoutDate = await exportActions.dispatchNoteExport({
      target: "obsidian",
      aiNoteMarkdown: "笔记正文"
    });
    expect(obWithoutDate.ok).toBe(true);
    expect(obWithoutDate.fileName).toBe("独立日期开关测试.md");
    expect(clickedHrefs.at(-1)).toContain(`name=${encodeURIComponent("独立日期开关测试")}`);
  });

  it("自动解析活跃视频的会话笔记与对话历史兜底，并支持显式覆盖与关闭自动注入", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const {
      chatSessionStateForTests,
      resetChatSessionStateForTests
    } = await import("../../apps/extension/src/chat/chat-state.js");
    const {
      captureLiveClipSignature,
      clearSessionNoteRecords,
      recordSessionNoteReply,
      resolveCurrentClipContextKey
    } = await import("../../apps/extension/src/notes/session-note-state.js");
    const {
      bindCapturedFramesToMessage,
      clearTurnCapturedFrameCache
    } = await import("../../apps/extension/src/notes/turn-frame-cache.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");
    resetChatSessionStateForTests();
    clearSessionNoteRecords();
    clearTurnCapturedFrameCache();

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      cid: string;
      currentUrl: string;
      currentClipSignature: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "活跃笔记自动解析测试";
    clip.bvid = "BV1autonote1";
    clip.cid = "334455";
    clip.currentUrl = "https://www.bilibili.com/video/BV1autonote1/";
    clip.currentClipSignature = "BV1autonote1|334455";
    clip.subtitleBody = [{ from: 30, to: 35, content: "字幕正文" }];

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          callback?.(
            msg.type === "get-settings"
              ? {
                  ok: true,
                  settings: {
                    ...DEFAULT_SETTINGS,
                    noteExportTarget: "download",
                    noteDownloadSubdir: ""
                  }
                }
              : { ok: true }
          );
        }),
        lastError: null
      }
    });

    (realm.win as unknown as { URL: unknown }).URL = {
      createObjectURL: vi.fn(() => "blob:auto-note"),
      revokeObjectURL: vi.fn()
    };
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(() => {});
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const sessionFrames = [{ seconds: 30, dataUrl: "data:image/webp;base64,SESS" }];
    recordSessionNoteReply({
      clipSignature: captureLiveClipSignature(),
      contextKey: resolveCurrentClipContextKey(),
      markdown: "## 普通回复",
      capturedFrames: [],
      isVideoNote: false
    });
    recordSessionNoteReply({
      clipSignature: captureLiveClipSignature(),
      contextKey: resolveCurrentClipContextKey(),
      markdown: "<think>隐藏</think>\n## 会话视频笔记\n- 重点 [00:30]",
      capturedFrames: sessionFrames,
      isVideoNote: true
    });

    const seenFrames: unknown[] = [];
    const resolveKeyframes = vi.fn(async (md: string, ctx: { capturedFrames?: readonly unknown[] }) => {
      seenFrames.push(ctx.capturedFrames);
      return md;
    });

    const autoExport = await exportActions.dispatchNoteExport({ resolveKeyframes });
    expect(autoExport.ok).toBe(true);
    expect(autoExport.markdown).toContain("## 会话视频笔记");
    expect(autoExport.markdown).not.toContain("## 普通回复");
    expect(autoExport.markdown).not.toContain("隐藏");
    expect(seenFrames[0]).toEqual(sessionFrames);

    expect(await exportActions.copyCurrentVideoNote()).toBe(true);
    expect(realm.clipboardWriteText.mock.calls[0][0]).toContain("## 会话视频笔记");

    const explicitOverride = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "## 显式覆盖内容",
      resolveKeyframes
    });
    expect(explicitOverride.ok).toBe(true);
    expect(explicitOverride.markdown).toContain("## 显式覆盖内容");
    expect(explicitOverride.markdown).not.toContain("## 会话视频笔记");

    const explicitEmpty = await exportActions.dispatchNoteExport({
      aiNoteMarkdown: "",
      resolveKeyframes
    });
    expect(explicitEmpty.ok).toBe(true);
    expect(explicitEmpty.markdown).not.toContain("## 会话视频笔记");

    const optedOut = await exportActions.dispatchNoteExport({
      useActiveSessionNote: false,
      resolveKeyframes
    });
    expect(optedOut.ok).toBe(true);
    expect(optedOut.markdown).not.toContain("## 会话视频笔记");

    expect(await exportActions.copyCurrentVideoNote({ useActiveSessionNote: false })).toBe(true);
    expect(realm.clipboardWriteText.mock.calls[1][0]).not.toContain("## 会话视频笔记");

    clearSessionNoteRecords();
    const historyMsg = { role: "assistant" as const, content: "## 历史对话兜底笔记 [00:30]" };
    const stoppedMsg = { role: "assistant" as const, content: "## 被中止回复", stopped: true };
    const historyFrames = [{ seconds: 32, dataUrl: "data:image/jpeg;base64,HIST" }];
    bindCapturedFramesToMessage(historyMsg, historyFrames);
    chatSessionStateForTests.currentContextKey = resolveCurrentClipContextKey();
    chatSessionStateForTests.chatHistory = [historyMsg, stoppedMsg];

    const historyExport = await exportActions.dispatchNoteExport({ resolveKeyframes });
    expect(historyExport.ok).toBe(true);
    expect(historyExport.markdown).toContain("## 历史对话兜底笔记");
    expect(historyExport.markdown).not.toContain("## 被中止回复");
    expect(seenFrames.at(-1)).toEqual(historyFrames);

    expect(await exportActions.copyCurrentVideoNote()).toBe(true);
    expect(realm.clipboardWriteText.mock.calls[2][0]).toContain("## 历史对话兜底笔记");

    chatSessionStateForTests.currentContextKey = "video:BV1otherClip|999";
    const crossClipExport = await exportActions.dispatchNoteExport({ resolveKeyframes });
    expect(crossClipExport.ok).toBe(true);
    expect(crossClipExport.markdown).not.toContain("## 历史对话兜底笔记");
  });

  it("noteExportTarget 为 obsidian 时隐藏态 noteDownloadSubdir 被严格忽略，切回 download 后恢复生效", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const coreState = await import("../../apps/extension/src/core/state.js");
    const { DEFAULT_SETTINGS } = await import("../../apps/extension/src/core/defaults.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");

    const clip = coreState.state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "隐藏子目录隔离测试";
    clip.bvid = "BV1subdir01";
    clip.currentUrl = "https://www.bilibili.com/video/BV1subdir01/";
    clip.subtitleBody = [{ from: 10, to: 15, content: "字幕" }];

    let configuredTarget: "obsidian" | "download" = "obsidian";
    const downloadMsgs: Array<{ type: string; subdir?: string }> = [];
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: { type: string; subdir?: string }, callback?: (res: unknown) => void) => {
          if (msg.type === "get-settings") {
            callback?.({
              ok: true,
              settings: {
                ...DEFAULT_SETTINGS,
                noteExportTarget: configuredTarget,
                noteDownloadSubdir: "HiddenLegacySubdir"
              }
            });
            return;
          }
          if (msg.type === "download-note-artifact") {
            downloadMsgs.push(msg);
            callback?.({ ok: true, downloadId: 91 });
            return;
          }
          callback?.({ ok: true });
        })
      }
    });

    const createObjectURL = vi.fn(() => "blob:hidden-subdir");
    const revokeObjectURL = vi.fn();
    (realm.win as unknown as { URL: unknown }).URL = { createObjectURL, revokeObjectURL };
    vi.spyOn(
      (realm.win as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(() => {});
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    expect(
      exportActions.resolveEffectiveNoteDownloadSubdir({
        noteExportTarget: "obsidian",
        noteDownloadSubdir: "HiddenLegacySubdir"
      })
    ).toBe("");
    expect(
      exportActions.resolveEffectiveNoteDownloadSubdir({
        noteExportTarget: "download",
        noteDownloadSubdir: "HiddenLegacySubdir"
      })
    ).toBe("HiddenLegacySubdir");

    const explicitManualDownload = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "显式本地下载 [00:10]"
    });
    expect(explicitManualDownload).toMatchObject({
      ok: true,
      target: "download",
      method: "blob-download",
      usedBlobFallback: false
    });
    expect(downloadMsgs).toHaveLength(0);
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    const explicitAutoDownload = await exportActions.dispatchNoteExport({
      target: "download",
      autoTrigger: true,
      aiNoteMarkdown: "自动触发本地下载 [00:10]"
    });
    expect(explicitAutoDownload).toMatchObject({
      ok: true,
      target: "download",
      method: "background-download",
      downloadId: 91
    });
    expect(downloadMsgs).toHaveLength(1);
    expect(downloadMsgs[0]?.subdir).toBeUndefined();

    configuredTarget = "download";
    const restoredDownload = await exportActions.dispatchNoteExport({
      target: "download",
      aiNoteMarkdown: "切回下载模式 [00:10]"
    });
    expect(restoredDownload).toMatchObject({
      ok: true,
      target: "download",
      method: "background-download",
      downloadId: 91
    });
    expect(downloadMsgs).toHaveLength(2);
    expect(downloadMsgs[1]?.subdir).toBe("HiddenLegacySubdir");
  });

  it("copyNoteDraftMarkdown 直接格式化草稿正文（剥离 think、转写关键帧、时刻深链）且不套用模板", async () => {
    realm = createDetachedRealm();
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const exportActions = await import("../../apps/extension/src/notes/export-actions.js");
    activeHost.setActiveReaderHost(realm.doc, realm.win);

    const ok = await exportActions.copyNoteDraftMarkdown({
      markdown: "<think>内部思考</think>\n## 节选\n- `01:05` 核心观点 [02:10]\n\n{{frame:02:10 | 关键图示}}",
      site: "youtube",
      bvid: "dQw4w9WgXcQ",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123"
    });
    expect(ok).toBe(true);
    expect(realm.clipboardWriteText).toHaveBeenCalledTimes(1);
    expect(realm.clipboardWriteText.mock.calls[0][0]).toBe(
      [
        "## 节选",
        "- [01:05](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=65s) 核心观点 [02:10](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s)",
        "",
        "*▲ [02:10](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s) 关键图示*"
      ].join("\n")
    );
  });
});
