import { describe, expect, it } from "vitest";
import * as defaultPrompts from "../../extension/core/default-prompts.js";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_PLAYER_AI_QUICK_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7,
  LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT,
  LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V2,
  LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V3,
  LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V4,
  getDefaultAiSystemPrompt
} from "../../extension/core/default-prompts.js";
import {
  isLegacyDefaultAiSystemPrompt,
  isLegacyDefaultPlayerAiQuickPrompt
} from "../../extension/core/current-default-prompts.js";
import {
  normalizeAiInitialQuickPrompts,
  normalizeAiSystemPrompt,
  normalizePlayerAiQuickPrompt
} from "../../extension/core/validators.js";

describe("default-prompts 键面契约", () => {
  it("导出的键面完整且未增减", () => {
    const expectedKeys = [
      "DEFAULT_AI_SYSTEM_PROMPT",
      "DEFAULT_INITIAL_QUICK_PROMPTS",
      "DEFAULT_PLAYER_AI_QUICK_PROMPT",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6",
      "LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7",
      "LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT",
      "LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V2",
      "LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V3",
      "LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V4",
      "MAX_INITIAL_QUICK_PROMPTS",
      "getDefaultAiSystemPrompt"
    ].sort();
    const actualKeys = Object.keys(defaultPrompts).sort();
    expect(actualKeys).toEqual(expectedKeys);
  });

  it("getDefaultAiSystemPrompt 按站点返回对应默认提示词并保持向后兼容", () => {
    expect(getDefaultAiSystemPrompt()).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(getDefaultAiSystemPrompt("bilibili")).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    const youtubePrompt = getDefaultAiSystemPrompt("youtube");
    expect(youtubePrompt).toContain("YouTube 视频");
    expect(youtubePrompt).toContain("频道作者");
    expect(youtubePrompt).not.toContain("B 站");
    expect(youtubePrompt).not.toContain("UP 主");
  });
});

describe("提示词迁移映射与归一化断言", () => {
  it("normalizePlayerAiQuickPrompt 迁移与回落", () => {
    expect(normalizePlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V2)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V3)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V4)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt("")).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt("   ")).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt(null)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt(undefined)).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(normalizePlayerAiQuickPrompt("用户自定义快捷提示词")).toBe("用户自定义快捷提示词");
  });

  it("normalizeAiSystemPrompt 迁移与回落", () => {
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt("")).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt("   ")).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(null)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt(undefined)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeAiSystemPrompt("自定义系统提示词")).toBe("自定义系统提示词");
  });

  it("历史提示词指纹与全部 LEGACY 常量精确匹配且不误命中现行默认或自定义文案", () => {
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7)).toBe(true);
    expect(isLegacyDefaultAiSystemPrompt(DEFAULT_AI_SYSTEM_PROMPT)).toBe(false);
    expect(isLegacyDefaultAiSystemPrompt("")).toBe(false);
    expect(isLegacyDefaultAiSystemPrompt("自定义系统提示词")).toBe(false);

    expect(isLegacyDefaultPlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT)).toBe(true);
    expect(isLegacyDefaultPlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V2)).toBe(true);
    expect(isLegacyDefaultPlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V3)).toBe(true);
    expect(isLegacyDefaultPlayerAiQuickPrompt(LEGACY_DEFAULT_PLAYER_AI_QUICK_PROMPT_V4)).toBe(true);
    expect(isLegacyDefaultPlayerAiQuickPrompt(DEFAULT_PLAYER_AI_QUICK_PROMPT)).toBe(false);
    expect(isLegacyDefaultPlayerAiQuickPrompt("")).toBe(false);
    expect(isLegacyDefaultPlayerAiQuickPrompt("自定义快捷提示词")).toBe(false);
  });

  it("normalizeAiInitialQuickPrompts 归一化与条数限制", () => {
    expect(normalizeAiInitialQuickPrompts([])).toEqual([]);
    expect(normalizeAiInitialQuickPrompts(null)).toEqual([]);
    expect(normalizeAiInitialQuickPrompts([" 问题1 ", "", "  问题2  ", "问题3", "问题4"])).toEqual([
      "问题1",
      "问题2",
      "问题3"
    ]);
  });
});
