import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, showReaderTab } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";

const aiMock = vi.hoisted(() => ({
  resolveActiveProvider: vi.fn<() => Promise<
    { baseUrl: string; apiKey: string; model: string; presetId?: string }
  >>(),
  explainSelection: vi.fn(async (_input: Record<string, unknown>) => "这是模型给出的解释。")
}));

aiMock.resolveActiveProvider.mockImplementation(async () => ({ baseUrl: "https://api.test/v1", apiKey: "sk-test", model: "m" }));

vi.mock("../../apps/extension/src/ai/active-provider.js", () => ({
  resolveActiveProvider: aiMock.resolveActiveProvider,
  NO_ACTIVE_PROVIDER_MESSAGE: "还没有配置 AI 平台，请先在插件设置中添加并启用。"
}));
vi.mock("../../apps/extension/src/ai/explain.js", () => ({
  explainSelection: aiMock.explainSelection,
  buildExplainMessages: vi.fn(() => []),
  buildExplainContext: vi.fn(() => "")
}));

let state: TestState;
let clipState: (typeof import("@biliscript/reader/state/page-state"))["clipState"];
let transitionReaderShell: (typeof import("@biliscript/reader/state/page-state"))["transitionReaderShell"];
let reader: typeof import("../../apps/extension/src/reader/index.js");
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let explainIntent: typeof import("../../apps/extension/src/reader/explain-intent.js");
let ensureReaderChatTab: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js").ensureReaderChatTab;
let video: HTMLVideoElement;

let rafPending: Map<number, (time: number) => void>;
let rafNextId: number;
let originalRaf: typeof window.requestAnimationFrame;
let originalCancelRaf: typeof window.cancelAnimationFrame;

function installFakeRaf() {
  rafPending = new Map();
  rafNextId = 0;
  originalRaf = window.requestAnimationFrame;
  originalCancelRaf = window.cancelAnimationFrame;
  window.requestAnimationFrame = (cb: (time: number) => void) => {
    rafNextId += 1;
    rafPending.set(rafNextId, cb);
    return rafNextId;
  };
  window.cancelAnimationFrame = (id: number) => {
    rafPending.delete(id);
  };
}

function flushFrame() {
  const entries = [...rafPending.entries()];
  entries.forEach(([id, cb]) => {
    rafPending.delete(id);
    cb(0);
  });
}

function flushAnimationFrames(maxRounds = 30) {
  let rounds = 0;
  while (rafPending.size > 0 && rounds < maxRounds) {
    flushFrame();
    rounds += 1;
  }
  if (rafPending.size > 0) {
    throw new Error(`rAF queue did not drain after ${maxRounds} rounds`);
  }
}

async function loadModules() {
  setLocationUrl(READER_MODE_URL);
  explainIntent = await import("../../apps/extension/src/reader/explain-intent.js");
  const stateModule = await import("@biliscript/reader/state/page-state");
  state = stateModule.state as TestState;
  clipState = stateModule.clipState;
  transitionReaderShell = stateModule.transitionReaderShell;
  reader = await import("../../apps/extension/src/reader/index.js");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  ensureReaderChatTab = (await import("../../apps/extension/src/reader/chat/lazy-tab.js")).ensureReaderChatTab;
}

function tabBody(name: "Subtitle" | "Overview" | "Chat") {
  return document.getElementById(ids[`readingTabBody${name}`]) as HTMLElement;
}

function explainPop(): HTMLElement {
  return document.getElementById(ids.readingExplainPop) as HTMLElement;
}

function explainBtn(): HTMLButtonElement {
  return explainPop().querySelector(".biliscript-reading-explain-btn") as HTMLButtonElement;
}

function explainCard(): HTMLElement {
  return document.getElementById(ids.readingExplainCard) as HTMLElement;
}

function cardAction(action: string): HTMLElement | null {
  return explainCard().querySelector<HTMLElement>(`[data-explain-card-action="${action}"]`);
}

function subtitleItem(index: number): HTMLElement {
  return document.querySelector(`#${ids.readingSubtitleList} [data-index="${index}"]`) as HTMLElement;
}

function seedSubtitleBody() {
  state.clip.subtitleBody = [
    { from: 0, to: 10, content: "第一句话" },
    { from: 10, to: 30, content: "我们习惯将其视为传递信息的工具" }
  ];
}

function selectInItem(index: number, text: string) {
  const item = subtitleItem(index);
  const textNode = item.querySelector(".biliscript-reading-text")?.firstChild as Text;
  const full = textNode.textContent || "";
  const start = Math.max(0, full.indexOf(text));
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, start + text.length);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  flushAnimationFrames();
}

function clearSelection() {
  const selection = document.getSelection();
  selection?.removeAllRanges();
  document.dispatchEvent(new Event("selectionchange"));
  flushAnimationFrames();
}

