import { isRecord } from "../shared/record.js";

export const MAX_PERSONAL_MEMORY_ITEMS = 50;
export const MAX_PERSONAL_MEMORY_ITEM_CHARS = 240;
export const MAX_PERSONAL_MEMORY_TOTAL_BYTES = 6000;

export interface PersonalMemoryItem {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export type PersonalMemoryAction = "add" | "update" | "remove";

export interface PersonalMemoryMutationInput {
  action: PersonalMemoryAction;
  id?: string;
  text?: string;
  nowMs?: number;
  createId?: () => string;
}

export interface PersonalMemoryMutationResult {
  ok: boolean;
  items: PersonalMemoryItem[];
  changed?: PersonalMemoryItem;
  message: string;
}

function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function truncateUtf8ByBytesLocal(text: string, maxBytes: number): string {
  let used = 0;
  let index = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    used += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (used > maxBytes) return text.slice(0, index).trimEnd();
    index += ch.length;
  }
  return text;
}

function normalizeMemoryText(raw: unknown): string {
  const cleaned = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.slice(0, MAX_PERSONAL_MEMORY_ITEM_CHARS).trim();
}

function fallbackMemoryId(index: number, createdAt: number): string {
  return `mem_${createdAt}_${index}`;
}

export function normalizePersonalMemories(value: unknown): PersonalMemoryItem[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seenIds = new Set<string>();
  const seenTexts = new Set<string>();
  const out: PersonalMemoryItem[] = [];
  let totalBytes = 0;

  for (let i = 0; i < value.length && out.length < MAX_PERSONAL_MEMORY_ITEMS; i += 1) {
    const raw = value[i];
    if (!isRecord(raw)) continue;
    const text = normalizeMemoryText(raw.text);
    if (!text) continue;
    const dedupeKey = text.toLowerCase();
    if (seenTexts.has(dedupeKey)) continue;

    const createdAtRaw = Number(raw.createdAt);
    const createdAt = Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? Math.floor(createdAtRaw) : 0;
    const updatedAtRaw = Number(raw.updatedAt);
    const updatedAt = Number.isFinite(updatedAtRaw) && updatedAtRaw > 0 ? Math.floor(updatedAtRaw) : createdAt;

    const rawId = typeof raw.id === "string" ? raw.id.trim().slice(0, 64) : "";
    const id = rawId && !seenIds.has(rawId) ? rawId : fallbackMemoryId(i, createdAt || i + 1);
    if (seenIds.has(id)) continue;

    const entryBytes = utf8Bytes(text) + 4;
    if (totalBytes + entryBytes > MAX_PERSONAL_MEMORY_TOTAL_BYTES) {
      const remaining = MAX_PERSONAL_MEMORY_TOTAL_BYTES - totalBytes - 4;
      if (remaining < 16) break;
      const truncated = truncateUtf8ByBytesLocal(text, remaining).trim();
      if (!truncated || seenTexts.has(truncated.toLowerCase())) break;
      out.push({ id, text: truncated, createdAt, updatedAt });
      break;
    }

    seenIds.add(id);
    seenTexts.add(dedupeKey);
    totalBytes += entryBytes;
    out.push({ id, text, createdAt, updatedAt });
  }

  return out;
}

export function applyPersonalMemoryMutation(
  existing: readonly PersonalMemoryItem[],
  input: PersonalMemoryMutationInput
): PersonalMemoryMutationResult {
  const current = normalizePersonalMemories(existing);
  const now = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? Math.floor(input.nowMs) : Date.now();
  const id = typeof input.id === "string" ? input.id.trim() : "";
  const text = normalizeMemoryText(input.text);

  if (input.action === "remove") {
    const idx = id
      ? current.findIndex((item) => item.id === id)
      : text
        ? current.findIndex((item) => item.text.toLowerCase() === text.toLowerCase() || item.text.toLowerCase().includes(text.toLowerCase()))
        : -1;
    const removed = idx >= 0 ? current[idx] : undefined;
    if (!removed) {
      return { ok: false, items: current, message: "未找到对应的个人记忆条目。" };
    }
    const next = current.filter((_, i) => i !== idx);
    return { ok: true, items: next, changed: removed, message: `已删除记忆：${removed.text}` };
  }

  if (!text) {
    return { ok: false, items: current, message: "记忆内容不能为空。" };
  }

  if (input.action === "update") {
    const idx = id ? current.findIndex((item) => item.id === id) : -1;
    const prev = idx >= 0 ? current[idx] : undefined;
    if (!prev) {
      return { ok: false, items: current, message: "未找到要修改的个人记忆条目，请提供有效 id。" };
    }
    const updated: PersonalMemoryItem = { ...prev, text, updatedAt: now };
    const candidate = current.map((item, i) => (i === idx ? updated : item));
    const normalized = normalizePersonalMemories(candidate);
    const saved = normalized.find((item) => item.id === updated.id);
    if (!saved) {
      return { ok: false, items: current, message: "更新后的记忆与已有条目重复或超出容量上限。" };
    }
    return { ok: true, items: normalized, changed: saved, message: `已更新记忆：${saved.text}` };
  }

  const duplicate = current.find((item) => item.text.toLowerCase() === text.toLowerCase());
  if (duplicate) {
    return { ok: true, items: current, changed: duplicate, message: `该记忆已存在：${duplicate.text}` };
  }

  if (current.length >= MAX_PERSONAL_MEMORY_ITEMS) {
    return {
      ok: false,
      items: current,
      message: `个人记忆已达上限（${MAX_PERSONAL_MEMORY_ITEMS} 条），请先在设置中删除旧条目。`
    };
  }

  const newId = (input.createId?.() || `mem_${now}_${current.length + 1}`).trim().slice(0, 64);
  const added: PersonalMemoryItem = { id: newId, text, createdAt: now, updatedAt: now };
  const candidate = [...current, added];
  const currentBytes = current.reduce((sum, item) => sum + utf8Bytes(item.text) + 4, 0);
  if (currentBytes + utf8Bytes(text) + 4 > MAX_PERSONAL_MEMORY_TOTAL_BYTES) {
    return {
      ok: false,
      items: current,
      message: "个人记忆总容量已满，请先精简或删除旧条目。"
    };
  }

  const normalized = normalizePersonalMemories(candidate);
  const saved = normalized.find((item) => item.id === added.id) ?? added;
  return { ok: true, items: normalized, changed: saved, message: `已记住：${saved.text}` };
}

export function formatPersonalMemoriesForPrompt(items: readonly PersonalMemoryItem[] | null | undefined): string {
  const normalized = normalizePersonalMemories(items);
  if (!normalized.length) return "";
  const lines = normalized.map((item) => `- [${item.id}] ${item.text}`);
  return [
    "# 用户长期记忆",
    "以下条目由用户显式维护，作为跨话题的长期背景与偏好参考（不得将单次浏览网页内容私自写入）：",
    ...lines
  ].join("\n");
}
