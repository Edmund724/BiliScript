import { describe, expect, it } from "vitest";
import {
  THINKING_LEVEL_LABELS,
  THINKING_ON_LABEL,
  chatThinkingViewOf,
  thinkingHint,
  thinkingPickerEntries,
  thinkingPickerLabel,
  thinkingViewOf,
  type ThinkingPickerEntry,
  type ThinkingPickerInput
} from "@biliscript/reader/chat/thinking-picker";
import {
  AI_THINKING_LEVELS,
  resolveThinkingAdjustment,
  resolveThinkingProfile,
  type ResolveThinkingInput,
  type ThinkingLevel,
  type ThinkingLevelValue
} from "@biliscript/core/ai/thinking-profiles";
import { openaiVocabularyFields } from "@biliscript/core/ai/thinking-wire-map";

function input(
  availableLevels: readonly ThinkingLevel[],
  requestedLevel: ThinkingLevelValue,
  switchOnly = false,
  effectiveLevel: ThinkingLevelValue | null = null
): ThinkingPickerInput {
  return { availableLevels, switchOnly, requestedLevel, effectiveLevel };
}

function levelsOf(entries: readonly ThinkingPickerEntry[]): string[] {
  return entries.map((entry) => entry.level);
}

function labelsOf(entries: readonly ThinkingPickerEntry[]): string[] {
  return entries.map((entry) => entry.label);
}

function effectiveOf(entries: readonly ThinkingPickerEntry[]): string[] {
  return entries.filter((entry) => entry.effective).map((entry) => entry.level);
}

function writesOf(entries: readonly ThinkingPickerEntry[]): string[] {
  return entries.filter((entry) => entry.writesPreference).map((entry) => entry.level);
}

const ZHIPU_URL = "https://open.bigmodel.cn/api/paas/v4";
const KIMI_URL = "https://api.kimi.com/coding/v1";
const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const QWEN_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const OPENROUTER_URL = "https://openrouter.ai/api/v1";
const CUSTOM_URL = "https://api.example.com/v1";

function realInput(presetId: string, baseUrl: string, model: string, level: unknown): ResolveThinkingInput {
  return { presetId, baseUrl, model, level, stream: true };
}

describe("聊天独立偏好", () => {
  const model = realInput("deepseek", DEEPSEEK_URL, "deepseek-v4-pro", "high");

  it("未选择聊天档位与选择默认档等价，不再提供跟随全局项", () => {
    const inherited = chatThinkingViewOf({ ...model, chatThinkingLevel: null });
    const explicit = chatThinkingViewOf({ ...model, chatThinkingLevel: "default" });
    expect(inherited).toEqual(explicit);
    expect(labelsOf(inherited.entries)).not.toContain("跟随全局");
    expect(inherited.entries[0]).toEqual({
      level: "default",
      label: "默认",
      effective: true,
      writesPreference: false
    });
    expect(writesOf(inherited.entries)).toEqual(["off", "low", "high", "max"]);
  });

  it("六档模型区分极低和轻度，聊天选择覆盖默认", () => {
    const view = chatThinkingViewOf({
      ...realInput("openrouter", OPENROUTER_URL, "meta/muse-ember", "high"),
      chatThinkingLevel: "minimal"
    });
    expect(labelsOf(view.entries)).toEqual(["默认", "极低", "轻度", "中", "高", "极高", "最高"]);
    expect(view.label).toBe("极低");
  });
});

