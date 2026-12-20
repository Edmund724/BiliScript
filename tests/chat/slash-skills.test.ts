import { describe, expect, it } from "vitest";
import { buildVideoNotePrompt } from "@biliscript/core/notes/note-prompts";
import {
  BUILTIN_SLASH_SKILLS,
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  deleteCustomSlashSkill,
  detectLeadingSlashQuery,
  expandSlashSkillTurn,
  filterSlashSkills,
  listAllSlashSkills,
  loadCustomSlashSkills,
  stripLeadingSlashToken,
  upsertCustomSlashSkill
} from "../../apps/extension/src/chat/slash-skills.js";
import { planUserMessageTruncate } from "@biliscript/reader/chat/user-message-edit";
import type { ChatSessionMessage } from "@biliscript/reader/chat/conversation-types";
import type { StorageArea } from "@biliscript/core/shared/storage-area";

function createMemoryStorage(): {
  area: StorageArea;
  data: Record<string, unknown>;
} {
  const data: Record<string, unknown> = {};
  const area: StorageArea = {
    async get(keys) {
      if (typeof keys === "string") {
        return keys in data ? { [keys]: data[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in data) {
            out[key] = data[key];
          }
        }
        return out;
      }
      return { ...data };
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        delete data[key];
      }
    }
  };
  return { area, data };
}

