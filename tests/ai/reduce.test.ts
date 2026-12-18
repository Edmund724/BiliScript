import { describe, expect, it, vi } from "vitest";
import {
  shouldReduce,
  buildReduceGroups,
  buildReducePrompt,
  reduceSummaries,
  REDUCE_CONCURRENCY
} from "@biliscript/core/ai/reduce";
import { REDUCE_GROUP_INPUT_CHARS } from "@biliscript/core/ai/budgeter";
import type { BudgetPlan } from "@biliscript/core/ai/types";

function makeSummaries(count: number, chars: number) {
  return Array.from({ length: count }, (_, i) => `s${i}`.padEnd(chars, "x"));
}

function groupChars(group: string[]): number {
  return group.reduce((acc, s) => acc + s.length, 0);
}

describe("shouldReduce 阈值判定", () => {
  it("totalChars > 500000 触发归并；恰好 500000 不触发（沿用 03 直接成稿）", () => {
    expect(shouldReduce({ totalChars: 500001, segments: [] } as unknown as BudgetPlan)).toBe(true);
    expect(shouldReduce({ totalChars: 500000, segments: [] } as unknown as BudgetPlan)).toBe(false);
  });

  it("段数 ≥11 但 totalChars ≤500k（章节对齐切出短段）→ 不触发归并", () => {
    expect(shouldReduce({ segments: new Array(11).fill({}) } as unknown as BudgetPlan)).toBe(false);
    expect(shouldReduce({ segments: new Array(11).fill({}), totalChars: 450000 } as unknown as BudgetPlan)).toBe(false);
    expect(shouldReduce({ segments: new Array(11).fill({}), totalChars: 500001 } as unknown as BudgetPlan)).toBe(true);
  });

  it("needsReduce 显式置真触发", () => {
    expect(shouldReduce({ needsReduce: true } as unknown as BudgetPlan)).toBe(true);
  });

  it("空对象 / null / undefined 不触发", () => {
    expect(shouldReduce({} as unknown as BudgetPlan)).toBe(false);
    expect(shouldReduce(null)).toBe(false);
    expect(shouldReduce(undefined)).toBe(false);
  });
});

