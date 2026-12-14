// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  THINKING_LINE_CLASS,
  createThinkingBufferController,
  renderThinkingTextLines
} from "../../packages/reader/src/chat/render/thinking-buffer.js";
import { createChatStreamRenderer } from "../../packages/reader/src/chat/chat-stream-render.js";
import { clearSubtitleListSurface } from "../../apps/extension/src/reader/transcribe-banner.js";
import {
  SCROLL_TOP_ACTIVE_ATTR,
  bindScrollTopRecede,
  syncScrollTopRecedeState
} from "../../packages/reader/src/ui/spring-motion.js";

describe("scroll-top-recede：顶边 36px 缩窄退隐门控、思考流行块拆分与全仓样式契约", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("syncScrollTopRecedeState 与 bindScrollTopRecede：scrollTop <= 2 保护首行不挂载属性，越过阈值挂载 data-scroll-top=1 并回顶自动摘除", () => {
    const scroller = document.createElement("div");
    document.body.appendChild(scroller);

    bindScrollTopRecede(scroller);
    expect(scroller.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe(false);

    scroller.scrollTop = 2;
    scroller.dispatchEvent(new Event("scroll"));
    expect(scroller.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe(false);

    scroller.scrollTop = 18;
    scroller.dispatchEvent(new Event("scroll"));
    expect(scroller.getAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe("1");

    scroller.scrollTop = 0;
    syncScrollTopRecedeState(scroller);
    expect(scroller.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe(false);
  });

  it("thinking-buffer 增量按自然换行拆块：冻结已完成前缀节点、仅刷新末尾活跃行块，并严格保持 textContent 含空行逐字符双射", () => {
    const rafQueue: Array<FrameRequestCallback> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    const box = document.createElement("div");
    box.className = "chat-thinking-text";
    Object.defineProperty(box, "scrollHeight", { get: () => 360, configurable: true });
    Object.defineProperty(box, "clientHeight", { get: () => 220, configurable: true });
    document.body.appendChild(box);

    const buffer = createThinkingBufferController({ scrollToBottom: vi.fn() });
    buffer.append(box, "第一行开头");
    const firstFrame = rafQueue.shift();
    firstFrame?.(0);

    const linesAfterChunk1 = box.querySelectorAll(`.${THINKING_LINE_CLASS}`);
    expect(linesAfterChunk1).toHaveLength(1);
    const frozenFirstNode = linesAfterChunk1[0];
    expect(box.textContent).toBe("第一行开头");
    expect(box.getAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe("1");

    buffer.append(box, "补齐\n\n第三行");
    const secondFrame = rafQueue.shift();
    secondFrame?.(0);

    const linesAfterChunk2 = box.querySelectorAll(`.${THINKING_LINE_CLASS}`);
    expect(linesAfterChunk2).toHaveLength(3);
    expect(linesAfterChunk2[0]).toBe(frozenFirstNode);
    expect(linesAfterChunk2[0]?.textContent).toBe("第一行开头补齐");
    expect(linesAfterChunk2[1]?.textContent).toBe("");
    expect(linesAfterChunk2[2]?.textContent).toBe("第三行");
    expect(box.textContent).toBe("第一行开头补齐\n\n第三行");

    const replayBox = document.createElement("div");
    renderThinkingTextLines(replayBox, "回放段一\n回放段二");
    expect(replayBox.querySelectorAll(`.${THINKING_LINE_CLASS}`)).toHaveLength(2);
    expect(replayBox.textContent).toBe("回放段一\n回放段二");
  });

  it("thinking-buffer flushNode 会取消挂起的 scrollFrame，避免思考结束后执行过期滚动回调", () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const scrollToBottom = vi.fn();
    const box = document.createElement("div");
    box.className = "chat-thinking-text";
    Object.defineProperty(box, "scrollHeight", { get: () => 280, configurable: true });
    Object.defineProperty(box, "clientHeight", { get: () => 160, configurable: true });
    document.body.appendChild(box);

    const buffer = createThinkingBufferController({ scrollToBottom });
    buffer.append(box, "末段思考");
    expect(rafCallbacks.size).toBe(1);

    buffer.flushNode(box);
    expect(box.textContent).toBe("末段思考");
    expect(rafCallbacks.size).toBe(0);
    expect(scrollToBottom).not.toHaveBeenCalled();
  });

  it("容器清空与重绘路径（messageArea.clear / clearSubtitleListSurface）同步归零 scrollTop 并摘除 data-scroll-top=1", () => {
    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });
    renderer.messageArea.appendUserMessage("hello");
    messages.scrollTop = 48;
    messages.dispatchEvent(new Event("scroll"));
    expect(messages.getAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe("1");

    renderer.messageArea.clear();
    expect(messages.scrollTop).toBe(0);
    expect(messages.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe(false);

    const subtitleList = document.createElement("div");
    subtitleList.innerHTML = "<div class='biliscript-reading-item'>line</div>";
    subtitleList.setAttribute("data-surface-mode", "regular");
    subtitleList.setAttribute("data-scroll-exit-lite", "1");
    subtitleList.scrollTop = 64;
    syncScrollTopRecedeState(subtitleList);
    expect(subtitleList.getAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe("1");

    clearSubtitleListSurface(subtitleList);
    expect(subtitleList.scrollTop).toBe(0);
    expect(subtitleList.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)).toBe(false);
    expect(subtitleList.hasAttribute("data-surface-mode")).toBe(false);
    expect(subtitleList.hasAttribute("data-scroll-exit-lite")).toBe(false);
  });

  it("6 处独立滚动容器均声明 view(block) + exit-crossing 顶边退隐、短元素下界钳制与 @supports not 回退遮罩", () => {
    const readerCss = readFileSync(resolve(process.cwd(), "packages/reader/src/styles/reader.css"), "utf8");
    const chatCss = readFileSync(resolve(process.cwd(), "packages/reader/src/styles/reader-chat.css"), "utf8");
    const liveCss = readFileSync(resolve(process.cwd(), "apps/extension/src/entry/styles/player-ai.css"), "utf8");
    const docsCss = readFileSync(resolve(process.cwd(), "scripts/docs-site/docs.css"), "utf8");

    expect(readerCss).toContain("@keyframes biliscript-top-recede");
    expect(readerCss).toMatch(/@keyframes biliscript-top-recede\s*\{\s*from\s*\{\s*transform:\s*none;\s*opacity:\s*1;\s*filter:\s*none;/);
    expect(readerCss).toContain("transform-origin: 50% 100%;");
    expect(readerCss).toContain("animation-timeline: view(block);");
    expect(readerCss).toContain(
      "animation-range: exit-crossing max(0%, calc(100% - var(--biliscript-scroll-exit-band, 36px))) exit-crossing 100%;"
    );
    expect(readerCss).toContain(
      "@supports not ((animation-timeline: view()) and (animation-range: exit-crossing 0% exit-crossing 100%))"
    );
    expect(readerCss).toContain(
      '#biliscript-reading-view .biliscript-reading-subtitle[data-scroll-exit-lite="1"][data-scroll-top="1"]'
    );
    expect(readerCss).toContain(
      '.biliscript-reading-subtitle[data-scroll-top="1"]:not([data-scroll-exit-lite="1"]) > .biliscript-reading-item'
    );
    expect(readerCss).not.toContain(":not(:has(#biliscript-reading-tab-chat.is-active))");
    expect(readerCss).not.toContain(":not(:has(#biliscript-reading-tab-overview.is-active))");
    expect(readerCss).not.toContain(".biliscript-reading-subtitle:has(> .biliscript-reading-empty)");
    expect(readerCss).not.toContain(".biliscript-reading-script-panel:has(.biliscript-reading-settings-panel:not([hidden]))");
    expect(readerCss).toContain('.biliscript-reading-subtitle[data-surface-mode="empty"]');
    expect(readerCss).toContain('.biliscript-reading-script-panel[data-biliscript-settings-open="1"] > .chat-player-loop-bar');
    expect(readerCss).toContain(
      '.biliscript-reading-script-panel:not([data-biliscript-settings-open="1"]) > #biliscript-reading-tabbody-subtitle[hidden]:not([data-biliscript-closing="1"])'
    );
    expect(readerCss).toContain('.biliscript-reading-overview[data-scroll-top="1"] > :not(.biliscript-reading-ov-section, .biliscript-reading-ov-track)');
    expect(readerCss).toContain('.biliscript-reading-explain-card-content[data-scroll-top="1"]');
    expect(readerCss).toContain(".biliscript-md-math-block");
    expect(readerCss).toContain(".biliscript-md-code");
    expect(readerCss).toContain(".biliscript-md-table");
    expect(readerCss).toContain(".biliscript-md-native");
    expect(readerCss).not.toContain(".biliscript-md-code-block");
    expect(readerCss).not.toContain(".biliscript-md-table-wrap");

    expect(chatCss).toContain('.chat-messages[data-scroll-top="1"] > .chat-msg-user:not([data-live-enter="1"]):not(.is-editing)');
    expect(chatCss).toContain('.chat-thought-step.is-running .chat-thinking-text[data-scroll-top="1"] > .chat-thinking-line');
    expect(chatCss).toContain(
      "animation-range: exit-crossing max(0%, calc(100% - var(--biliscript-scroll-exit-band, 36px))) exit-crossing 100%;"
    );
    expect(chatCss).toContain(
      "@supports not ((animation-timeline: view()) and (animation-range: exit-crossing 0% exit-crossing 100%))"
    );
    expect(chatCss).toMatch(/\.chat-thought-chain-body\s*\{[^}]*overflow:\s*clip;/);
    expect(chatCss).toMatch(/\.chat-thought-step-panel-inner\s*\{[^}]*overflow:\s*clip;/);

    expect(liveCss).toContain('.live-overlay-messages[data-scroll-top="1"] > .live-overlay-bubble');
    expect(liveCss).toContain("--bs-live-exit-band: var(--biliscript-scroll-exit-band");
    expect(liveCss).toContain(".biliscript-fullscreen-live-overlay.is-dragging");
    expect(liveCss).toContain("data-biliscript-script-resizing");
    expect(liveCss).toContain(
      "animation-range: exit-crossing max(0%, calc(100% - var(--bs-live-exit-band, 36px))) exit-crossing 100%;"
    );
    expect(docsCss).not.toContain("animation-timeline: view");
  });
});