function dispatchActionClick(action: string) {
  cardAction(action)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  aiMock.resolveActiveProvider.mockResolvedValue({ baseUrl: "https://api.test/v1", apiKey: "sk-test", model: "m" });
  aiMock.explainSelection.mockReset();
  aiMock.explainSelection.mockResolvedValue("这是模型给出的解释。");
  await loadModules();
  installFakeRaf();
  uiRenderer.ensureUiReady({ forceRecreate: true });
  (await import("@biliscript/reader/state/tab-state")).setReaderActiveScriptTab("subtitle");
  showReaderTab(ids, "subtitle");
  uiRenderer.setReaderScriptTab("subtitle");
  mountPlayerChain();
  video = document.querySelector("video") as HTMLVideoElement;
  seedSubtitleBody();
  reader.renderReadingView();
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  try {
    clearSelection();
    reader.stopReadingViewSync();
    reader.closeReadingView();
  } catch {
  }
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCancelRaf;
  await new Promise((resolve) => setTimeout(resolve, 150));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("选区「解释」浮层", () => {
  it("句内选中词 → 浮层显示并记录条目；选区清空 → 隐藏", () => {
    expect(explainPop().hidden).toBe(true);

    selectInItem(1, "传递信息的工具");
    expect(explainPop().hidden).toBe(false);
    expect(explainPop().dataset.itemIndex).toBe("1");

    clearSelection();
    expect(explainPop().hidden).toBe(true);
  });

  it("拖选合帧：selectionchange 不当场定位，一帧只跑一次读→写", () => {
    const widthReads = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get");
    const popHost = explainPop().parentElement as HTMLElement;
    const bodyRect = vi.spyOn(popHost, "getBoundingClientRect");

    selectInItem(1, "传递信息的工具");
    expect(explainPop().hidden).toBe(false);
    expect(widthReads).toHaveBeenCalledTimes(1);
    expect(bodyRect).toHaveBeenCalledTimes(1);

    bodyRect.mockClear();
    const item = subtitleItem(1);
    const textNode = item.querySelector(".biliscript-reading-text")?.firstChild as Text;
    const selection = document.getSelection();
    [2, 4, 6].forEach((end) => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, end);
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(bodyRect).not.toHaveBeenCalled();
    flushFrame();
    expect(bodyRect).toHaveBeenCalledTimes(1);
  });

  it("列表外的选区不触发浮层", () => {
    const input = document.getElementById(ids.readingSearchInput) as HTMLInputElement;
    input.select();
    document.dispatchEvent(new Event("selectionchange"));
    expect(explainPop().hidden).toBe(true);
  });

  it("列表滚动即隐藏浮层（定位基准失效）", () => {
    selectInItem(1, "工具");
    expect(explainPop().hidden).toBe(false);
    (document.getElementById(ids.readingSubtitleList) as HTMLElement).dispatchEvent(new Event("scroll"));
    expect(explainPop().hidden).toBe(true);
  });
});

describe("面板内解释卡片", () => {
  it("点「解释」：就地弹卡片并渲染解释，不切 tab、不写待解释意图", async () => {
    selectInItem(1, "传递信息的工具");
    explainBtn().click();

    await vi.waitFor(() => expect(explainCard().hidden).toBe(false));
    expect(explainCard().querySelector(".biliscript-reading-explain-card-quote")?.textContent).toBe("传递信息的工具");

    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain("这是模型给出的解释。")
    );

    const args = aiMock.explainSelection.mock.calls[0][0];
    expect(args.selection).toBe("传递信息的工具");
    expect(args.line).toBe("我们习惯将其视为传递信息的工具");
    expect(args.from).toBe(10);
    expect(args.index).toBe(1);
    expect(Array.isArray(args.body)).toBe(true);

    expect(tabBody("Subtitle").classList.contains("is-active")).toBe(true);
    expect(tabBody("Chat").classList.contains("is-active")).toBe(false);
    const probeSend = vi.fn().mockResolvedValue(true);
    const probe = explainIntent.createExplainIntentController({
      card: document.createElement("div"),
      sendPrompt: probeSend
    });
    await probe.consumeIfPending();
    expect(probeSend).not.toHaveBeenCalled();
  });

  it("双语开：解释请求的整句只取主行，副行译文不进引用", async () => {
    state.settings.bilingualSubtitles = true;
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: [{ from: 10, to: 30, content: "TRANSLATED" }]
    });
    reader.renderReadingView();
    expect(subtitleItem(1).querySelector(".biliscript-reading-subtext")?.textContent).toBe("TRANSLATED");

    selectInItem(1, "传递信息的工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));

    const args = aiMock.explainSelection.mock.calls[0][0] as { line: string; selection: string };
    expect(args.line).toBe("我们习惯将其视为传递信息的工具");
    expect(args.line).not.toContain("TRANSLATED");
    expect(args.selection).toBe("传递信息的工具");
  });

  it("presetId 穿线：解析结果的 presetId 随 provider 原样进入解释请求（卡片层不重建 provider）", async () => {
    aiMock.resolveActiveProvider.mockResolvedValue({
      baseUrl: "https://thinking-proxy.example.com/v1",
      apiKey: "sk-test",
      model: "qwen3-max",
      presetId: "qwen"
    });

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));

    const args = aiMock.explainSelection.mock.calls[0][0] as { provider: { presetId?: string; baseUrl?: string } };
    expect(args.provider.presetId).toBe("qwen");
    expect(args.provider.baseUrl).toBe("https://thinking-proxy.example.com/v1");
  });

  it("webSearchEnabled 开启（位已置位）：解释请求带联网运行时（resolve-search-provider 往返组装）", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        getURL: (path: string) => `chrome-extension://test/${path}`,
        sendMessage: (msg: { type?: string }, cb?: (r: unknown) => void) => {
          const payload =
            msg?.type === "get-settings"
              ? { ok: true, settings: { webSearchEnabled: true } }
              : msg?.type === "resolve-search-provider"
                ? {
                    ok: true,
                    chain: [
                      {
                        provider: { id: "p", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
                        apiKey: ""
                      }
                    ],
                    maxToolCalls: 2
                  }
                : { ok: true };
          if (typeof cb === "function") {
            cb(payload);
            return undefined;
          }
          return Promise.resolve(payload);
        }
      }
    });

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));

    const args = aiMock.explainSelection.mock.calls[0][0] as {
      webSearch?: { maxToolCalls: number; executeSearch: (q: string) => Promise<unknown> };
    };
    expect(args.webSearch).toMatchObject({ maxToolCalls: 2 });
    expect(typeof args.webSearch?.executeSearch).toBe("function");

    vi.unstubAllGlobals();
  });

  it("对话联网胶囊关闭（webSearchEnabled: false）时：选区解释卡不受封锁，有可用搜索平台仍带 webSearch", async () => {
    const sent = stubSearchChrome(false);

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));
    const args = aiMock.explainSelection.mock.calls[0][0] as {
      webSearch?: { maxToolCalls: number; executeSearch: (q: string) => Promise<unknown> };
    };
    expect(args.webSearch).toMatchObject({ maxToolCalls: 2 });
    expect(typeof args.webSearch?.executeSearch).toBe("function");
    expect(sent.some((m) => m.type === "resolve-search-provider")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("对话联网胶囊关闭且未配第三方搜索时：支持原生联网的平台仍可启用原生联网解释", async () => {
    aiMock.resolveActiveProvider.mockResolvedValueOnce({
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "gm-key",
      model: "gemini-2.5-flash"
    } as unknown as { baseUrl: string; apiKey: string; model: string });
    stubSearchChrome(false, null);

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));
    const args = aiMock.explainSelection.mock.calls[0][0] as {
      webSearch?: { nativeOnly?: boolean };
    };
    expect(args.webSearch?.nativeOnly).toBe(true);
    vi.unstubAllGlobals();
  });

  function stubSearchChrome(
    webSearchEnabled: boolean,
    chain: Array<Record<string, unknown>> | null = [
      {
        provider: { id: "p", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
        apiKey: ""
      }
    ]
  ): Array<Record<string, unknown>> {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        getURL: (path: string) => `chrome-extension://test/${path}`,
        sendMessage: (msg: Record<string, unknown>, cb?: (r: unknown) => void) => {
          sent.push(msg);
          const payload =
            msg?.type === "get-settings"
              ? { ok: true, settings: { webSearchEnabled } }
              : msg?.type === "resolve-search-provider"
                ? (chain ? { ok: true, chain, maxToolCalls: 2 } : { ok: true })
                : { ok: true };
          if (typeof cb === "function") {
            cb(payload);
            return undefined;
          }
          return Promise.resolve(payload);
        }
      }
    });
    return sent;
  }

  it("默认开启联网搜索时不弹确认框，直接解析搜索运行时并随解释请求发送", async () => {
    const sent = stubSearchChrome(true);

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));

    expect(document.querySelector(".confirm-dialog")).toBeNull();
    const args = aiMock.explainSelection.mock.calls[0][0] as { webSearch?: { maxToolCalls: number } };
    expect(args.webSearch).toMatchObject({ maxToolCalls: 2 });
    expect(sent.some((m) => m.type === "save-settings")).toBe(false);

    vi.unstubAllGlobals();
  });

  it("开启联网但搜索链为空：平台可用性在卡片 notice 单独反馈，解释照常完成", async () => {
    stubSearchChrome(true, null);

    selectInItem(1, "工具");
    explainBtn().click();

    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));
    const args = aiMock.explainSelection.mock.calls[0][0] as { webSearch?: unknown };
    expect(args.webSearch).toBeUndefined();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")).not.toBeNull()
    );
    expect(explainCard().querySelector(".biliscript-reading-explain-card-notice")!.textContent).toBe(
      "未配置搜索平台，本轮未联网"
    );

    vi.unstubAllGlobals();
  });

  it("卡片「去对话追问」：写意图（含 selection + explanation）+ 切到 AI 对话 tab + 聚焦输入框继续追问", async () => {
    selectInItem(1, "传递信息的工具");
    explainBtn().click();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")).not.toBeNull()
    );

    dispatchActionClick("ask-chat");

    await vi.waitFor(() => expect(explainCard().hidden).toBe(true));
    await vi.waitFor(() => expect(tabBody("Chat").classList.contains("is-active")).toBe(true));

    const chatTab = await ensureReaderChatTab();
    await chatTab.ensureChatTabActivated();
    const quote = document.querySelector(`#${ids.readingChatIntent} .biliscript-reading-chat-intent-quote`);
    expect(quote?.textContent).toContain("传递信息的工具");
    expect(quote?.textContent).toContain("我们习惯将其视为传递信息的工具");
    expect(document.querySelector(`#${ids.readingChatIntent} .biliscript-reading-chat-intent-time`)?.textContent).toBe(
      "0:10"
    );
    expect(document.querySelector(`#${ids.readingChatIntent} .biliscript-reading-chat-intent-title`)?.textContent).toBe(
      "基于当前解释继续追问"
    );
    expect(document.activeElement).toBe(document.getElementById(ids.readingChatInput));

    const probe = explainIntent.createExplainIntentController({
      card: document.createElement("div"),
      sendPrompt: vi.fn().mockResolvedValue(true)
    });
    expect(probe.buildFollowUpPrompt("继续问")).toContain("这是模型给出的解释。");
  });

  it("× / 遮罩 / Esc 都关闭卡片", async () => {
    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    dispatchActionClick("close");
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));
    expect(explainCard().hidden).toBe(true);

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));
    const mask = explainCard().querySelector(".biliscript-reading-explain-card-mask") as HTMLElement;
    mask.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));
  });

  it("provider 解析失败 → error 态如实展示，非配置错误时重试按钮再次发起", async () => {
    aiMock.resolveActiveProvider.mockRejectedValueOnce(new Error("服务暂时不可用"));

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-state.is-error")?.textContent).toContain("服务暂时不可用")
    );
    const firstCallCount = aiMock.explainSelection.mock.calls.length;

    dispatchActionClick("retry");
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBe(firstCallCount + 1));
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain("这是模型给出的解释。")
    );
  });

  it("loading 态显示骨架占位并隐藏「去对话追问」；配置类错误仅渲染主按钮「去设置」", async () => {
    let resolveExplain: (text: string) => void = () => {};
    aiMock.explainSelection.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveExplain = resolve; })
    );

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-skeleton")).not.toBeNull()
    );
    expect(cardAction("ask-chat")).toBeNull();
    resolveExplain("完成解释");
    await vi.waitFor(() => expect(cardAction("ask-chat")).not.toBeNull());
    dispatchActionClick("close");

    aiMock.resolveActiveProvider.mockRejectedValueOnce(new Error("还没有配置 AI 平台，请先在插件设置中添加并启用。"));
    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-state.is-error")?.textContent).toContain("还没有配置 AI 平台")
    );
    expect(explainCard().querySelector(".biliscript-reading-explain-card-actions")).not.toBeNull();
    expect(cardAction("setup")?.classList.contains("is-primary")).toBe(true);
    expect(cardAction("retry")).toBeNull();
    expect(cardAction("ask-chat")).toBeNull();
  });

  it("工具循环 notice（搜索失败/额度用尽）渲染在卡片内，不写全局状态行", async () => {
    aiMock.explainSelection.mockImplementationOnce(async (input: Record<string, unknown>) => {
      (input.onNotice as ((notice: string) => void) | undefined)?.("联网搜索额度已用尽，本次仅按字幕回答。");
      return "这是模型给出的解释。";
    });

    selectInItem(1, "工具");
    explainBtn().click();

    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")).not.toBeNull()
    );
    expect(explainCard().querySelector(".biliscript-reading-explain-card-notice")?.textContent).toBe(
      "联网搜索额度已用尽，本次仅按字幕回答。"
    );
  });

  it("换选区重复打开：只留最后一张卡，过期回执不覆盖新内容", async () => {
    let resolveFirst: (text: string) => void = () => {};
    aiMock.explainSelection.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveFirst = resolve; })
    );
    aiMock.explainSelection.mockImplementationOnce(async () => "第二次的解释。");

    selectInItem(0, "第一句话");
    explainBtn().click();
    await vi.waitFor(() => expect(explainCard().querySelector(".biliscript-reading-explain-card-quote")?.textContent).toBe("第一句话"));

    selectInItem(1, "传递信息的工具");
    explainBtn().click();
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain("第二次的解释。")
    );

    resolveFirst("第一次的解释。");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const answer = explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent || "";
    expect(answer).toContain("第二次的解释。");
    expect(answer).not.toContain("第一次的解释。");
  });

  it("closeReadingView 会话收尾：卡片关闭并中止在飞请求", async () => {
    aiMock.explainSelection.mockImplementationOnce(
      (input: Record<string, unknown>) =>
        new Promise<string>((_resolve, reject) => {
          const signal = input.signal as AbortSignal | null | undefined;
          signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { aborted: true })));
        })
    );
    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
    reader.closeReadingView();

    expect(reader.isReaderExplainCardOpen()).toBe(false);
    expect(explainCard().hidden).toBe(true);
  });

  it("浮层与卡片点击都不触发点句跳转（播放进度不变）", async () => {
    transitionReaderShell("open");
    reader.bindReadingViewVideo(video);
    video.play = () => Promise.resolve();
    video.currentTime = 5;

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(explainCard().hidden).toBe(false));
    dispatchActionClick("close");

    expect(video.currentTime).toBe(5);
  });
});

