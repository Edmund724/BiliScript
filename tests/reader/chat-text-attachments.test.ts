import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain } from "../helpers/reader-skeleton.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import { applyConversationIdentity, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { TestState } from "./reader-test-env.js";

const { gatewayMock, gatewayCoreMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async (_count?: number) => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  }
}));

vi.mock("../../apps/extension/src/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments,
  fetchHotCommentsResult: async () => ({ comments: [], status: "fetch_failed", error: "无法获取视频 aid" })
}));
vi.mock("../../apps/extension/src/bilibili/bg-transport.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));

let state: TestState;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let lazyChat: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js");

interface FakePort {
  name: string;
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emit: (msg: unknown) => void;
  onMessage: { addListener: (fn: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
}

const ports: FakePort[] = [];

function stubChrome(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: { sendMessage: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: ReturnType<typeof vi.fn> };
      onChanged: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    };
  };
  chromeStub.runtime.sendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({
      ok: true,
      providers: [{ id: "p1", name: "平台一", model: "模型一", enabled: true }]
    }),
    "get-settings": () => ({ ok: true, settings: {} }),
    "subtitle-cache": () => ({ handled: false }),
    "ensure-offscreen": () => ({ ok: true, ensured: true })
  });
  chromeStub.runtime.connect = vi.fn(() => {
    const messageListeners = new Set<(msg: unknown) => void>();
    const port: FakePort = {
      name: "offscreen-chat",
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      emit: (msg: unknown) => {
        messageListeners.forEach((fn) => fn(msg));
      },
      onMessage: { addListener: (fn) => { messageListeners.add(fn); } },
      onDisconnect: { addListener: () => {} }
    };
    queueMicrotask(() => messageListeners.forEach((fn) => fn({ __offscreenAck: true })));
    ports.push(port);
    return port;
  });
  chromeStub.storage.local = createMemoryStorageArea();
  chromeStub.storage.sync.set = vi.fn(async () => {});
}

function stubCanvasPrimitives(): void {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 400, height: 300 }))
  );
  vi.spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    measureText: vi.fn(() => ({ width: 0 }))
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(window.HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback: BlobCallback) => {
    callback(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/webp" }));
  });
}

async function activateChat(): Promise<void> {
  state.clip.title = "实战代码视频";
  state.clip.bvid = "BV1att000001";
  state.clip.cid = "101";
  state.clip.aid = "9001";
  state.clip.subtitleFetchState = "ready";
  state.clip.subtitleBody = [{ from: 0, to: 10, content: "代码排障讲解" }];
  const chat = await lazyChat.ensureReaderChatTab();
  await chat.ensureChatTabActivated();
}

function dispatchFileInputChange(fileInput: HTMLInputElement, files: File[]): void {
  Object.defineProperty(fileInput, "files", {
    value: files,
    configurable: true
  });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
}

function dispatchDrop(target: HTMLElement, files: File[]): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types: ["Files"], files },
    configurable: true
  });
  target.dispatchEvent(event);
  return event;
}

