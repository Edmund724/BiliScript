import type { StorageArea } from "@biliscript/core/shared/storage-area";

export const CHAT_MCP_PREFS_STORAGE_KEY = "biliscriptChatMcpPrefs" as const;

export interface ChatMcpSelection {
  enabled: boolean;
  serverNames?: string[];
  revision?: number;
}

export interface ChatMcpLocalPrefs {
  enabled: boolean;
  selectedServers: string[] | null;
  configRevision: number;
  everConfiguredExternalMcp: boolean;
}

export const DEFAULT_CHAT_MCP_LOCAL_PREFS: ChatMcpLocalPrefs = Object.freeze({
  enabled: false,
  selectedServers: null,
  configRevision: 0,
  everConfiguredExternalMcp: false
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeMcpServerNameList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const name = item.trim();
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    out.push(name);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function normalizeChatMcpLocalPrefs(raw: unknown): ChatMcpLocalPrefs {
  if (!isRecord(raw)) {
    return { ...DEFAULT_CHAT_MCP_LOCAL_PREFS };
  }
  const enabled = raw.enabled === true;
  const selectedServers =
    raw.selectedServers === null || raw.selectedServers === undefined
      ? null
      : normalizeMcpServerNameList(raw.selectedServers);
  const rawRevision = Number(raw.configRevision);
  const configRevision =
    Number.isFinite(rawRevision) && rawRevision >= 0 ? Math.floor(rawRevision) : 0;
  const everConfiguredExternalMcp = raw.everConfiguredExternalMcp === true;
  return {
    enabled,
    selectedServers,
    configRevision,
    everConfiguredExternalMcp
  };
}

export function isChatMcpSelectionPayload(value: unknown): value is ChatMcpSelection {
  if (!isRecord(value) || typeof value.enabled !== "boolean") {
    return false;
  }
  if (
    value.serverNames !== undefined &&
    (!Array.isArray(value.serverNames) || !value.serverNames.every((item) => typeof item === "string"))
  ) {
    return false;
  }
  if (
    value.revision !== undefined &&
    (typeof value.revision !== "number" || !Number.isFinite(value.revision) || value.revision < 0)
  ) {
    return false;
  }
  return true;
}

export function resolveEffectiveMcpServerNames(
  prefs: ChatMcpLocalPrefs,
  availableEnabledServers?: readonly string[]
): string[] | undefined {
  if (prefs.selectedServers === null) {
    if (!availableEnabledServers) {
      return undefined;
    }
    return normalizeMcpServerNameList(availableEnabledServers);
  }
  if (!availableEnabledServers) {
    return normalizeMcpServerNameList(prefs.selectedServers);
  }
  const availableSet = new Set(normalizeMcpServerNameList(availableEnabledServers));
  return normalizeMcpServerNameList(prefs.selectedServers).filter((name) => availableSet.has(name));
}

export function buildChatMcpSelection(
  prefs: ChatMcpLocalPrefs,
  availableEnabledServers?: readonly string[]
): ChatMcpSelection | null {
  if (!prefs.enabled) {
    return null;
  }
  const serverNames = resolveEffectiveMcpServerNames(prefs, availableEnabledServers);
  if (serverNames !== undefined && serverNames.length === 0) {
    return null;
  }
  return {
    enabled: true,
    ...(serverNames !== undefined ? { serverNames } : {}),
    revision: prefs.configRevision
  };
}

function getDefaultLocalStorage(): StorageArea | null {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    return chrome.storage.local;
  }
  return null;
}

export async function loadChatMcpLocalPrefs(
  storage: StorageArea | null = getDefaultLocalStorage()
): Promise<ChatMcpLocalPrefs> {
  if (!storage) {
    return { ...DEFAULT_CHAT_MCP_LOCAL_PREFS };
  }
  try {
    const result = await storage.get([CHAT_MCP_PREFS_STORAGE_KEY]);
    return normalizeChatMcpLocalPrefs(result?.[CHAT_MCP_PREFS_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_CHAT_MCP_LOCAL_PREFS };
  }
}

export async function saveChatMcpLocalPrefs(
  prefs: ChatMcpLocalPrefs,
  storage: StorageArea | null = getDefaultLocalStorage()
): Promise<ChatMcpLocalPrefs> {
  const normalized = normalizeChatMcpLocalPrefs(prefs);
  if (!storage) {
    return normalized;
  }
  await storage.set({ [CHAT_MCP_PREFS_STORAGE_KEY]: normalized });
  return normalized;
}

export async function bumpChatMcpConfigRevision(
  storage: StorageArea | null = getDefaultLocalStorage(),
  options?: { everConfiguredExternalMcp?: boolean }
): Promise<ChatMcpLocalPrefs> {
  const current = await loadChatMcpLocalPrefs(storage);
  const nextEverConfigured =
    typeof options?.everConfiguredExternalMcp === "boolean"
      ? options.everConfiguredExternalMcp
      : current.everConfiguredExternalMcp;
  return saveChatMcpLocalPrefs(
    {
      ...current,
      enabled: nextEverConfigured ? current.enabled : false,
      configRevision: current.configRevision + 1,
      everConfiguredExternalMcp: nextEverConfigured
    },
    storage
  );
}
