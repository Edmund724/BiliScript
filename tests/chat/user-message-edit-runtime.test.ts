// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatRuntime, type ChatRuntimePort } from "../../apps/extension/src/chat/chat-runtime.js";
import {
  applyContextToMain,
  applyConversationIdentity,
  chatSessionState,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import { BUILTIN_SLASH_SKILLS, expandSlashSkillTurn } from "../../apps/extension/src/chat/slash-skills.js";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { setWidgetHost } from "@biliscript/reader/ui/widget-player";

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
    disconnect() {},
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

function createSkillSlotFixture(initialSkillId: string | null) {
  let attachedSkillId = initialSkillId;
  const consumeAttachedSlashSkill = vi.fn((expectedId: string) => {
    if (attachedSkillId !== expectedId) {
      return false;
    }
    attachedSkillId = null;
    return true;
  });
  return {
    get: () => attachedSkillId,
    set: (next: string | null) => {
      attachedSkillId = next;
    },
    consumeAttachedSlashSkill
  };
}

function createControllablePassGate() {
  let blocker: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const ensureCurrentContextForSend = vi.fn(async () => {
    if (blocker) {
      await blocker;
    }
    return { pass: true as const };
  });
  return {
    ensureCurrentContextForSend,
    hold() {
      blocker = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    release() {
      release?.();
      blocker = null;
      release = null;
    }
  };
}

function createRuntimeHarness(
  targetDoc: Document = document,
  overrides: Partial<Parameters<typeof createChatRuntime>[0]> = {}
) {
  targetDoc.body.innerHTML = `
    <div id="messages"></div>
    <textarea id="input"></textarea>
  `;
  const messages = targetDoc.getElementById("messages") as HTMLElement;
  const input = targetDoc.getElementById("input") as HTMLTextAreaElement;
  const ports: ReturnType<typeof createFakePort>[] = [];
  const persistCalls: Array<{ transcriptMode?: string; clearSummaryAnchor?: boolean } | undefined> = [];
  const ensureCurrentContextForSend = vi.fn(async () => ({ pass: true as const }));
  const onEditRollbackReplay = vi.fn();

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
    ensureCurrentContextForSend,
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
      }),
    onEditRollbackReplay,
    ...overrides
  });

  return { messages, input, ports, persistCalls, ensureCurrentContextForSend, onEditRollbackReplay, runtime };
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

