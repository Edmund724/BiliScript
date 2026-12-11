// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  THINKING_LINE_CLASS,
  createThinkingBufferController,
  renderThinkingTextLines
} from "../../extension/chat/render/thinking-buffer.js";
import {
  SCROLL_TOP_ACTIVE_ATTR,
  bindScrollTopRecede,
  syncScrollTopRecedeState
} from "../../extension/ui/spring-motion.js";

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

  it("6 处独立滚动容器均声明 view(block) + exit-crossing 顶边退隐与底边锚定，且思考链中间层使用 overflow: clip 不截断外层滚动轴", () => {
    const readerCss = readFileSync(resolve(process.cwd(), "extension/entry/styles/reader.css"), "utf8");
    const chatCss = readFileSync(resolve(process.cwd(), "extension/entry/styles/reader-chat.css"), "utf8");
    const liveCss = readFileSync(resolve(process.cwd(), "extension/entry/styles/player-ai.css"), "utf8");
    const docsCss = readFileSync(resolve(process.cwd(), "scripts/docs-site/docs.css"), "utf8");

    expect(readerCss).toContain("@keyframes biliscript-top-recede");
    expect(readerCss).toContain("transform-origin: 50% 100%;");
    expect(readerCss).toContain("animation-timeline: view(block);");
    expect(readerCss).toContain(
      "animation-range: exit-crossing calc(100% - var(--biliscript-scroll-exit-band, 36px)) exit-crossing 100%;"
    );
    expect(readerCss).toContain('.biliscript-reading-subtitle[data-scroll-top="1"] > .biliscript-reading-item');
    expect(readerCss).toContain('.biliscript-reading-overview[data-scroll-top="1"]');
    expect(readerCss).toContain('.biliscript-reading-explain-card-content[data-scroll-top="1"]');

    expect(chatCss).toContain('.chat-messages[data-scroll-top="1"]');
    expect(chatCss).toContain('.chat-thought-step.is-running .chat-thinking-text[data-scroll-top="1"] > .chat-thinking-line');
    expect(chatCss).toMatch(/\.chat-thought-chain-body\s*\{[^}]*overflow:\s*clip;/);
    expect(chatCss).toMatch(/\.chat-thought-step-panel-inner\s*\{[^}]*overflow:\s*clip;/);

    expect(liveCss).toContain('.live-overlay-messages[data-scroll-top="1"] > .live-overlay-bubble');
    expect(docsCss).not.toContain("animation-timeline: view");
  });
});
