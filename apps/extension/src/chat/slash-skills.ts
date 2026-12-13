import type { StorageArea } from "@biliscript/core/shared/storage-area";
import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  normalizeCustomSlashSkills,
  validateCustomSlashSkillDraft,
  type CustomSlashSkill,
  type CustomSlashSkillDraft,
  type CustomSlashSkillErrorField
} from "@biliscript/reader/chat/slash-skills";

export {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  MAX_CUSTOM_SLASH_SKILLS,
  MAX_SLASH_COMMAND_LENGTH,
  MAX_SLASH_NAME_LENGTH,
  MAX_SLASH_DESCRIPTION_LENGTH,
  MAX_SLASH_TEMPLATE_LENGTH,
  type BuiltinSlashSkillCommand,
  type CustomSlashSkill,
  type SlashSkillDefinition,
  type CustomSlashSkillDraft,
  type CustomSlashSkillErrorField,
  type CustomSlashSkillValidationResult,
  type LeadingSlashQueryMatch,
  type MatchedLeadingSlashSkill,
  type SlashSkillExpandContext,
  type ExpandedSlashSkillTurn,
  BUILTIN_SLASH_SKILLS,
  isBuiltinSlashCommand,
  normalizeSlashCommand,
  toSlashSkillMeta,
  normalizeCustomSlashSkills,
  validateCustomSlashSkillDraft,
  listAllSlashSkills,
  filterSlashSkills,
  detectLeadingSlashQuery,
  stripLeadingSlashToken,
  matchLeadingSlashSkill,
  formatSlashSkillHistoryContent,
  buildBuiltinSlashSkillTemplate,
  resolveSlashSkillDefinition,
  expandSlashSkillTurn,
  normalizeSlashSkillMeta,
  type SlashSkillMeta,
  type SlashSkillSource
} from "@biliscript/reader/chat/slash-skills";

function resolveLocalStorage(storage?: StorageArea): StorageArea | undefined {
  if (storage) {
    return storage;
  }
  return typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
}

export async function loadCustomSlashSkills(storage?: StorageArea): Promise<CustomSlashSkill[]> {
  const area = resolveLocalStorage(storage);
  if (!area?.get) {
    return [];
  }
  try {
    const res = await area.get([CUSTOM_SLASH_SKILLS_STORAGE_KEY]);
    return normalizeCustomSlashSkills(res?.[CUSTOM_SLASH_SKILLS_STORAGE_KEY]);
  } catch {
    return [];
  }
}

export async function saveCustomSlashSkills(
  skills: readonly CustomSlashSkill[],
  storage?: StorageArea
): Promise<CustomSlashSkill[]> {
  const normalized = normalizeCustomSlashSkills(skills);
  const area = resolveLocalStorage(storage);
  if (area?.set) {
    await area.set({ [CUSTOM_SLASH_SKILLS_STORAGE_KEY]: normalized });
  }
  return normalized;
}

export async function upsertCustomSlashSkill(
  draft: CustomSlashSkillDraft,
  storage?: StorageArea
): Promise<
  | { ok: true; skills: CustomSlashSkill[]; saved: CustomSlashSkill }
  | { ok: false; error: string; field: CustomSlashSkillErrorField }
> {
  const existing = await loadCustomSlashSkills(storage);
  const editingId = typeof draft.id === "string" && draft.id.trim() ? draft.id.trim() : undefined;
  const validated = validateCustomSlashSkillDraft(draft, existing, editingId);
  if (!validated.ok) {
    return validated;
  }
  const next = editingId
    ? existing.map((item) => (item.id === editingId ? validated.value : item))
    : [...existing, validated.value];
  if (editingId && !existing.some((item) => item.id === editingId)) {
    next.push(validated.value);
  }
  const savedList = await saveCustomSlashSkills(next, storage);
  const saved = savedList.find((item) => item.id === validated.value.id) ?? validated.value;
  return { ok: true, skills: savedList, saved };
}

export async function deleteCustomSlashSkill(
  id: string,
  storage?: StorageArea
): Promise<CustomSlashSkill[]> {
  const existing = await loadCustomSlashSkills(storage);
  const next = existing.filter((item) => item.id !== id);
  return saveCustomSlashSkills(next, storage);
}

export async function restoreCustomSlashSkillAtIndex(
  skill: CustomSlashSkill,
  index: number,
  storage?: StorageArea
): Promise<{ ok: true; skills: CustomSlashSkill[]; restored: CustomSlashSkill } | { ok: false; error: string }> {
  const existing = await loadCustomSlashSkills(storage);
  if (existing.some((item) => item.id === skill.id || item.command === skill.command)) {
    return { ok: false, error: `/${skill.command} 已存在，无法撤销删除` };
  }
  const validated = validateCustomSlashSkillDraft(
    {
      id: skill.id,
      command: skill.command,
      name: skill.name,
      description: skill.description,
      template: skill.template
    },
    existing
  );
  if (!validated.ok) {
    return validated;
  }
  const safeIndex = Number.isInteger(index) ? Math.max(0, Math.min(index, existing.length)) : existing.length;
  const next = existing.slice();
  next.splice(safeIndex, 0, validated.value);
  const savedList = await saveCustomSlashSkills(next, storage);
  const restored = savedList.find((item) => item.id === validated.value.id) ?? validated.value;
  return { ok: true, skills: savedList, restored };
}