it("自测流式作答与多张同题卡重开后按卡恢复，重做隔离，删对话清空", async ({ onTestFinished }) => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const db = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  setWidgetHost({ quizProgress: db });
  onTestFinished(() => {
    setWidgetHost(undefined);
    vi.unstubAllGlobals();
  });
  const id = "conv-quiz" as ConversationId;
  applyConversationIdentity({ id, history: [] });
  const { messages, ports, runtime } = createRuntimeHarness(document, {
    store: {
      isCurrent: key => key === id,
      persistCurrent: async () => {
        await db.upsertConversationAtomic({ conversation: { id, updatedAt: 123, messages: [...chatSessionState.chatHistory] } });
      }
    }
  });
  const card = ["```biliscript-quiz", JSON.stringify({ questions: [
    { id: "q", question: "甲", options: ["一", "二"], answer: [1] },
    { id: "q", question: "乙", type: "multi", options: ["一", "二", "三"], answer: [0, 2] }
  ] }), "```"].join("\n");
  const content = card + "\n\n" + card;
  const options = () => messages.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-opt");
  const scores = () => messages.querySelectorAll(".biliscript-nw-quiz-score");
  const replay = createConversationReplay({ renderer: runtime, updateLayout() {}, clearSuggestions() {} });
  void runtime.sendTurn("请出两组题");
  await vi.waitFor(() => expect(ports).toHaveLength(1));
  ports[0]!.emit({ type: "token", data: content });
  await vi.waitFor(() => expect(options()).toHaveLength(10));
  options()[1]!.click();
  ports[0]!.emit({ type: "done" });
  options()[2]!.click();
  messages.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-reveal")[2]!.click();
  await vi.waitFor(async () => expect(await db.getQuizProgress(id)).toHaveLength(3));
  const stored = await db.getConversation(id);
  expect(stored?.messages?.at(-1)?.content).toBe(content);
  expect(stored?.updatedAt).toBe(123);
  replay.render();
  await replay.inFlight;
  expect(scores()[0]?.textContent).toBe("已答 1/2 · 对 1");
  expect(options()[2]?.getAttribute("aria-pressed")).toBe("true");
  expect(options()[2]?.disabled).toBe(false);
  expect(scores()[1]?.textContent).toBe("2 题");
  expect(messages.querySelectorAll(".biliscript-nw-quiz-status")[2]?.textContent).toContain("参考答案");
  messages.querySelector<HTMLButtonElement>(".biliscript-nw-quiz-reset")!.click();
  await vi.waitFor(async () => expect(await db.getQuizProgress(id)).toHaveLength(1));
  replay.render();
  await replay.inFlight;
  expect(options()[1]?.disabled).toBe(false);
  expect(options()[2]?.getAttribute("aria-pressed")).toBe("false");
  expect(messages.querySelectorAll(".biliscript-nw-quiz-status")[2]?.textContent).toContain("参考答案");
  expect(await db.getConversation(id)).toEqual(stored);
  await db.deleteConversationAtomic([id]);
  expect(await db.getQuizProgress(id)).toEqual([]);
});

