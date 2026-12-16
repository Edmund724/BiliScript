import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createManageVideoNotesToolDescriptor,
  MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY,
  MANAGE_VIDEO_NOTES_TOOL_NAME,
  parseFlexibleTimestampSeconds,
  resolveManageVideoNotesApproval,
  type ManageVideoNotesExecutionRequest
} from "../../apps/extension/src/ai/manage-video-notes-tool.js";
import {
  runToolLoop,
  type RequestToolApprovalFn,
  type ToolApprovalRequest,
  type ToolStatusPayload
} from "../../apps/extension/src/ai/tool-loop.js";
import type { ChatMessage } from "@biliscript/core/ai/types";
import { createVideoNotesToolExecutor } from "../../apps/extension/src/notes/video-notes-tool-executor.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import {
  loadVideoHighlights,
  resetHighlightMemoryStoreForTests
} from "../../apps/extension/src/notes/highlights-store.js";
import { loadVideoNoteDraft } from "../../apps/extension/src/notes/note-draft-store.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";

const PROVIDER = { baseUrl: "https://api.example.com/v1", model: "test-model", apiKey: "sk-test" };

function sseData(delta: unknown, finishReason?: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      }
    }),
    { status: 200 }
  );
}

function makeToolCallRound(callId: string, args: Record<string, unknown>): string[] {
  return [
    sseData({
      tool_calls: [
        {
          index: 0,
          id: callId,
          type: "function",
          function: {
            name: MANAGE_VIDEO_NOTES_TOOL_NAME,
            arguments: JSON.stringify(args)
          }
        }
      ]
    }),
    sseData({}, "tool_calls")
  ];
}

function makeTextRound(text: string): string[] {
  return [sseData({ content: text }), sseData({}, "stop")];
}

function createFakeOffscreenPort(onNoteRequest: (requestId: string, emit: (msg: unknown) => void) => void) {
  const listeners: Array<(msg: unknown) => Promise<void> | void> = [];
  const posted: Array<Record<string, unknown>> = [];
  const emit = (msg: unknown) => Promise.all(listeners.map((fn) => fn(msg)));
  const port = {
    name: "offscreen-chat",
    postMessage: vi.fn((msg: Record<string, unknown>) => {
      posted.push(msg);
      if (msg.type === "note-tool-request" && typeof msg.requestId === "string") {
        onNoteRequest(msg.requestId, (reply) => {
          void emit(reply);
        });
      }
    }),
    onMessage: {
      addListener: (fn: (msg: unknown) => Promise<void> | void) => listeners.push(fn)
    },
    onDisconnect: {
      addListener: vi.fn()
    }
  } as unknown as chrome.runtime.Port;
  return { port, posted, emit };
}

