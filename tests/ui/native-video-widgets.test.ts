import { installDesktopReaderWidgets } from "../../apps/extension/src/ui/desktop-widgets.js";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages, NATIVE_VIDEO_WIDGET_GUIDANCE_PROMPT } from "@biliscript/core/ai/context";
import { speechTextFromElement } from "../../apps/extension/src/chat/chat-speech.js";
import { appendChatHistory, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import { BUILTIN_SLASH_SKILLS, expandSlashSkillTurn } from "../../apps/extension/src/chat/slash-skills.js";
import { DEFAULT_AI_SYSTEM_PROMPT } from "@biliscript/core/settings/default-prompts";
import { state } from "@biliscript/reader/state/page-state";
import {
  createVideoPlayerController,
  registerActiveVideoPlayerController
} from "../../apps/extension/src/reader/video-player-controller.js";
import {
  createMarkdownStreamSession,
  hydrateMarkdownContent,
  NATIVE_WIDGET_BLOCK_ATTR,
  NATIVE_WIDGET_KIND_ATTR,
  renderMarkdown
} from "@biliscript/reader/ui/markdown";
import {
  getActiveNativeWidgetDisposerCountForTests,
  resetNativeWidgetsForTests
} from "@biliscript/reader/ui/native-widget-render";
import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
import {
  buildAnkiExport,
  parseNativeWidgetBlock
} from "@biliscript/core/ai/native-widget-schema";
import { createDetachedRealm, type DetachedRealm } from "../helpers/detached-realm.js";
import { resetModuleState } from "../setup.js";
import widgetCases from "../fixtures/native-widgets/widget-contract.json";

class IOStub {
  static instances: IOStub[] = [];
  readonly targets = new Set<Element>();
  disconnected = false;
  constructor(private readonly cb: IntersectionObserverCallback) {
    IOStub.instances.push(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.disconnected = true;
    this.targets.clear();
  }
  trigger(target: Element, isIntersecting: boolean): void {
    this.cb([{ target, isIntersecting } as IntersectionObserverEntry], this as never);
  }
}

function setRect(block: Element, top: number): void {
  block.getBoundingClientRect = () =>
    ({
      top,
      bottom: top + 140,
      left: 0,
      right: 360,
      width: 360,
      height: 140,
      x: 0,
      y: top,
      toJSON: () => ({})
    }) as DOMRect;
}

interface FakeVideoHarness {
  video: HTMLVideoElement;
  playSpy: ReturnType<typeof vi.fn>;
  pauseSpy: ReturnType<typeof vi.fn>;
  advanceTime: (seconds: number) => void;
}

function createFakeVideo(duration = 600): FakeVideoHarness {
  const video = document.createElement("video");
  let currentTime = 0;
  let paused = true;
  Object.defineProperty(video, "readyState", { value: 4, configurable: true });
  Object.defineProperty(video, "duration", { value: duration, configurable: true });
  Object.defineProperty(video, "paused", { get: () => paused, configurable: true });
  Object.defineProperty(video, "seeking", { value: false, configurable: true });
  Object.defineProperty(video, "currentTime", {
    get: () => currentTime,
    set: (val: number) => {
      currentTime = val;
    },
    configurable: true
  });
  const playSpy = vi.fn(() => {
    paused = false;
    video.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  const pauseSpy = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  video.play = playSpy as unknown as HTMLVideoElement["play"];
  video.pause = pauseSpy;
  document.body.appendChild(video);

  return {
    video,
    playSpy,
    pauseSpy,
    advanceTime(seconds: number) {
      currentTime = seconds;
      video.dispatchEvent(new Event("timeupdate"));
    }
  };
}

let realm: DetachedRealm | null = null;
let unregisterPlayer: (() => void) | null = null;

beforeEach(() => {
  installDesktopReaderWidgets();
  resetModuleState();
  resetChatSessionStateForTests();
  resetNativeWidgetsForTests();
  document.body.innerHTML = "";
  IOStub.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", IOStub);
});

afterEach(() => {
  unregisterPlayer?.();
  unregisterPlayer = null;
  resetNativeWidgetsForTests();
  realm?.close();
  realm = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("三类原生微件流式骨架态与视口懒水合", () => {
  it("渲染预算耗尽时不同时展示已闭合组件和它的流式骨架", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const stable = document.createElement("div");
    const tail = document.createElement("div");
    const session = createMarkdownStreamSession(stable, tail);
    session.flush("```biliscript-quiz\n" + widgetCases.quiz);
    const streamingBlock = tail.querySelector(".biliscript-md-native-quiz");
    expect(streamingBlock?.getAttribute("data-streaming-open")).toBe("true");
    expect(streamingBlock?.getAttribute("data-biliscript-native-rendered")).toBe("true");
    expect(tail.querySelectorAll(".biliscript-nw-quiz-opt")).toHaveLength(2);
    const snapshots: number[] = [];
    await session.flush("\n```", {
      shouldYield: () => stable.hasChildNodes(),
      yieldToMain: async () => {
        snapshots.push(stable.querySelectorAll(".biliscript-md-native").length + tail.querySelectorAll(".biliscript-md-native").length);
      }
    });
    expect(snapshots).toEqual([1]);
    expect(stable.querySelectorAll(".biliscript-nw-quiz-opt")).toHaveLength(2);
    expect(tail.querySelector(".biliscript-md-graphic-skeleton")).toBeNull();
  });

  it("流式增量渲染 quiz 与 cards 时保留已交互状态，闭合后不丢失", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const stable = document.createElement("div");
    const tail = document.createElement("div");
    document.body.append(stable, tail);
    const session = createMarkdownStreamSession(stable, tail);

    session.flush(
      '```biliscript-quiz\n{"title":"随堂测","questions":[{"id":"q1","type":"single","question":"第一题","options":["错","对"],"answer":[1],"explanation":"解析一"},{"id":"q2","type":"single","question":"第二'
    );
    expect(tail.querySelectorAll(".biliscript-nw-quiz-item")).toHaveLength(1);
    tail.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-opt")[1]?.click();
    expect(tail.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答正确");

    session.flush('题","options":["A","B"],"answer":[0],"explanation":"解析二"}]}');
    expect(tail.querySelectorAll(".biliscript-nw-quiz-item")).toHaveLength(2);
    expect(tail.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答正确");

    await session.flush("\n```");
    expect(stable.querySelectorAll(".biliscript-nw-quiz-item")).toHaveLength(2);
    expect(stable.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答正确");

    const stable2 = document.createElement("div");
    const tail2 = document.createElement("div");
    document.body.append(stable2, tail2);
    const cardsSession = createMarkdownStreamSession(stable2, tail2);
    cardsSession.flush('```biliscript-cards\n{"cards":[{"id":"c1","front":"正面一","back":"背面一"},{"id":"c2","front":"正面');
    expect(tail2.querySelector(".biliscript-nw-cards-counter")?.textContent).toBe("1 / 1");
    tail2.querySelector<HTMLElement>(".biliscript-nw-card-surface")?.click();
    expect(tail2.querySelector(".biliscript-nw-card-surface")?.getAttribute("aria-pressed")).toBe("true");
    cardsSession.flush('二","back":"背面二"}]}');
    expect(tail2.querySelector(".biliscript-nw-cards-counter")?.textContent).toBe("1 / 2");
    expect(tail2.querySelector(".biliscript-nw-card-surface")?.getAttribute("aria-pressed")).toBe("true");
    await cardsSession.flush("\n```");
    expect(stable2.querySelector(".biliscript-nw-card-surface")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("流式增量渲染 flow 与 chart 时保留已选步骤与隐藏系列", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const stable = document.createElement("div");
    const tail = document.createElement("div");
    document.body.append(stable, tail);
    const flowSession = createMarkdownStreamSession(stable, tail);
    flowSession.flush(
      '```biliscript-flow\n{"title":"流程","nodes":["甲","乙","丙"],"steps":[{"label":"S1","path":[0,1],"detail":"第一步"},{"label":"S2","path":[1,2],"detail":"第二步"},{"label":"S3","path":[2'
    );
    expect(tail.querySelector(".biliscript-nw-count")?.textContent).toBe("1 / 2");
    tail.querySelector<HTMLButtonElement>(".biliscript-nw-next")?.click();
    expect(tail.querySelector(".biliscript-nw-detail")?.textContent).toBe("第二步");
    flowSession.flush(',0],"detail":"第三步"}]}');
    expect(tail.querySelector(".biliscript-nw-count")?.textContent).toBe("2 / 3");
    expect(tail.querySelector(".biliscript-nw-detail")?.textContent).toBe("第二步");

    const stableChart = document.createElement("div");
    const tailChart = document.createElement("div");
    document.body.append(stableChart, tailChart);
    const chartSession = createMarkdownStreamSession(stableChart, tailChart);
    chartSession.flush(
      '```biliscript-chart\n{"title":"指标","x":["甲","乙"],"series":[{"type":"bar","name":"A","values":[1,2]},{"type":"line","name":"B","values":[3,4]},{"type":"line","name":"C","values":[5'
    );
    tailChart.querySelector<HTMLButtonElement>('button[aria-label="A"]')?.click();
    expect(tailChart.querySelector('button[aria-label="A"]')?.getAttribute("aria-pressed")).toBe("false");
    chartSession.flush(',6]}]}');
    expect(tailChart.querySelectorAll(".biliscript-nw-series")).toHaveLength(3);
    expect(tailChart.querySelector('button[aria-label="A"]')?.getAttribute("aria-pressed")).toBe("false");
  });

  it("clips / quiz / cards 超出当前视频时长的时间戳按钮禁用并带提示", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const seek = vi.fn(() => true);
    setWidgetHost({ getDiagramSeekLimit: () => 90, seek });
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-clips",
      '{"clips":[{"title":"正常片段","from":10,"to":40},{"title":"越界片段","from":120,"to":150}]}',
      "```",
      "```biliscript-quiz",
      '{"questions":[{"type":"single","question":"题干","options":["A","B"],"answer":[0],"explanation":"解析","timestamp":120}]}',
      "```",
      "```biliscript-cards",
      '{"cards":[{"front":"正","back":"背","timestamp":120}]}',
      "```"
    ].join("\n"));
    hydrateMarkdownContent(root);
    const clipButtons = root.querySelectorAll<HTMLButtonElement>(".biliscript-nw-clip-play");
    expect(clipButtons[0]?.disabled).toBe(false);
    expect(clipButtons[1]?.disabled).toBe(true);
    expect(clipButtons[1]?.title).toContain("01:30");
    clipButtons[1]?.click();
    root.querySelector<HTMLButtonElement>(".biliscript-nw-quiz-reveal")?.click();
    const quizTs = root.querySelector<HTMLButtonElement>(".biliscript-md-native-quiz .biliscript-nw-ts-btn");
    expect(quizTs?.disabled).toBe(true);
    expect(quizTs?.title).toContain("01:30");
    quizTs?.click();
    const cardTs = root.querySelector<HTMLButtonElement>(".biliscript-nw-card-ts");
    expect(cardTs?.disabled).toBe(true);
    expect(cardTs?.title).toContain("01:30");
    cardTs?.click();
    expect(seek).not.toHaveBeenCalled();
    setWidgetHost(undefined);
  });

  it("闭围栏后立即作答，追加正文和结束时保留成绩及各自的卡面", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const renderer = createChatStreamRenderer({ messages, getTimestampNavDeps: () => ({}) });
    const turn = renderer.messageArea.appendAssistantMessage();
    const quiz = ["```biliscript-quiz", widgetCases.quiz, "```"].join("\n");
    const cards = ['```biliscript-cards', '[{"front":"提问","back":"解答"}]', '```'].join("\n");
    turn.appendToken(quiz);
    const options = () => messages.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-opt");
    await vi.waitFor(() => expect(options()).toHaveLength(2));
    options()[1]?.click();
    turn.appendToken("\n" + cards + "\n" + cards);
    const faces = () => messages.querySelectorAll<HTMLElement>(".biliscript-nw-card-surface");
    await vi.waitFor(() => expect(faces()).toHaveLength(2));
    faces()[1]?.click();
    turn.appendToken("\n\n补充说明");
    await vi.waitFor(() => expect(messages.textContent).toContain("补充说明"));
    expect(messages.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答正确");
    expect(faces()[1]?.getAttribute("aria-pressed")).toBe("true");
    turn.finish();
    expect(messages.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答正确");
    expect(faces()[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(faces()[1]?.getAttribute("aria-pressed")).toBe("true");
    faces()[1]?.click();
    expect(faces()[1]?.getAttribute("aria-pressed")).toBe("false");
  });

  it("停止与续写保留卡面，撤销续写恢复原块，重新生成不继承旧状态", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const { messageArea } = createChatStreamRenderer({ messages, getTimestampNavDeps: () => ({}) });
    const turn = messageArea.appendAssistantMessage();
    const raw = '~~~biliscript-cards\n[{"front":"正面","back":"背面"}]\n~~~';
    turn.appendToken(raw);
    const card = () => messages.querySelector<HTMLElement>(".biliscript-nw-card-surface");
    await vi.waitFor(() => expect(card()).not.toBeNull());
    card()?.click();
    turn.stop("已停止生成");
    expect(card()?.getAttribute("aria-pressed")).toBe("true");
    const node = turn.node;
    assert.isDefined(node);
    const continued = messageArea.beginInPlaceTurn(node, { mode: "continue", initialRaw: raw });
    expect(card()?.getAttribute("aria-pressed")).toBe("true");
    continued.restore();
    expect(card()?.getAttribute("aria-pressed")).toBe("true");
    const replacement = messageArea.beginInPlaceTurn(node, { mode: "replace" });
    replacement.turn.finish({ raw });
    replacement.commit();
    expect(card()?.getAttribute("aria-pressed")).toBe("false");
  });

  it("结束时以修订过的源码替换流式组件", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const renderer = createChatStreamRenderer({ messages, getTimestampNavDeps: () => ({}) });
    const turn = renderer.messageArea.appendAssistantMessage();
    const raw = '```biliscript-cards\n[{"front":"旧内容","back":"答案"}]\n```';
    turn.appendToken(raw);
    const body = () => messages.querySelector(".biliscript-nw-card-body")?.textContent;
    await vi.waitFor(() => expect(body()).toBe("旧内容"));
    turn.finish({ raw: raw.replace("旧内容", "新内容") });
    expect(body()).toBe("新内容");
  });

  it("只在输出结束后恢复缺少闭围栏的原生组件", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    const raw = '~~~biliscript-cards\n[{"front":"提问","back":"解答"}]';
    root.innerHTML = renderMarkdown(raw, { streaming: true });
    expect(root.querySelector(".biliscript-md-graphic-skeleton")).not.toBeNull();
    expect(root.textContent).not.toContain("提问");
    root.innerHTML = renderMarkdown(raw);
    hydrateMarkdownContent(root);
    expect(root.querySelector(".biliscript-nw-card-body")?.textContent).toBe("提问");
  });

  it("未闭合 biliscript-clips / quiz / cards 围栏渲染紧凑骨架态且不泄漏裸 JSON", () => {
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    document.body.append(stableEl, tailEl);
    const session = createMarkdownStreamSession(stableEl, tailEl);

    session.flush('看点整理中：\n\n```biliscript-clips\n{"title":"精华","clips":[{"title":"开篇"');
    const clipsSkeleton = tailEl.querySelector(".biliscript-md-native-clips");
    expect(clipsSkeleton?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("streaming");
    expect(clipsSkeleton?.getAttribute(NATIVE_WIDGET_KIND_ATTR)).toBe("clips");
    expect(clipsSkeleton?.getAttribute("data-streaming-open")).toBe("true");
    expect(clipsSkeleton?.querySelector(".biliscript-md-graphic-skeleton")).not.toBeNull();
    expect(tailEl.textContent).not.toContain('"clips"');

    const quizHtml = renderMarkdown('```biliscript-quiz\n{"questions":[{"question":"测试"', { streaming: true });
    expect(quizHtml).toContain('data-biliscript-native-widget="streaming"');
    expect(quizHtml).toContain('data-biliscript-native-kind="quiz"');
    expect(quizHtml).not.toContain('"question"');

    const cardsHtml = renderMarkdown('```biliscript-cards\n{"cards":[{"front":"概念"', { streaming: true });
    expect(cardsHtml).toContain('data-biliscript-native-widget="streaming"');
    expect(cardsHtml).toContain('data-biliscript-native-kind="cards"');
    expect(cardsHtml).not.toContain('"front"');
  });

  it("闭合围栏在屏外保持 pending，滚入视口后按需水合且不套普通代码块外壳", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-cards",
      '{"title":"核心卡片","cards":[{"front":"什么是 KV Cache？","back":"缓存历史注意力键值矩阵以加速自回归解码。","timestamp":92}]}',
      "```"
    ].join("\n"));
    document.body.appendChild(root);

    const block = root.querySelector(".biliscript-md-native")!;
    setRect(block, window.innerHeight + 500);
    hydrateMarkdownContent(root);

    expect(block.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("pending");
    expect(block.querySelector(".biliscript-nw-stage")).toBeNull();
    expect(root.querySelector(".biliscript-md-code")).toBeNull();
    expect(IOStub.instances).toHaveLength(1);

    IOStub.instances[0]?.trigger(block, false);
    expect(block.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("pending");

    IOStub.instances[0]?.trigger(block, true);
    expect(block.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(block.querySelector(".biliscript-nw-card-body")?.textContent).toBe("什么是 KV Cache？");
    expect(block.querySelector("iframe")).toBeNull();
    expect(block.querySelector("script")).toBeNull();
  });
});

describe("JSON 容错修复与严重残损安全降级", () => {
  it("用 Android 共用样本校验片段、判分、降级及 Anki 文件", () => {
    expect(parseNativeWidgetBlock("clips", widgetCases.clips)).toMatchObject({
      ok: true, data: { clips: [{ title: "精华", from: 70, to: 125 }] }
    });
    expect(parseNativeWidgetBlock("quiz", widgetCases.quiz)).toMatchObject({
      ok: true, data: { questions: [{ answer: [1] }] }
    });
    expect(parseNativeWidgetBlock("quiz", widgetCases.invalid)).toMatchObject({
      ok: false, lines: ["question: 缺少选项"]
    });
    expect(parseNativeWidgetBlock("quiz", widgetCases.interruptedQuiz)).toMatchObject({
      ok: true, data: { questions: [{ question: "完整题", answer: [1] }] }
    });
    const parsed = parseNativeWidgetBlock("cards", widgetCases.cards);
    expect(parsed.ok && parsed.kind === "cards" && buildAnkiExport(parsed.data)).toEqual({
      filename: widgetCases.filename, content: widgetCases.content
    });
  });

  it("只保留有效内容并限制片段、题目、选项和闪卡的数量", () => {
    const clips = parseNativeWidgetBlock("clips", JSON.stringify(Array(35).fill({ title: "片段", from: 0, to: 2 })));
    const quiz = parseNativeWidgetBlock("quiz", JSON.stringify(Array(24).fill({
      question: "题干", options: Array(9).fill("选项"), answer: 0
    })));
    const cards = parseNativeWidgetBlock("cards", JSON.stringify(Array(56).fill({ front: "问题", back: "答案" })));
    expect(clips.ok && clips.kind === "clips" && clips.data.clips).toHaveLength(30);
    expect(quiz.ok && quiz.kind === "quiz" && quiz.data.questions).toHaveLength(20);
    expect(quiz.ok && quiz.kind === "quiz" && quiz.data.questions[0]?.options).toHaveLength(8);
    expect(cards.ok && cards.kind === "cards" && cards.data.cards).toHaveLength(50);
  });

  it("尾随逗号、中文引号、未闭合截断与 MM:SS 时间戳均可自动修复并通过 schema 水合", () => {
    const repairedClips = parseNativeWidgetBlock(
      "clips",
      '[{"title": “核心原理”, "from": "01:05", "to": "02:20", "summary": "讲清核心机制",}, {"title": "半截'
    );
    expect(repairedClips.ok).toBe(true);
    expect(repairedClips.ok ? repairedClips.repaired : false).toBe(true);
    expect(repairedClips.ok && repairedClips.kind === "clips" ? repairedClips.data.clips : []).toEqual([
      { id: "clip-1", title: "核心原理", summary: "讲清核心机制", from: 65, to: 140 }
    ]);

    const repairedQuiz = parseNativeWidgetBlock(
      "quiz",
      '{"questions":[{"question":"以下哪项正确？","options":["甲","乙","丙",],"answer":"B","explanation":"见原片","timestamp":"03:10",}]}'
    );
    expect(repairedQuiz.ok).toBe(true);
    expect(repairedQuiz.ok && repairedQuiz.kind === "quiz" ? repairedQuiz.data.questions[0] : null).toMatchObject({
      type: "single",
      answer: [1],
      timestamp: 190
    });
  });

  it("严重畸形或缺失必填字段的 JSON 安全降级为可读列表且防 XSS、不阻断后续微件", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-clips",
      '{"bad": "<img src=x onerror=alert(1)>", "note": "仅残片文本"}',
      "```",
      "",
      "```biliscript-quiz",
      "not even close to json {{{",
      "```",
      "",
      "```biliscript-cards",
      '{"cards":[{"front":"正常卡正面","back":"正常卡背面"}]}',
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const blocks = Array.from(root.querySelectorAll(".biliscript-md-native"));
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("fallback");
    expect(blocks[0]?.querySelectorAll(".biliscript-nw-fallback-list li").length).toBeGreaterThan(0);
    expect(blocks[0]?.querySelector("img")).toBeNull();
    expect(blocks[0]?.textContent).toContain("<img src=x onerror=alert(1)>");

    expect(blocks[1]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("fallback");
    expect(blocks[1]?.querySelector(".biliscript-nw-fallback-note")?.textContent).toContain("降级为可读列表");

    expect(blocks[2]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(blocks[2]?.querySelector(".biliscript-nw-card-body")?.textContent).toBe("正常卡正面");
  });
});

describe("biliscript-clips 看点连播单与播放器区间控制联动", () => {
  it("支持跨非连续区间按序自动连播、暂停/继续、退出连播、单段跳播与单段循环", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const harness = createFakeVideo(500);
    const controller = createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1xx:100"
    });
    unregisterPlayer = registerActiveVideoPlayerController(controller);

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-clips",
      JSON.stringify({
        title: "架构精讲看点",
        highlight: "1 分钟先看第 2 段性能对比",
        clips: [
          { title: "问题定义", from: 15, to: 40, summary: "明确瓶颈来源" },
          { title: "性能对比", from: 120, to: 165, summary: "实测吞吐提升 3 倍" }
        ]
      }),
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const playAllBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-clips-play-all")!;
    const pauseBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-clips-pause")!;
    const exitBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-clips-exit")!;
    const progressEl = root.querySelector<HTMLElement>(".biliscript-nw-clips-progress")!;
    const items = Array.from(root.querySelectorAll<HTMLLIElement>(".biliscript-nw-clip-item"));

    playAllBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(15));
    expect(playAllBtn.hidden).toBe(true);
    expect(pauseBtn.hidden).toBe(false);
    expect(exitBtn.hidden).toBe(false);
    expect(progressEl.textContent).toContain("连播中 1/2");
    expect(items[0]?.getAttribute("aria-current")).toBe("true");

    harness.advanceTime(40);
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(120));
    expect(progressEl.textContent).toContain("连播中 2/2");
    expect(items[1]?.getAttribute("aria-current")).toBe("true");
    expect(items[0]?.getAttribute("aria-current")).toBeNull();

    pauseBtn.click();
    await vi.waitFor(() => expect(harness.pauseSpy).toHaveBeenCalled());
    expect(pauseBtn.textContent).toBe("继续");
    expect(progressEl.textContent).toContain("已暂停 2/2");

    exitBtn.click();
    expect(controller.getRangeState().mode).toBe("idle");
    expect(playAllBtn.hidden).toBe(false);
    expect(progressEl.hidden).toBe(true);

    const secondLoopBtn = items[1]!.querySelector<HTMLButtonElement>(".biliscript-nw-clip-loop")!;
    secondLoopBtn.click();
    await vi.waitFor(() => expect(controller.getRangeState().mode).toBe("ab-loop"));
    expect(secondLoopBtn.getAttribute("aria-pressed")).toBe("true");
    secondLoopBtn.click();
    expect(controller.getRangeState().mode).toBe("idle");

    const firstPlayBtn = items[0]!.querySelector<HTMLButtonElement>(".biliscript-nw-clip-play")!;
    firstPlayBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(15));
  });
});

describe("biliscript-quiz 时间戳自测卡作答判分与错题回看跳播", () => {
  it("支持单选即判、多选提交判分、重做以及一键跳播原片出处时间点", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const harness = createFakeVideo(400);
    const controller = createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "youtube",
      getVideoKey: () => "yt~abc:yt"
    });
    unregisterPlayer = registerActiveVideoPlayerController(controller);

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-quiz",
      JSON.stringify({
        title: "并发自测",
        questions: [
          {
            type: "single",
            question: "哪种锁允许多个读者并发进入？",
            options: ["互斥锁", "读写锁", "自旋锁"],
            answer: [1],
            explanation: "读写锁允许共享读、独占写。",
            timestamp: 125
          },
          {
            type: "multi",
            question: "哪些属于无锁编程要素？",
            options: ["CAS 原子指令", "内存屏障", "全局大锁"],
            answer: [0, 1],
            explanation: "CAS 与内存屏障共同保证原子性与可见性。",
            timestamp: 245
          }
        ]
      }),
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const scoreEl = root.querySelector<HTMLElement>(".biliscript-nw-quiz-score")!;
    const qItems = Array.from(root.querySelectorAll<HTMLElement>(".biliscript-nw-quiz-item"));
    expect(scoreEl.textContent).toBe("2 题");

    const q1Opts = Array.from(qItems[0]!.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-opt"));
    q1Opts[0]!.click();
    expect(q1Opts[0]?.classList.contains("is-wrong")).toBe(true);
    expect(q1Opts[1]?.classList.contains("is-missed")).toBe(true);
    expect(qItems[0]?.querySelector(".biliscript-nw-quiz-status")?.textContent).toContain("回答有误");
    expect(scoreEl.textContent).toBe("已答 1/2 · 对 0");

    const q1JumpBtn = qItems[0]!.querySelector<HTMLButtonElement>(".biliscript-nw-ts-btn")!;
    expect(q1JumpBtn.textContent).toContain("02:05");
    q1JumpBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(125));

    const q2Opts = Array.from(qItems[1]!.querySelectorAll<HTMLButtonElement>(".biliscript-nw-quiz-opt"));
    const q2Submit = qItems[1]!.querySelector<HTMLButtonElement>(".biliscript-nw-quiz-submit")!;
    expect(q2Submit.disabled).toBe(true);
    q2Opts[0]!.click();
    q2Opts[1]!.click();
    expect(q2Submit.disabled).toBe(false);
    q2Submit.click();
    expect(qItems[1]?.querySelector(".biliscript-nw-quiz-status")?.textContent).toBe("回答正确");
    expect(scoreEl.textContent).toBe("得分 1/2");

    const resetBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-quiz-reset")!;
    resetBtn.click();
    expect(scoreEl.textContent).toBe("2 题");
    expect(q1Opts[0]?.disabled).toBe(false);
    expect(qItems[0]?.querySelector<HTMLElement>(".biliscript-nw-quiz-feedback")?.hidden).toBe(true);
  });
});