describe("历史用户消息原地编辑、停流与原子截断重发", () => {
  async function editPreviousQuestion() {
    const harness = createRuntimeHarness();
    const { messages, input, ports, runtime, onEditRollbackReplay } = harness;
    const attachment = { name: "原资料.txt", mime: "text/plain", content: "123", byteLength: 3 };
    const image = { mime: "image/png", data: "AAAA" };
    const id = mustConversationId("conv-edit-failure");
    applyConversationIdentity({
      id,
      history: [
        { role: "user", content: "首问" },
        { role: "assistant", content: "首答" },
        { role: "user", content: "旧问题", attachments: [attachment], images: [image] },
        { role: "assistant", content: "旧答案" },
        { role: "user", content: "后续问题" },
        { role: "assistant", content: "后续答案" }
      ]
    });
    const replay = createConversationReplay({ renderer: runtime, updateLayout() {}, clearSuggestions() {} });
    onEditRollbackReplay.mockImplementation(() => replay.render());
    replay.render();
    await replay.inFlight;
    input.value = "新问题";
    const user = messages.querySelectorAll<HTMLDivElement>(".chat-msg-user")[1]!;
    user.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const area = user.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    area.value = "新问题";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    user.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    return { ...harness, attachment, image, replay };
  }

  it("编辑发送后报错保留旧记录和新草稿，重试沿用原附件并在成功后只替换一次", async () => {
    const { messages, input, ports, persistCalls, attachment, image, replay } = await editPreviousQuestion();
    ports[0]!.emit({ type: "error", error: "临时断线" });
    await replay.inFlight;
    expect(persistCalls).toHaveLength(0);
    expect(chatSessionState.chatHistory.map(item => item.content)).toEqual(["首问", "首答", "旧问题", "旧答案", "后续问题", "后续答案"]);
    expect(messages.textContent).toContain("后续答案");
    messages.querySelector<HTMLButtonElement>(".chat-msg-retry-btn")!.click();
    await vi.waitFor(() => expect(ports).toHaveLength(2));
    expect(ports[1]!.posted[0]).toMatchObject({
      prompt: "新问题", images: [image], attachments: [attachment], history: [{ content: "首问" }, { content: "首答" }]
    });
    ports[1]!.emit({ type: "token", data: "新答案" });
    ports[1]!.emit({ type: "done" });
    expect(persistCalls).toHaveLength(1);
    expect(input.value).toBe("新问题");
    expect(chatSessionState.chatHistory.map(item => item.content)).toEqual(["首问", "首答", "新问题", "新答案"]);
    expect(messages.textContent).not.toContain("后续答案");
  });

  it("停止无输出的编辑恢复原回答，不写入空回复", async () => {
    const { messages, ports, persistCalls, replay } = await editPreviousQuestion();
    ports[0]!.emit({ type: "stopped", reason: "已停止生成" });
    await replay.inFlight;
    expect(persistCalls).toHaveLength(0);
    expect(chatSessionState.chatHistory.at(-1)?.content).toBe("后续答案");
    expect(messages.textContent).toContain("后续答案");
  });

  it("停止已有输出的编辑保留部分回答并截断后续", async () => {
    const { ports, persistCalls } = await editPreviousQuestion();
    ports[0]!.emit({ type: "token", data: "部分回答" });
    ports[0]!.emit({ type: "stopped", reason: "已停止生成" });
    expect(persistCalls).toHaveLength(1);
    expect(chatSessionState.chatHistory).toMatchObject([
      { content: "首问" }, { content: "首答" }, { content: "新问题" }, { content: "部分回答", stopped: true }
    ]);
  });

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
    expect(secondUserNode.querySelector(".chat-msg-edit-box")).toBeNull();
    expect(secondUserNode.querySelector("select")).toBeNull();
    expect(secondUserNode.querySelector(".chat-msg-user-body.chat-msg-edit-bubble")).not.toBeNull();
    const textarea = secondUserNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    expect(textarea.value).toBe("/code 只看前半段");
    expect(secondUserNode.querySelector(".chat-input-slash-token")?.getAttribute("data-slash-command")).toBe("code");
    expect(secondUserNode.querySelectorAll(".chat-msg-edit-images .chat-image-item").length).toBe(1);

    textarea.value = "/code 只看后半段并发锁";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    const submitBtn = secondUserNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!;
    submitBtn.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(2);
    });

    expect(inFlightPort.posted.some((m) => (m as { action?: string }).action === "stop")).toBe(true);
    expect(persistCalls.some((opts) => opts?.clearSummaryAnchor === true)).toBe(false);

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
    expect(chatSessionState.currentConversationMeta?.summaryAnchor).toBeUndefined();
    expect(persistCalls.some((opts) => opts?.clearSummaryAnchor === true)).toBe(true);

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

  it("跨视频编辑历史消息透传原视频上下文、保留会话身份并屏蔽当前页原生视频与截帧工具", async () => {
    const confirmRegenerationContext = vi.fn(() => true);
    const canUseVideoFrameTool = vi.fn(async () => true);
    const getNativeVideoPayload = vi.fn(() => ({
      enabled: true,
      videoUrl: "https://www.youtube.com/watch?v=othervideo"
    }));
    const getPlaybackCursorSeconds = vi.fn(() => 99);
    const { messages, ports, ensureCurrentContextForSend, runtime } = createRuntimeHarness(document, {
      confirmRegenerationContext,
      canUseVideoFrameTool,
      getNativeVideoPayload,
      getPlaybackCursorSeconds
    });

    const originalContext = {
      site: "bilibili" as const,
      bvid: "BV1origin",
      cid: "111",
      title: "原视频",
      url: "https://www.bilibili.com/video/BV1origin",
      isVideoContext: true,
      subtitleBody: [{ from: 0, to: 10, content: "原视频字幕" }]
    };
    const newPageContext = {
      site: "bilibili" as const,
      bvid: "BV1other",
      cid: "222",
      title: "另一页视频",
      url: "https://www.bilibili.com/video/BV1other",
      isVideoContext: true,
      subtitleBody: [{ from: 0, to: 10, content: "另一页字幕" }]
    };

    applyContextToMain(newPageContext, "video:BV1other|222");
    chatSessionStateForTests.liveContextData = { ...newPageContext };
    chatSessionStateForTests.liveContextKey = "video:BV1other|222";

    const convId = "conv-cross-video" as ConversationId;
    applyConversationIdentity({
      id: convId,
      meta: {
        id: convId,
        title: "原视频",
        contextKey: "video:BV1origin|111",
        contextTitle: "原视频",
        contextUrl: "https://www.bilibili.com/video/BV1origin",
        isVideoContext: true,
        pinnedContext: false,
        resolvedContext: originalContext
      },
      history: [
        { role: "user", content: "原视频第一问", contextKey: "video:BV1origin|111" },
        { role: "assistant", content: "原视频第一答" }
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
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    textarea.value = "改写原视频问题";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(1);
    });

    expect(confirmRegenerationContext).toHaveBeenCalledTimes(1);
    expect(ensureCurrentContextForSend).not.toHaveBeenCalled();
    expect(chatSessionState.currentConversationId).toBe(convId);

    const payload = ports[0]!.posted[0] as {
      context: { bvid?: string; title?: string };
      contextKey: string;
      nativeVideo?: unknown;
      playbackCursorSeconds?: number;
      videoFrameToolEnabled?: boolean;
    };
    expect(payload.contextKey).toBe("video:BV1origin|111");
    expect(payload.context.bvid).toBe("BV1origin");
    expect(payload.context.title).toBe("原视频");
    expect(payload.nativeVideo).toBeUndefined();
    expect(payload.playbackCursorSeconds).toBeUndefined();
    expect(payload.videoFrameToolEnabled).toBeUndefined();
    expect(canUseVideoFrameTool).not.toHaveBeenCalled();
  });

  it("编辑重发异步等待期间切换会话时不会用旧会话数据回滚覆盖新会话", async () => {
    let resolveGate!: (val: { pass: false; kind: "cancelled" }) => void;
    const gatePromise = new Promise<{ pass: false; kind: "cancelled" }>((resolve) => {
      resolveGate = resolve;
    });
    const { messages, onEditRollbackReplay, runtime } = createRuntimeHarness(document, {
      ensureCurrentContextForSend: () => gatePromise
    });

    const oldConvId = "conv-old" as ConversationId;
    const newConvId = "conv-new" as ConversationId;
    applyConversationIdentity({
      id: oldConvId,
      meta: {
        id: oldConvId,
        title: "旧会话",
        contextKey: "video:BV1test|100",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test",
        isVideoContext: true,
        pinnedContext: true,
        resolvedContext: { ...chatSessionState.contextData! }
      },
      history: [
        { role: "user", content: "旧问1", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "旧答1" }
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
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    textarea.value = "改写旧问";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();

    await Promise.resolve();
    await Promise.resolve();

    applyConversationIdentity({
      id: newConvId,
      meta: {
        id: newConvId,
        title: "新会话",
        contextKey: "video:BV1test|100",
        isVideoContext: true,
        pinnedContext: true
      },
      history: [
        { role: "user", content: "新会话提问", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "新会话回答" }
      ]
    });

    resolveGate({ pass: false, kind: "cancelled" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(chatSessionState.currentConversationId).toBe(newConvId);
    expect(chatSessionState.chatHistory.map((m) => m.content)).toEqual(["新会话提问", "新会话回答"]);
    expect(onEditRollbackReplay).not.toHaveBeenCalled();
  });

  it("失败重试同步按技能 ID 消费输入框胶囊；异步等待期间用户换挂其他技能不会被误清", async () => {
    const skillSlot = createSkillSlotFixture("builtin:code");
    const gate = createControllablePassGate();
    const restoredDrafts: Array<{ slashSkill?: { id: string }; userInput?: string }> = [];
    const { messages, input, ports, runtime } = createRuntimeHarness(document, {
      ensureCurrentContextForSend: gate.ensureCurrentContextForSend,
      consumeAttachedSlashSkill: skillSlot.consumeAttachedSlashSkill,
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn(),
        onTurnFailedRestoreDraft: (draft) => {
          restoredDrafts.push(draft);
          skillSlot.set(draft.slashSkill?.id ?? skillSlot.get());
          input.value = draft.userInput ?? "";
        }
      }
    });

    const codeExpanded = expandSlashSkillTurn(
      { id: "builtin:code", command: "code", name: "代码提取", source: "builtin" },
      "只要并发部分",
      { site: "bilibili" }
    );
    input.value = "只要并发部分";
    await runtime.sendTurn(codeExpanded.historyContent, {
      slashSkill: codeExpanded.skillMeta,
      userInput: codeExpanded.userInput,
      outgoingPrompt: codeExpanded.outgoingPrompt
    });
    expect(skillSlot.get()).toBeNull();
    expect(ports.length).toBe(1);

    ports[0]!.emit({ type: "error", error: "网络超时" });
    expect(skillSlot.get()).toBe("builtin:code");
    expect(input.value).toBe("只要并发部分");
    expect(restoredDrafts).toHaveLength(1);

    const retryBtn = messages.querySelector<HTMLButtonElement>(".chat-msg-retry-btn")!;
    retryBtn.click();
    await vi.waitFor(() => {
      expect(ports.length).toBe(2);
    });
    expect(skillSlot.get()).toBeNull();
    expect(input.value).toBe("");
    ports[1]!.emit({ type: "token", data: "重试成功" });
    ports[1]!.emit({ type: "done" });

    skillSlot.set("builtin:clips");
    input.value = "";
    gate.hold();
    const pendingSend = runtime.sendTurn("/clips", {
      slashSkill: { id: "builtin:clips", command: "clips", name: "精华看点", source: "builtin" },
      userInput: "",
      outgoingPrompt: "提炼看点"
    });
    skillSlot.set("builtin:quiz");
    gate.release();
    await pendingSend;

    expect(skillSlot.consumeAttachedSlashSkill).toHaveBeenLastCalledWith("builtin:clips");
    expect(skillSlot.get()).toBe("builtin:quiz");
  });

  it.each(["regenerate", "continue"])("%s 成功仅保存本轮引用来源，失败不更改原提问", async action => {
    const { messages, ports, runtime } = createRuntimeHarness();
    const source = { title: "旧引用", url: "https://example.com/old" };
    const original = { role: "user" as const, content: "根据网页回答", webSources: [source] };
    applyConversationIdentity({
      id: mustConversationId("conv-sources"),
      history: [original, { role: "assistant", content: "", stopped: true }]
    });
    const replay = createConversationReplay({ renderer: runtime, updateLayout() {}, clearSuggestions() {} });
    replay.render();
    await replay.inFlight;
    const click = () => messages.querySelector<HTMLButtonElement>(`.chat-msg-${action}-btn`)!.click();
    click();
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    ports[0]!.emit({ type: "error", error: "断线" });
    expect(chatSessionState.chatHistory[0]).toMatchObject({ webSources: [source] });
    click();
    await vi.waitFor(() => expect(ports).toHaveLength(2));
    ports[1]!.emit({ type: "token", data: "新回复" });
    ports[1]!.emit({ type: "done" });
    expect(chatSessionState.chatHistory[0]).not.toHaveProperty("webSources");
    expect(original.webSources).toEqual([source]);
  });

  it("空正文已停止轮次点击继续生成（continue-empty）时同样展开原用户消息的 /slash 技能模板", async () => {
    const { messages, ports, runtime } = createRuntimeHarness();
    const convId = "conv-continue-empty" as ConversationId;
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
        {
          role: "user",
          content: "/note 重点总结结论",
          slashSkill: { id: "builtin:note", command: "note", name: "视频笔记", source: "builtin" },
          userInput: "重点总结结论",
          contextKey: "video:BV1test|100"
        },
        {
          role: "assistant",
          content: "",
          thinking: "思考中中断",
          stopped: true
        }
      ]
    });

    const replay = createConversationReplay({
      renderer: runtime,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const continueBtn = messages.querySelector<HTMLButtonElement>(".chat-msg-continue-btn")!;
    continueBtn.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(1);
    });
    const payload = ports[0]!.posted[0] as { prompt: string; turnKind: string };
    expect(payload.turnKind).toBe("video-note");
    expect(payload.prompt).toContain("Markdown 视频笔记");
    expect(payload.prompt).toContain("重点总结结论");
    expect(payload.prompt).not.toBe("/note 重点总结结论");
  });

  it("编辑气泡内直接通过 / 触发技能菜单、选择与移除技能，不渲染下拉选择器与外框", async () => {
    const { messages, ports, runtime } = createRuntimeHarness(document, {
      getAvailableSlashSkills: () => BUILTIN_SLASH_SKILLS.slice()
    });
    const convId = "conv-edit-slash" as ConversationId;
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
        { role: "user", content: "原始问题", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "原始回答" }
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
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();

    expect(userNode.querySelector("select")).toBeNull();
    expect(userNode.querySelector(".chat-msg-edit-box")).toBeNull();
    expect(userNode.querySelector(".chat-msg-user-body.chat-msg-edit-bubble")).not.toBeNull();
    expect(userNode.querySelector(".chat-msg-edit-actions")).not.toBeNull();

    const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    const menu = userNode.querySelector<HTMLDivElement>(".chat-msg-edit-slash-menu")!;
    expect(menu.hidden).toBe(true);

    textarea.value = "/co";
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);
    expect(menu.querySelector(".chat-slash-item")?.getAttribute("data-slash-command")).toBe("code");

    const escMenu = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea.dispatchEvent(escMenu);
    expect(menu.hidden).toBe(true);
    expect(userNode.classList.contains("is-editing")).toBe(true);

    textarea.value = "/cod";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);

    const enterSelect = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    textarea.dispatchEvent(enterSelect);
    expect(menu.hidden).toBe(true);
    expect(textarea.value).toBe("/code ");
    expect(userNode.querySelector(".chat-input-slash-token")?.getAttribute("data-slash-command")).toBe("code");

    textarea.value = "/code 仅保留异步部分";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();

    await vi.waitFor(() => {
      expect(ports.length).toBe(1);
    });
    const sent = ports[0]!.posted[0] as { prompt: string };
    expect(sent.prompt).toContain("提取并拼合");
    expect(sent.prompt).toContain("仅保留异步部分");
  });

  it("内联编辑空输入为真禁用态（无 aria-busy），异步提交期间挂起 aria-busy 繁忙锁定态", async () => {
    let resolveGate!: (val: { pass: false; kind: "cancelled" }) => void;
    const gatePromise = new Promise<{ pass: false; kind: "cancelled" }>((resolve) => {
      resolveGate = resolve;
    });
    const { messages, runtime } = createRuntimeHarness(document, {
      ensureCurrentContextForSend: () => gatePromise
    });
    const convId = "conv-edit-busy" as ConversationId;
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
        { role: "user", content: "原始提问", contextKey: "video:BV1test|100" },
        { role: "assistant", content: "原始回复" }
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
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    const submitBtn = userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!;

    textarea.value = "   ";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.getAttribute("aria-busy")).toBeNull();

    textarea.value = "修改后的提问";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(false);
    expect(submitBtn.getAttribute("aria-busy")).toBeNull();

    submitBtn.click();
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.getAttribute("aria-busy")).toBe("true");

    resolveGate({ pass: false, kind: "cancelled" });
    await vi.waitFor(() => expect(userNode.classList.contains("is-editing")).toBe(false));
    expect(userNode.textContent).toContain("原始提问");
    expect(messages.textContent).toContain("原始回复");
  });
});