describe("解释卡片焦点管理（M3 Stage 2 P0）", () => {
  it("打开移入卡片焦点，Tab/Shift+Tab 在弹窗内循环，Esc/关闭归还触发前焦点并防后台重渲抢焦点", async () => {
    transitionReaderShell("open");
    const readingView = document.getElementById(ids.readingView) as HTMLElement | null;
    if (readingView) {
      readingView.hidden = false;
      readingView.setAttribute("aria-hidden", "false");
    }
    reader.renderReadingView();

    const triggerBtn = document.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.textContent = "外侧触发器";
    document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    let resolveExplain: (text: string) => void = () => {};
    aiMock.explainSelection.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveExplain = resolve; })
    );

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    const dialog = explainCard().querySelector(".biliscript-reading-explain-card-dialog") as HTMLElement;
    expect(dialog.contains(document.activeElement)).toBe(true);

    const outsideInput = document.createElement("input");
    document.body.appendChild(outsideInput);
    outsideInput.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);

    state.reader.setSettingsExpanded(true);
    outsideInput.focus();
    expect(document.activeElement).toBe(outsideInput);

    resolveExplain("解释已完成。");
    await vi.waitFor(() =>
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain("解释已完成。")
    );
    expect(document.activeElement).toBe(outsideInput);
    state.reader.setSettingsExpanded(false);

    const closeBtn = explainCard().querySelector<HTMLButtonElement>(
      "button.biliscript-reading-explain-card-close"
    ) as HTMLButtonElement;
    const askBtn = cardAction("ask-chat") as HTMLButtonElement;
    askBtn.focus();
    askBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(closeBtn);

    closeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(askBtn);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));
    expect(document.activeElement).toBe(triggerBtn);

    triggerBtn.focus();
    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));
    triggerBtn.remove();
    dispatchActionClick("close");
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));
    expect(document.activeElement).toBe(subtitleItem(1));
  });
});

