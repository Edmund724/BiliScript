// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { setActiveReaderHost, resetActiveReaderHost } from "@biliscript/reader/shared/active-host";
import { createChatSuggestionsSlot } from "../../apps/extension/src/reader/chat/suggestions-slot.js";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import { createToolApprovalCard } from "@biliscript/reader/chat/render/tool-approval-card";
import { createUserMessageEditController } from "@biliscript/reader/chat/user-message-edit";
import {
  appendChatHistory,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import {
  resetQuickPromptCacheForTests,
  writeCachedQuickPrompts
} from "@biliscript/reader/chat/quick-prompt-cache";
import { state } from "@biliscript/reader/state/page-state";

interface MockAnimCall {
  target: Element;
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  options: number | KeyframeAnimationOptions | undefined;
  anim: MockAnimationHandle;
}

interface MockAnimationHandle {
  cancelled: boolean;
  didFinish: boolean;
  effect: { target: Element };
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  cancel: () => void;
  triggerFinish: () => void;
  triggerCancel: () => void;
}

function createMockAnimation(target: Element): MockAnimationHandle {
  const finishListeners: Array<() => void> = [];
  const cancelListeners: Array<() => void> = [];
  const handle: MockAnimationHandle = {
    cancelled: false,
    didFinish: false,
    effect: { target },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn =
        typeof listener === "function"
          ? () => listener(new Event(type))
          : () => listener.handleEvent(new Event(type));
      if (type === "finish") finishListeners.push(fn);
      if (type === "cancel") cancelListeners.push(fn);
    },
    cancel() {
      if (handle.cancelled) return;
      handle.cancelled = true;
      const list = cancelListeners.splice(0);
      for (const fn of list) fn();
    },
    triggerFinish() {
      if (handle.didFinish || handle.cancelled) return;
      handle.didFinish = true;
      const list = finishListeners.splice(0);
      for (const fn of list) fn();
    },
    triggerCancel() {
      handle.cancel();
    }
  };
  return handle;
}

function triggerCrossDocHostChange(): void {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const detachedDoc = iframe.contentDocument;
  const detachedWin = iframe.contentWindow;
  if (detachedDoc && detachedWin) {
    setActiveReaderHost(detachedDoc, detachedWin);
  }
  resetActiveReaderHost();
  iframe.remove();
}

function installAnimateMock(): { calls: MockAnimCall[]; restore: () => void } {
  const calls: MockAnimCall[] = [];
  const original = Element.prototype.animate;
  Element.prototype.animate = function mockAnimate(
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const anim = createMockAnimation(this);
    calls.push({ target: this, keyframes, options, anim });
    return anim as unknown as Animation;
  };
  return {
    calls,
    restore: () => {
      Element.prototype.animate = original;
    }
  };
}

function mockMatchMedia(matchesByQuery: Record<string, boolean>): () => void {
  const original = window.matchMedia;
  window.matchMedia = vi.fn((query: string) => ({
    matches: Boolean(matchesByQuery[query]),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false)
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}

function mountReaderShell(attrs: Record<string, string> = {}): {
  view: HTMLDivElement;
  messages: HTMLDivElement;
} {
  const view = document.createElement("div");
  view.id = "biliscript-reading-view";
  for (const [k, v] of Object.entries(attrs)) {
    view.setAttribute(k, v);
  }
  const chat = document.createElement("div");
  chat.className = "biliscript-reading-chat";
  const messages = document.createElement("div");
  messages.className = "chat-messages";
  chat.appendChild(messages);
  view.appendChild(chat);
  document.body.appendChild(view);
  return { view, messages };
}

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({ left, top, width, height })
  };
}

beforeEach(() => {
  resetModuleState();
  resetActiveReaderHost();
  resetChatSessionStateForTests();
  resetQuickPromptCacheForTests();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-panel-resizing");
});