describe("buildReduceGroups 贪心分组", () => {
  it("按输入顺序贪心累积，每组合计 ≤100k，顺序保持", () => {
    const input = makeSummaries(12, 20000);
    const groups = buildReduceGroups(input);
    expect(groups).toHaveLength(3);
    for (const group of groups as string[][]) {
      expect(groupChars(group)).toBeLessThanOrEqual(REDUCE_GROUP_INPUT_CHARS);
    }
    expect(groups.flat()).toEqual(input);
  });

  it("单条超预算也自成一组（不拆条）", () => {
    const big = "x".repeat(150000);
    const groups = buildReduceGroups([big, "短小结"]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual([big]);
    expect(groups[1]).toEqual(["短小结"]);
  });

  it("单条恰好 100k 与后一条分属两组", () => {
    const groups = buildReduceGroups(["x".repeat(100000), "y"]);
    expect(groups).toHaveLength(2);
    expect(groups[0][0]).toHaveLength(100000);
    expect(groups[1]).toEqual(["y"]);
  });

  it("空数组 / 非数组返回 []", () => {
    expect(buildReduceGroups([])).toEqual([]);
    expect(buildReduceGroups(null as unknown as unknown[])).toEqual([]);
    expect(buildReduceGroups("x" as unknown as unknown[])).toEqual([]);
  });
});

describe("buildReducePrompt 措辞对齐蓝本 _merge_prompt", () => {
  it("含标题、批次序号、去重保时间点/前后关系与连续材料输出要求，条目以空行拼接", () => {
    const prompt = buildReducePrompt({
      title: "测试视频",
      groupIndex: 1,
      groupCount: 3,
      group: ["片段A", "片段B"]
    });
    expect(prompt).toContain("视频标题：测试视频");
    expect(prompt).toContain("这是长视频合并材料的第 1/3 批。");
    expect(prompt).toContain(
      "请合并以下连续片段笔记，去除重复但保留观点、依据、例子、时间点和前后关系。"
    );
    expect(prompt).toContain("不要评价，不补充外部知识，只输出供最终成稿使用的连续材料。");
    expect(prompt).toContain("片段A\n\n片段B");
  });

  it("非数组 group 按空串处理不抛错", () => {
    const prompt = buildReducePrompt({
      title: "t",
      groupIndex: 1,
      groupCount: 1,
      group: null as unknown as unknown[]
    });
    expect(prompt).toContain("这是长视频合并材料的第 1/1 批。");
  });

  it("timestampsReliable=false 时去除保留时间点要求并声明禁止估算或编造时间戳", () => {
    const prompt = buildReducePrompt({
      title: "测试视频",
      groupIndex: 1,
      groupCount: 2,
      group: ["片段A", "片段B"],
      timestampsReliable: false
    });
    expect(prompt).not.toContain("时间点和前后关系");
    expect(prompt).toContain("去除重复但保留观点、依据、例子和前后关系");
    expect(prompt).toContain("严禁估算或编造具体时间戳");
  });
});

describe("reduceSummaries 多层归并收敛", () => {
  it("短串产出一次收敛：调用次数 = 组数，终态合计 ≤100k", async () => {
    const summaries = makeSummaries(11, 10000);
    const runPrompts = vi.fn(async () => "组合并结果");
    const onProgress = vi.fn();

    const result = await reduceSummaries({
      summaries,
      title: "测试视频",
      runPrompts,
      onProgress
    });

    expect(result.levels).toBe(1);
    expect(runPrompts).toHaveBeenCalledTimes(2);
    expect(result.merged).toEqual(["组合并结果", "组合并结果"]);
    expect(groupChars(result.merged)).toBeLessThanOrEqual(REDUCE_GROUP_INPUT_CHARS);
    expect(onProgress).toHaveBeenCalledTimes(2);
    for (const notice of onProgress.mock.calls.map((c) => c[0])) {
      expect(notice).toMatch(/^正在归并第 \d+ 层 \d+\/\d+ 组$/);
    }
  });

  it("多层归并直到合计 ≤100k：levels=2、每层每组恰好调用一次", async () => {
    const summaries = makeSummaries(30, 10000);
    const onProgress = vi.fn();
    const runPrompts = vi.fn(async (_input: { prompt?: string; messages?: unknown[] }) => "x".repeat(40000));

    const result = await reduceSummaries({
      summaries,
      title: "测试视频",
      runPrompts,
      onProgress
    });

    expect(result.levels).toBe(2);
    expect(result.merged).toHaveLength(2);
    expect(groupChars(result.merged)).toBeLessThanOrEqual(REDUCE_GROUP_INPUT_CHARS);
    expect(runPrompts).toHaveBeenCalledTimes(5);
    const prompts = runPrompts.mock.calls.map((c) => c[0].prompt);
    expect(prompts[0]).toContain("这是长视频合并材料的第 1/3 批。");
    expect(prompts[2]).toContain("这是长视频合并材料的第 3/3 批。");
    expect(prompts[3]).toContain("这是长视频合并材料的第 1/2 批。");
    expect(prompts[4]).toContain("这是长视频合并材料的第 2/2 批。");
    for (const prompt of prompts) {
      expect(prompt).toContain("视频标题：测试视频");
    }
    expect(onProgress).toHaveBeenCalledTimes(5);
    for (const notice of onProgress.mock.calls.map((c) => c[0])) {
      expect(notice).toMatch(/^正在归并第 \d+ 层 \d+\/\d+ 组$/);
    }
  });

  it("组数不减少（单条超预算归并无收益）时保护性 break，不调 runPrompts", async () => {
    const big = "x".repeat(120000);
    const runPrompts = vi.fn(async () => "");
    const result = await reduceSummaries({ summaries: [big], title: "t", runPrompts });
    expect(result).toEqual({ merged: [big], levels: 0 });
    expect(runPrompts).not.toHaveBeenCalled();
  });

  it("空数组：levels=0、merged=[]、不调 runPrompts", async () => {
    const runPrompts = vi.fn();
    const result = await reduceSummaries({ summaries: [], title: "t", runPrompts });
    expect(result).toEqual({ merged: [], levels: 0 });
    expect(runPrompts).not.toHaveBeenCalled();
  });
});

describe("reduceSummaries 归并层并发（06 票）", () => {
  it("组间并发有上界：在飞 runPrompts 数不超过 REDUCE_CONCURRENCY，且确实并发（>1）", async () => {
    const summaries = makeSummaries(30, 10000);
    let inFlight = 0;
    let maxInFlight = 0;
    const runPrompts = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return "组合并结果";
    });

    const result = await reduceSummaries({ summaries, title: "测试视频", runPrompts });

    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(REDUCE_CONCURRENCY);
    expect(result.levels).toBe(1);
  });

  it("进度回吐按完成序（不按提交序），merged 仍按原始组序", async () => {
    const summaries = makeSummaries(30, 10000);
    let finishFirst!: (text: string) => void;
    const first = new Promise<string>(resolve => { finishFirst = resolve; });
    const runPrompts = vi.fn<() => Promise<string>>()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce("结果2")
      .mockResolvedValueOnce("结果3");
    const onProgress = vi.fn<(notice: string) => void>()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => finishFirst("结果1"));
    const result = await reduceSummaries({
      summaries,
      title: "测试视频",
      runPrompts,
      onProgress
    });

    expect(onProgress.mock.calls.flat()).toEqual([
      "正在归并第 1 层 2/3 组",
      "正在归并第 1 层 3/3 组",
      "正在归并第 1 层 1/3 组"
    ]);
    expect(result.merged).toEqual(["结果1", "结果2", "结果3"]);
  });

  it("单组失败仍整层 reject（错误语义与串行期一致：不外吞、不产出部分 merged）", async () => {
    const summaries = makeSummaries(30, 10000);
    const runPrompts = vi.fn(async ({ prompt }) => {
      if (String(prompt || "").includes("第 2/3 批")) {
        throw new Error("组 2 模型调用失败");
      }
      return "组合并结果";
    });

    await expect(
      reduceSummaries({ summaries, title: "测试视频", runPrompts })
    ).rejects.toThrow("组 2 模型调用失败");
  });

  it("归并层 overflow 错误不重试直接 rethrow（供编排层放宽预算重跑）", async () => {
    const summaries = makeSummaries(30, 10000);
    const runPrompts = vi.fn(async () => {
      throw Object.assign(new Error("maximum context length exceeded"), { overflow: true });
    });

    await expect(
      reduceSummaries({ summaries, title: "测试视频", runPrompts })
    ).rejects.toMatchObject({ overflow: true });
  });
});

