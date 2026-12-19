import { buildVideoNotePrompt } from "@biliscript/core/notes/note-prompts";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import {
  normalizeSlashSkillMeta,
  type SlashSkillMeta,
  type SlashSkillSource
} from "./conversation-types.js";
import type { ChatTurnKind } from "@biliscript/core/ai/chat-protocol";
import {
  BUILTIN_SLASH_SKILLS,
  isBuiltinSlashCommand,
  normalizeCustomSlashSkills,
  type BuiltinSlashSkillCommand,
  type CustomSlashSkill,
  type SlashSkillDefinition
} from "@biliscript/core/ai/slash-skills";

export * from "@biliscript/core/ai/slash-skills";
export { normalizeSlashSkillMeta, type SlashSkillMeta, type SlashSkillSource };

export const CUSTOM_SLASH_SKILLS_STORAGE_KEY = "biliscript_custom_slash_skills_v1" as const;

export interface LeadingSlashQueryMatch {
  query: string;
  triggerEnd: number;
}

export interface MatchedLeadingSlashSkill {
  skill: SlashSkillDefinition;
  tokenEnd: number;
  prefixEnd: number;
  supplement: string;
}

export interface SlashSkillExpandContext {
  site?: SiteId | unknown;
  supportsHotComments?: boolean;
  includeComments?: boolean;
  supportsDanmaku?: boolean;
  includeDanmaku?: boolean;
  notePromptPreset?: unknown;
  noteCustomPrompt?: unknown;
  noteIncludeKeyframes?: boolean;
  customSkills?: readonly CustomSlashSkill[];
}

export interface ExpandedSlashSkillTurn {
  outgoingPrompt: string;
  historyContent: string;
  userInput: string;
  skillMeta: SlashSkillMeta;
  turnKind: ChatTurnKind;
  forceWebSearch: boolean;
}

export function toSlashSkillMeta(skill: Pick<SlashSkillDefinition, "id" | "command" | "name" | "source">): SlashSkillMeta {
  return {
    id: skill.id,
    command: skill.command,
    name: skill.name,
    source: skill.source
  };
}

export function listAllSlashSkills(customSkills: readonly CustomSlashSkill[] = []): SlashSkillDefinition[] {
  const customDefs: SlashSkillDefinition[] = normalizeCustomSlashSkills(customSkills).filter(item => item.enabled !== false).map((item) => ({
    id: item.id,
    command: item.command,
    name: item.name,
    description: item.description,
    source: "custom",
    template: item.template
  }));
  return [...BUILTIN_SLASH_SKILLS, ...customDefs];
}

export function filterSlashSkills(
  skills: readonly SlashSkillDefinition[],
  query: string
): SlashSkillDefinition[] {
  const q = String(query ?? "").trim().replace(/^\/+/, "").toLowerCase();
  if (!q) {
    return skills.slice();
  }
  const prefixMatches: SlashSkillDefinition[] = [];
  const otherMatches: SlashSkillDefinition[] = [];
  for (const skill of skills) {
    const cmd = skill.command.toLowerCase();
    const name = skill.name.toLowerCase();
    const desc = skill.description.toLowerCase();
    if (cmd.startsWith(q)) {
      prefixMatches.push(skill);
    } else if (cmd.includes(q) || name.includes(q) || desc.includes(q)) {
      otherMatches.push(skill);
    }
  }
  return [...prefixMatches, ...otherMatches];
}

export function detectLeadingSlashQuery(
  inputValue: string,
  selectionStart: number = inputValue.length
): LeadingSlashQueryMatch | null {
  if (!inputValue.startsWith("/")) {
    return null;
  }
  const caret = Math.max(0, Math.min(selectionStart, inputValue.length));
  if (caret < 1) {
    return null;
  }
  const beforeCaret = inputValue.slice(0, caret);
  const match = beforeCaret.match(/^\/([^\s/]*)$/);
  if (!match) {
    return null;
  }
  let triggerEnd = caret;
  while (triggerEnd < inputValue.length && !/\s/.test(inputValue[triggerEnd] ?? "")) {
    if (inputValue[triggerEnd] === "/") {
      return null;
    }
    triggerEnd += 1;
  }
  return {
    query: inputValue.slice(1, triggerEnd),
    triggerEnd
  };
}

export function stripLeadingSlashToken(inputValue: string, triggerEnd: number): string {
  const tail = inputValue.slice(triggerEnd);
  return tail.replace(/^[ \t]+/, "");
}