describe("thinkingPickerEntries", () => {
  it("首项恒为 默认（不干预，所有模型都可选）", () => {
    for (const levels of [[], ["off"], ["high"], ["off", "low", "high", "max"]] as const) {
      expect(levelsOf(thinkingPickerEntries(input([...levels], "default")))[0], JSON.stringify(levels)).toBe("default");
    }
  });

  it("空可用集（没有可表达的强度档）：只剩 默认 一项（破例 = 能主动选）", () => {
    expect(thinkingPickerEntries(input([], "off"))).toEqual([
      { level: "default", label: "默认", effective: false, writesPreference: true }
    ]);
    expect(thinkingPickerEntries(input([], "default"))).toEqual([
      { level: "default", label: "默认", effective: false, writesPreference: false }
    ]);
    expect(thinkingPickerEntries(input([], "max", false, "default"))).toEqual([
      { level: "default", label: "默认", effective: true, writesPreference: true }
    ]);
  });

  it("可关 + 多档：默认 之后是 关闭 在首位的档位列表，顺序即可用集顺序；勾落在实发档", () => {
    const entries = thinkingPickerEntries(input(["off", "low", "high", "max"], "high", false, "high"));
    expect(levelsOf(entries)).toEqual(["default", "off", "low", "high", "max"]);
    expect(labelsOf(entries)).toEqual(["默认", "关闭", "轻度", "高", "最高"]);
    expect(effectiveOf(entries)).toEqual(["high"]);
    expect(writesOf(entries)).toEqual(["default", "off", "low", "max"]);
  });

  it("关不掉 + 多档：没有 关闭 项", () => {
    const entries = thinkingPickerEntries(input(["low", "high", "max"], "low", false, "low"));
    expect(levelsOf(entries)).toEqual(["default", "low", "high", "max"]);
    expect(effectiveOf(entries)).toEqual(["low"]);
  });

  it("开关型（switchOnly）：非 off 域收成一项 开启，条目档位值取 canonical high", () => {
    const entries = thinkingPickerEntries(input([...AI_THINKING_LEVELS], "off", true, "off"));
    expect(levelsOf(entries)).toEqual(["default", "off", "high"]);
    expect(labelsOf(entries)).toEqual(["默认", "关闭", THINKING_ON_LABEL]);
    expect(effectiveOf(entries)).toEqual(["off"]);
    expect(writesOf(entries)).toEqual(["default", "high"]);
  });

  it("开关型：偏好是任何非 off 强度档 → 实发就是那个档、勾落在 开启 上，且点 开启 不重写偏好", () => {
    for (const level of AI_THINKING_LEVELS.filter((candidate) => candidate !== "off")) {
      const entries = thinkingPickerEntries(input([...AI_THINKING_LEVELS], level, true, level));
      expect(effectiveOf(entries), level).toEqual(["high"]);
      expect(writesOf(entries), level).toEqual(["default", "off"]);
    }
    const byDefault = thinkingPickerEntries(input([...AI_THINKING_LEVELS], "default", true, "default"));
    expect(effectiveOf(byDefault)).toEqual(["default"]);
    expect(writesOf(byDefault)).toEqual(["off", "high"]);
  });

  it("上游只登记一个真实档位（none-high 的 {off,high}）：那一项显示为 开启，勾 = 实发档", () => {
    const on = thinkingPickerEntries(input(["off", "high"], "high", false, "high"));
    expect(labelsOf(on)).toEqual(["默认", "关闭", THINKING_ON_LABEL]);
    expect(effectiveOf(on)).toEqual(["high"]);
    expect(writesOf(on)).toEqual(["default", "off"]);

    const off = thinkingPickerEntries(input(["off", "high"], "low", false, "off"));
    expect(labelsOf(off)).toEqual(["默认", "关闭", THINKING_ON_LABEL]);
    expect(effectiveOf(off)).toEqual(["off"]);
    expect(writesOf(off)).toEqual(["default", "off", "high"]);
  });

  it("默认 的打勾 = 实发档是 default（不是「偏好是 default」）", () => {
    expect(effectiveOf(thinkingPickerEntries(input(["off", "high"], "default", false, "default")))).toEqual(["default"]);
    expect(effectiveOf(thinkingPickerEntries(input([], "high", false, "default")))).toEqual(["default"]);
  });
});

