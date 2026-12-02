// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatRuntime, type ChatRuntimePort } from "../../extension/chat/chat-runtime.js";
import {
  applyContextToMain,
  applyConversationIdentity,
  chatSessionState,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "../../extension/chat/chat-state.js";
import { createConversationReplay } from "../../extension/chat/replay.js";
import { expandSlashSkillTurn } from "../../extension/chat/slash-skills.js";
import type { ConversationId } from "../../extension/shared/brand.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";

function createFakePort() {
  const posted: unknown[] = [];
  const messageListeners: Array<(msg: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const port: ChatRuntimePort & {
    posted: unknown[];
    emit: (msg: unknown) => void;
    triggerDisconnect: () => void;
  } = {
    name: "offscreen-chat",
    posted,
    postMessage(message: unknown) {
      posted.push(message);
    },
    disconnect() {
      disconnectListeners.slice().forEach((fn) => fn());
    },
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      }
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListeners.push(fn);
      }
    },
    emit(msg: unknown) {
      messageListeners.slice().forEach((fn) => fn(msg));
    },
    triggerDisconnect() {
      disconnectListeners.slice().forEach((fn) => fn());
    }
  };
  return port;
}

function createRuntimeHarness(targetDoc: Document = document) {
  targetDoc.body.innerHTML = `
    <div id="messages"></div>
    <textarea id="input"></textarea>
  `;
  const messages = targetDoc.getElementById("messages") as HTMLElement;
  const input = targetDoc.getElementById("input") as HTMLTextAreaElement;
  const ports: ReturnType<typeof createFakePort>[] = [];
  const persistCalls: Array<{ transcriptMode?: string; clearSummaryAnchor?: boolean } | undefined> = [];

  const runtime = createChatRuntime({
    messages,
    input,
    store: {
      isCurrent: (id) => id === chatSessionState.currentConversationId,
      persistCurrent: async (opts) => {
        persistCalls.push(opts);
      }
    },
    ui: {
      setStreamingUiState: vi.fn(),
      messagesNotice: { show: vi.fn(), clear: vi.fn() },
      inputNotice: { show: vi.fn(), clear: vi.fn() },
      hideHistoryPopover: vi.fn(),
      removeCenteredState: vi.fn(),
      removeSuggestions: vi.fn(),
      showSetupBlockedState: vi.fn(),
      autosizeInput: vi.fn()
    },
    ensureCurrentContextForSend: async () => ({ pass: true }),
    getProviderId: () => "p1",
    getSelectedModel: () => "gpt-4o",
    getTimestampNavDeps: () => ({
      contextUrl: "https://www.bilibili.com/video/BV1test",
      isContextValid: () => true,
      notice: vi.fn(),
      seek: () => 0
    }),
    connectPort: () => {
      const p = createFakePort();
      ports.push(p);
      return p;
    },
    expandSlashSkill: (skill, userInput) =>
      expandSlashSkillTurn(skill, userInput, {
        site: "bilibili",
        supportsHotComments: true,
        notePromptPreset: "general"
      })
  });

  return { messages, input, ports, persistCalls, runtime };
}

beforeEach(() => {
  resetChatSessionStateForTests();
  chatSessionStateForTests.aiPrefs.aiSystemPrompt = "STATIC_SYSTEM_PREFIX_V1";
  applyContextToMain(
    {
      site: "bilibili",
      bvid: "BV1test",
      cid: "100",
      title: "测试视频",
      url: "https://www.bilibili.com/video/BV1test",
      isVideoContext: true,
      subtitleBody: [{ from: 0, to: 10, content: "字幕内容" }]
    },
    "video:BV1test|100"
  );
  chatSessionStateForTests.liveContextData = { ...chatSessionState.contextData! };
  chatSessionStateForTests.liveContextKey = "video:BV1test|100";
});

