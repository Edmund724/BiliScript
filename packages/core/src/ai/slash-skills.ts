import { isRecord } from "../shared/record.js";
import type { ChatTurnKind } from "./chat-protocol.js";
import type { SlashSkillSource } from "./conversation-types.js";

export const MAX_CUSTOM_SLASH_SKILLS = 30;
export const MAX_SLASH_COMMAND_LENGTH = 32;
export const MAX_SLASH_NAME_LENGTH = 32;
export const MAX_SLASH_DESCRIPTION_LENGTH = 80;
export const MAX_SLASH_TEMPLATE_LENGTH = 4000;

export interface CustomSlashSkill {
  id: string;
  command: string;
  name: string;
  description: string;
  template: string;
  enabled?: boolean;
}

export interface SlashSkillDefinition {
  id: string;
  command: string;
  name: string;
  description: string;
  source: SlashSkillSource;
  template?: string;
  turnKind?: ChatTurnKind;
  forceWebSearch?: boolean;
}

export interface CustomSlashSkillDraft {
  id?: string;
  command: string;
  name?: string;
  description?: string;
  template: string;
  enabled?: boolean;
}

export type CustomSlashSkillErrorField = "command" | "prompt" | "form";

export type CustomSlashSkillValidationResult =
  | { ok: true; value: CustomSlashSkill }
  | { ok: false; error: string; field: CustomSlashSkillErrorField };

export const BUILTIN_SLASH_SKILLS = Object.freeze([
  {
    id: "builtin:note",
    command: "note",
    name: "视频笔记",
    description: "按当前笔记预设整理归档",
    source: "builtin",
    turnKind: "video-note"
  },
  {
    id: "builtin:fact-check",
    command: "fact-check",
    name: "事实核查",
    description: "联网逐条核查视频核心论断",
    source: "builtin",
    forceWebSearch: true
  },
  {
    id: "builtin:code",
    command: "code",
    name: "代码提取",
    description: "拼合全片代码片段与运行依赖",
    source: "builtin"
  },
  {
    id: "builtin:critique",
    command: "critique",
    name: "正反审视",
    description: "结合置顶与高赞评论做正反方审视",
    source: "builtin"
  },
  {
    id: "builtin:quiz",
    command: "quiz",
    name: "知识自测",
    description: "围绕视频知识点生成自测问答",
    source: "builtin"
  },
  {
    id: "builtin:clips",
    command: "clips",
    name: "精华看点",
    description: "提炼高能片段与时间段",
    source: "builtin"
  },
  {
    id: "builtin:generative_ui",
    command: "generative_ui",
    name: "交互图解",
    description: "用交互图表、分步图解或模拟演示讲解数据和原理",
    source: "builtin"
  }
] as const satisfies readonly SlashSkillDefinition[]);

export type BuiltinSlashSkillCommand = (typeof BUILTIN_SLASH_SKILLS)[number]["command"];

const BUILTIN_COMMANDS = new Set<string>(BUILTIN_SLASH_SKILLS.map((item) => item.command));

const VALID_COMMAND_RE = /^[\p{L}\p{N}_-]+$/u;

export function isBuiltinSlashCommand(command: string): command is BuiltinSlashSkillCommand {
  return BUILTIN_COMMANDS.has(command);
}

export function normalizeSlashCommand(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase();
  if (!cleaned || cleaned.length > MAX_SLASH_COMMAND_LENGTH) {
    return "";
  }
  if (!VALID_COMMAND_RE.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function generateCustomSlashSkillId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `custom:${crypto.randomUUID()}`;
  }
  return `custom:${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeCustomSlashSkills(raw: unknown): CustomSlashSkill[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seenCommands = new Set<string>();
  const seenIds = new Set<string>();
  const out: CustomSlashSkill[] = [];
  for (const obj of raw) {
    if (!isRecord(obj)) continue;
    const command = normalizeSlashCommand(obj.command ?? obj.trigger);
    if (!command || BUILTIN_COMMANDS.has(command) || seenCommands.has(command)) {
      continue;
    }
    const rawTemplate = obj.template ?? obj.prompt;
    if (typeof rawTemplate !== "string") continue;
    const template = rawTemplate
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, MAX_SLASH_TEMPLATE_LENGTH);
    if (!template) {
      continue;
    }
    const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `custom:${command}`;
    let id = rawId;
    let suffix = out.length + 1;
    while (seenIds.has(id)) id = `${rawId}_${suffix++}`;
    const rawName = (typeof obj.name === "string" ? obj.name : "").trim().slice(0, MAX_SLASH_NAME_LENGTH);
    const name = rawName || `/${command}`;
    const description = (typeof obj.description === "string" ? obj.description : "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_SLASH_DESCRIPTION_LENGTH);
    seenCommands.add(command);
    seenIds.add(id);
    out.push({ id, command, name, description, template, enabled: obj.enabled !== false });
    if (out.length >= MAX_CUSTOM_SLASH_SKILLS) {
      break;
    }
  }
  return out;
}

export function validateCustomSlashSkillDraft(
  draft: CustomSlashSkillDraft,
  existing: readonly CustomSlashSkill[],
  editingId?: string
): CustomSlashSkillValidationResult {
  const rawCommand = String(draft.command ?? "").trim().replace(/^\/+/, "");
  if (!rawCommand) {
    return { ok: false, error: "请填写指令名", field: "command" };
  }
  if (rawCommand.length > MAX_SLASH_COMMAND_LENGTH) {
    return { ok: false, error: `指令名不能超过 ${MAX_SLASH_COMMAND_LENGTH} 个字符`, field: "command" };
  }
  const command = normalizeSlashCommand(rawCommand);
  if (!command) {
    return { ok: false, error: "指令名仅支持字母、数字、中文、连字符或下划线", field: "command" };
  }
  if (BUILTIN_COMMANDS.has(command)) {
    return { ok: false, error: `/${command} 为内置视频技能，请使用其他指令名`, field: "command" };
  }
  const duplicate = existing.find((item) => item.command === command && item.id !== editingId);
  if (duplicate) {
    return { ok: false, error: `/${command} 已存在，请更换指令名`, field: "command" };
  }
  const template = String(draft.template ?? "").replace(/\r\n?/g, "\n").trim();
  if (!template) {
    return { ok: false, error: "请填写提示词模板", field: "prompt" };
  }
  if (template.length > MAX_SLASH_TEMPLATE_LENGTH) {
    return { ok: false, error: `提示词模板不能超过 ${MAX_SLASH_TEMPLATE_LENGTH} 个字符`, field: "prompt" };
  }
  if (!editingId && existing.length >= MAX_CUSTOM_SLASH_SKILLS) {
    return { ok: false, error: `最多保存 ${MAX_CUSTOM_SLASH_SKILLS} 个自定义指令`, field: "form" };
  }
  const name = String(draft.name ?? "").trim().slice(0, MAX_SLASH_NAME_LENGTH) || `/${command}`;
  const description = String(draft.description ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SLASH_DESCRIPTION_LENGTH);
  const id = editingId || (typeof draft.id === "string" && draft.id.trim() ? draft.id.trim() : generateCustomSlashSkillId());
  return {
    ok: true,
    value: {
      id, command, name, description, template,
      enabled: draft.enabled ?? existing.find(item => item.id === editingId)?.enabled ?? true
    }
  };
}