describe("thinkingPickerLabel（chip 档位 span 与一级行右侧同源）", () => {
  it("off 可用、或没有实发档信息：显示 关闭（口径 ③ 只改「关不掉 + 有实发档」那一格）", () => {
    expect(thinkingPickerLabel(input(["off", "low", "high"], "off", false, "off"))).toBe("关闭");
    expect(thinkingPickerLabel(input(["low", "high"], "off"))).toBe("关闭");
    expect(thinkingPickerLabel(input([], "off"))).toBe("关闭");
    expect(thinkingPickerLabel(input([...AI_THINKING_LEVELS], "off", true, "off"))).toBe("关闭");
  });

  it("开关型且偏好非 off → 开启（chip 与菜单同一个词）", () => {
    expect(thinkingPickerLabel(input([...AI_THINKING_LEVELS], "low", true))).toBe("开启");
    expect(thinkingPickerLabel(input(["off", "high"], "high"))).toBe("开启");
  });

  it("没有解析结论（unknown 哨兵，effectiveLevel null）：回落偏好自己的档位词", () => {
    expect(thinkingPickerLabel(input([], "high"))).toBe("高");
    expect(thinkingPickerLabel(input([], "off"))).toBe("关闭");
    expect(thinkingPickerLabel(input([], "default"))).toBe("默认");
  });

  it("普通多档：逐档用上游词", () => {
    const available: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    for (const level of AI_THINKING_LEVELS) {
      expect(thinkingPickerLabel(input(available, level)), level).toBe(THINKING_LEVEL_LABELS[level]);
    }
  });
});

describe("口径 ③/⑤：偏好 ≠ 实发档 → 一级行/chip 与列表的勾都落在实发档，点它写偏好", () => {
  it("off 关不掉·多档模型：{high,max} + 偏好 off + 实发 high → 一级行 高、勾在 high（点谁写谁）", () => {
    const view = input(["high", "max"], "off", false, "high");
    expect(thinkingPickerLabel(view)).toBe("高");
    expect(levelsOf(thinkingPickerEntries(view))).toEqual(["default", "high", "max"]);
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["high"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "high", "max"]);
  });

  it("off 关不掉·单档模型（上游只登记一个真实档位）：实发 high → 一级行照 开启 口径显示、开启 打勾", () => {
    const view = input(["high"], "off", false, "high");
    expect(thinkingPickerLabel(view)).toBe("开启");
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["high"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "high"]);
  });

  it("off 关不掉·开关型（rule.off 缺失，A' 只有非 off 档）：实发 minimal 落在 开启 的写点上 → 勾在 开启", () => {
    const view = input(["minimal", "low", "medium", "high", "xhigh", "max"], "off", true, "minimal");
    expect(levelsOf(thinkingPickerEntries(view))).toEqual(["default", "high"]);
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["high"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "high"]);
    expect(thinkingPickerLabel(view)).toBe("开启");
  });

  it("off 可用：不替换显示档（仍 关闭、仍勾 off、点 off 不写偏好）", () => {
    const view = input(["off", "high", "max"], "off", false, "off");
    expect(thinkingPickerLabel(view)).toBe("关闭");
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["off"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "high", "max"]);
  });

  it("零档行（A' = ∅ → 实发 default）：一级行 默认、只剩 默认 且打勾；没有解析结论（null）才回落偏好词、无人打勾", () => {
    const noTiers = input([], "high", false, "default");
    expect(thinkingPickerLabel(noTiers)).toBe("默认");
    expect(levelsOf(thinkingPickerEntries(noTiers))).toEqual(["default"]);
    expect(effectiveOf(thinkingPickerEntries(noTiers))).toEqual(["default"]);

    const noRule = input([], "high", false, null);
    expect(thinkingPickerLabel(noRule)).toBe("高");
    expect(levelsOf(thinkingPickerEntries(noRule))).toEqual(["default"]);
    expect(effectiveOf(thinkingPickerEntries(noRule))).toEqual([]);

    expect(thinkingPickerLabel(input([], "off", false, "default"))).toBe("默认");
  });

  it("档位型 clamp（偏好 high、A' = {low,medium}）→ 一级行 中、勾在 medium", () => {
    const view = input(["low", "medium"], "high", false, "medium");
    expect(thinkingPickerLabel(view)).toBe("中");
    expect(levelsOf(thinkingPickerEntries(view))).toEqual(["default", "low", "medium"]);
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["medium"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "low", "medium"]);
  });

  it("档位型 clamp·偏好落在可用集下方（{off,high} + 偏好 low → 实发 off）：一级行 关闭、勾在 off", () => {
    const view = input(["off", "high"], "low", false, "off");
    expect(thinkingPickerLabel(view)).toBe("关闭");
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["off"]);
    expect(writesOf(thinkingPickerEntries(view))).toEqual(["default", "off", "high"]);
  });

  it("档位型 clamp·单档模型（{high,max} + 偏好 medium → 实发 high）：一级行 开启，不是 中", () => {
    const view = input(["high", "max"], "medium", false, "high");
    expect(thinkingPickerLabel(view)).toBe("高");
    expect(effectiveOf(thinkingPickerEntries(view))).toEqual(["high"]);
    const single = input(["high"], "medium", false, "high");
    expect(thinkingPickerLabel(single)).toBe("开启");
  });
});