describe("reduceSummaries 中止", () => {
  it("归并期间 signal 置 aborted → 抛带 aborted 标记的错误", async () => {
    const controller = new AbortController();
    const runPrompts = vi.fn(async () => {
      controller.abort();
      return "x";
    });

    await expect(
      reduceSummaries({
        summaries: makeSummaries(30, 10000),
        title: "t",
        runPrompts,
        signal: controller.signal
      })
    ).rejects.toMatchObject({ aborted: true, message: "已停止生成" });
    expect(runPrompts).toHaveBeenCalledTimes(1);
  });

  it("进入归并前已中止：一次模型调用都不发", async () => {
    const controller = new AbortController();
    controller.abort();
    const runPrompts = vi.fn();

    await expect(
      reduceSummaries({
        summaries: makeSummaries(30, 10000),
        title: "t",
        runPrompts,
        signal: controller.signal
      })
    ).rejects.toMatchObject({ aborted: true });
    expect(runPrompts).not.toHaveBeenCalled();
  });
});

describe("reduceSummaries groupInputChars 参数化（溢出放宽预算重跑用）", () => {
  function makeSummaries(count: number, chars: number) {
    return Array.from({ length: count }, (_, i) => `s${i}`.padEnd(chars, "x"));
  }

  it("合计不超默认组输入 → 不归并；收紧 groupInputChars 后同批内容触发归并", async () => {
    const summaries = makeSummaries(3, 20000);
    const runPrompts = vi.fn(async ({ prompt }) => `m(${prompt.length})`);

    const normal = await reduceSummaries({ summaries, title: "t", runPrompts });
    expect(normal.levels).toBe(0);
    expect(runPrompts).not.toHaveBeenCalled();

    const tight = await reduceSummaries({ summaries, title: "t", runPrompts, groupInputChars: 50000 });
    expect(tight.levels).toBe(1);
    expect(runPrompts).toHaveBeenCalledTimes(2);
  });

  it("归并产出 clamp 到收紧后的组输入（而不是全局常量）", async () => {
    const summaries = makeSummaries(3, 20000);
    const runPrompts = vi.fn(async () => "z".repeat(80000));
    const result = await reduceSummaries({
      summaries,
      title: "t",
      runPrompts,
      groupInputChars: 50000
    });
    for (const item of result.merged) {
      expect(item.length).toBeLessThanOrEqual(50000);
    }
  });

  it("非法 groupInputChars（0 / 非数）回落全局常量", async () => {
    const summaries = makeSummaries(3, 40000);
    const runPrompts = vi.fn(async ({ prompt }) => `m(${prompt.length})`);
    const result = await reduceSummaries({ summaries, title: "t", runPrompts, groupInputChars: 0 });
    expect(runPrompts).toHaveBeenCalled();
    expect(result.levels).toBeGreaterThan(0);
  });
});

describe("buildReducePrompt 缺失时间窗防编造约束", () => {
  it("组内含「分段摘要未生成」占位时追加保留与防编造约束，正常材料不追加", () => {
    const withMissing = buildReducePrompt({
      title: "测试视频",
      groupIndex: 1,
      groupCount: 2,
      group: ["小结一", "[10:00-15:00 分段摘要未生成]", "小结三"]
    });
    expect(withMissing).toContain("[10:00-15:00 分段摘要未生成]");
    expect(withMissing).toContain("严禁猜测或编造缺失时间窗的内容");

    const normal = buildReducePrompt({
      title: "测试视频",
      groupIndex: 1,
      groupCount: 2,
      group: ["小结一", "小结二"]
    });
    expect(normal).not.toContain("严禁猜测或编造缺失时间窗的内容");
  });
});
