// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatStreamRenderer } from "../../packages/reader/src/chat/chat-stream-render.js";
import { createMarkdownStreamSession } from "../../packages/reader/src/ui/markdown.js";
import {
  applyStreamTailReveal,
  freshStreamTailRevealState,
  STREAM_REVEAL_CLASS,
  STREAM_REVEAL_DURATION_MS
} from "../../packages/reader/src/chat/render/stream-tail-reveal.js";

function setupReaderContainer(attrs: Record<string, string> = {}) {
  const root = document.createElement("div");
  root.id = "biliscript-reading-view";
  for (const [k, v] of Object.entries(attrs)) {
    root.setAttribute(k, v);
  }
  const messages = document.createElement("div");
  root.appendChild(messages);
  document.body.appendChild(root);
  return { root, messages };
}

function mockMatchMedia(matchesMap: Record<string, boolean> = {}) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: Boolean(matchesMap[query]),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  });
}

describe("stream-tail-reveal：流式尾部文字柔化浮现与 DOM 清理", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    mockMatchMedia({});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("平滑流模式下在 flyme 态叠加渐显与柔焦标记，并在超时后自动剥离恢复纯净文本节点", async () => {
    const rafCallbacks: Array<() => void> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb as () => void);
      return rafCallbacks.length;
    });

    const { messages } = setupReaderContainer({ "data-palette": "flyme" });
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.appendToken("你好世界");
    await rafCallbacks.shift()!();

    const tailEl = messages.querySelector<HTMLElement>(".chat-stream-tail")!;
    const revealSpans = tailEl.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`);
    expect(revealSpans.length).toBe(1);
    expect(revealSpans[0].textContent).toBe("你好");
    expect(revealSpans[0].getAttribute("data-soft-blur")).toBe("1");

    vi.advanceTimersByTime(20);
    await rafCallbacks.shift()!();

    const revealSpans2 = tailEl.querySelectorAll<HTMLSpanElement>(`span.${STREAM_REVEAL_CLASS}`);
    expect(revealSpans2.length).toBe(2);
    expect(revealSpans2[0].textContent).toBe("你好");
    expect(revealSpans2[0].style.animationDelay).toBe("-20ms");
    expect(revealSpans2[1].textContent).toBe("世界");
    expect(tailEl.textContent?.trim()).toBe("你好世界");

    vi.advanceTimersByTime(STREAM_REVEAL_DURATION_MS + 40);
    expect(tailEl.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
    expect(tailEl.textContent?.trim()).toBe("你好世界");
    const p = tailEl.querySelector("p")!;
    expect(p.childNodes).toHaveLength(1);
    expect(p.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  });

  it("非平滑流模式下不包裹渐显 span", async () => {
    const rafCallbacks: Array<() => void> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb as () => void);
      return rafCallbacks.length;
    });

    const { messages } = setupReaderContainer({ "data-palette": "flyme" });
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: false
    });
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.appendToken("即时文本");
    await rafCallbacks.shift()!();

    const tailEl = messages.querySelector<HTMLElement>(".chat-stream-tail")!;
    expect(tailEl.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
    expect(tailEl.textContent?.trim()).toBe("即时文本");
  });

  it("editorial 色板与减少透明度模式下关闭柔焦标记，减少动态与调宽期间完全跳过包裹", async () => {
    const rafCallbacks: Array<() => void> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb as () => void);
      return rafCallbacks.length;
    });

    const editorial = setupReaderContainer({ "data-palette": "editorial" });
    const rEditorial = createChatStreamRenderer({
      messages: editorial.messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const tEditorial = rEditorial.messageArea.appendAssistantMessage();
    tEditorial.appendToken("刊物正文");
    await rafCallbacks.shift()!();
    const editorialSpan = editorial.messages.querySelector(`span.${STREAM_REVEAL_CLASS}`);
    expect(editorialSpan).toBeTruthy();
    expect(editorialSpan?.getAttribute("data-soft-blur")).toBe("1");
    tEditorial.finish();
    rafCallbacks.length = 0;

    document.body.innerHTML = "";
    const rt = setupReaderContainer({
      "data-palette": "flyme",
      "data-biliscript-reduce-transparency": "1"
    });
    const rRt = createChatStreamRenderer({
      messages: rt.messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const tRt = rRt.messageArea.appendAssistantMessage();
    tRt.appendToken("低透明正文");
    await rafCallbacks.shift()!();
    const rtSpan = rt.messages.querySelector(`span.${STREAM_REVEAL_CLASS}`);
    expect(rtSpan).toBeTruthy();
    expect(rtSpan?.getAttribute("data-soft-blur")).toBe("1");
    tRt.finish();
    rafCallbacks.length = 0;

    document.body.innerHTML = "";
    mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    const rm = setupReaderContainer({ "data-palette": "flyme" });
    const rRm = createChatStreamRenderer({
      messages: rm.messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const tRm = rRm.messageArea.appendAssistantMessage();
    tRm.appendToken("无动效正文");
    await rafCallbacks.shift()!();
    expect(rm.messages.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
    tRm.finish();
    rafCallbacks.length = 0;

    document.body.innerHTML = "";
    mockMatchMedia({});
    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    const resize = setupReaderContainer({ "data-palette": "flyme" });
    const rResize = createChatStreamRenderer({
      messages: resize.messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const tResize = rResize.messageArea.appendAssistantMessage();
    tResize.appendToken("调宽期间正文");
    await rafCallbacks.shift()!();
    expect(resize.messages.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
  });

  it("段落提交进入稳定区与流式 finish() 均保持纯净 DOM，无残留 reveal 包裹", async () => {
    const rafCallbacks: Array<() => void> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb as () => void);
      return rafCallbacks.length;
    });

    const { messages } = setupReaderContainer({ "data-palette": "flyme" });
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.appendToken("第一段\n\n第二段");
    while (rafCallbacks.length > 0) {
      await rafCallbacks.shift()!();
    }

    const stableEl = messages.querySelector<HTMLElement>(".chat-stream-stable")!;
    expect(stableEl.textContent?.trim()).toBe("第一段");
    expect(stableEl.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);

    turn.finish();
    expect(messages.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
  });

  it.each([
    ["说明\n```ts\nconst x = 1", true],
    ["说明\n```ts\nconst x = 1\n```", false],
    ["说明\n$$\nE = mc^2", true],
    ["说明\n$$\nE = mc^2\n$$", false],
    ["行内 `$$` 不算未闭合", false]
  ])("根据流式渲染标记决定是否柔化同段正文 %s", (markdown, open) => {
    const { messages } = setupReaderContainer();
    const session = createMarkdownStreamSession(document.createElement("div"), messages);
    session.flush(markdown);
    expect(Boolean(messages.querySelector("[data-streaming-open]"))).toBe(open);
    applyStreamTailReveal(messages, freshStreamTailRevealState(), {
      stableCut: session.stableCut,
      prevStableCut: session.stableCut,
      deltaLength: markdown.length
    });
    expect(Boolean(messages.querySelector(`.${STREAM_REVEAL_CLASS}`))).toBe(!open);
  });

  it("未闭合代码块、行内 code 节点与用户划词选择时安全退化", async () => {
    const rafCallbacks: Array<() => void> = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb as () => void);
      return rafCallbacks.length;
    });

    const { messages } = setupReaderContainer({ "data-palette": "flyme" });
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.appendToken("```js\nconst a = 1;");
    while (rafCallbacks.length > 0) {
      await rafCallbacks.shift()!();
    }
    const tailEl = messages.querySelector<HTMLElement>(".chat-stream-tail")!;
    expect(tailEl.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
    expect(tailEl.querySelector("pre code")?.textContent).toContain("const a = 1;");

    const turn2 = renderer.messageArea.appendAssistantMessage();
    turn2.appendToken("使用 `foo` 之后");
    while (rafCallbacks.length > 0) {
      await rafCallbacks.shift()!();
    }
    const tailEl2 = turn2.node!.querySelector<HTMLElement>(".chat-stream-tail")!;
    const inlineCode = tailEl2.querySelector("code")!;
    expect(inlineCode.textContent).toBe("foo");
    expect(inlineCode.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);

    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      containsNode: (node: Node) => node === tailEl2,
      anchorNode: tailEl2,
      focusNode: tailEl2
    } as unknown as Selection);
    turn2.appendToken("继续");
    await rafCallbacks.shift()!();
    expect(tailEl2.querySelectorAll(`span.${STREAM_REVEAL_CLASS}`)).toHaveLength(0);
    selectionSpy.mockRestore();
  });
});