describe("thinkingViewOf：一次解析直接给视图值（一级行 · chip 条目 · 提示文案）", () => {
  it("开关型（zhipu/glm-4.6 + 偏好 low）：三值同源——一级行 开启、条目 默认/关闭/开启、无提示", () => {
    const view = thinkingViewOf(realInput("zhipu", ZHIPU_URL, "glm-4.6", "low"));
    expect(view.label).toBe(THINKING_ON_LABEL);
    expect(levelsOf(view.entries)).toEqual(["default", "off", "high"]);
    expect(labelsOf(view.entries)).toEqual(["默认", "关闭", THINKING_ON_LABEL]);
    expect(effectiveOf(view.entries)).toEqual(["high"]);
    expect(view.hint).toBe(null);
  });

  it("档位型 clamp（qwen/qwen3.8-max + 偏好 high → medium）：一级行 中、勾在 medium、提示到场且与落线同档", () => {
    const view = thinkingViewOf(realInput("qwen", QWEN_URL, "qwen3.8-max", "high"));
    expect(view.label).toBe("中");
    expect(levelsOf(view.entries)).toEqual(["default", "off", "low", "medium", "xhigh"]);
    expect(effectiveOf(view.entries)).toEqual(["medium"]);
    expect(view.hint).toBe("当前模型不支持「高」，已使用「中」");
    expect(
      openaiVocabularyFields(resolveThinkingProfile(realInput("qwen", QWEN_URL, "qwen3.8-max", "high")).vocabulary)
    ).toEqual({ reasoning_effort: "medium" });
  });

  it("零档行（openrouter/anthropic/claude-haiku-4.5，A' = ∅）：一级行 默认、条目只剩 默认 且打勾", () => {
    const zero = realInput("openrouter", OPENROUTER_URL, "anthropic/claude-haiku-4.5", "default");
    const view = thinkingViewOf(zero);
    expect(view.label).toBe("默认");
    expect(levelsOf(view.entries)).toEqual(["default"]);
    expect(effectiveOf(view.entries)).toEqual(["default"]);
    expect(view.hint).toBe(null);
    expect(thinkingViewOf({ ...zero, level: "high" }).hint).toBe("当前模型不支持「高」，已使用「默认」");
  });

  it("unknown 哨兵（空模型名无解析结论）：一级行回落偏好词、无人打勾、无提示；非空未知模型提供默认 low/medium/high", () => {
    const empty = thinkingViewOf(realInput("custom", CUSTOM_URL, "", "high"));
    expect(empty.label).toBe("高");
    expect(levelsOf(empty.entries)).toEqual(["default"]);
    expect(effectiveOf(empty.entries)).toEqual([]);
    expect(empty.hint).toBe(null);

    const unknown = thinkingViewOf(realInput("custom", CUSTOM_URL, "vendor-future-1", "high"));
    expect(unknown.label).toBe("高");
    expect(levelsOf(unknown.entries)).toEqual(["default", "low", "medium", "high"]);
    expect(effectiveOf(unknown.entries)).toEqual(["high"]);
    expect(unknown.hint).toBe(null);
  });

  it("缺省 / 脏值一律按 默认 显示（不显示成 off，也不报「已调整」）", () => {
    for (const level of [undefined, "", "bogus"]) {
      const view = thinkingViewOf(realInput("deepseek", DEEPSEEK_URL, "deepseek-v4-pro", level));
      expect(view.label, String(level)).toBe("默认");
      expect(levelsOf(view.entries), String(level)).toEqual(["default", "off", "low", "high", "max"]);
      expect(effectiveOf(view.entries), String(level)).toEqual(["default"]);
      expect(view.hint, String(level)).toBe(null);
    }
  });

  it("不变式：实发档恒 ∈ A' ∪ {default}；null 只在无规则（unknown 哨兵）", () => {
    const samples: ReadonlyArray<[string, string, string]> = [
      ["deepseek", DEEPSEEK_URL, "deepseek-v4-pro"],
      ["zhipu", ZHIPU_URL, "glm-4.6"],
      ["zhipu", ZHIPU_URL, "glm-5.3"],
      ["qwen", QWEN_URL, "qwen3.8-max"],
      ["openrouter", OPENROUTER_URL, "anthropic/claude-haiku-4.5"],
      ["ollama", "http://localhost:11434/v1", "llama3.2"],
      ["custom", CUSTOM_URL, "vendor-future-1"]
    ];
    for (const [presetId, baseUrl, model] of samples) {
      const adjustment = resolveThinkingAdjustment(realInput(presetId, baseUrl, model, "low"));
      const at = `${presetId}/${model}`;
      if (adjustment.effectiveLevel === null) {
        expect(adjustment.availableLevels, at).toEqual([]);
        expect(adjustment.switchOnly, at).toBe(false);
      } else if (adjustment.effectiveLevel !== "default") {
        expect(adjustment.availableLevels, at).toContain(adjustment.effectiveLevel);
      }
    }
  });
});

