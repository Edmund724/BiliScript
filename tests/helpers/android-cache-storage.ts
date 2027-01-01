import { expect, onTestFinished } from "vitest";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { createCacheLruStore } from "@biliscript/core/settings/cache-lru";
import { GENERAL_MAIN_STREAM_ID, type OrdinaryConversation } from "@biliscript/core/ai/conversation-types";
import { appendGeneralTurnMessages } from "@biliscript/core/ai/general-stream";
import type { GeneralIndexChange, GeneralMessageQuery } from "@biliscript/core/ai/general-history-port";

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
  const chats = new Map<string, Map<string, string>>();
  const assets = new Map<string, string>();
  const generalIndex = new Map<string, string>();
  const fullReads: number[] = [];
  const general = () => JSON.parse(assets.get(conversationKey("general", GENERAL_MAIN_STREAM_ID)) ?? "null") as OrdinaryConversation | null;
  const dirty = new Map<number, GeneralIndexChange>();
  let token = 0;
  function entries(row: OrdinaryConversation | null): GeneralIndexChange[] {
    const counts = new Map<string, number>();
    return (row?.messages ?? []).map((message, index) => {
      const segment = message.segmentId ?? "legacy";
      const segmentPosition = counts.get(segment) ?? 0;
      counts.set(segment, segmentPosition + 1);
      return { message, segmentPosition, seq: index + 1, id: message.id ?? String(index + 1) };
    });
  }
  function queryMessages(query: GeneralMessageQuery) {
    const all = entries(general());
    if ("dirty" in query) return [...dirty.values()].slice(-query.dirty);
    if ("ids" in query) return all.filter(item => query.ids.includes(item.id));
    if ("sequences" in query) return all.filter(item => query.sequences.includes(item.seq));
    if ("segmentId" in query) return all.filter(item => item.message?.segmentId === query.segmentId);
    const visible = all.filter(item => item.message?.role === "user" ||
      (item.message?.role === "assistant" && item.message.content));
    if ("recent" in query) return visible.filter(item => item.seq < (query.before ?? Infinity)).slice(-query.recent);
    const at = visible.findIndex(item => item.id === query.around);
    return at < 0 ? [] : visible.slice(Math.max(0, at - query.radius), at + query.radius + 1);
  }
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
    pendingChats: (key: string) => "[" + [...chats.get(key)?.values() ?? []].join(",") + "]",
    stage(kind: string, key: string, data: string, requestId: string) {
      if (kind !== "chat") return void jobs.set(kind + ":" + key, data);
      const pending = chats.get(key) ?? new Map<string, string>();
      pending.set(requestId, data);
      chats.set(key, pending);
    },
    finish(kind: string, key: string, requestId: string) {
      if (kind === "chat") chats.get(key)?.delete(requestId);
      else jobs.delete(kind + ":" + key);
    },
    readConversation(clip: string, id: string) {
      const raw = assets.get(conversationKey(clip, id));
      if (raw && id === GENERAL_MAIN_STREAM_ID) fullReads.push(raw.length);
      return raw ?? null;
    },
    readGeneralSegment(segmentId: string | null) {
      const row = general();
      if (!row) return null;
      const lastSegmentId = row.messages.at(-1)?.segmentId;
      const messages = row.messages.filter(item => item.segmentId === (segmentId ?? lastSegmentId));
      return JSON.stringify({ ...row, messages, lastSegmentId, messageCount: row.messages.length });
    },
    readGeneralMessages: (json: string) => JSON.stringify(queryMessages(JSON.parse(json))),
    readGeneralSummary: (id: string) => assets.get("generalSummary:" + id) ?? null,
    readGeneralIndex(keys: string) {
      const requested: string[] = JSON.parse(keys);
      return JSON.stringify(Object.fromEntries(requested.map(key => [key, generalIndex.get(key)])));
    },
    repairGeneralIndex(json: string) {
      const sequences: number[] = JSON.parse(json);
      if (!sequences.length) generalIndex.clear();
      for (const item of entries(general())) {
        if (!sequences.length || sequences.includes(item.seq)) dirty.set(item.seq, item);
      }
      token++;
      return "true";
    },
    prepareGeneralIndex() {
      return JSON.stringify({ token, changes: [...dirty.values()].slice(-100) });
    },
    writeGeneralIndex(json: string, expected: number) {
      if (token !== expected) return "stale";
      const changes: Record<string, string | null> = JSON.parse(json);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) generalIndex.delete(key);
        else generalIndex.set(key, value);
      }
      for (const seq of [...dirty.keys()].slice(-100)) dirty.delete(seq);
      token++;
      return "true";
    },
    appendGeneralTurn(data: string, task: string, replace: string | null, summaries: string | null) {
      const row: OrdinaryConversation = JSON.parse(data);
      const messages = appendGeneralTurnMessages(general()?.messages ?? [], row.messages, replace ? { replaceMessageId: replace } : {});
      return bindings.saveConversation("general", JSON.stringify({ ...row, messages }), task, summaries);
    },
    saveConversation(clip: string, data: string, _task: string | null, summaries: string | null) {
      const row: OrdinaryConversation = JSON.parse(data);
      if (row.id === GENERAL_MAIN_STREAM_ID) {
        const before = entries(general());
        const next = entries(row);
        for (const item of before.slice(next.length)) {
          dirty.set(item.seq, { id: item.id, seq: item.seq, segmentPosition: item.segmentPosition });
        }
        for (const item of next) {
          if (JSON.stringify(before[item.seq - 1]) !== JSON.stringify(item)) dirty.set(item.seq, item);
        }
        token++;
      }
      assets.set(conversationKey(clip, row.id), data);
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
      const count = segmentId ? general()?.messages.filter(item => item.segmentId === segmentId).length : row?.messages.length;
      if (!row || row.updatedAt !== saved.updatedAt || count !== saved.count ||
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
  return { local, config, speech, activeClips, assets, cache, readings, generalIndex, fullReads };
}
