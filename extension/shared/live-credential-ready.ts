import { watchStorageKeys } from "./watch-storage-keys.js";

export const LIVE_CREDENTIAL_SYNC_KEYS = ["liveProviders", "aiProviders"] as const;
export const LIVE_CREDENTIAL_LOCAL_KEYS = ["liveProviderKeys", "aiProviderKeys"] as const;

export interface LiveCredentialSnapshot {
  liveProviders?: unknown;
  liveProviderKeys?: unknown;
  aiProviders?: unknown;
  aiProviderKeys?: unknown;
}

export interface WatchLiveCredentialReadyOptions {
  emitInitial?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const trim = (v: unknown): string => String(v || "").trim();

function isOfficialGemini(baseUrl: unknown): boolean {
  const raw = trim(baseUrl);
  if (!raw) return true;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.protocol === "https:" && (!u.port || u.port === "443") && u.hostname.toLowerCase() === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

function hasGeminiAiKey(aiProviders: unknown, aiKeys: Record<string, unknown> | null): boolean {
  if (!Array.isArray(aiProviders) || !aiKeys) return false;
  for (const r of aiProviders) {
    if (!isRecord(r) || r.enabled === false || trim(r.presetId) !== "gemini" || !isOfficialGemini(r.baseUrl)) continue;
    if (r.hasSavedKey === false) return false;
    const id = trim(r.id);
    return Boolean(id && trim(aiKeys[id]));
  }
  return false;
}

export function hasReadyLiveCredential(snapshot: LiveCredentialSnapshot): boolean {
  const list = Array.isArray(snapshot.liveProviders) ? snapshot.liveProviders : [];
  if (!list.length) return false;
  const liveKeys = isRecord(snapshot.liveProviderKeys) ? snapshot.liveProviderKeys : null;
  const aiKeys = isRecord(snapshot.aiProviderKeys) ? snapshot.aiProviderKeys : null;
  let geminiReady: boolean | null = null;
  for (const item of list) {
    if (!isRecord(item) || item.enabled === false) continue;
    const id = trim(item.id);
    if (!id) continue;
    const type = trim(item.type) || (trim(item.presetId) === "gemini-live" ? "gemini-live" : "moss-live");
    if (type === "gemini-live") {
      if (!isOfficialGemini(item.baseUrl)) continue;
      if (geminiReady === null) geminiReady = hasGeminiAiKey(snapshot.aiProviders, aiKeys);
      if (geminiReady) return true;
    } else if (type === "moss-live" && liveKeys && trim(liveKeys[id])) {
      return true;
    }
  }
  return false;
}

export async function readLiveCredentialReady(): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.storage?.sync?.get || !chrome.storage?.local?.get) {
    return false;
  }
  try {
    const [syncData, localData] = await Promise.all([
      chrome.storage.sync.get([...LIVE_CREDENTIAL_SYNC_KEYS]),
      chrome.storage.local.get([...LIVE_CREDENTIAL_LOCAL_KEYS])
    ]);
    return hasReadyLiveCredential({
      liveProviders: syncData?.liveProviders,
      aiProviders: syncData?.aiProviders,
      liveProviderKeys: localData?.liveProviderKeys,
      aiProviderKeys: localData?.aiProviderKeys
    });
  } catch {
    return false;
  }
}

export function watchLiveCredentialReady(
  onChange: (ready: boolean) => void,
  options: WatchLiveCredentialReadyOptions = {}
): () => void {
  let disposed = false;
  let seq = 0;
  let emitted = false;
  let last = false;

  const refresh = async (): Promise<void> => {
    const id = ++seq;
    const next = await readLiveCredentialReady();
    if (disposed || id !== seq) return;
    if (!emitted || next !== last) {
      emitted = true;
      last = next;
      onChange(next);
    }
  };

  const unwatch = watchStorageKeys(() => {
    void refresh();
  }, { sync: LIVE_CREDENTIAL_SYNC_KEYS, local: LIVE_CREDENTIAL_LOCAL_KEYS });

  if (options.emitInitial !== false) void refresh();
  return () => {
    disposed = true;
    unwatch();
  };
}