describe("biliscript-cards 抽认卡无障碍翻面与 Anki .tsv 导出", () => {
  it("支持点击与键盘翻面/切卡、时间戳跳播不误翻面，以及标准 Anki .tsv 格式导出", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const harness = createFakeVideo(300);
    const controller = createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1cards:1"
    });
    unregisterPlayer = registerActiveVideoPlayerController(controller);

    const parsed = parseNativeWidgetBlock(
      "cards",
      JSON.stringify({
        title: "编译原理速记",
        deck: "编译器基础",
        cards: [
          { front: "SSA 形式\t核心特性", back: "每个变量仅赋值一次\n<phi> 合并分支", timestamp: 75, tags: ["IR", "优化 技巧"] },
          { front: "寄存器分配常用算法", back: "图着色与线性扫描", timestamp: 190, tags: ["后端"] }
        ]
      })
    );
    expect(parsed.ok && parsed.kind === "cards").toBe(true);
    const cardsData = parsed.ok && parsed.kind === "cards" ? parsed.data : { cards: [] };
    const { content: tsv, filename } = buildAnkiExport(cardsData);
    const tsvLines = tsv.trimEnd().split("\n");
    expect(tsvLines[0]).toBe("#separator:tab");
    expect(tsvLines[1]).toBe("#html:true");
    expect(tsvLines[2]).toBe("#tags column:3");
    expect(tsvLines[3]?.split("\t")).toHaveLength(3);
    expect(tsvLines[3]).toContain("SSA 形式 核心特性\t每个变量仅赋值一次<br>&lt;phi&gt; 合并分支<br><small>[01:15]</small>\tBiliScript 编译器基础 IR 优化 技巧");
    expect(filename).toBe("编译器基础-anki.tsv");

    const createdUrls: Array<Blob | MediaSource> = [];
    const createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      createdUrls.push(blob);
      return "blob:anki-test";
    });
    const revokeObjectURL = vi.fn();
    vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-cards",
      JSON.stringify({
        title: "编译原理速记",
        cards: [
          { front: "SSA 形式核心特性", back: "每个变量仅赋值一次", timestamp: 75, tags: ["IR"] },
          { front: "寄存器分配算法", back: "图着色与线性扫描", timestamp: 190, tags: ["后端"] }
        ]
      }),
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const surface = root.querySelector<HTMLElement>(".biliscript-nw-card-surface")!;
    const bodyEl = root.querySelector<HTMLElement>(".biliscript-nw-card-body")!;
    const counterEl = root.querySelector<HTMLElement>(".biliscript-nw-cards-counter")!;
    const tsBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-card-ts")!;

    expect(counterEl.textContent).toBe("1 / 2");
    expect(bodyEl.textContent).toBe("SSA 形式核心特性");
    expect(surface.getAttribute("aria-pressed")).toBe("false");

    tsBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(75));
    expect(surface.getAttribute("aria-pressed")).toBe("false");

    const tsEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    tsBtn.dispatchEvent(tsEnter);
    expect(tsEnter.defaultPrevented).toBe(false);
    expect(surface.getAttribute("aria-pressed")).toBe("false");

    const tsSpace = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    tsBtn.dispatchEvent(tsSpace);
    expect(tsSpace.defaultPrevented).toBe(false);
    expect(surface.getAttribute("aria-pressed")).toBe("false");

    surface.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(surface.getAttribute("aria-pressed")).toBe("true");
    expect(bodyEl.textContent).toBe("每个变量仅赋值一次");

    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(counterEl.textContent).toBe("2 / 2");
    expect(surface.getAttribute("aria-pressed")).toBe("false");
    expect(bodyEl.textContent).toBe("寄存器分配算法");

    const exportBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-anki-export")!;
    exportBtn.click();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:anki-test");
    expect((createdUrls[0] as Blob | undefined)?.type).toContain("text/tab-separated-values");
    expect(exportBtn.textContent).toContain("已导出");
  });
});