export function matchLeadingSlashSkill(
  inputValue: string,
  skills: readonly SlashSkillDefinition[]
): MatchedLeadingSlashSkill | null {
  if (!inputValue.startsWith("/")) {
    return null;
  }
  const match = inputValue.match(/^\/([^\s/]+)(?=$|\s)/);
  if (!match) {
    return null;
  }
  const rawCommand = match[1] ?? "";
  const normalized = rawCommand.toLowerCase();
  const skill = skills.find((item) => item.command.toLowerCase() === normalized);
  if (!skill) {
    return null;
  }
  const tokenEnd = 1 + rawCommand.length;
  const nextChar = inputValue[tokenEnd] ?? "";
  const prefixEnd = nextChar === " " || nextChar === "\t" ? tokenEnd + 1 : tokenEnd;
  const supplement = inputValue.slice(tokenEnd).replace(/^[ \t]+/, "");
  return {
    skill,
    tokenEnd,
    prefixEnd,
    supplement
  };
}

export function formatSlashSkillHistoryContent(
  skill: Pick<SlashSkillMeta, "command">,
  userInput: string
): string {
  const trimmed = String(userInput ?? "").trim();
  return trimmed ? `/${skill.command} ${trimmed}` : `/${skill.command}`;
}

export function buildBuiltinSlashSkillTemplate(
  command: BuiltinSlashSkillCommand,
  ctx: SlashSkillExpandContext
): string {
  const site = normalizeSiteId(ctx.site);
  const platformVideo = site === "youtube" ? "YouTube 视频" : "B 站视频";
  const creatorLabel = site === "youtube" ? "频道作者" : "UP 主";
  const supportsHotComments = ctx.supportsHotComments ?? getSiteCapabilities(site).supportsHotComments;
  const supportsDanmaku = ctx.supportsDanmaku ?? getSiteCapabilities(site).supportsDanmaku;

  switch (command) {
    case "note":
      return buildVideoNotePrompt({
        preset: ctx.notePromptPreset,
        customPrompt: ctx.noteCustomPrompt,
        site,
        supportsHotComments,
        includeComments: ctx.includeComments ?? supportsHotComments,
        supportsDanmaku,
        includeDanmaku: ctx.includeDanmaku ?? supportsDanmaku,
        includeKeyframes: Boolean(ctx.noteIncludeKeyframes)
      });
    case "fact-check":
      return [
        `请针对当前${platformVideo}的核心事实性论断、关键数据与引用来源进行逐条事实核查：`,
        "1. 先从字幕中提取最关键、可核验的事实性陈述（附对应时间戳 `MM:SS`）。",
        "2. 联动联网搜索工具逐条查证权威一手来源，严禁仅凭记忆臆断。",
        "3. 以表格汇总每条核查结果：原片陈述（含时间戳）｜核查结论（属实 / 部分属实 / 存疑 / 不实 / 暂无法核实）｜关键依据与来源说明。",
        "4. 在文末给出简短总评，区分已验证事实、过时信息与主观观点。"
      ].join("\n");
    case "code":
      return [
        `请从当前${platformVideo}中提取并拼合全部有价值的代码片段、终端命令与配置：`,
        "1. **环境与运行依赖**：列出语言版本、包依赖、环境变量与前置配置。",
        "2. **完整代码与命令**：将全片零散出现的代码按模块或执行顺序整合为结构清晰的代码块，按上下文修正字幕 ASR 导致的标识符拼写错误，并在关键片段标注对应时间戳 `MM:SS`。",
        "3. **运行与避坑要点**：说明执行顺序、关键参数及视频提到的易错点；若某处代码在画面中展示但字幕未完整念出，请明确标注缺失位置与时间点。"
      ].join("\n");
    case "critique":
      return [
        `请对当前${platformVideo}进行客观的正反方深度审视：`,
        `1. **核心主张与支持依据**：简明梳理${creatorLabel}的主要论点、证据链与亮点（附时间戳 ` + "`MM:SS`" + "）。",
        supportsHotComments && supportsDanmaku
          ? "2. **评论区与弹幕反响、高赞质疑**：结合置顶评论、高赞评论与高赞精选/UP 主弹幕（如上下文未附带且有对应评论或弹幕工具请主动调用），提炼观众共鸣点、事实纠错与主要反方意见，并明确区分作者观点与观众评论/弹幕。"
          : supportsHotComments
            ? "2. **评论区反响与高赞质疑**：结合置顶评论与高赞评论（如上下文未附带且有评论工具请主动调用），提炼观众共鸣点、事实纠错与主要反方意见，并明确区分作者观点与观众评论。"
            : "2. **反方视角与质疑点**：从对立或审慎立场拆解该观点的争议点、反例与潜在盲区。",
        "3. **隐含前提与适用边界**：指出论证依赖的前提假设、局限性及不成立的场景。",
        "4. **综合判断**：给出平衡、可验证的结论建议。"
      ].join("\n");
    case "quiz":
      return [
        `请严格围绕当前${platformVideo}的核心知识点与论证逻辑，设计一份可交互自测问答（4–6 题）：`,
        "1. 题目覆盖核心概念理解、关键因果推理与实际应用场景，避免无意义的死记硬背。",
        "2. 使用单个 `biliscript-quiz` JSON 代码块输出（支持单选 `single` 与多选 `multi`，`answer` 为 0 基正确选项索引数组，`timestamp` 为对应视频出处秒数或 `MM:SS`）：",
        "```biliscript-quiz",
        '{"title":"知识自测","questions":[{"type":"single","question":"题干","options":["选项A","选项B","选项C","选项D"],"answer":[0],"explanation":"解析与易错点","timestamp":125}]}',
        "```",
        "3. 确保 JSON 严格合法、题干与解析紧扣原片内容并给出准确出处时间点。"
      ].join("\n");
    case "clips":
      return [
        `请提炼当前${platformVideo}中最值得回看的精华看点连播单（3–8 段）：`,
        "1. 筛选高信息密度、关键演示、核心结论或转折点片段，过滤广告与寒暄。",
        "2. 使用单个 `biliscript-clips` JSON 代码块输出（`highlight` 为「如果只有 1 分钟，最推荐直接看哪一段」，每段 `from` / `to` 为视频秒数或 `MM:SS` 且 `to > from`）：",
        "```biliscript-clips",
        '{"title":"精华看点","highlight":"如果只有 1 分钟，优先看第 2 段……","clips":[{"title":"看点标题","from":65,"to":140,"summary":"1–2 句看点价值说明"}]}',
        "```",
        "3. 确保时间区间紧扣视频真实时间轴且 JSON 严格合法。"
      ].join("\n");
    case "generative_ui":
      return [
        `请围绕当前${platformVideo}的核心原理、数据结构、公式关系或流程演进，生成一个紧凑直观的交互式可视化图解：`,
        "1. **优先输出可交互微件（`widget` 代码块）**：提供直观的交互控制（如参数滑块、模式切换、单步推演或 Canvas/SVG 动态演示），帮助观众通过操作理解机制；仅当内容本质上是纯静态解剖/架构/几何关系时改用 `svg` 代码块。",
        "2. **紧凑内联布局与主题自适应**：面向 360–420px 窄栏设计，控制单行紧凑操作栏且避免外层冗余卡片框与内部纵向滚动条（目标总高 ≤ 420px，严禁 `100vh` / `height: 100%`）；零外部 CDN，全部使用面板语义 CSS 变量并监听 `themechange` 无损重绘。",
        "3. **联动原片时间轴与精炼说明**：在微件关键阶段或案例节点中按需绑定 `biliscriptSeek(seconds)` 方便观众点击跳回原片对照；微件外仅补充 2–3 句操作指引与核心结论，不在微件内重复大段正文。"
      ].join("\n");
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

export function resolveSlashSkillDefinition(
  skillOrMeta: SlashSkillDefinition | SlashSkillMeta,
  customSkills: readonly CustomSlashSkill[] = []
): SlashSkillDefinition {
  const builtin = BUILTIN_SLASH_SKILLS.find(
    (item) => item.id === skillOrMeta.id || item.command === skillOrMeta.command
  );
  if (builtin && skillOrMeta.source === "builtin") {
    return builtin;
  }
  const matchedCustom = customSkills.find(
    (item) => item.id === skillOrMeta.id || item.command === skillOrMeta.command
  );
  if (matchedCustom) {
    return {
      id: matchedCustom.id,
      command: matchedCustom.command,
      name: matchedCustom.name,
      description: matchedCustom.description,
      source: "custom",
      ...(matchedCustom.enabled !== false && { template: matchedCustom.template })
    };
  }
  if ("template" in skillOrMeta && typeof skillOrMeta.template === "string" && skillOrMeta.template.trim()) {
    return skillOrMeta;
  }
  return {
    id: skillOrMeta.id,
    command: skillOrMeta.command,
    name: skillOrMeta.name,
    description: "",
    source: skillOrMeta.source
  };
}

export function expandSlashSkillTurn(
  skillOrMeta: SlashSkillDefinition | SlashSkillMeta,
  rawUserInput: string,
  ctx: SlashSkillExpandContext = {}
): ExpandedSlashSkillTurn {
  const resolved = resolveSlashSkillDefinition(skillOrMeta, ctx.customSkills);
  const userInput = String(rawUserInput ?? "").trim();
  const skillMeta = toSlashSkillMeta(resolved);
  const historyContent = formatSlashSkillHistoryContent(skillMeta, userInput);

  let template = "";
  if (resolved.source === "builtin" && isBuiltinSlashCommand(resolved.command)) {
    template = buildBuiltinSlashSkillTemplate(resolved.command, ctx);
  } else if (typeof resolved.template === "string" && resolved.template.trim()) {
    template = resolved.template.trim();
  }

  let outgoingPrompt: string;
  if (template && userInput) {
    outgoingPrompt = `${template}\n\n## 补充限定与要求\n${userInput}`;
  } else if (template) {
    outgoingPrompt = template;
  } else {
    outgoingPrompt = historyContent;
  }

  return {
    outgoingPrompt,
    historyContent,
    userInput,
    skillMeta,
    turnKind: resolved.turnKind ?? "user",
    forceWebSearch: resolved.forceWebSearch === true
  };
}