describe("选区「解释」浮层 Stage 2 边界与过滤（P1）", () => {
  it("底边溢出上翻并钳制、隐藏后重新测量宽度、Esc 收起浮层", () => {
    const popHost = explainPop().parentElement as HTMLElement;
    let bodyRectValue = { left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 };
    vi.spyOn(popHost, "getBoundingClientRect").mockImplementation(() => bodyRectValue as DOMRect);
    let rangeRectValue = { left: 40, top: 185, bottom: 198, right: 140, width: 100, height: 13 };
    const originalRangeRectDesc = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      writable: true,
      value: () => rangeRectValue as DOMRect
    });

    try {
      let popWidth = 56;
      const pop = explainPop();
      vi.spyOn(pop, "offsetWidth", "get").mockImplementation(() => popWidth);
      vi.spyOn(pop, "offsetHeight", "get").mockImplementation(() => 30);

      selectInItem(1, "工具");
      expect(pop.hidden).toBe(false);
      expect(pop.style.top).toBe("147px");

      clearSelection();
      popWidth = 120;
      bodyRectValue = { left: 0, top: 0, width: 320, height: 44, right: 320, bottom: 44 };
      rangeRectValue = { left: 300, top: 20, bottom: 32, right: 310, width: 10, height: 12 };
      selectInItem(1, "工具");
      expect(pop.hidden).toBe(false);
      expect(pop.style.left).toBe("192px");
      expect(pop.style.top).toBe("8px");

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(pop.hidden).toBe(true);
    } finally {
      if (originalRangeRectDesc) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeRectDesc);
      } else {
        delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect;
      }
    }
  });

  it("跨句选区正常弹出划词工具栏，时间戳与非 ready 副行不弹出；ready 译文副行选中传完整双语上下文", async () => {
    state.settings.bilingualSubtitles = true;
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: [{ from: 10, to: 30, content: "TRANSLATED" }]
    });
    reader.renderReadingView();

    const sel = document.getSelection();
    const t0 = subtitleItem(0).querySelector(".biliscript-reading-text")?.firstChild as Text;
    const t1 = subtitleItem(1).querySelector(".biliscript-reading-text")?.firstChild as Text;
    const crossRange = document.createRange();
    crossRange.setStart(t0, 0);
    crossRange.setEnd(t1, 2);
    sel?.removeAllRanges();
    sel?.addRange(crossRange);
    document.dispatchEvent(new Event("selectionchange"));
    flushAnimationFrames();
    expect(explainPop().hidden).toBe(false);
    expect(explainPop().querySelector('[data-speech-action="selection"]')?.textContent).toBe("朗读");

    const timeNode = subtitleItem(1).querySelector(".biliscript-reading-time")?.firstChild as Text;
    const timeRange = document.createRange();
    timeRange.setStart(timeNode, 0);
    timeRange.setEnd(timeNode, timeNode.textContent?.length || 1);
    sel?.removeAllRanges();
    sel?.addRange(timeRange);
    document.dispatchEvent(new Event("selectionchange"));
    flushAnimationFrames();
    expect(explainPop().hidden).toBe(true);

    const subEl = subtitleItem(1).querySelector(".biliscript-reading-subtext") as HTMLElement;
    const subText = subEl.firstChild as Text;
    subEl.setAttribute("data-state", "loading");
    const subLoadingRange = document.createRange();
    subLoadingRange.setStart(subText, 0);
    subLoadingRange.setEnd(subText, 4);
    sel?.removeAllRanges();
    sel?.addRange(subLoadingRange);
    document.dispatchEvent(new Event("selectionchange"));
    flushAnimationFrames();
    expect(explainPop().hidden).toBe(true);

    subEl.setAttribute("data-state", "ready");
    const subReadyRange = document.createRange();
    subReadyRange.setStart(subText, 0);
    subReadyRange.setEnd(subText, subText.textContent?.length || 10);
    sel?.removeAllRanges();
    sel?.addRange(subReadyRange);
    document.dispatchEvent(new Event("selectionchange"));
    flushAnimationFrames();
    expect(explainPop().hidden).toBe(false);

    explainBtn().click();
    await vi.waitFor(() => expect(aiMock.explainSelection.mock.calls.length).toBeGreaterThan(0));
    const args = aiMock.explainSelection.mock.calls[0][0] as { selection: string; line: string };
    expect(args.selection).toBe("TRANSLATED");
    expect(args.line).toBe("我们习惯将其视为传递信息的工具（TRANSLATED）");
  });
});

