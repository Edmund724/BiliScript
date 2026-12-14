import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

const mocks = vi.hoisted(() => ({
  resolveActiveProvider: vi.fn(),
  chatCompletion: vi.fn(),
  providerFetchViaOffscreen: vi.fn()
}));

vi.mock("../../apps/extension/src/ai/active-provider.js", () => ({
  resolveActiveProvider: mocks.resolveActiveProvider
}));
vi.mock("../../apps/extension/src/ai/completion.js", () => ({
  chatCompletion: mocks.chatCompletion
}));
vi.mock("../../apps/extension/src/core/provider-http-offscreen.js", () => ({
  providerFetchViaOffscreen: mocks.providerFetchViaOffscreen
}));

let warmUpInitialQuickPrompts: typeof import("../../apps/extension/src/reader/quick-prompts.js").warmUpInitialQuickPrompts;
let cancelQuickPromptsWarmUp: typeof import("../../apps/extension/src/reader/quick-prompts.js").cancelQuickPromptsWarmUp;
let registerDebugGate: typeof import("@biliscript/core/shared/logging").registerDebugGate;
let readCachedQuickPrompts: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").readCachedQuickPrompts;
let writeCachedQuickPrompts: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").writeCachedQuickPrompts;
let subscribeQuickPromptsChange: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").subscribeQuickPromptsChange;
let resetQuickPromptCacheForTests: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").resetQuickPromptCacheForTests;

const CONTEXT_KEY = "video:BV1quick00000|1000";

const SOURCE = {
  bvid: "BV1quick00000",
  cid: "1000",
  title: "缓存穿透的三种成因",
  subtitleBody: [
    { from: 0, to: 5, content: "今天我们聊缓存穿透" },
    { from: 5, to: 10, content: "先看它的三种成因" }
  ]
};

const ANSWER = '["核心结论是什么","三种成因分别是什么","怎么避免缓存穿透"]';

function streamAnswer(text: string, opts: { reasoning?: string } = {}) {
  mocks.chatCompletion.mockImplementation(async (args: Record<string, unknown>) => {
    const onEvent = args.onEvent as ((event: { type: string; data?: string }) => void) | undefined;
    if (opts.reasoning) {
      onEvent?.({ type: "reasoning", data: opts.reasoning });
    }
    for (let i = 0; i < text.length; i += 3) {
      onEvent?.({ type: "token", data: text.slice(i, i + 3) });
    }
    return { done: true };
  });
}

async function importModules() {
  const warmup = await import("../../apps/extension/src/reader/quick-prompts.js");
  const cache = await import("../../packages/reader/src/chat/quick-prompt-cache.js");
  const logging = await import("@biliscript/core/shared/logging");
  warmUpInitialQuickPrompts = warmup.warmUpInitialQuickPrompts;
  cancelQuickPromptsWarmUp = warmup.cancelQuickPromptsWarmUp;
  registerDebugGate = logging.registerDebugGate;
  readCachedQuickPrompts = cache.readCachedQuickPrompts;
  writeCachedQuickPrompts = cache.writeCachedQuickPrompts;
  subscribeQuickPromptsChange = cache.subscribeQuickPromptsChange;
  resetQuickPromptCacheForTests = cache.resetQuickPromptCacheForTests;
}

afterEach(() => {
  registerDebugGate(() => false);
  vi.restoreAllMocks();
});

beforeEach(async () => {
  resetModuleState();
  await importModules();
  resetQuickPromptCacheForTests();
  mocks.resolveActiveProvider.mockReset();
  mocks.chatCompletion.mockReset();
  mocks.providerFetchViaOffscreen.mockReset();
  mocks.resolveActiveProvider.mockResolvedValue({
    baseUrl: "https://api.test/v1",
    apiKey: "sk-test",
    model: "test-model",
    presetId: "custom"
  });
  streamAnswer(ANSWER);
  mocks.providerFetchViaOffscreen.mockResolvedValue({ ok: true });
});

