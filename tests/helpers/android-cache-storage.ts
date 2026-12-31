import { expect, onTestFinished } from "vitest";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { createCacheLruStore } from "@biliscript/core/settings/cache-lru";

export function createTestCacheStorage() {
  const store = createCacheLruStore();
  return {
    get: (_scope, key) => store.readCacheEntryReadOnly(key),
    remove: (_scope, keys) => store.removeCacheEntries(keys),
    async writeCacheEntry(key, value, options) {
      await store.writeCacheEntry(key, value, options);
    },
    listCacheEntries: store.listCacheEntries,
    getCacheTotalBytes: store.getCacheTotalBytes
  } satisfies Pick<StoragePort, "get" | "remove" | "writeCacheEntry" | "listCacheEntries" | "getCacheTotalBytes">;
}

function settingsSlot(local: Map<string, string>, key: string) {
  let revision = 0;
  function read(): unknown {
    const data = local.get(key);
    return data === undefined ? undefined : JSON.parse(data);
  }
  function seed(value: unknown) {
    if (value === undefined) local.delete(key);
    else local.set(key, JSON.stringify(value));
    revision++;
  }
  return {
    read,
    seed,
    snapshot: () => JSON.stringify({ revision, value: read() ?? null }),
    save(expected: number, data: string) {
      if (revision !== expected) return "设置已更改，请重新载入。";
      seed(JSON.parse(data));
      return revision;
    }
  };
}

function conversationKey(clip: string, id: string) {
  return "androidConversation:" + clip + ":" + id;
}

export function installWorkerStorage() {
  const local = new Map<string, string>();
  const config = settingsSlot(local, "androidConfig");
  const speech = settingsSlot(local, "androidSpeech");
  const activeClips: string[] = [];
  const jobs = new Map<string, string>();
  const assets = new Map<string, string>();
  const generalIndex = new Map<string, string>();
  const readings = new Map<string, string>();
  const cache = new Map<string, { family: string; clip: string; json: string }>();
  const bindings = {
    settingsSnapshot: config.snapshot,
    saveSettings: config.save,
    speechSnapshot: speech.snapshot,
    saveSpeech: speech.save,
    quotaMonth: () => local.get("tencentAsrFlashExhaustedMonth") ?? null,
    markQuotaMonth(month: string) {
      local.set("tencentAsrFlashExhaustedMonth", month);
      return "[]";
    },
    consentKey: () => local.get("dictationConsent") ?? null,
    confirmConsent(key: string) {
      local.set("dictationConsent", key);
      return "[]";
    },
    acquireClip(key: string) { activeClips.push(key); },
    releaseClip(key: string) {
      const index = activeClips.indexOf(key);
      expect(index).toBeGreaterThanOrEqual(0);
      activeClips.splice(index, 1);
    },
    pending: (kind: string, key: string) => jobs.get(kind + ":" + key) ?? null,
    stage: (kind: string, key: string, data: string) => { jobs.set(kind + ":" + key, data); },
    finish: (kind: string, key: string) => { jobs.delete(kind + ":" + key); },
    readConversation: (clip: string, id: string) => assets.get(conversationKey(clip, id)) ?? null,
    readGeneralSummary: (id: string) => assets.get("generalSummary:" + id) ?? null,
    readGeneralIndex(keys: string) {
      const requested: string[] = JSON.parse(keys);
      return JSON.stringify(Object.fromEntries(requested.map(key => [key, generalIndex.get(key)])));
    },
    writeGeneralIndex(json: string) {
      const changes: Record<string, string | null> = JSON.parse(json);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) generalIndex.delete(key);
        else generalIndex.set(key, value);
      }
      return "true";
    },
    saveConversation(clip: string, data: string, _task: string | null, summaries: string | null) {
      assets.set(conversationKey(clip, JSON.parse(data).id), data);
      if (summaries) {
        const { migrated, invalidated } = JSON.parse(summaries);
        for (const id of invalidated) assets.delete("generalSummary:" + id);
        if (migrated) {
          const key = "generalSummary:" + migrated.segmentId;
          if (!assets.has(key)) assets.set(key, JSON.stringify(migrated.anchor));
        }
      }
      return "[]";
    },
    patchConversationSummary(clip: string, id: string, json: string) {
      const row = JSON.parse(assets.get(conversationKey(clip, id)) ?? "null");
      const { anchor, segmentId, saved } = JSON.parse(json);
      const key = "generalSummary:" + segmentId;
      if (!row || row.updatedAt !== saved.updatedAt || row.messages.length !== saved.count ||
        assets.get(key) !== JSON.stringify(saved.summaryAnchor)) return "[false]";
      assets.set(key, JSON.stringify(anchor));
      return "[true]";
    },
    listConversations(clip: string | null) {
      const rows = [...assets.entries()].filter(([key]) => key.startsWith("androidConversation:"))
        .map(([, json]) => JSON.parse(json)).filter(row => clip === null || clip === row.contextKey);
      return JSON.stringify(rows);
    },
    loadArtifact(family: string, clip: string, key: string) {
      const row = cache.get(key);
      return row?.family === family && row.clip === clip ? row.json : null;
    },
    storeArtifact(family: string, clip: string, key: string, json: string) {
      cache.delete(key);
      cache.set(key, { family, clip, json });
      return "[]";
    },
    discardArtifacts(family: string, clip: string, keysJSON: string) {
      const keys: string[] = JSON.parse(keysJSON);
      for (const key of keys) {
        const row = cache.get(key);
        if (row?.family === family && row.clip === clip) cache.delete(key);
      }
      return "[]";
    },
    publicReading: (url: string) => readings.get(url) ?? null,
    rememberReading(url: string, _clip: string, json: string) {
      readings.set(url, json);
      return "[]";
    },
    forgetReading(url: string, wholeVideo: boolean) {
      const video = url.split("?")[0];
      for (const saved of readings.keys()) {
        if (wholeVideo ? saved.split("?")[0] === video : saved === url) readings.delete(saved);
      }
      return "[]";
    },
    clearChunks(clip: string) {
      for (const [key, row] of cache) {
        if ((row.family === "asr-chunk" || row.family === "asr-pending") && row.clip === clip) cache.delete(key);
      }
      return "[]";
    },
    subtitleKeys(clip: string, family: string) {
      return JSON.stringify([...cache.entries()].reverse()
        .filter(([, row]) => row.family === family && row.clip === clip)
        .map(([key]) => key));
    }
  };
  Object.assign(globalThis, { __bsStorage: bindings });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, "__bsStorage");
    expect(activeClips).toEqual([]);
  });
  return { local, config, speech, activeClips, assets, cache, readings, generalIndex };
}
