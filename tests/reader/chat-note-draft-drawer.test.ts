import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { state } from "../../packages/reader/src/core/state.js";
import { copyCurrentVideoNote } from "../../apps/extension/src/notes/export-actions.js";
import { registerReaderOverviewSource } from "../../apps/extension/src/reader/live-overview-source.js";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat-note-draft-drawer.js";
import { createMessageActionsController } from "../../packages/reader/src/chat/render/message-actions.js";
import { createChatImageViewer } from "../../packages/reader/src/chat/chat-image-viewer.js";
import { createSourcePreviewController } from "../../packages/reader/src/chat/render/source-preview.js";
import { createThinkingBufferController } from "../../packages/reader/src/chat/render/thinking-buffer.js";
import { createThoughtChainController } from "../../packages/reader/src/chat/render/thought-chain.js";
import { createTokenStreamController } from "../../packages/reader/src/chat/render/token-stream.js";
import {
  loadVideoNoteDraft,
  saveVideoNoteDraft,
  type VideoNoteDraftTarget
} from "../../apps/extension/src/notes/note-draft-store.js";
import { clearTurnCapturedFrameCache } from "../../packages/reader/src/notes/turn-frame-cache.js";
import { resetReaderUndoControllerForTests } from "../../apps/extension/src/reader/undo-controller.js";

function createDrawerDom(doc: Document = document) {
  const host = doc.createElement("div");
  host.id = "biliscript-reading-view";
  host.innerHTML = `
    <div class="biliscript-reading-tabs-tools">
      <button id="biliscript-reading-chat-note-draft-btn" type="button" class="chat-note-draft-trigger" aria-expanded="false" hidden>
        <span id="biliscript-reading-chat-note-draft-badge" class="chat-note-draft-badge" hidden></span>
      </button>
      <button id="biliscript-reading-chat-more-btn" type="button" title="新会话、历史与笔记草稿" aria-label="新会话、历史与笔记草稿"></button>
      <div id="biliscript-reading-chat-more-menu" hidden>
        <button id="biliscript-reading-chat-more-note-draft-btn" type="button">笔记草稿</button>
      </div>
    </div>
    <section id="biliscript-reading-chat-note-draft-drawer" class="chat-note-draft-drawer" hidden>
      <div class="chat-note-draft-head">
        <button id="biliscript-reading-chat-note-draft-back-btn" type="button"></button>
        <span id="biliscript-reading-chat-note-draft-count"></span>
        <button id="biliscript-reading-chat-note-draft-mode-preview" type="button" class="is-active" aria-selected="true">预览</button>
        <button id="biliscript-reading-chat-note-draft-mode-edit" type="button" aria-selected="false">编辑</button>
      </div>
      <div id="biliscript-reading-chat-note-draft-preview" class="chat-note-draft-preview markdown-body"></div>
      <textarea id="biliscript-reading-chat-note-draft-editor" class="chat-note-draft-editor" hidden></textarea>
      <button id="biliscript-reading-chat-note-draft-clear-btn" type="button" disabled>清空</button>
      <button id="biliscript-reading-chat-note-draft-copy-btn" type="button" disabled>复制</button>
      <button id="biliscript-reading-chat-note-draft-export-btn" type="button" disabled>导出 .md</button>
    </section>
    <main id="biliscript-reading-chat-messages"></main>
  `;
  doc.body.appendChild(host);
  return {
    host,
    messages: host.querySelector<HTMLElement>("#biliscript-reading-chat-messages")!,
    els: {
      triggerBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-btn")!,
      triggerBadge: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-badge")!,
      moreBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-more-btn")!,
      moreNoteDraftBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-more-note-draft-btn")!,
      drawer: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-drawer")!,
      backBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-back-btn")!,
      countEl: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-count")!,
      previewModeBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-mode-preview")!,
      editModeBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-mode-edit")!,
      previewEl: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-preview")!,
      editorEl: host.querySelector<HTMLTextAreaElement>("#biliscript-reading-chat-note-draft-editor")!,
      clearBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-clear-btn")!,
      copyBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-copy-btn")!,
      exportBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-export-btn")!
    }
  };
}