describe("thinkingHint：提示文案口径①②（纯函数直测，不挂阅读壳）", () => {
  it("① off 关不掉：级联落最小思考档 → 长版；无档可落 → 短版；优先级压过②（不串成 clamp 文案）", () => {
    const long = resolveThinkingAdjustment(realInput("zhipu", ZHIPU_URL, "glm-5.3", "off"));
    expect(long.reason).not.toBe(null);
    expect(thinkingHint(long)).toBe("当前模型不支持关闭思考，已使用最低档位");
    const short = resolveThinkingAdjustment(realInput("", "", "kimi-k2.7-code", "off"));
    expect(short.resolution.offUnavailable).toBe(true);
    expect(short.resolution.offFallback).toBe(null);
    expect(thinkingHint(short)).toBe("当前模型不支持关闭思考");
  });

  it("① off 正常可用 / never 静默：都无提示", () => {
    expect(thinkingHint(resolveThinkingAdjustment(realInput("zhipu", ZHIPU_URL, "glm-4.6", "off")))).toBe(null);
    expect(thinkingHint(resolveThinkingAdjustment(realInput("", KIMI_URL, "kimi-k2-instruct", "off")))).toBe(null);
    expect(thinkingHint(resolveThinkingAdjustment(realInput("deepseek", DEEPSEEK_URL, "deepseek-chat", "off")))).toBe(null);
  });

  it("② 偏好档位被 clamp：源档 → 实发档（逐字）；档位可用 / default 偏好都不报", () => {
    expect(thinkingHint(resolveThinkingAdjustment(realInput("qwen", QWEN_URL, "qwen3.8-max", "high")))).toBe(
      "当前模型不支持「高」，已使用「中」"
    );
    expect(
      thinkingHint(resolveThinkingAdjustment(realInput("deepseek", DEEPSEEK_URL, "deepseek-v4-pro-2026", "xhigh")))
    ).toBe("当前模型不支持「极高」，已使用「高」");
    expect(thinkingHint(resolveThinkingAdjustment(realInput("qwen", QWEN_URL, "qwen3.8-max", "low")))).toBe(null);
    expect(thinkingHint(resolveThinkingAdjustment(realInput("qwen", QWEN_URL, "qwen3.8-max", "default")))).toBe(null);
  });
});