describe("视频专用 /slash 技能核心、模板复用与本地存储", () => {
  it("兼容旧备份并在编辑后保留禁用状态，禁用指令不参与匹配或历史重发", async () => {
    const { area, data } = createMemoryStorage();
    data[CUSTOM_SLASH_SKILLS_STORAGE_KEY] = [{ trigger: "/Recap", prompt: "复盘", enabled: false }];
    const skills = await loadCustomSlashSkills(area);
    expect(skills).toMatchObject([{ command: "recap", template: "复盘", enabled: false }]);
    await upsertCustomSlashSkill({ id: skills[0]!.id, command: "recap", template: "更新" }, area);
    const updated = await loadCustomSlashSkills(area);
    expect(updated).toMatchObject([{ template: "更新", enabled: false }]);
    expect(listAllSlashSkills(updated)).toEqual(BUILTIN_SLASH_SKILLS);
    const stale = { ...skills[0]!, source: "custom" as const };
    expect(expandSlashSkillTurn(stale, "", { customSkills: updated }).outgoingPrompt).toBe("/recap");
  });

  it("内置技能严格限定为 7 个视频高频技能，不含脱片闲聊指令", () => {
    expect(BUILTIN_SLASH_SKILLS.map((s) => s.command)).toEqual([
      "note",
      "fact-check",
      "code",
      "critique",
      "quiz",
      "clips",
      "generative_ui"
    ]);
  });

  it.each([
    { preset: "general" as const, customPrompt: "" },
    { preset: "tutorial" as const, customPrompt: "" },
    { preset: "course" as const, customPrompt: "" },
    { preset: "opinion" as const, customPrompt: "" },
    { preset: "custom" as const, customPrompt: "只保留核心公式和代码" }
  ])("/note 技能与既有 buildVideoNotePrompt（$preset 预设）完全同源复用，零重复维护", ({ preset, customPrompt }) => {
    const noteSkill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "note")!;
    const ctx = {
      site: "bilibili" as const,
      supportsHotComments: true,
      notePromptPreset: preset,
      noteCustomPrompt: customPrompt,
      noteIncludeKeyframes: true
    };
    const expected = buildVideoNotePrompt({
      preset: ctx.notePromptPreset,
      customPrompt: ctx.noteCustomPrompt,
      site: ctx.site,
      supportsHotComments: ctx.supportsHotComments,
      includeKeyframes: ctx.noteIncludeKeyframes
    });
    const expanded = expandSlashSkillTurn(noteSkill, "", ctx);
    expect(expanded.outgoingPrompt).toBe(expected);
    expect(expanded.historyContent).toBe("/note");
    expect(expanded.turnKind).toBe("video-note");
  });

  it("/note 技能带补充限定词时在同源笔记模板后追加补充要求并保留清晰历史标识", () => {
    const noteSkill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "note")!;
    const withNote = expandSlashSkillTurn(noteSkill, "只针对后半段并发锁部分", {
      site: "youtube",
      supportsHotComments: false,
      notePromptPreset: "tutorial",
      noteIncludeKeyframes: false
    });
    const basePrompt = buildVideoNotePrompt({
      preset: "tutorial",
      site: "youtube",
      supportsHotComments: false,
      includeKeyframes: false
    });
    expect(withNote.outgoingPrompt).toBe(`${basePrompt}\n\n## 补充限定与要求\n只针对后半段并发锁部分`);
    expect(withNote.historyContent).toBe("/note 只针对后半段并发锁部分");
    expect(withNote.userInput).toBe("只针对后半段并发锁部分");
  });

  it("/fact-check 展开后强制启用当轮联网搜索且保留清晰历史标识", () => {
    const skill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "fact-check")!;
    const expanded = expandSlashSkillTurn(skill, "重点查证 05:20 的性能基准数据", {
      site: "bilibili"
    });
    expect(expanded.forceWebSearch).toBe(true);
    expect(expanded.historyContent).toBe("/fact-check 重点查证 05:20 的性能基准数据");
    expect(expanded.outgoingPrompt).toContain("事实核查");
    expect(expanded.outgoingPrompt).toContain("重点查证 05:20 的性能基准数据");
  });

  it("/generative_ui 展开为交互图解模板并支持补充限定词", () => {
    const skill = BUILTIN_SLASH_SKILLS.find((s) => s.command === "generative_ui")!;
    const expanded = expandSlashSkillTurn(skill, "把梯度下降学习率做成滑块模拟", {
      site: "youtube"
    });
    expect(expanded.forceWebSearch).toBe(false);
    expect(expanded.turnKind).toBe("user");
    expect(expanded.historyContent).toBe("/generative_ui 把梯度下降学习率做成滑块模拟");
    expect(expanded.outgoingPrompt).toContain("YouTube 视频");
    expect(expanded.outgoingPrompt).toContain("biliscript-chart");
    expect(expanded.outgoingPrompt).toContain("biliscript-flow");
    expect(expanded.outgoingPrompt).toContain("`widget`");
    expect(expanded.outgoingPrompt).toContain("`svg`");
    expect(expanded.outgoingPrompt).toContain("themechange");
    expect(expanded.outgoingPrompt).toContain("biliscriptSeek(seconds)");
    expect(expanded.outgoingPrompt).toContain("把梯度下降学习率做成滑块模拟");
    const general = expandSlashSkillTurn(skill, "绘制函数", { isVideoContext: false });
    expect(general.outgoingPrompt).not.toMatch(/视频|biliscriptSeek/);
  });

  it("前导 / 检测、过滤排序与 token 剥离符合预期", () => {
    expect(detectLeadingSlashQuery("/", 1)).toEqual({ query: "", triggerEnd: 1 });
    expect(detectLeadingSlashQuery("/co", 3)).toEqual({ query: "co", triggerEnd: 3 });
    expect(detectLeadingSlashQuery("/co 只看锁", 3)).toEqual({ query: "co", triggerEnd: 3 });
    expect(detectLeadingSlashQuery("hello /code", 11)).toBeNull();
    expect(detectLeadingSlashQuery("/code 后面继续输入", 10)).toBeNull();

    expect(stripLeadingSlashToken("/code   只看锁", 5)).toBe("只看锁");
    expect(stripLeadingSlashToken("/code", 5)).toBe("");

    const all = listAllSlashSkills([
      { id: "custom:compare", command: "compare", name: "对比梳理", description: "横向对比方案", template: "对比视频中各方案" }
    ]);
    expect(filterSlashSkills(all, "co").map((s) => s.command)).toEqual(["code", "compare"]);
    expect(filterSlashSkills(all, "评论").map((s) => s.command)).toEqual(["critique"]);
  });

  it("自定义视频 /指令仅读写本地扩展存储并拦截内置冲突与重名", async () => {
    const local = createMemoryStorage();
    const added = await upsertCustomSlashSkill(
      {
        command: "/Paper-Read",
        name: "论文精读",
        description: "提取方法与实验结论",
        template: "请按论文精读结构整理视频内容。"
      },
      local.area
    );
    expect(added).toMatchObject({
      ok: true,
      saved: { command: "paper-read", name: "论文精读" }
    });
    const savedId = (added as { ok: true; saved: { id: string } }).saved.id;
    expect(Array.isArray(local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY])).toBe(true);

    const collision = await upsertCustomSlashSkill(
      { command: "note", name: "冲突笔记", template: "should fail" },
      local.area
    );
    expect(collision.ok).toBe(false);

    const dup = await upsertCustomSlashSkill(
      { command: "paper-read", name: "重复", template: "should fail" },
      local.area
    );
    expect(dup.ok).toBe(false);

    const updated = await upsertCustomSlashSkill(
      {
        id: savedId,
        command: "paper-read",
        name: "论文速读",
        description: "更新后的简述",
        template: "更新后的模板正文"
      },
      local.area
    );
    expect(updated.ok).toBe(true);
    const loaded = await loadCustomSlashSkills(local.area);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.name).toBe("论文速读");
    expect(loaded[0]?.template).toBe("更新后的模板正文");

    const afterDelete = await deleteCustomSlashSkill(savedId, local.area);
    expect(afterDelete).toEqual([]);
  });

  it("线性历史截断计划在截断点早于摘要锚点时失效过期锚点，否则安全保留", () => {
    const history: ChatSessionMessage[] = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
      { role: "user", content: "q3" },
      { role: "assistant", content: "a3" }
    ];
    const anchor = {
      text: "前两轮归档摘要",
      coveredMessageCount: 4,
      updatedAt: 1000
    };

    const earlyCut = planUserMessageTruncate(history, anchor, 2);
    expect(earlyCut).toEqual({
      truncatedHistory: history.slice(0, 2),
      shouldClearSummaryAnchor: true
    });

    const zeroCut = planUserMessageTruncate(history, anchor, 0);
    expect(zeroCut).toEqual({
      truncatedHistory: [],
      shouldClearSummaryAnchor: true
    });

    const lateCut = planUserMessageTruncate(history, anchor, 4);
    expect(lateCut).toEqual({
      truncatedHistory: history.slice(0, 4),
      shouldClearSummaryAnchor: false
    });

    expect(planUserMessageTruncate(history, anchor, 1)).toBeNull();
  });
});