describe("历史无状态回放、/clips 与 /quiz 技能联动、朗读过滤与独立窗口零泄漏", () => {
  it("历史会话回放无状态重绘原生微件，且朗读文本剥离隐藏 JSON 源码与操作按钮", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const messagesEl = document.createElement("div");
    document.body.appendChild(messagesEl);

    const renderer = createChatStreamRenderer({
      messages: messagesEl,
      getTimestampNavDeps: () => ({})
    });
    appendChatHistory(
      { role: "user", content: "/clips" },
      {
        role: "assistant",
        content: [
          "为你整理了精华看点：",
          "",
          "```biliscript-clips",
          '{"title":"精华看点","clips":[{"title":"核心结论","from":30,"to":80,"summary":"三句话总结全片"}]}',
          "```"
        ].join("\n")
      }
    );

    const replay = createConversationReplay({
      renderer,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const nativeBlock = messagesEl.querySelector(".biliscript-md-native-clips");
    expect(nativeBlock?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(nativeBlock?.querySelector(".biliscript-nw-clip-title")?.textContent).toBe("核心结论");

    const spoken = speechTextFromElement(messagesEl);
    expect(spoken).toContain("为你整理了精华看点");
    expect(spoken).toContain("核心结论");
    expect(spoken).not.toContain('"from"');
    expect(spoken).not.toContain("连播全部");
    expect(spoken).not.toContain("代码块，已跳过");
  });

  it("/clips 与 /quiz 技能模板引导输出原生微件，且 buildMessages 系统提示词多轮字节稳定不污染 YouTube", () => {
    const clipsSkill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "clips")!;
    const quizSkill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "quiz")!;

    const expandedClips = expandSlashSkillTurn(clipsSkill, "", { site: "youtube" });
    expect(expandedClips.outgoingPrompt).toContain("biliscript-clips");
    expect(expandedClips.outgoingPrompt).not.toContain("B 站");

    const expandedQuiz = expandSlashSkillTurn(quizSkill, "只出多选题", { site: "bilibili" });
    expect(expandedQuiz.outgoingPrompt).toContain("biliscript-quiz");
    expect(expandedQuiz.outgoingPrompt).toContain("只出多选题");

    const turn1 = buildMessages({
      context: { site: "youtube", title: "Distributed Consensus", author: "Systems Lab" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      userPrompt: "出几张 Anki 抽认卡"
    });
    const turn2 = buildMessages({
      context: { site: "youtube", title: "Distributed Consensus", author: "Systems Lab" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      history: [
        { role: "user", content: "出几张 Anki 抽认卡" },
        { role: "assistant", content: "好的" }
      ],
      userPrompt: "再补充两张"
    });

    const sys1 = String(turn1[0]?.content ?? "");
    const sys2 = String(turn2[0]?.content ?? "");
    expect(sys1).toContain(NATIVE_VIDEO_WIDGET_GUIDANCE_PROMPT);
    expect(sys1).toContain("biliscript-clips");
    expect(sys1).toContain("biliscript-quiz");
    expect(sys1).toContain("biliscript-cards");
    expect(sys1).not.toContain("B 站");
    expect(sys1).not.toContain("UP 主");
    expect(sys2).toBe(sys1);
  });

  it("独立窗口跨 Realm 下创建 DOM、触发跨文档 Anki 导出与主窗视频跳播，卸载后零监听泄漏", async () => {
    realm = createDetachedRealm({ innerHeight: 500 });
    const activeHost = await import("@biliscript/reader/shared/active-host");
    (await import("../../apps/extension/src/ui/desktop-widgets.js")).installDesktopReaderWidgets();
    const lazyNative = await import("@biliscript/reader/ui/lazy-native-widget");
    const vpc = await import("../../apps/extension/src/reader/video-player-controller.js");

    const harness = createFakeVideo(400);
    const controller = vpc.createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1detach:1"
    });
    const unsubscribeSpies: Array<ReturnType<typeof vi.fn>> = [];
    const origSubscribe = controller.subscribeRangeState.bind(controller);
    controller.subscribeRangeState = (listener) => {
      const unsub = origSubscribe(listener);
      const wrapped = vi.fn(() => unsub());
      unsubscribeSpies.push(wrapped);
      return wrapped;
    };
    unregisterPlayer = vpc.registerActiveVideoPlayerController(controller);

    const disconnectSpy = vi.fn();
    const observeSpy = vi.fn();
    class DetachedIO {
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = disconnectSpy;
    }
    const detachedCreateObjectURL = vi.fn(() => "blob:detached-anki");
    const detachedRevokeObjectURL = vi.fn();
    (realm.win as unknown as { IntersectionObserver: unknown; URL: unknown }).IntersectionObserver = DetachedIO;
    (realm.win as unknown as { URL: unknown }).URL = {
      createObjectURL: detachedCreateObjectURL,
      revokeObjectURL: detachedRevokeObjectURL
    };

    activeHost.setActiveReaderHost(realm.doc, realm.win);
    const container = realm.doc.createElement("div");
    container.innerHTML = renderMarkdown([
      "```biliscript-clips",
      '{"title":"独立窗看点","clips":[{"title":"片段一","from":20,"to":50}]}',
      "```",
      "",
      "```biliscript-cards",
      '{"title":"独立窗卡片","cards":[{"front":"问题一","back":"答案一","timestamp":35}]}',
      "```",
      "",
      "```biliscript-quiz",
      '{"title":"屏外自测","questions":[{"question":"Q1","options":["A","B"],"answer":[0]}]}',
      "```"
    ].join("\n"));
    realm.doc.body.appendChild(container);

    const blocks = Array.from(container.querySelectorAll(".biliscript-md-native"));
    setRect(blocks[0]!, 20);
    setRect(blocks[1]!, 80);
    setRect(blocks[2]!, 900);

    lazyNative.hydrateNativeWidgets(container);

    expect(blocks[0]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(blocks[0]?.querySelector(".biliscript-nw-stage")?.ownerDocument).toBe(realm.doc);
    expect(blocks[1]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(blocks[1]?.querySelector(".biliscript-nw-stage")?.ownerDocument).toBe(realm.doc);
    expect(blocks[2]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("pending");
    expect(observeSpy).toHaveBeenCalledWith(blocks[2]);

    const detachedPlayAll = blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-nw-clips-play-all")!;
    detachedPlayAll.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(20));

    const detachedExport = blocks[1]!.querySelector<HTMLButtonElement>(".biliscript-nw-anki-export")!;
    detachedExport.click();
    expect(detachedCreateObjectURL).toHaveBeenCalledTimes(1);
    expect(detachedRevokeObjectURL).toHaveBeenCalledWith("blob:detached-anki");

    activeHost.notifyDetachedDocumentCleanup(realm.doc);
    document.body.append(blocks[2]!);
    container.remove();
    setRect(blocks[2]!, 80);
    activeHost.resetActiveReaderHost();
    expect(blocks[2]?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(blocks[2]?.querySelector(".biliscript-nw-stage")?.ownerDocument).toBe(document);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(unsubscribeSpies.length).toBe(1);
    expect(unsubscribeSpies[0]).toHaveBeenCalledTimes(1);
  });

  it("无订阅的 quiz / fallback / 空闲 cards 不滞留全局强引用，clips 断连后自动移出注册表", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.useFakeTimers();
    const harness = createFakeVideo(300);
    const controller = createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1leak:1"
    });
    unregisterPlayer = registerActiveVideoPlayerController(controller);

    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:leak-check");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-quiz",
      '{"questions":[{"question":"Q1","options":["A","B"],"answer":[0]}]}',
      "```",
      "",
      "```biliscript-cards",
      '{"cards":[{"front":"F1","back":"B1"}]}',
      "```",
      "",
      "```biliscript-clips",
      "not-valid-json {{{",
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    expect(getActiveNativeWidgetDisposerCountForTests()).toBe(0);

    root.querySelector<HTMLButtonElement>(".biliscript-nw-anki-export")!.click();
    expect(getActiveNativeWidgetDisposerCountForTests()).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(getActiveNativeWidgetDisposerCountForTests()).toBe(0);

    const clipsHost = document.createElement("div");
    clipsHost.innerHTML = renderMarkdown([
      "```biliscript-clips",
      '{"clips":[{"title":"段1","from":10,"to":30}]}',
      "```"
    ].join("\n"));
    document.body.appendChild(clipsHost);
    hydrateMarkdownContent(clipsHost);
    expect(getActiveNativeWidgetDisposerCountForTests()).toBe(1);

    clipsHost.remove();
    await controller.startAbLoop({ from: 10, to: 30 });
    expect(getActiveNativeWidgetDisposerCountForTests()).toBe(0);
    vi.useRealTimers();
  });

  it("原生卡片（clips / quiz / cards）时间戳点击遵守 timestampSeekAutoPlay 设置", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const harness = createFakeVideo(300);
    const controller = createVideoPlayerController({
      getVideo: () => harness.video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1seek:1"
    });
    unregisterPlayer = registerActiveVideoPlayerController(controller);

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```biliscript-clips",
      JSON.stringify({
        clips: [{ title: "看点一", from: 42, to: 60 }]
      }),
      "```",
      "",
      "```biliscript-cards",
      JSON.stringify({
        cards: [{ front: "问题", back: "答案", timestamp: 88 }]
      }),
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const clipJumpBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-clip-play")!;
    const cardTsBtn = root.querySelector<HTMLButtonElement>(".biliscript-nw-card-ts")!;

    state.patchSettings({ timestampSeekAutoPlay: false });
    clipJumpBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(42));
    expect(harness.playSpy).not.toHaveBeenCalled();

    cardTsBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(88));
    expect(harness.playSpy).not.toHaveBeenCalled();

    state.patchSettings({ timestampSeekAutoPlay: true });
    clipJumpBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(42));
    await vi.waitFor(() => expect(harness.playSpy).toHaveBeenCalledTimes(1));

    state.patchSettings({ timestampSeekAutoPlay: false });
    cardTsBtn.click();
    await vi.waitFor(() => expect(harness.video.currentTime).toBe(88));
    expect(harness.video.paused).toBe(false);
    expect(harness.pauseSpy).not.toHaveBeenCalled();
  });
});