describe("预热成功路径", () => {
  it("字幕就绪：发一次流式短调用，聚合 token 事件的结果写进该视频的缓存并通知订阅者", async () => {
    const listener = vi.fn();
    subscribeQuickPromptsChange(listener);

    await warmUpInitialQuickPrompts(SOURCE);

    expect(mocks.chatCompletion).toHaveBeenCalledTimes(1);
    const args = mocks.chatCompletion.mock.calls[0][0] as Record<string, unknown>;
    expect(args.stream).toBe(true);
    expect(args.thinkingLevel).toBe("off");
    expect(args.retries).toBe(0);
    expect(args.fetchImpl).toBe(mocks.providerFetchViaOffscreen);
    expect(args.provider).toMatchObject({ baseUrl: "https://api.test/v1", model: "test-model" });
    const messages = args.messages as { role: string; content: string }[];
    expect(messages[1].content).toContain("缓存穿透的三种成因");
    expect(messages[1].content).toContain("先看它的三种成因");

    expect(readCachedQuickPrompts(CONTEXT_KEY)).toEqual([
      "核心结论是什么",
      "三种成因分别是什么",
      "怎么避免缓存穿透"
    ]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("正文只认 token 事件：思考增量不混进缓存（否则思考文本会污染 JSON 解析）", async () => {
    streamAnswer(ANSWER, { reasoning: "先想想这三个角度该怎么排……" });
    await warmUpInitialQuickPrompts(SOURCE);
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toEqual([
      "核心结论是什么",
      "三种成因分别是什么",
      "怎么避免缓存穿透"
    ]);
  });

  it("读流中断重试（onStreamReset）：旧代缓冲作废，两代不拼接", async () => {
    mocks.chatCompletion.mockReset();
    mocks.chatCompletion.mockImplementationOnce(async (args: Record<string, unknown>) => {
      const onEvent = args.onEvent as ((event: { type: string; data?: string }) => void) | undefined;
      const onStreamReset = args.onStreamReset as (() => void) | undefined;
      onEvent?.({ type: "token", data: ANSWER.slice(0, 12) });
      onStreamReset?.();
      onEvent?.({ type: "token", data: ANSWER });
      return { done: true };
    });
    await warmUpInitialQuickPrompts(SOURCE);
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toEqual([
      "核心结论是什么",
      "三种成因分别是什么",
      "怎么避免缓存穿透"
    ]);
  });

  it("已有该视频缓存：不再调用模型", async () => {
    writeCachedQuickPrompts(CONTEXT_KEY, ["已缓存一", "已缓存二"]);
    await warmUpInitialQuickPrompts(SOURCE);
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toEqual(["已缓存一", "已缓存二"]);
  });

  it("并发重复触发（字幕就绪 + 对账兜底）：同一视频只发一次请求", async () => {
    const first = warmUpInitialQuickPrompts(SOURCE);
    const second = warmUpInitialQuickPrompts(SOURCE);
    await Promise.all([first, second]);
    expect(mocks.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it("未显式传 site 时按 VideoRef 识别 YouTube 编码键并写入 youtube 上下文缓存", async () => {
    await warmUpInitialQuickPrompts({
      bvid: "yt~_a~ub-C12~u34",
      cid: "yt",
      title: "YouTube Architecture Talk",
      subtitleBody: SOURCE.subtitleBody
    });

    expect(mocks.chatCompletion).toHaveBeenCalledTimes(1);
    expect(readCachedQuickPrompts("video:youtube:_a_b-C12_34")).toEqual([
      "核心结论是什么",
      "三种成因分别是什么",
      "怎么避免缓存穿透"
    ]);
  });
});

describe("不该发请求的情形", () => {
  it("无字幕体：不解析平台、不调用模型", async () => {
    await warmUpInitialQuickPrompts({ ...SOURCE, subtitleBody: [] });
    expect(mocks.resolveActiveProvider).not.toHaveBeenCalled();
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
  });

  it("无视频身份（bvid/cid 皆空）：不调用模型", async () => {
    await warmUpInitialQuickPrompts({ ...SOURCE, bvid: "", cid: "" });
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
  });
});

describe("失败静默（渲染侧回落固定三条）", () => {
  it("平台解析失败：不抛错、不写缓存", async () => {
    mocks.resolveActiveProvider.mockRejectedValueOnce(new Error("还没有配置 AI 平台"));
    await expect(warmUpInitialQuickPrompts(SOURCE)).resolves.toBeUndefined();
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toBeNull();
  });

  it("模型调用失败：不抛错、不写缓存", async () => {
    mocks.chatCompletion.mockRejectedValueOnce(new Error("网络错误：Failed to fetch"));
    await expect(warmUpInitialQuickPrompts(SOURCE)).resolves.toBeUndefined();
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toBeNull();
  });

  it("输出解析不出问题：不写缓存（不落垃圾 chip）", async () => {
    streamAnswer("抱歉，我无法根据这段字幕生成问题。");
    await warmUpInitialQuickPrompts(SOURCE);
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toBeNull();
  });
});

describe("切视频 / 显式取消止损", () => {
  it("cancelQuickPromptsWarmUp 中止在飞流式调用、不写脏缓存、不记告警并记录止损耗时", async () => {
    registerDebugGate(() => true);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let seenSignal: AbortSignal | undefined;
    mocks.chatCompletion.mockImplementationOnce(
      (args: Record<string, unknown>) =>
        new Promise((_resolve, reject) => {
          seenSignal = args.signal as AbortSignal | undefined;
          seenSignal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("已中止"), { aborted: true }))
          );
        })
    );

    const pending = warmUpInitialQuickPrompts(SOURCE);
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    expect(seenSignal?.aborted).toBe(false);

    cancelQuickPromptsWarmUp();
    await pending;

    expect(seenSignal?.aborted).toBe(true);
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      "[BILISCRIPT] cancel stop-loss",
      expect.objectContaining({
        channel: "quick-prompts",
        cancelRequestedAt: expect.any(Number),
        upstreamEndedAt: expect.any(Number),
        stopLatencyMs: expect.any(Number)
      })
    );
  });

  it("传入外部 signal 在 resolveActiveProvider 阶段中止 → 不发起 chatCompletion 且不写缓存", async () => {
    let resolveProvider!: (provider: Record<string, unknown>) => void;
    mocks.resolveActiveProvider.mockImplementationOnce(
      () => new Promise((resolve) => { resolveProvider = resolve; })
    );
    const controller = new AbortController();

    const pending = warmUpInitialQuickPrompts(SOURCE, { signal: controller.signal });
    await vi.waitFor(() => expect(resolveProvider).toBeDefined());

    controller.abort();
    resolveProvider({
      baseUrl: "https://api.test/v1",
      apiKey: "sk-test",
      model: "test-model",
      presetId: "custom"
    });
    await pending;

    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(readCachedQuickPrompts(CONTEXT_KEY)).toBeNull();
  });
});