describe("回复底栏「追加至笔记」与顶栏「笔记草稿」抽屉交互", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-drawer-test-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
  });

  afterEach(() => {
    resetReaderUndoControllerForTests();
    clearTurnCapturedFrameCache();
    resetSubtitleStoreClientForTests();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("回复底栏点击「追加至笔记」实时更新顶栏徽标，抽屉支持预览跳转时间戳、手动编辑、导出与清空", async () => {
    const { els, messages } = createDrawerDom();
    const currentTarget: VideoNoteDraftTarget = {
      site: "bilibili",
      bvid: "BV1ui000001",
      cid: "701",
      url: "https://www.bilibili.com/video/BV1ui000001"
    };
    const seek = vi.fn(() => 75);
    const notices: string[] = [];
    const dispatchExport = vi.fn(async () => ({
      ok: true as const,
      target: "download" as const,
      method: "background-download" as const,
      fileName: "视频笔记.md"
    }));
    const copyDraft = vi.fn(async () => true);

    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => currentTarget,
      getTimestampNavDeps: () => ({
        contextUrl: String(currentTarget.url),
        isContextValid: () => true,
        notice: vi.fn(),
        seek,
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      }),
      getNoteExportTarget: () => "download",
      onNotice: (msg) => notices.push(msg),
      dispatchExport,
      copyDraft
    });

    const imageViewer = createChatImageViewer();
    const sourcePreview = createSourcePreviewController({ messages });
    const thinkingBuffer = createThinkingBufferController({ scrollToBottom: vi.fn() });
    const thoughtChain = createThoughtChainController({ messages, imageViewer, thinkingBuffer, sourcePreview });
    const tokenStream = createTokenStreamController({
      isSmoothStream: () => false,
      scrollToBottom: vi.fn(),
      onBodyStart: vi.fn()
    });
    const actions = createMessageActionsController({
      messages,
      imageViewer,
      getTimestampNavDeps: () => ({
        contextUrl: String(currentTarget.url),
        isContextValid: () => true,
        notice: vi.fn(),
        seek,
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      }),
      onAppendToNote: (historyIndex, raw) => drawer.appendReply(historyIndex, raw),
      onSaveNote: vi.fn(async () => ({ ok: true })),
      onLiveAppend: vi.fn(),
      tokenStream,
      sourcePreview,
      thoughtChain
    });

    const assistantNode = actions.appendAssistantMessageNode("replay");
    actions.renderAssistantMessage(assistantNode, "## 核心总结\n\n关键讲解见 [01:15]", { historyIndex: 1 });
    expect(els.triggerBtn.hidden).toBe(true);
    expect(els.moreNoteDraftBtn.hidden).toBe(false);
    expect(els.moreBtn.title).toBe("新会话、历史与笔记草稿");
    expect(els.moreBtn.getAttribute("aria-label")).toBe("新会话、历史与笔记草稿");

    const appendBtn = assistantNode.querySelector<HTMLButtonElement>(".chat-msg-append-note-btn");
    expect(appendBtn).not.toBeNull();
    appendBtn!.click();
    await vi.waitFor(() => {
      expect(els.triggerBtn.classList.contains("has-draft")).toBe(true);
    });
    expect(els.triggerBtn.hidden).toBe(false);
    expect(els.moreNoteDraftBtn.hidden).toBe(true);
    expect(els.moreBtn.title).toBe("新会话、历史与排版");
    expect(els.moreBtn.getAttribute("aria-label")).toBe("新会话、历史与排版");
    expect(els.triggerBadge.hidden).toBe(false);
    expect(els.triggerBadge.textContent).toBe("");
    expect(els.triggerBtn.title).toMatch(/^笔记草稿（\d+ 字）$/);
    expect(els.triggerBtn.getAttribute("aria-label")).toBe(els.triggerBtn.title);

    await drawer.open();
    expect(els.drawer.hidden).toBe(false);
    const tsBtn = els.previewEl.querySelector<HTMLButtonElement>(".chat-timestamp-link");
    expect(tsBtn).not.toBeNull();
    tsBtn!.click();
    expect(seek).toHaveBeenCalledWith(75);

    els.editModeBtn.click();
    expect(els.editorEl.hidden).toBe(false);
    els.editorEl.value = "## 核心总结\n\n手动微调后的最终笔记 [01:15]";
    els.editorEl.dispatchEvent(new Event("input"));
    els.editorEl.dispatchEvent(new Event("blur"));
    await drawer.flushPendingSave();

    const persisted = await loadVideoNoteDraft(currentTarget);
    expect(persisted?.markdown).toBe("## 核心总结\n\n手动微调后的最终笔记 [01:15]");

    drawer.syncExportTarget("obsidian");
    expect(els.exportBtn.textContent).toBe("存入 Obsidian");

    els.exportBtn.click();
    await vi.waitFor(() => {
      expect(dispatchExport).toHaveBeenCalledTimes(1);
    });
    expect(dispatchExport).toHaveBeenCalledWith(
      expect.objectContaining({
        aiNoteMarkdown: "## 核心总结\n\n手动微调后的最终笔记 [01:15]",
        useActiveSessionNote: false
      })
    );
    expect(notices.some((text) => text.includes("视频笔记.md"))).toBe(true);

    els.copyBtn.click();
    await vi.waitFor(() => {
      expect(copyDraft).toHaveBeenCalledTimes(1);
    });
    expect(copyDraft).toHaveBeenCalledWith({
      markdown: "## 核心总结\n\n手动微调后的最终笔记 [01:15]",
      site: "bilibili",
      bvid: "BV1ui000001",
      pageUrl: "https://www.bilibili.com/video/BV1ui000001"
    });

    els.clearBtn.click();
    await vi.waitFor(() => {
      expect(els.triggerBadge.hidden).toBe(true);
    });
    expect(els.triggerBtn.hidden).toBe(true);
    expect(els.moreNoteDraftBtn.hidden).toBe(false);
    expect(els.moreBtn.title).toBe("新会话、历史与笔记草稿");
    expect(els.moreBtn.getAttribute("aria-label")).toBe("新会话、历史与笔记草稿");
    expect(await loadVideoNoteDraft(currentTarget)).toBeNull();

    await drawer.close({ restoreFocus: true });
    expect(document.activeElement).toBe(els.moreBtn);
    expect(document.activeElement).not.toBe(els.triggerBtn);

    drawer.dispose();
  });

  it("换视频按上下文隔离不串片，且独立窗口跨文档 adoptNode 后预览、编辑与清空焦点回退正常", async () => {
    const { host, els, messages } = createDrawerDom();
    const videoA: VideoNoteDraftTarget = { site: "bilibili", bvid: "BV1iso00001", cid: "1" };
    const videoB: VideoNoteDraftTarget = { site: "youtube", bvid: "ytVideo0002", url: "https://www.youtube.com/watch?v=ytVideo0002" };
    const videoEmpty: VideoNoteDraftTarget = { site: "bilibili", bvid: "BV1empty0003", cid: "3" };
    let activeTarget: VideoNoteDraftTarget = videoA;

    await saveVideoNoteDraft(videoA, "视频 A 的专属草稿");
    await saveVideoNoteDraft(videoB, "YouTube B 的专属草稿");

    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => activeTarget,
      getTimestampNavDeps: () => ({
        contextUrl: "https://www.bilibili.com/video/BV1iso00001",
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      })
    });

    await drawer.open({ mode: "preview" });
    expect(els.previewEl.textContent).toContain("视频 A 的专属草稿");
    expect(els.triggerBtn.hidden).toBe(false);
    expect(els.moreNoteDraftBtn.hidden).toBe(true);
    expect(els.moreBtn.title).toBe("新会话、历史与排版");

    activeTarget = videoEmpty;
    await drawer.handleVideoContextChanged();
    expect(els.drawer.hidden).toBe(true);
    expect(els.triggerBtn.hidden).toBe(true);
    expect(els.moreNoteDraftBtn.hidden).toBe(false);
    expect(els.moreBtn.title).toBe("新会话、历史与笔记草稿");
    expect(els.moreBtn.getAttribute("aria-label")).toBe("新会话、历史与笔记草稿");

    activeTarget = videoB;
    await drawer.handleVideoContextChanged();
    expect(els.triggerBtn.hidden).toBe(false);
    expect(els.moreNoteDraftBtn.hidden).toBe(true);
    expect(els.moreBtn.title).toBe("新会话、历史与排版");
    await drawer.open({ mode: "preview" });
    expect(els.previewEl.textContent).toContain("YouTube B 的专属草稿");

    const detachedDoc = document.implementation.createHTMLDocument("Detached Reader");
    const adoptedHost = detachedDoc.adoptNode(host);
    detachedDoc.body.appendChild(adoptedHost);
    expect(els.drawer.ownerDocument).toBe(detachedDoc);

    els.editModeBtn.click();
    els.editorEl.value = "独立窗口编辑的 YouTube 草稿";
    els.editorEl.dispatchEvent(new Event("input"));
    await drawer.flushPendingSave();
    expect((await loadVideoNoteDraft(videoB))?.markdown).toBe("独立窗口编辑的 YouTube 草稿");
    expect((await loadVideoNoteDraft(videoA))?.markdown).toBe("视频 A 的专属草稿");

    els.editorEl.value = "";
    els.editorEl.dispatchEvent(new Event("input"));
    expect(els.triggerBtn.hidden).toBe(true);
    expect(els.moreNoteDraftBtn.hidden).toBe(false);
    expect(els.moreBtn.title).toBe("新会话、历史与笔记草稿");

    const moreFocusSpy = vi.spyOn(els.moreBtn, "focus");
    const triggerFocusSpy = vi.spyOn(els.triggerBtn, "focus");
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    const handled = drawer.handleEscapeKey(escEvent);
    expect(handled).toBe(true);
    await vi.waitFor(() => {
      expect(els.drawer.hidden).toBe(true);
    });
    expect(els.moreBtn.ownerDocument).toBe(detachedDoc);
    expect(moreFocusSpy).toHaveBeenCalledTimes(1);
    expect(triggerFocusSpy).not.toHaveBeenCalled();

    drawer.dispose();
  });

  it("抽屉「复制」所见即所得直出草稿正文（含关键帧无图深链行与时刻深链）且不受自定义导出模板影响，而全局模板复制仍走模板", async () => {
    const { els, messages } = createDrawerDom();
    const currentTarget: VideoNoteDraftTarget = {
      site: "bilibili",
      bvid: "BV1wysiwyg1",
      cid: "901",
      url: "https://www.bilibili.com/video/BV1wysiwyg1/?p=2"
    };
    const clip = state.clip as unknown as {
      site: "bilibili" | "youtube";
      title: string;
      bvid: string;
      cid: string;
      currentUrl: string;
      subtitleBody: Array<{ from: number; to: number; content: string }>;
    };
    clip.site = "bilibili";
    clip.title = "所见即所得复制验证";
    clip.bvid = "BV1wysiwyg1";
    clip.cid = "901";
    clip.currentUrl = "https://www.bilibili.com/video/BV1wysiwyg1/?p=2";
    clip.subtitleBody = [{ from: 75, to: 80, content: "字幕片段" }];

    registerReaderOverviewSource({
      getSnapshot: () => ({
        status: "ready",
        videoKey: "BV1wysiwyg1",
        analysis: {
          summary: "这是概览摘要正文",
          chapters: [{ title: "第一章", from: 0, to: 60, summary: "章节摘要" }],
          quotes: [{ content: "这是一条金句", from: 30 }]
        }
      }) as never,
      subscribe: () => () => {}
    });

    const customSummaryOnlyTemplate = [
      "---",
      "title: {{title}}",
      "---",
      "# {{title}}",
      "",
      "## 概览摘要",
      "{{summary}}"
    ].join("\n");

    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: { type: string }, cb?: (res: unknown) => void) => {
          cb?.(
            msg.type === "get-settings"
              ? {
                  ok: true,
                  settings: {
                    ...DEFAULT_SETTINGS,
                    noteExportTemplate: customSummaryOnlyTemplate
                  }
                }
              : { ok: true }
          );
        })
      }
    });

    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn(async (text: string) => {
          clipboardWrites.push(text);
        })
      },
      configurable: true
    });

    await saveVideoNoteDraft(
      currentTarget,
      "## 核心笔记\n\n重点见 [01:15]。\n\n{{frame:02:25 | 系统架构图}}"
    );

    const notices: string[] = [];
    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => currentTarget,
      getTimestampNavDeps: () => ({
        contextUrl: String(currentTarget.url),
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      }),
      onNotice: (msg) => notices.push(msg)
    });

    await drawer.open({ mode: "preview" });
    els.copyBtn.click();
    await vi.waitFor(() => {
      expect(clipboardWrites).toHaveLength(1);
    });

    expect(clipboardWrites[0]).toBe(
      [
        "## 核心笔记",
        "",
        "重点见 [01:15](https://www.bilibili.com/video/BV1wysiwyg1/?p=2&t=75)。",
        "",
        "*▲ [02:25](https://www.bilibili.com/video/BV1wysiwyg1/?p=2&t=145) 系统架构图*"
      ].join("\n")
    );
    expect(clipboardWrites[0]).not.toContain("---");
    expect(clipboardWrites[0]).not.toContain("这是概览摘要正文");
    expect(clipboardWrites[0]).not.toContain("这是一条金句");
    expect(clipboardWrites[0]).not.toContain("{{frame:");

    els.editModeBtn.click();
    els.editorEl.value = "## 编辑中草稿\n\n最新补充 [03:00]";
    els.editorEl.dispatchEvent(new Event("input"));
    els.copyBtn.click();
    await vi.waitFor(() => {
      expect(clipboardWrites).toHaveLength(2);
    });
    expect(clipboardWrites[1]).toBe(
      "## 编辑中草稿\n\n最新补充 [03:00](https://www.bilibili.com/video/BV1wysiwyg1/?p=2&t=180)"
    );
    expect(notices).toContain("已复制笔记");

    expect(await copyCurrentVideoNote()).toBe(true);
    expect(clipboardWrites).toHaveLength(3);
    expect(clipboardWrites[2]).toContain("title: 所见即所得复制验证");
    expect(clipboardWrites[2]).toContain("这是概览摘要正文");
    expect(clipboardWrites[2]).not.toContain("## 编辑中草稿");

    registerReaderOverviewSource({
      getSnapshot: () => null,
      subscribe: () => () => {}
    });
    vi.unstubAllGlobals();
    drawer.dispose();
  });

  it("独立挂载（无 surfaceStack）打开与关闭草稿抽屉同步维护显式状态属性且不覆盖其他已开抽屉", async () => {
    const { host, els, messages } = createDrawerDom();
    const scriptPanel = document.createElement("aside");
    scriptPanel.className = "biliscript-reading-script-panel";
    const chatRoot = document.createElement("div");
    chatRoot.className = "biliscript-reading-chat";
    chatRoot.appendChild(els.drawer);
    scriptPanel.appendChild(chatRoot);
    host.appendChild(scriptPanel);

    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => ({
        site: "bilibili",
        bvid: "BV1sheetattr1",
        cid: "101",
        url: "https://www.bilibili.com/video/BV1sheetattr1"
      }),
      getTimestampNavDeps: () => ({
        contextUrl: "https://www.bilibili.com/video/BV1sheetattr1",
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      })
    });

    try {
      expect(chatRoot.getAttribute("data-chat-active-sheet")).toBeNull();
      expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBeNull();

      await drawer.open();
      expect(chatRoot.getAttribute("data-chat-active-sheet")).toBe("note-draft");
      expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBe("1");

      await drawer.close({ restoreFocus: false });
      expect(chatRoot.getAttribute("data-chat-active-sheet")).toBeNull();
      expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBeNull();

      chatRoot.setAttribute("data-chat-active-sheet", "history");
      scriptPanel.setAttribute("data-chat-sheet-open", "1");
      await drawer.close({ restoreFocus: false });
      expect(chatRoot.getAttribute("data-chat-active-sheet")).toBe("history");
      expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBe("1");
    } finally {
      drawer.dispose();
    }
  });
});