describe("历史用户消息原地编辑、停流与原子截断重发", () => {
  it("编辑早期消息并提交时先安全停流、原子截断后续轮次并失效失配摘要锚点，系统提示词保持不变", async () => {
    const { messages, ports, persistCalls, runtime } = createRuntimeHarness();
    const convId = "conv-edit-1" as ConversationId;
    const sampleImage = { mime: "image/png", data: "AAAA" };

    applyConversationIdentity({
      id: convId,
      meta: {
        id: convId,
        title: "测试视频",
        contextKey: "video:BV1test|100",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test",
        isVideoContext: true,
        pinnedContext: true,
        resolvedContext: { ...chatSessionState.contextData! },
        summaryAnchor: {
          text: "前两轮归档摘要",
          coveredMessageCount: 4,
          updatedAt: 100
        }
      },
      history: [
        { role: "user", content: "第一问", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "第一答" },
        {
          role: "user",
          content: "/code 只看前半段",
          slashSkill: { id: "builtin:code", command: "code", name: "代码提取", source: "builtin" },
          userInput: "只看前半段",
          images: [sampleImage],
          contextKey: "video:BV1test|100"
        },
        { role: "assistant", content: "第二答" },
        { role: "user", content: "第三问", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "第三答" }
      ]
    });

    const replay = createConversationReplay({
      renderer: runtime,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const userNodes = messages.querySelectorAll<HTMLDivElement>(".chat-msg-user");
    expect(userNodes.length).toBe(3);

    void runtime.sendTurn("第四问（流式进行中）");
    await vi.waitFor(() => {
      expect(ports.length).toBe(1);
    });
    const inFlightPort = ports[0]!;
    inFlightPort.postMessage = vi.fn((msg: unknown) => {
      inFlightPort.posted.push(msg);
      if (typeof msg === "object" && msg !== null && (msg as { action?: string }).action === "stop") {
        queueMicrotask(() => {
          inFlightPort.emit({ type: "stopped", reason: "已停止生成" });
        });
      }
    });

    const secondUserNode = userNodes[1]!;
    const editBtn = secondUserNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!;
    editBtn.click();

    expect(secondUserNode.classList.contains("is-editing")).toBe(true);
    const textarea = secondUserNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    expect(textarea.value).toBe("只看前半段");
    expect(secondUserNode.querySelector(".chat-skill-pill")?.getAttribute("data-slash-command")).toBe("code");
    expect(secondUserNode.querySelectorAll(".chat-msg-edit-images .chat-image-item").length).toBe(1);

    textarea.value = "只看后半段并发锁";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    const submitBtn = secondUserNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!;
    submitBtn.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(2);
    });

    expect(inFlightPort.posted.some((m) => (m as { action?: string }).action === "stop")).toBe(true);
    expect(chatSessionState.currentConversationMeta?.summaryAnchor).toBeUndefined();
    expect(persistCalls.some((opts) => opts?.clearSummaryAnchor === true)).toBe(true);

    const resentPort = ports[1]!;
    const resentPayload = resentPort.posted[0] as {
      prompt: string;
      history: Array<{ role: string; content: string }>;
      images?: Array<{ mime: string; data: string }>;
      context: { aiSystemPrompt: string };
    };
    expect(resentPayload.history).toEqual([
      { role: "user", content: "第一问", contextKey: "video:BV1test|100" },
      { role: "assistant", content: "第一答" }
    ]);
    expect(resentPayload.prompt).toContain("提取并拼合");
    expect(resentPayload.prompt).toContain("只看后半段并发锁");
    expect(resentPayload.images).toEqual([sampleImage]);
    expect(resentPayload.context.aiSystemPrompt).toBe("STATIC_SYSTEM_PREFIX_V1");

    resentPort.emit({ type: "token", data: "新的代码分析" });
    resentPort.emit({ type: "done" });

    expect(chatSessionState.chatHistory).toHaveLength(4);
    expect(chatSessionState.chatHistory[2]).toMatchObject({
      role: "user",
      content: "/code 只看后半段并发锁",
      userInput: "只看后半段并发锁",
      slashSkill: { command: "code" }
    });
    expect(chatSessionState.chatHistory[3]).toMatchObject({
      role: "assistant",
      content: "新的代码分析"
    });
  });

  it("取消编辑完整保留原会话与 DOM；编辑晚于摘要锚点的消息时保留既有有效摘要锚点", async () => {
    const { messages, ports, runtime } = createRuntimeHarness();
    const convId = "conv-edit-2" as ConversationId;
    const validAnchor = {
      text: "前两轮归档摘要",
      coveredMessageCount: 4,
      updatedAt: 200
    };

    applyConversationIdentity({
      id: convId,
      meta: {
        id: convId,
        title: "测试视频",
        contextKey: "video:BV1test|100",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test",
        isVideoContext: true,
        pinnedContext: true,
        resolvedContext: { ...chatSessionState.contextData! },
        summaryAnchor: { ...validAnchor }
      },
      history: [
        { role: "user", content: "q1", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "a2" },
        { role: "user", content: "q3", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "a3" }
      ]
    });

    const replay = createConversationReplay({
      renderer: runtime,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const thirdUser = messages.querySelectorAll<HTMLDivElement>(".chat-msg-user")[2]!;
    thirdUser.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const textarea = thirdUser.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    textarea.value = "临时修改";
    thirdUser.querySelector<HTMLButtonElement>(".chat-msg-edit-cancel-btn")!.click();

    expect(thirdUser.classList.contains("is-editing")).toBe(false);
    expect(thirdUser.querySelector(".chat-msg-user-body")?.textContent).toBe("q3");
    expect(chatSessionState.chatHistory).toHaveLength(6);
    expect(chatSessionState.currentConversationMeta?.summaryAnchor).toEqual(validAnchor);

    thirdUser.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const editArea2 = thirdUser.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    editArea2.value = "q3-edited";
    editArea2.dispatchEvent(new Event("input", { bubbles: true }));
    thirdUser.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(1);
    });
    const sent = ports[0]!.posted[0] as { summaryAnchor?: { coveredMessageCount: number }; prompt: string };
    expect(sent.prompt).toBe("q3-edited");
    expect(sent.summaryAnchor?.coveredMessageCount).toBe(4);
    expect(chatSessionState.currentConversationMeta?.summaryAnchor).toEqual(validAnchor);
  });

  it("在独立窗口跨文档中打开和取消消息编辑保持节点归属与焦点不泄漏", async () => {
    const realm = createDetachedRealm();
    try {
      const { messages, runtime } = createRuntimeHarness(realm.doc);
      const convId = "conv-detached-1" as ConversationId;

      applyConversationIdentity({
        id: convId,
        meta: {
          id: convId,
          title: "测试视频",
          contextKey: "video:BV1test|100",
          contextTitle: "测试视频",
          contextUrl: "https://www.bilibili.com/video/BV1test",
          isVideoContext: true,
          pinnedContext: true,
          resolvedContext: { ...chatSessionState.contextData! }
        },
        history: [
          { role: "user", content: "独立窗口提问", contextKey: "video:BV1test|100" },
          { role: "assistant", content: "独立窗口回答" }
        ]
      });

      const replay = createConversationReplay({
        renderer: runtime,
        updateLayout: vi.fn(),
        clearSuggestions: vi.fn()
      });
      replay.render();
      await replay.inFlight;

      const userNode = messages.querySelector<HTMLDivElement>(".chat-msg-user")!;
      const editBtn = userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!;
      editBtn.click();

      const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
      expect(textarea.ownerDocument).toBe(realm.doc);
      expect(realm.doc.activeElement).toBe(textarea);

      textarea.dispatchEvent(
        new (realm.win as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true
        })
      );
      expect(userNode.classList.contains("is-editing")).toBe(false);
      expect(realm.doc.activeElement).toBe(editBtn);
    } finally {
      realm.close();
    }
  });
});