describe("Stage 2 同步与生命周期联动闭环（P0/P1）", () => {
  it("点击折叠字幕选区不触发跳播；卡片开启时不自动滚动列表", async () => {
    transitionReaderShell("open");
    reader.bindReadingViewVideo(video);
    video.play = () => Promise.resolve();
    video.currentTime = 5;

    selectInItem(1, "工具");
    const list = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    list.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    clearSelection();
    subtitleItem(1).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(video.currentTime).toBe(5);

    list.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    subtitleItem(1).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(video.currentTime).toBe(10));

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    const windowScrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    video.currentTime = 2;
    reader.syncReadingViewPlayback();
    expect(windowScrollToSpy).not.toHaveBeenCalled();
  });

  it("换片 / 分 P reset 时关闭解释卡并清理待解释与首配续跑流程", async () => {
    const lifecycle = await import("../../apps/extension/src/reader/lifecycle.js");
    const setupResume = await import("../../apps/extension/src/reader/setup-resume.js");
    const onResume = vi.fn();
    const onCancel = vi.fn();

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    explainIntent.setPendingExplainIntent({ from: 10, content: "句", createdAt: 1 });
    const flowPromise = setupResume.beginReaderAiSetupFlow({
      scope: "explain",
      errorClass: "no-provider",
      isStillValid: () => true,
      onResume,
      onCancel
    });

    lifecycle.handleReaderPresenterNotification({ kind: "reset" });
    await flowPromise;

    expect(reader.isReaderExplainCardOpen()).toBe(false);
    expect(explainCard().hidden).toBe(true);
    const probeSend = vi.fn().mockResolvedValue(true);
    const probe = explainIntent.createExplainIntentController({
      card: document.createElement("div"),
      sendPrompt: probeSend
    });
    await probe.consumeIfPending();
    expect(probeSend).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledWith("invalid");
    expect(onResume).not.toHaveBeenCalled();
  });
});