afterEach(() => {
  resetActiveReaderHost();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-panel-resizing");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Phase 4.4 (#175): 实时首条发送建议区退场与用户气泡上浮入场", () => {
  it("空态实时首条发送时，建议区立即脱离布局流并播放约 110ms 淡出轻缩，完成后彻底移除；普通 clear 保持同步零动效", () => {
    const animateMock = installAnimateMock();
    try {
      const { messages } = mountReaderShell();
      chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
      chatSessionStateForTests.contextData = {
        isVideoContext: true,
        title: "测试视频",
        url: "https://www.bilibili.com/video/BV1test000000"
      };
      state.clip.setBvid("BV1test000000");
      state.clip.setCid("1");
      state.clip.setSubtitleBody([{ from: 0, to: 5, content: "字幕" }]);
      writeCachedQuickPrompts("video:BV1test000000|1", ["总结要点", "核心论据"]);

      const slot = createChatSuggestionsSlot({
        messages,
        id: "test-suggestions-live",
        onPick: vi.fn()
      });
      slot.reset();

      const sugNode = messages.querySelector<HTMLElement>(".chat-suggestions")!;
      vi.spyOn(messages, "getBoundingClientRect").mockReturnValue(makeDomRect(0, 0, 420, 600));
      vi.spyOn(sugNode, "getBoundingClientRect").mockReturnValue(makeDomRect(20, 120, 380, 220));

      slot.clear({ animate: true });

      expect(slot.isPresent()).toBe(false);
      expect(sugNode.getAttribute("data-biliscript-closing")).toBe("1");
      expect(sugNode.getAttribute("aria-hidden")).toBe("true");
      expect(sugNode.hasAttribute("inert")).toBe(true);
      expect(sugNode.id).toBe("");
      expect(sugNode.style.top).toBe("120px");
      expect(sugNode.style.left).toBe("20px");
      expect(sugNode.style.width).toBe("380px");
      expect(animateMock.calls).toHaveLength(1);
      expect(animateMock.calls[0]?.options).toMatchObject({ duration: 110 });

      animateMock.calls[0]?.anim.triggerFinish();
      expect(sugNode.isConnected).toBe(false);

      slot.reset();
      const plainNode = messages.querySelector<HTMLElement>(".chat-suggestions")!;
      slot.clear();
      expect(plainNode.isConnected).toBe(false);
      expect(animateMock.calls).toHaveLength(1);
    } finally {
      animateMock.restore();
    }
  });

  it("建议区退场受减少动效、面板缩放抑制，且跨文档切换时立即清理退场节点无泄漏", () => {
    const animateMock = installAnimateMock();
    const restoreMedia = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    try {
      const { messages } = mountReaderShell();
      chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
      chatSessionStateForTests.contextData = { isVideoContext: true, title: "测试", url: location.href };
      const slot = createChatSuggestionsSlot({ messages, id: "test-sug-rm", onPick: vi.fn() });

      slot.reset();
      slot.clear({ animate: true });
      expect(messages.querySelector(".chat-suggestions")).toBeNull();
      expect(animateMock.calls).toHaveLength(0);

      restoreMedia();
      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      slot.reset();
      slot.clear({ animate: true });
      expect(messages.querySelector(".chat-suggestions")).toBeNull();
      expect(animateMock.calls).toHaveLength(0);

      document.documentElement.removeAttribute("data-biliscript-panel-resizing");
      slot.reset();
      slot.clear({ animate: true });
      expect(animateMock.calls).toHaveLength(1);
      expect(messages.querySelector(".chat-suggestions[data-biliscript-closing='1']")).not.toBeNull();

      triggerCrossDocHostChange();
      expect(animateMock.calls[0]?.anim.cancelled).toBe(true);
      expect(messages.querySelector(".chat-suggestions")).toBeNull();
    } finally {
      restoreMedia();
      animateMock.restore();
    }
  });

  it("实时用户气泡在 flyme 标准态带轻柔焦入场并自动清理；editorial/降透明/强制配色零柔焦；减少动效/缩放与历史回放零动画", async () => {
    vi.useFakeTimers();
    const { view, messages } = mountReaderShell({ "data-palette": "flyme" });
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });

    const liveFlyme = renderer.messageArea.appendUserMessage("实时提问", { source: "live" }) as HTMLDivElement;
    expect(liveFlyme.dataset.liveEnter).toBe("1");
    expect(liveFlyme.dataset.softBlur).toBe("1");

    liveFlyme.dispatchEvent(new Event("animationend"));
    expect(liveFlyme.dataset.liveEnter).toBeUndefined();
    expect(liveFlyme.dataset.softBlur).toBeUndefined();

    view.setAttribute("data-palette", "editorial");
    const liveEditorial = renderer.messageArea.appendUserMessage("刊物提问", { source: "live" }) as HTMLDivElement;
    expect(liveEditorial.dataset.liveEnter).toBe("1");
    expect(liveEditorial.dataset.softBlur).toBe("1");

    view.setAttribute("data-palette", "flyme");
    view.setAttribute("data-biliscript-reduce-transparency", "1");
    const liveReduceTrans = renderer.messageArea.appendUserMessage("降透明", { source: "live" }) as HTMLDivElement;
    expect(liveReduceTrans.dataset.liveEnter).toBe("1");
    expect(liveReduceTrans.dataset.softBlur).toBe("1");

    view.removeAttribute("data-biliscript-reduce-transparency");
    const restoreForced = mockMatchMedia({ "(forced-colors: active)": true });
    const liveForced = renderer.messageArea.appendUserMessage("高对比", { source: "live" }) as HTMLDivElement;
    expect(liveForced.dataset.liveEnter).toBe("1");
    expect(liveForced.dataset.softBlur).toBeUndefined();
    restoreForced();

    const restoreReduced = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    const liveReduced = renderer.messageArea.appendUserMessage("无动效", { source: "live" }) as HTMLDivElement;
    expect(liveReduced.dataset.liveEnter).toBeUndefined();
    expect(liveReduced.dataset.softBlur).toBeUndefined();
    restoreReduced();

    view.setAttribute("data-biliscript-script-resizing", "1");
    const liveResizing = renderer.messageArea.appendUserMessage("缩放中", { source: "live" }) as HTMLDivElement;
    expect(liveResizing.dataset.liveEnter).toBeUndefined();
    expect(liveResizing.dataset.softBlur).toBeUndefined();
    view.removeAttribute("data-biliscript-script-resizing");

    const liveCrossDoc = renderer.messageArea.appendUserMessage("跨文档", { source: "live" }) as HTMLDivElement;
    expect(liveCrossDoc.dataset.liveEnter).toBe("1");
    triggerCrossDocHostChange();
    expect(liveCrossDoc.dataset.liveEnter).toBeUndefined();
    expect(liveCrossDoc.dataset.softBlur).toBeUndefined();

    vi.useRealTimers();
    appendChatHistory(
      { role: "user", content: "历史问题一" },
      { role: "assistant", content: "历史回答一", thinking: "历史思考过程" }
    );
    const replay = createConversationReplay({
      renderer: {
        messageArea: renderer.messageArea,
        setAutoScroll: renderer.setAutoScroll,
        scrollToBottom: renderer.scrollToBottom
      },
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const replayedUser = messages.querySelector<HTMLElement>(".chat-msg-user")!;
    expect(replayedUser.dataset.liveEnter).toBeUndefined();
    expect(replayedUser.dataset.softBlur).toBeUndefined();
  });
});

describe("Phase 4.4 (#175): 思考链防裁切 content-visibility 临时豁免与清理守卫", () => {
  it("非流式消息思考链整体与单步折展期间临时豁免 content-visibility，仅在 grid-template-rows 落定或兜底后恢复，减少动效/缩放/跨文档零残留", async () => {
    const { view, messages } = mountReaderShell();
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });

    appendChatHistory(
      { role: "user", content: "测试思考链" },
      { role: "assistant", content: "结论内容", thinking: "详细推理步骤一与步骤二" }
    );
    const replay = createConversationReplay({
      renderer: {
        messageArea: renderer.messageArea,
        setAutoScroll: renderer.setAutoScroll,
        scrollToBottom: renderer.scrollToBottom
      },
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const msgEl = messages.querySelector<HTMLElement>(".chat-msg-assistant")!;
    const chainEl = msgEl.querySelector<HTMLElement>(".chat-thought-chain")!;
    const headBtn = chainEl.querySelector<HTMLButtonElement>(".chat-thought-chain-head")!;
    const stepBtn = chainEl.querySelector<HTMLButtonElement>(".chat-thought-step-head")!;
    const stepPanel = chainEl.querySelector<HTMLElement>(".chat-thought-step-panel")!;

    expect(msgEl.classList.contains("chat-msg-streaming")).toBe(false);
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();

    headBtn.click();
    expect(chainEl.dataset.motionAnimating).toBe("1");
    expect(msgEl.dataset.motionAnimating).toBe("1");

    const opacityEvent = new Event("transitionend");
    Object.defineProperty(opacityEvent, "propertyName", { value: "opacity" });
    chainEl.dispatchEvent(opacityEvent);
    expect(chainEl.dataset.motionAnimating).toBe("1");

    const gridEvent = new Event("transitionend");
    Object.defineProperty(gridEvent, "propertyName", { value: "grid-template-rows" });
    chainEl.dispatchEvent(gridEvent);
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();

    stepBtn.click();
    expect(chainEl.dataset.motionAnimating).toBe("1");
    expect(msgEl.dataset.motionAnimating).toBe("1");

    const stepGridEvent = new Event("transitionend");
    Object.defineProperty(stepGridEvent, "propertyName", { value: "grid-template-rows" });
    stepPanel.dispatchEvent(stepGridEvent);
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();

    headBtn.click();
    expect(chainEl.dataset.motionAnimating).toBe("1");
    triggerCrossDocHostChange();
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();

    view.setAttribute("data-biliscript-script-resizing", "1");
    headBtn.click();
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();
    view.removeAttribute("data-biliscript-script-resizing");

    const restoreReduced = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    headBtn.click();
    expect(chainEl.dataset.motionAnimating).toBeUndefined();
    expect(msgEl.dataset.motionAnimating).toBeUndefined();
    restoreReduced();
  });
});

describe("Phase 4.4 (#175): 工具审批卡片 Grid 1fr->0fr 收起与状态徽章交叉淡换", () => {
  it("审批落定时立即标记 actions hidden+inert，并触发状态徽章交叉淡换；结束后移除幽灵节点，减少动效与缩放瞬时落位", () => {
    const animateMock = installAnimateMock();
    try {
      const { view, messages } = mountReaderShell();
      const card = createToolApprovalCard({
        doc: document,
        request: {
          requestId: "req_motion_1",
          callId: "call_motion_1",
          toolName: "export_markdown_file",
          approvalKey: "export_markdown_file",
          title: "写入本地笔记",
          summary: "写入本地 Markdown 笔记文件",
          riskLevel: "high"
        },
        onDecision: vi.fn()
      });
      messages.appendChild(card.root);

      const actions = card.root.querySelector<HTMLElement>(".chat-tool-approval-actions")!;
      const actionsInner = actions.querySelector<HTMLElement>(".chat-tool-approval-actions-inner");
      const badge = card.root.querySelector<HTMLElement>(".chat-tool-approval-badge")!;
      expect(actionsInner).not.toBeNull();
      expect(badge.textContent).toBe("待确认");

      card.settle("allowed");

      expect(actions.hidden).toBe(true);
      expect(actions.hasAttribute("inert")).toBe(true);
      expect(actions.getAttribute("aria-hidden")).toBe("true");
      expect(badge.textContent).toBe("已允许");

      const ghost = card.root.querySelector<HTMLElement>(".chat-tool-approval-badge-ghost");
      expect(ghost).not.toBeNull();
      expect(ghost?.textContent).toBe("待确认");
      expect(ghost?.getAttribute("data-biliscript-closing")).toBe("1");
      expect(animateMock.calls).toHaveLength(2);

      animateMock.calls[0]?.anim.triggerFinish();
      animateMock.calls[1]?.anim.triggerFinish();
      expect(card.root.querySelector(".chat-tool-approval-badge-ghost")).toBeNull();

      view.setAttribute("data-biliscript-script-resizing", "1");
      const cardResizing = createToolApprovalCard({
        doc: document,
        request: {
          requestId: "req_motion_2",
          callId: "call_motion_2",
          toolName: "export_markdown_file",
          approvalKey: "export_markdown_file",
          title: "缩放态审批",
          summary: "缩放状态下审批"
        },
        onDecision: vi.fn()
      });
      messages.appendChild(cardResizing.root);
      cardResizing.settle("denied");
      expect(cardResizing.root.querySelector(".chat-tool-approval-badge-ghost")).toBeNull();
      expect(animateMock.calls).toHaveLength(2);
      view.removeAttribute("data-biliscript-script-resizing");

      const cardCrossDoc = createToolApprovalCard({
        doc: document,
        request: {
          requestId: "req_motion_3",
          callId: "call_motion_3",
          toolName: "export_markdown_file",
          approvalKey: "export_markdown_file",
          title: "跨文档清理",
          summary: "跨文档切换清理审批徽章"
        },
        onDecision: vi.fn()
      });
      messages.appendChild(cardCrossDoc.root);
      cardCrossDoc.settle("allowed");
      expect(cardCrossDoc.root.querySelector(".chat-tool-approval-badge-ghost")).not.toBeNull();
      triggerCrossDocHostChange();
      expect(cardCrossDoc.root.querySelector(".chat-tool-approval-badge-ghost")).toBeNull();
    } finally {
      animateMock.restore();
    }
  });
});

describe("Phase 4.4 (#175): 历史用户消息内联编辑临界阻尼 WAAPI FLIP", () => {
  it("进入与退出内联编辑时对编辑气泡尺寸位移和可见后续兄弟消息执行临界阻尼 FLIP，跳过视口外远端兄弟，减少动效/缩放瞬时落位", () => {
    const animateMock = installAnimateMock();
    try {
      const { messages } = mountReaderShell();
      vi.spyOn(messages, "getBoundingClientRect").mockReturnValue(makeDomRect(0, 0, 460, 500));

      const userNode = document.createElement("div");
      userNode.className = "chat-msg chat-msg-user";
      const origBubble = document.createElement("div");
      origBubble.className = "chat-msg-user-body";
      origBubble.textContent = "原始短问题";
      const origActions = document.createElement("div");
      origActions.className = "chat-msg-actions";
      userNode.append(origBubble, origActions);

      const visibleSibling = document.createElement("div");
      visibleSibling.className = "chat-msg chat-msg-assistant";
      visibleSibling.textContent = "紧邻可见回答";

      const offscreenSibling = document.createElement("div");
      offscreenSibling.className = "chat-msg chat-msg-assistant";
      offscreenSibling.textContent = "视口外远端消息";

      messages.append(userNode, visibleSibling, offscreenSibling);

      vi.spyOn(origBubble, "getBoundingClientRect").mockImplementation(() => makeDomRect(240, 40, 180, 40));
      vi.spyOn(visibleSibling, "getBoundingClientRect").mockImplementation(() =>
        userNode.classList.contains("is-editing")
          ? makeDomRect(20, 170, 420, 80)
          : makeDomRect(20, 100, 420, 80)
      );
      vi.spyOn(offscreenSibling, "getBoundingClientRect").mockImplementation(() =>
        userNode.classList.contains("is-editing")
          ? makeDomRect(20, 1270, 420, 80)
          : makeDomRect(20, 1200, 420, 80)
      );

      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
        const el = origCreateElement(tagName);
        if (tagName === "div") {
          const origGetRect = el.getBoundingClientRect.bind(el);
          el.getBoundingClientRect = () => {
            if (el.classList.contains("chat-msg-edit-bubble")) {
              return makeDomRect(20, 40, 400, 110);
            }
            return origGetRect();
          };
        }
        return el;
      }) as typeof document.createElement);

      const controller = createUserMessageEditController({
        getHistoryMessage: () => ({ role: "user", content: "原始短问题" }),
        onSubmit: async () => true
      });

      expect(controller.open(0, userNode)).toBe(true);
      const editBubble = userNode.querySelector<HTMLElement>(".chat-msg-edit-bubble")!;
      expect(editBubble).not.toBeNull();

      const siblingCall = animateMock.calls.find((c) => c.target === visibleSibling);
      const bubbleCall = animateMock.calls.find((c) => c.target === editBubble);
      const offscreenCall = animateMock.calls.find((c) => c.target === offscreenSibling);

      expect(siblingCall).toBeDefined();
      expect(bubbleCall).toBeDefined();
      expect(offscreenCall).toBeUndefined();
      expect(String((bubbleCall?.options as KeyframeAnimationOptions)?.easing ?? "")).toContain("linear(");
      expect(String((siblingCall?.options as KeyframeAnimationOptions)?.easing ?? "")).toContain("linear(");
      expect(userNode.dataset.motionAnimating).toBe("1");
      expect(visibleSibling.dataset.motionAnimating).toBe("1");

      animateMock.calls.length = 0;
      expect(controller.cancel()).toBe(true);

      const exitSiblingCall = animateMock.calls.find((c) => c.target === visibleSibling);
      const exitBubbleCall = animateMock.calls.find((c) => c.target === origBubble);
      expect(exitSiblingCall).toBeDefined();
      expect(exitBubbleCall).toBeDefined();

      triggerCrossDocHostChange();
      expect(exitBubbleCall?.anim.cancelled).toBe(true);
      expect(userNode.dataset.motionAnimating).toBeUndefined();
      expect(visibleSibling.dataset.motionAnimating).toBeUndefined();

      animateMock.calls.length = 0;
      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      expect(controller.open(0, userNode)).toBe(true);
      expect(animateMock.calls).toHaveLength(0);
      expect(controller.cancel()).toBe(true);
      expect(animateMock.calls).toHaveLength(0);
      document.documentElement.removeAttribute("data-biliscript-panel-resizing");

      const restoreReduced = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      expect(controller.open(0, userNode)).toBe(true);
      expect(animateMock.calls).toHaveLength(0);
      expect(controller.cancel()).toBe(true);
      expect(animateMock.calls).toHaveLength(0);
      restoreReduced();
    } finally {
      animateMock.restore();
    }
  });
});