describe("manage_video_notes 聚合工具、分级审批与高亮去重", () => {
  beforeEach(() => {
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-manage-notes-test-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
  });

  afterEach(() => {
    resetHighlightMemoryStoreForTests();
    resetSubtitleStoreClientForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("add_highlight 与草稿读写修改在工具循环中全部免审批直跑，高亮严格去重且发射 custom_tool 状态", async () => {
    const activeCtx = {
      site: "bilibili" as const,
      bvid: "BV1tool00001",
      cid: "501",
      aid: "100",
      url: "https://www.bilibili.com/video/BV1tool00001",
      contextKey: "video:BV1tool00001|501"
    };
    const execute = createVideoNotesToolExecutor({
      getActiveContext: () => activeCtx
    });
    const descriptor = createManageVideoNotesToolDescriptor({
      execute,
      defaultExportTarget: "download"
    });
    const requestApproval = vi.fn<RequestToolApprovalFn>();
    const statuses: ToolStatusPayload[] = [];
    const responses = [
      makeToolCallRound("c1", { action: "add_highlight", text: "核心金句 A", timestamp: "02:15" }),
      makeToolCallRound("c2", { action: "add_highlight", text: "核心金句 A", timestamp: 135 }),
      makeToolCallRound("c3", { action: "append_draft", heading: "要点汇总", content: "第一轮提炼结论" }),
      makeToolCallRound("c4", { action: "replace_section", heading: "要点汇总", content: "修订后的完整结论" }),
      makeToolCallRound("c5", { action: "read_draft" }),
      makeTextRound("已为你整理并更新视频笔记草稿。")
    ];
    let round = 0;
    const seenToolResults: string[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { messages?: ChatMessage[] };
      const lastMsg = body.messages?.[body.messages.length - 1];
      if (lastMsg?.role === "tool") {
        seenToolResults.push(lastMsg.content);
      }
      return sseResponse(responses[round++] ?? makeTextRound("完成"));
    });

    await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: true,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "记录金句并更新草稿" }],
      maxToolCalls: 0,
      executeSearch: vi.fn(),
      extraTools: [descriptor],
      requestApproval,
      onToolStatus: (payload) => statuses.push(payload)
    });

    expect(requestApproval).not.toHaveBeenCalled();
    expect(seenToolResults[0]).toContain("已将金句写入");
    expect(seenToolResults[1]).toContain("已存在");
    expect(seenToolResults[4]).toContain("修订后的完整结论");

    const highlights = await loadVideoHighlights("BV1tool00001");
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toMatchObject({ text: "核心金句 A", from: 135, source: "subtitle" });

    const draft = await loadVideoNoteDraft(activeCtx);
    expect(draft?.markdown).toBe("## 要点汇总\n\n修订后的完整结论");

    const doneStatuses = statuses.filter((s) => s.tool === "custom_tool" && s.status === "done");
    expect(doneStatuses).toHaveLength(5);
  });

  it("触发本地磁盘导出时弹出 #55 内联审批卡，拒绝时安全返回工具回执且不执行落盘", async () => {
    const dispatchExport = vi.fn(async () => ({
      ok: true as const,
      target: "download" as const,
      method: "background-download" as const,
      fileName: "demo.md"
    }));
    const activeCtx = {
      site: "bilibili" as const,
      bvid: "BV1appr0001",
      cid: "601",
      aid: "101",
      url: "https://www.bilibili.com/video/BV1appr0001",
      contextKey: "video:BV1appr0001|601"
    };
    const execute = createVideoNotesToolExecutor({
      getActiveContext: () => activeCtx,
      dispatchExport
    });
    const descriptor = createManageVideoNotesToolDescriptor({
      execute,
      defaultExportTarget: "download",
      downloadSubdir: "BiliScriptNotes"
    });

    const capturedApprovals: ToolApprovalRequest[] = [];
    const requestApproval: RequestToolApprovalFn = vi.fn(async (req) => {
      capturedApprovals.push(req);
      return "deny" as const;
    });
    const responses = [
      makeToolCallRound("c1", { action: "append_draft", content: "准备导出的草稿" }),
      makeToolCallRound("c2", { action: "export_note", target: "default" }),
      makeTextRound("好的，已尊重你的决定取消本地导出。")
    ];
    let round = 0;
    const toolReceipts: string[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { messages?: ChatMessage[] };
      const lastMsg = body.messages?.[body.messages.length - 1];
      if (lastMsg?.role === "tool") {
        toolReceipts.push(lastMsg.content);
      }
      return sseResponse(responses[round++] ?? makeTextRound("完成"));
    });

    await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: true,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "把笔记导出到本地" }],
      maxToolCalls: 0,
      executeSearch: vi.fn(),
      extraTools: [descriptor],
      requestApproval
    });

    expect(capturedApprovals).toHaveLength(1);
    expect(capturedApprovals[0]).toMatchObject({
      toolName: MANAGE_VIDEO_NOTES_TOOL_NAME,
      approvalKey: MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY,
      riskLevel: "medium"
    });
    expect(capturedApprovals[0]?.detail).toContain("BiliScriptNotes");
    expect(dispatchExport).not.toHaveBeenCalled();
    expect(toolReceipts[1]).toContain("用户已拒绝执行工具");
  });

  it("本地导出批准「本会话始终允许」后同会话复导免再审批，Obsidian 目标直跑免审批", async () => {
    const dispatchExport = vi.fn(async (opts?: { target?: "download" | "obsidian"; aiNoteMarkdown?: string }) => ({
      ok: true as const,
      target: opts?.target ?? ("download" as const),
      method: opts?.target === "obsidian" ? ("obsidian" as const) : ("background-download" as const),
      fileName: "video.md"
    }));
    const activeCtx = {
      site: "youtube" as const,
      bvid: "abc123XYZ00",
      cid: "yt",
      aid: "",
      url: "https://www.youtube.com/watch?v=abc123XYZ00",
      contextKey: "video:youtube:abc123XYZ00"
    };
    const execute = createVideoNotesToolExecutor({
      getActiveContext: () => activeCtx,
      dispatchExport,
      getCapturedFrames: () => [{ seconds: 42, dataUrl: "data:image/webp;base64,AAAA" }]
    });
    const descriptor = createManageVideoNotesToolDescriptor({
      execute,
      defaultExportTarget: "download"
    });

    const requestApproval: RequestToolApprovalFn = vi.fn(async () => "allow-session" as const);
    const sessionApprovedKeys = new Set<string>();
    const responses = [
      makeToolCallRound("c1", { action: "append_draft", content: "## 结论\n测试导出内容" }),
      makeToolCallRound("c2", { action: "export_note", target: "obsidian" }),
      makeToolCallRound("c3", { action: "export_note", target: "download" }),
      makeToolCallRound("c4", { action: "export_note", target: "download" }),
      makeTextRound("已完成导出。")
    ];
    let round = 0;
    const fetchImpl = vi.fn(async () => sseResponse(responses[round++] ?? makeTextRound("完成")));

    await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: true,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "先写 Obsidian 再导出本地两遍" }],
      maxToolCalls: 0,
      executeSearch: vi.fn(),
      extraTools: [descriptor],
      requestApproval,
      sessionApprovedKeys
    });

    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(sessionApprovedKeys.has(MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY)).toBe(true);
    expect(dispatchExport).toHaveBeenCalledTimes(3);
    expect(dispatchExport).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        target: "obsidian",
        aiNoteMarkdown: "## 结论\n测试导出内容",
        useActiveSessionNote: false
      })
    );
    expect(dispatchExport).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: "download",
        capturedFrames: [{ seconds: 42, dataUrl: "data:image/webp;base64,AAAA" }]
      })
    );
  });

  it("时间戳宽容解析与 Offscreen 双向 note-tool-request/result 通信及 stop 取消正常", async () => {
    expect(parseFlexibleTimestampSeconds(95)).toBe(95);
    expect(parseFlexibleTimestampSeconds("01:35")).toBe(95);
    expect(parseFlexibleTimestampSeconds("[01:02:03]")).toBe(3723);
    expect(parseFlexibleTimestampSeconds("42.5s")).toBe(42.5);
    expect(parseFlexibleTimestampSeconds("invalid")).toBeNull();

    const { port: fakePort, posted, emit } = createFakeOffscreenPort((requestId, reply) => {
      queueMicrotask(() => {
        reply({
          action: "note-tool-result",
          requestId,
          ok: true,
          content: "已写入草稿 12 字",
          meta: "12 字"
        });
      });
    });

    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn(async (msg: { type?: string }) => {
          const table: Record<string, unknown> = {
            "resolve-ai-provider": { ok: true, provider: PROVIDER, apiKey: "sk-test" },
            "check-provider-origin": { granted: true, status: "granted" }
          };
          return table[msg.type ?? ""] ?? { ok: true };
        })
      },
      permissions: {
        contains: vi.fn(async () => true)
      }
    });

    let executedOutcome = "";
    attachOffscreenChatPort(fakePort, {
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder: async () => async ({ extraTools }) => {
        const noteTool = extraTools?.find((t) => t.name === MANAGE_VIDEO_NOTES_TOOL_NAME);
        expect(noteTool).toBeDefined();
        const res = await noteTool!.execute({
          call: {
            id: "call-off-1",
            type: "function",
            function: {
              name: MANAGE_VIDEO_NOTES_TOOL_NAME,
              arguments: JSON.stringify({ action: "append_draft", content: "跨进程测试草稿" } satisfies ManageVideoNotesExecutionRequest)
            }
          },
          rawArguments: JSON.stringify({ action: "append_draft", content: "跨进程测试草稿" }),
          parsedArgs: { action: "append_draft", content: "跨进程测试草稿" },
          hopIndex: 1,
          emitStatus: vi.fn(),
          emitNotice: vi.fn()
        });
        executedOutcome = res.content;
        return {};
      }
    });

    await emit({
      action: "chat",
      context: {
        site: "bilibili",
        bvid: "BV1off00001",
        cid: "900",
        subtitleBody: [{ from: 0, to: 3, content: "字幕" }]
      },
      contextKey: "video:BV1off00001|900",
      prompt: "帮我追加到草稿",
      noteExportTarget: "download"
    });

    expect(executedOutcome).toBe("已写入草稿 12 字");
    expect(posted.some((m) => m.type === "note-tool-request" && m.action === "append_draft")).toBe(true);
  });

  it("默认导出目标为 obsidian 时显式触发本地下载审批忽略隐藏态 downloadSubdir，切回 download 后恢复展示", () => {
    const obsidianModeApproval = resolveManageVideoNotesApproval(
      { action: "export_note", target: "download" },
      { defaultExportTarget: "obsidian", downloadSubdir: "HiddenNotes" }
    );
    expect(obsidianModeApproval).toMatchObject({
      approvalKey: MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY,
      detail: "浏览器默认下载目录"
    });

    const downloadModeApproval = resolveManageVideoNotesApproval(
      { action: "export_note", target: "download" },
      { defaultExportTarget: "download", downloadSubdir: "HiddenNotes" }
    );
    expect(downloadModeApproval).toMatchObject({
      approvalKey: MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY,
      detail: "目录：HiddenNotes"
    });
  });
});