describe("转写预览期已到达字幕划词解释 (#116)", () => {
  async function mountTranscribingPreviewSession() {
    const statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
    const previewSessionMod = await import("../../apps/extension/src/asr/preview-session.js");
    const pipelineMod = await import("../../apps/extension/src/asr/pipeline.js");
    const readerBusMod = await import("../../apps/extension/src/reader/event-bus.js");

    clipState.setSite("bilibili");
    clipState.setBvid("BV1explainpreview");
    clipState.setCid("3001");
    clipState.setFetchRunId(77);
    clipState.setSubtitleBody([]);
    clipState.setAsrPreviewSession(null);
    clipState.setSubtitleFetchState("empty");
    clipState.setVideoDuration(300);
    transitionReaderShell("open");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    reader.renderReadingView();

    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 77,
      clipKey: "bilibili|BV1explainpreview|3001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    const chunk0 = {
      index: 0,
      startSec: 0,
      durationSec: 15,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0, end: 5, text: "大家好欢迎来到本期前沿物理科普。" },
          { start: 5.2, end: 11, text: "今天我们重点拆解量子纠缠背后的实验原理。" }
        ]
      }
    };
    const chunk2 = {
      index: 2,
      startSec: 75,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0.2, end: 6, text: "贝尔不等式实验给出了决定性的测量证据。" }
        ]
      }
    };

    const snap0 = merger.push(chunk0);
    controller.handleStreamEvent({
      type: "chunk-result",
      record: chunk0,
      items: snap0.chunkItems.get(0) ?? [],
      snapshot: snap0
    });
    const snap2 = merger.push(chunk2);
    controller.handleStreamEvent({
      type: "chunk-result",
      record: chunk2,
      items: snap2.chunkItems.get(2) ?? [],
      snapshot: snap2
    });

    return { statusBus, ac };
  }

  it("页内面板：转写流式期间选中已到达真实预览字幕，经统一选择器传预览上下文并弹出 explain-card", async () => {
    const { statusBus } = await mountTranscribingPreviewSession();
    try {
      expect(state.clip.subtitleBody).toHaveLength(0);
      expect(reader.isReaderTranscribing()).toBe(true);

      const previewItems = reader.getRenderableSubtitleItems(state);
      const targetIndex = previewItems.findIndex((item) => item.content.includes("量子纠缠"));
      expect(targetIndex).toBeGreaterThanOrEqual(0);

      selectInItem(targetIndex, "量子纠缠");
      expect(explainPop().hidden).toBe(false);
      expect(explainPop().dataset.itemIndex).toBe(String(targetIndex));

      explainBtn().click();
      await vi.waitFor(() => expect(aiMock.explainSelection).toHaveBeenCalledTimes(1));

      const callArgs = aiMock.explainSelection.mock.calls[0]?.[0] as {
        selection: string;
        line: string;
        index: number;
        body: { from: number; content: string }[];
      };
      expect(callArgs.selection).toBe("量子纠缠");
      expect(callArgs.line).toContain("量子纠缠");
      expect(callArgs.index).toBe(targetIndex);
      expect(callArgs.body.length).toBe(previewItems.length);
      expect(callArgs.body[targetIndex]?.content).toContain("量子纠缠");

      await vi.waitFor(() => {
        expect(explainCard().hidden).toBe(false);
        expect(explainCard().textContent).toContain("这是模型给出的解释。");
      });
    } finally {
      statusBus.publishSubtitleStatusPhase("idle");
      clipState.setAsrPreviewSession(null);
    }
  });

  it("静态骨架槽不可触发选区浮层与解释卡片（含 Stage 2 紧凑槽及跨槽选区）", async () => {
    const { statusBus } = await mountTranscribingPreviewSession();
    try {
      const list = document.getElementById(ids.readingSubtitleList) as HTMLElement;
      const gapRow = list.querySelector<HTMLElement>('[data-skeleton-stage="2"]');
      expect(gapRow).not.toBeNull();
      expect(gapRow?.getAttribute("aria-hidden")).toBe("true");
      expect(gapRow?.classList.contains("biliscript-reading-item")).toBe(false);

      const rangeOnGap = document.createRange();
      rangeOnGap.selectNodeContents(gapRow!);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(rangeOnGap);
      document.dispatchEvent(new Event("selectionchange"));
      flushAnimationFrames();

      expect(explainPop().hidden).toBe(true);
      expect(reader.isReaderExplainCardOpen()).toBe(false);

      const realItem = subtitleItem(0);
      const textNode = realItem.querySelector(".biliscript-reading-text")?.firstChild as Text;
      const crossRange = document.createRange();
      crossRange.setStart(textNode, 0);
      crossRange.setEnd(gapRow!, 0);
      sel?.removeAllRanges();
      sel?.addRange(crossRange);
      document.dispatchEvent(new Event("selectionchange"));
      flushAnimationFrames();

      expect(explainPop().hidden).toBe(true);
      expect(reader.isReaderExplainCardOpen()).toBe(false);
    } finally {
      statusBus.publishSubtitleStatusPhase("idle");
      clipState.setAsrPreviewSession(null);
    }
  });

  it("独立分离窗口宿主：转写预览期间选中已到达字幕正常弹出 explain-card 并带预览上下文", async () => {
    const detachedMod = await import("../../apps/extension/src/reader/window/detached.js");
    const { statusBus } = await mountTranscribingPreviewSession();

    const detachedDoc = document.implementation.createHTMLDocument("detached-explain");
    let detachedSelection: Selection | null = null;
    const detachedWin = {
      document: detachedDoc,
      closed: false,
      innerWidth: 960,
      innerHeight: 720,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      focus: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
      cancelAnimationFrame: window.cancelAnimationFrame,
      getSelection: () => detachedSelection
    } as unknown as Window;
    Object.defineProperty(detachedDoc, "defaultView", { value: detachedWin, configurable: true });

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    detachedMod.mountViewInDetachedHost(
      readingView,
      { window: detachedWin, document: detachedDoc, actualMode: "popup" },
      { title: "分离窗口划词测试" }
    );

    try {
      const previewItems = reader.getRenderableSubtitleItems(state);
      const targetIndex = previewItems.findIndex((item) => item.content.includes("贝尔不等式"));
      expect(targetIndex).toBeGreaterThanOrEqual(0);

      const item = detachedDoc.querySelector<HTMLElement>(
        `#${ids.readingSubtitleList} [data-index="${targetIndex}"]`
      );
      expect(item).not.toBeNull();
      const textNode = item!.querySelector(".biliscript-reading-text")?.firstChild as Text;
      const full = textNode.textContent || "";
      const start = full.indexOf("贝尔不等式");
      const range = detachedDoc.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, start + "贝尔不等式".length);
      detachedSelection = {
        rangeCount: 1,
        toString: () => "贝尔不等式",
        getRangeAt: () => range,
        removeAllRanges: () => {
          detachedSelection = null;
        }
      } as unknown as Selection;

      detachedDoc.dispatchEvent(new Event("selectionchange"));
      flushAnimationFrames();

      const detachedPop = detachedDoc.getElementById(ids.readingExplainPop) as HTMLElement;
      expect(detachedPop.hidden).toBe(false);
      const detachedBtn = detachedPop.querySelector<HTMLButtonElement>(".biliscript-reading-explain-btn")!;
      detachedBtn.click();

      await vi.waitFor(() => expect(aiMock.explainSelection).toHaveBeenCalledTimes(1));
      const callArgs = aiMock.explainSelection.mock.calls[0]?.[0] as {
        selection: string;
        index: number;
        body: { from: number; content: string }[];
      };
      expect(callArgs.selection).toBe("贝尔不等式");
      expect(callArgs.index).toBe(targetIndex);
      expect(callArgs.body.length).toBe(previewItems.length);

      const detachedCard = detachedDoc.getElementById(ids.readingExplainCard) as HTMLElement;
      await vi.waitFor(() => {
        expect(detachedCard.hidden).toBe(false);
        expect(detachedCard.textContent).toContain("这是模型给出的解释。");
      });
    } finally {
      detachedMod.teardownDetachedViewHost({
        readingView,
        rootId: ids.root,
        closeWindow: false,
        detachedDoc
      });
      statusBus.publishSubtitleStatusPhase("idle");
      clipState.setAsrPreviewSession(null);
    }
  });

  it("打开解释卡隔离底层兄弟节点（inert），打开设置时解除隔离、关闭设置恢复隔离，点视频区不关闭", async () => {
    const scriptPanel = explainCard().parentElement as HTMLElement;
    const settingsPanel = document.getElementById(ids.readingSettingsPanel) as HTMLElement;
    const subtitleBody = tabBody("Subtitle");
    const videoArea = document.createElement("div");
    document.body.appendChild(videoArea);

    selectInItem(1, "工具");
    explainBtn().click();
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(true));

    expect(scriptPanel.contains(explainCard())).toBe(true);
    expect(subtitleBody.inert).toBe(true);
    expect(settingsPanel.inert).toBe(true);

    videoArea.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(reader.isReaderExplainCardOpen()).toBe(true);

    const { openReaderSettingsMode, closeReaderSettingsMode } = await import(
      "../../apps/extension/src/reader/settings-mode.js"
    );
    openReaderSettingsMode();
    expect(settingsPanel.inert).toBe(false);
    expect(subtitleBody.inert).toBe(false);

    closeReaderSettingsMode({ restoreFocus: false });
    expect(reader.isReaderExplainCardOpen()).toBe(true);
    expect(subtitleBody.inert).toBe(true);

    dispatchActionClick("close");
    await vi.waitFor(() => expect(reader.isReaderExplainCardOpen()).toBe(false));
    expect(subtitleBody.inert).toBe(false);
    expect(settingsPanel.inert).toBe(false);
  });
});