describe("Phase 4.4 (#175): reader-chat.css 语义令牌与降级守卫静态契约", () => {
  const css = readFileSync(resolve(process.cwd(), "packages/reader/src/styles/reader-chat.css"), "utf8");

  it("思考链与单步折展切换至 --biliscript-motion-spring-crisp 并具备 content-visibility 临时豁免规则", () => {
    const gridTransition = /transition:\s*grid-template-rows var\(--biliscript-motion-duration-spring-crisp\) var\(--biliscript-motion-spring-crisp\)[;,]/;
    const chain = css.match(/^\s*\.chat-thought-chain\s*\{([^{}]*)\}/m)?.[1] ?? "";
    const step = css.match(/^\s*\.chat-thought-step-panel\s*\{([^{}]*)\}/m)?.[1] ?? "";
    const collapsedStep = css.match(/^\s*\.chat-thought-step\.is-step-collapsed \.chat-thought-step-panel\s*\{([^{}]*)\}/m)?.[1] ?? "";
    expect(chain).toMatch(gridTransition);
    expect(step).toMatch(gridTransition);
    expect(collapsedStep).toMatch(gridTransition);
    expect(css).toContain(
      ".chat-msg:not(.chat-msg-streaming) .chat-thought-chain.chat-thought-chain-collapsed[data-motion-animating=\"1\"]"
    );
    expect(css).toContain(".chat-thought-chain[data-motion-animating=\"1\"]");
    expect(css).toContain(".chat-msg[data-live-enter=\"1\"]");
  });

  it("工具审批操作条采用 Grid 1fr->0fr 收起而非 display: none !important，且实时入场柔焦在全降级轴归零", () => {
    const approvalActions = css.match(/^\s*\.chat-tool-approval-actions\s*\{([^{}]*)\}/m)?.[1] ?? "";
    expect(approvalActions).toContain("transition-property: grid-template-rows, opacity, margin-top;");
    expect(approvalActions).toContain("transition-duration: var(--bs-tr-crisp), var(--biliscript-reader-duration-fast);");
    expect(approvalActions).toContain("transition-timing-function: var(--bs-tr-spring), var(--biliscript-reader-ease-out);");
    const readerCss = readFileSync(resolve(process.cwd(), "packages/reader/src/styles/reader.css"), "utf8");
    expect(readerCss).toContain("--bs-tr-crisp: var(--biliscript-motion-duration-spring-crisp);");
    expect(readerCss).toContain("--bs-tr-spring: var(--biliscript-motion-spring-crisp);");
    expect(css).toMatch(/\.chat-tool-approval-actions\[hidden\]\s*\{\s*display:\s*grid;\s*grid-template-rows:\s*0fr;/);
    expect(css).not.toMatch(/\.chat-tool-approval-actions\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
    expect(css).toContain("@keyframes biliscript-user-msg-enter");
    expect(css).toContain("@keyframes biliscript-user-msg-enter-soft");
    expect(css).toContain(".chat-msg-user[data-live-enter=\"1\"][data-soft-blur=\"1\"]");
  });
});
