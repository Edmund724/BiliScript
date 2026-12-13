// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { createChatImageViewer } from "../../packages/reader/src/chat/chat-image-viewer.js";
import { createMessageActionsController } from "../../packages/reader/src/chat/render/message-actions.js";
import { createSourcePreviewController } from "../../packages/reader/src/chat/render/source-preview.js";
import { createThinkingBufferController } from "../../packages/reader/src/chat/render/thinking-buffer.js";
import { createThoughtChainController } from "../../packages/reader/src/chat/render/thought-chain.js";
import { createTokenStreamController } from "../../packages/reader/src/chat/render/token-stream.js";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat-note-draft-drawer.js";
import { saveVideoNoteDraft, type VideoNoteDraftTarget } from "../../apps/extension/src/notes/note-draft-store.js";
import { createMarkdownStreamSession, renderMarkdownStripped } from "../../packages/reader/src/ui/markdown.js";
import { linkifyAssistantTimestamps } from "../../packages/reader/src/ui/timestamp-nav.js";
import { resetReaderUndoControllerForTests } from "../../apps/extension/src/reader/undo-controller.js";

describe("关键帧占位符多出口无图转写（对话流实时/完成态与笔记草稿抽屉预览）", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-frame-ui-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
  });

  afterEach(() => {
    resetReaderUndoControllerForTests();
    resetSubtitleStoreClientForTests();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("完成态对话消息将 {{frame:...}} 转为可点击跳转播放进度的时刻描述行，且保留代码块内原文", () => {
    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const seek = vi.fn(() => 145);
    const navDeps = {
      contextUrl: "https://www.bilibili.com/video/BV1frameui01",
      isContextValid: () => true,
      seek
    };
    const imageViewer = createChatImageViewer();
    const sourcePreview = createSourcePreviewController({ messages });
    const thinkingBuffer = createThinkingBufferController({ scrollToBottom: vi.fn() });
    const thoughtChain = createThoughtChainController({ messages, imageViewer, thinkingBuffer, sourcePreview });
    const tokenStream = createTokenStreamController({
      isSmoothStream: () => false,
      scrollToBottom: vi.fn(),
      onBodyStart: vi.fn(),
      getTimestampNavDeps: () => navDeps
    });
    const actions = createMessageActionsController({
      messages,
      imageViewer,
      getTimestampNavDeps: () => navDeps,
      onLiveAppend: vi.fn(),
      tokenStream,
      sourcePreview,
      thoughtChain
    });

    const node = actions.appendAssistantMessageNode("replay");
    actions.renderAssistantMessage(
      node,
      [
        "## 系统架构",
        "",
        "{{frame:02:25 | 分层架构总览}}",
        "",
        "```markdown",
        "{{frame:03:00 | 代码块内原文}}",
        "```"
      ].join("\n"),
      { historyIndex: 1 }
    );

    const body = node.querySelector<HTMLElement>(".chat-msg-assistant-body")!;
    const em = body.querySelector("em")!;
    expect(em.textContent).toContain("▲");
    expect(em.textContent).toContain("02:25");
    expect(em.textContent).toContain("分层架构总览");
    expect(em.textContent).not.toContain("{{frame:");

    const tsBtn = em.querySelector<HTMLButtonElement>("button.chat-timestamp-link")!;
    expect(tsBtn).toBeTruthy();
    expect(tsBtn.dataset.timestampSeconds).toBe("145");
    tsBtn.click();
    expect(seek).toHaveBeenCalledWith(145);

    expect(body.querySelector("pre code")?.textContent).toContain("{{frame:03:00 | 代码块内原文}}");
  });

  it("流式渲染全过程不闪现原始 {{frame: 标记，稳定块提交即挂接可跳转时刻按钮", () => {
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    const seek = vi.fn(() => 80);
    const navDeps = {
      contextUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      isContextValid: () => true,
      seek
    };
    const session = createMarkdownStreamSession(stableEl, tailEl, {
      renderMarkdown: renderMarkdownStripped,
      onCommitNodes: (nodes) => {
        for (const node of nodes) {
          linkifyAssistantTimestamps(node, navDeps);
        }
      }
    });

    const chunks = [
      "## 讲解\n\n",
      "{{",
      "frame:",
      "01:2",
      "0 | ",
      "状态机流程",
      "}}\n\n后续正文"
    ];

    for (const chunk of chunks) {
      session.flush(chunk);
      expect(stableEl.textContent).not.toContain("{{frame");
      expect(tailEl.textContent).not.toContain("{{frame");
    }

    const committedBtn = stableEl.querySelector<HTMLButtonElement>("em button.chat-timestamp-link")!;
    expect(committedBtn).toBeTruthy();
    expect(committedBtn.dataset.timestampSeconds).toBe("80");
    expect(stableEl.textContent).toContain("状态机流程");
    committedBtn.click();
    expect(seek).toHaveBeenCalledWith(80);
  });

  it("笔记草稿抽屉预览态将 {{frame:...}} 渲染为可点击时刻行，编辑态保留原草稿", async () => {
    const host = document.createElement("div");
    host.innerHTML = `
      <button id="t-btn" type="button"></button>
      <span id="t-badge"></span>
      <section id="drawer" hidden>
        <button id="back" type="button"></button>
        <span id="count"></span>
        <button id="preview-btn" type="button" class="is-active"></button>
        <button id="edit-btn" type="button"></button>
        <div id="preview" class="markdown-body"></div>
        <textarea id="editor" hidden></textarea>
        <button id="clear" type="button"></button>
        <button id="copy" type="button"></button>
        <button id="export" type="button"></button>
      </section>
    `;
    document.body.appendChild(host);

    const target: VideoNoteDraftTarget = {
      site: "bilibili",
      bvid: "BV1draftkf01",
      cid: "101",
      url: "https://www.bilibili.com/video/BV1draftkf01"
    };
    const rawDraft = "## 关键板书\n\n{{frame:04:10 | 推导公式}}\n\n推导完成。";
    await saveVideoNoteDraft(target, rawDraft);

    const seek = vi.fn(() => 250);
    const drawer = createChatNoteDraftDrawer({
      els: {
        triggerBtn: host.querySelector("#t-btn"),
        triggerBadge: host.querySelector("#t-badge"),
        drawer: host.querySelector("#drawer"),
        backBtn: host.querySelector("#back"),
        countEl: host.querySelector("#count"),
        previewModeBtn: host.querySelector("#preview-btn"),
        editModeBtn: host.querySelector("#edit-btn"),
        previewEl: host.querySelector("#preview"),
        editorEl: host.querySelector("#editor"),
        clearBtn: host.querySelector("#clear"),
        copyBtn: host.querySelector("#copy"),
        exportBtn: host.querySelector("#export")
      },
      getDraftTarget: () => target,
      getTimestampNavDeps: () => ({
        contextUrl: String(target.url),
        isContextValid: () => true,
        seek
      })
    });

    await drawer.open({ mode: "preview" });
    const previewEl = host.querySelector<HTMLElement>("#preview")!;
    expect(previewEl.textContent).not.toContain("{{frame:");
    expect(previewEl.textContent).toContain("推导公式");

    const tsBtn = previewEl.querySelector<HTMLButtonElement>("em button.chat-timestamp-link")!;
    expect(tsBtn).toBeTruthy();
    expect(tsBtn.dataset.timestampSeconds).toBe("250");
    tsBtn.click();
    expect(seek).toHaveBeenCalledWith(250);

    const editorEl = host.querySelector<HTMLTextAreaElement>("#editor")!;
    expect(editorEl.value).toContain("{{frame:04:10 | 推导公式}}");
    drawer.dispose();
  });
});