function dispatchPasteFiles(target: HTMLElement, files: File[]): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: files.map((file) => ({
        kind: "file",
        type: file.type,
        getAsFile: () => file
      }))
    },
    configurable: true
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  resetModuleState();
  resetChatSessionStateForTests();
  document.body.innerHTML = "";
  ports.length = 0;
  stubCanvasPrimitives();
  setLocationUrl(READER_MODE_URL);
  state = (await import("@biliscript/reader/state/page-state")).state as TestState;
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  uiRenderer.ensureUiReady({ forceRecreate: true });
  mountPlayerChain();
  stubChrome();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("对话输入栏本地纯文本附件（选择/拖拽/粘贴/预览/共存/回放/独立窗口）", () => {
  it("生成中追加图文，编辑待发消息时本轮结束，保存后按修改内容携附件发送且保留新草稿", async () => {
    await activateChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const enter = () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    input.value = "第一问";
    enter();
    await vi.waitFor(() => expect(ports[0]?.postMessage).toHaveBeenCalledTimes(1));
    dispatchPasteFiles(input, [
      new File(["文件内容"], "note.txt", { type: "text/plain" }),
      new File([new Uint8Array([1, 2, 3])], "screen.png", { type: "image/png" })
    ]);
    await vi.waitFor(() => {
      expect(document.querySelector(".chat-file-chip:not(.is-pending)")).not.toBeNull();
      expect(document.querySelector(".chat-image-open .chat-image-thumb")).not.toBeNull();
    });
    input.value = "原始追问";
    enter();
    await vi.waitFor(() => expect(document.querySelector(".chat-follow-ups li")).not.toBeNull());
    const panel = document.querySelector<HTMLElement>(".chat-follow-ups")!;
    panel.querySelector<HTMLButtonElement>('button[aria-label="编辑待发消息"]')!.click();
    const editor = panel.querySelector("textarea")!;
    expect(editor.value).toBe("原始追问");
    editor.value = "对比笔记和图片";
    input.value = "保留新草稿";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    ports[0]!.emit({ type: "token", data: "首轮回答" });
    ports[0]!.emit({ type: "done" });
    await vi.waitFor(() => expect(document.getElementById(ids.readingChatSendBtn)?.getAttribute("aria-label")).toBe("发送"));
    expect(ports).toHaveLength(1);
    expect(editor.value).toBe("对比笔记和图片");
    panel.querySelector<HTMLButtonElement>("li button:last-child")!.click();
    await vi.waitFor(() => expect(ports[1]?.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      prompt: "对比笔记和图片",
      images: [expect.objectContaining({ mime: "image/webp" })],
      attachments: [expect.objectContaining({ name: "note.txt", content: "文件内容" })]
    })));
    expect(input.value).toBe("保留新草稿");
    expect(panel.hidden).toBe(true);
  });

  it("支持点击附件按钮、拖拽与粘贴导入纯文本文件，与图片并存发送并弹出原文预览", async () => {
    await activateChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const toolsBtn = document.getElementById(ids.readingChatToolsBtn) as HTMLButtonElement;
    const toolsMenu = document.getElementById(ids.readingChatToolsMenu) as HTMLElement;
    const attachBtn = document.getElementById(ids.readingChatAttachBtn) as HTMLButtonElement;
    const fileInput = document.getElementById(ids.readingChatFileInput) as HTMLInputElement;
    const fileStrip = document.getElementById(ids.readingChatFileStrip) as HTMLElement;
    const imageStrip = document.getElementById(ids.readingChatImageStrip) as HTMLElement;
    const inputCard = input.closest<HTMLElement>(".chat-input-card")!;

    expect(toolsMenu.contains(attachBtn)).toBe(true);
    expect(toolsMenu.hidden).toBe(true);
    toolsBtn.click();
    expect(toolsMenu.hidden).toBe(false);

    const clickSpy = vi.spyOn(fileInput, "click").mockImplementation(() => {});
    attachBtn.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(toolsMenu.hidden).toBe(true);

    const codeFile = new File(["export const port = 3000;\n"], "server.ts", { type: "text/typescript" });
    dispatchFileInputChange(fileInput, [codeFile]);
    await vi.waitFor(() => {
      expect(fileStrip.hidden).toBe(false);
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(1);
    });

    const logFile = new File(["ERROR 500 timeout\n"], "error.log", { type: "text/plain" });
    const imgFile = new File([new Uint8Array([1, 2, 3])], "screen.png", { type: "image/png" });
    dispatchDrop(inputCard, [logFile, imgFile]);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(2);
      expect(imageStrip.querySelectorAll(".chat-image-open .chat-image-thumb")).toHaveLength(1);
    });

    const mdFile = new File(["# 讲义笔记\n要点一"], "notes.md", { type: "text/markdown" });
    const pasteEvent = dispatchPasteFiles(input, [mdFile]);
    expect(pasteEvent.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(3);
    });

    const previewBtn = fileStrip.querySelector<HTMLButtonElement>(".chat-file-chip-open")!;
    previewBtn.click();
    const dialog = document.querySelector<HTMLDialogElement>("dialog.chat-text-viewer")!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector(".chat-text-viewer-name")?.textContent).toBe("server.ts");
    expect(dialog.querySelector(".chat-text-viewer-body")?.textContent).toBe("export const port = 3000;\n");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector("dialog.chat-text-viewer")).toBeNull();

    const removeLastBtn = fileStrip.querySelectorAll<HTMLButtonElement>(".chat-file-chip-remove")[2]!;
    removeLastBtn.click();
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(2);

    input.value = "对照截图和日志排查问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0]?.postMessage).toHaveBeenCalledTimes(1);
    });

    const posted = ports[0]!.postMessage.mock.calls[0]![0] as {
      prompt?: string;
      images?: Array<{ mime: string; data: string }>;
      attachments?: Array<{ name: string; content: string }>;
    };
    expect(posted.prompt).toBe("对照截图和日志排查问题");
    expect(posted.images).toHaveLength(1);
    expect(posted.attachments?.map((a) => a.name)).toEqual(["server.ts", "error.log"]);
    expect(fileStrip.hidden).toBe(true);
    expect(imageStrip.hidden).toBe(true);

    const bubbleChips = document.querySelectorAll(".chat-msg-user .chat-msg-user-files .chat-file-chip-open");
    expect(bubbleChips).toHaveLength(2);
    (bubbleChips[1] as HTMLButtonElement).click();
    expect(document.querySelector("dialog.chat-text-viewer .chat-text-viewer-body")?.textContent).toBe("ERROR 500 timeout\n");
  });

  it("严格执行单消息最多 4 个文本附件、单文件 <= 200 KB 与拒绝二进制文件提示", async () => {
    await activateChat();
    const fileInput = document.getElementById(ids.readingChatFileInput) as HTMLInputElement;
    const fileStrip = document.getElementById(ids.readingChatFileStrip) as HTMLElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;

    const fiveFiles = [
      new File(["a"], "1.ts", { type: "text/typescript" }),
      new File(["b"], "2.ts", { type: "text/typescript" }),
      new File(["c"], "3.ts", { type: "text/typescript" }),
      new File(["d"], "4.ts", { type: "text/typescript" }),
      new File(["e"], "5.ts", { type: "text/typescript" })
    ];
    dispatchFileInputChange(fileInput, fiveFiles);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(4);
      expect(messages.textContent).toContain("最多 4 个文本附件");
    });

    fileStrip.querySelector<HTMLButtonElement>(".chat-file-chip-remove")!.click();
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(3);

    const pdfFile = new File(["%PDF-1.7"], "doc.pdf", { type: "application/pdf" });
    dispatchFileInputChange(fileInput, [pdfFile]);
    await vi.waitFor(() => {
      expect(messages.textContent).toContain("暂不支持 PDF 或 Office 文档");
    });
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(3);

    const oversized = new File([new Uint8Array(200 * 1024 + 8).fill(0x61)], "big.log", { type: "text/plain" });
    dispatchFileInputChange(fileInput, [oversized]);
    await vi.waitFor(() => {
      expect(messages.textContent).toContain("超过 200 KB 上限");
    });
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(3);
  });

  it("历史回放准确还原用户气泡文件名胶囊并支持点击展开原文预览", async () => {
    const messagesEl = document.createElement("main");
    document.body.appendChild(messagesEl);
    const renderer = createChatStreamRenderer({
      messages: messagesEl,
      getTimestampNavDeps: () => ({
        contextUrl: "",
        isContextValid: () => true,
        notice: () => {},
        seek: () => null,
        getSubtitlePreview: () => null,
        tooltipContainer: messagesEl
      })
    });
    const replay = createConversationReplay({
      renderer,
      updateLayout: () => {},
      clearSuggestions: () => {}
    });

    applyConversationIdentity({
      id: "conv_replay_att" as ConversationId,
      history: [
        {
          role: "user",
          content: "帮我看下这个 JSON",
          attachments: [
            {
              name: "config.json",
              mime: "application/json",
              content: '{"debug": true}',
              byteLength: 15
            }
          ]
        },
        {
          role: "assistant",
          content: "已确认 debug 为 true。"
        }
      ]
    });

    replay.render();
    await replay.inFlight;

    const chipBtn = messagesEl.querySelector<HTMLButtonElement>(".chat-msg-user-files .chat-file-chip-open");
    expect(chipBtn).not.toBeNull();
    expect(chipBtn?.textContent).toContain("config.json");
    expect(chipBtn?.textContent).toContain("15 B");

    chipBtn!.click();
    const viewer = document.querySelector<HTMLDialogElement>("dialog.chat-text-viewer");
    expect(viewer).not.toBeNull();
    expect(viewer?.querySelector(".chat-text-viewer-body")?.textContent).toBe('{"debug": true}');
  });

  it("迁移至独立窗口文档后选文件、拖拽、预览弹窗与移除均在独立文档正常工作", async () => {
    await activateChat();
    const readingView = document.getElementById(ids.readingView)!;
    const detachedDoc = document.implementation.createHTMLDocument("Detached Reader");
    detachedDoc.body.appendChild(detachedDoc.adoptNode(readingView));

    const inputCard = detachedDoc.querySelector<HTMLElement>(".chat-input-card")!;
    const fileStrip = detachedDoc.getElementById(ids.readingChatFileStrip)!;
    const fileInput = detachedDoc.getElementById(ids.readingChatFileInput) as HTMLInputElement;

    const droppedFile = new File(["SELECT * FROM users;\n"], "query.sql", { type: "application/sql" });
    dispatchDrop(inputCard, [droppedFile]);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(1);
    });

    const pickedFile = new File(["key: value\n"], "config.yaml", { type: "text/yaml" });
    dispatchFileInputChange(fileInput, [pickedFile]);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(2);
    });

    fileStrip.querySelector<HTMLButtonElement>(".chat-file-chip-open")!.click();
    expect(document.querySelector("dialog.chat-text-viewer")).toBeNull();
    const detachedViewer = detachedDoc.querySelector<HTMLDialogElement>("dialog.chat-text-viewer");
    expect(detachedViewer).not.toBeNull();
    expect(detachedViewer?.querySelector(".chat-text-viewer-body")?.textContent).toBe("SELECT * FROM users;\n");

    detachedViewer!.querySelector<HTMLButtonElement>(".chat-text-viewer-close")!.click();
    expect(detachedDoc.querySelector("dialog.chat-text-viewer")).toBeNull();

    fileStrip.querySelector<HTMLButtonElement>(".chat-file-chip-remove")!.click();
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(1);
  });

  it("继续生成（continue-append）不重复注入文本附件，重新生成（regenerate）正常重新携带原附件", async () => {
    await activateChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const fileInput = document.getElementById(ids.readingChatFileInput) as HTMLInputElement;
    const fileStrip = document.getElementById(ids.readingChatFileStrip) as HTMLElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;

    dispatchFileInputChange(fileInput, [new File(["export const ok = 1;\n"], "app.ts", { type: "text/typescript" })]);
    await vi.waitFor(() => {
      expect(fileStrip.querySelectorAll(".chat-file-chip:not(.is-pending)")).toHaveLength(1);
    });

    input.value = "请分析代码";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0]!.postMessage).toHaveBeenCalledTimes(1);
    });

    ports[0]!.emit({ type: "token", data: "前半段分析" });
    ports[0]!.emit({ type: "stopped" });
    await vi.waitFor(() => {
      expect(messages.querySelector<HTMLButtonElement>(".chat-msg-continue-btn")).not.toBeNull();
    });

    messages.querySelector<HTMLButtonElement>(".chat-msg-continue-btn")!.click();
    await vi.waitFor(() => {
      expect(ports).toHaveLength(2);
      expect(ports[1]!.postMessage).toHaveBeenCalledTimes(1);
    });
    const continuePayload = ports[1]!.postMessage.mock.calls[0]![0] as {
      prompt: string;
      attachments?: Array<{ name: string }>;
      history: Array<{ role: string; attachments?: Array<{ name: string }> }>;
    };
    expect(continuePayload.prompt).toBe("继续");
    expect(continuePayload.attachments).toBeUndefined();
    expect(continuePayload.history[0]?.attachments?.map((a) => a.name)).toEqual(["app.ts"]);

    ports[1]!.emit({ type: "token", data: "，后半段完成" });
    ports[1]!.emit({ type: "done" });
    await vi.waitFor(() => {
      const regenBtn = messages.querySelector<HTMLButtonElement>(".chat-msg-regenerate-btn");
      expect(regenBtn).not.toBeNull();
      expect(regenBtn?.disabled).toBe(false);
    });

    messages.querySelector<HTMLButtonElement>(".chat-msg-regenerate-btn")!.click();
    await vi.waitFor(() => {
      expect(ports).toHaveLength(3);
      expect(ports[2]!.postMessage).toHaveBeenCalledTimes(1);
    });
    const regenPayload = ports[2]!.postMessage.mock.calls[0]![0] as {
      prompt: string;
      attachments?: Array<{ name: string }>;
      history: unknown[];
    };
    expect(regenPayload.prompt).toBe("请分析代码");
    expect(regenPayload.attachments?.map((a) => a.name)).toEqual(["app.ts"]);
    expect(regenPayload.history).toEqual([]);
  });
});
