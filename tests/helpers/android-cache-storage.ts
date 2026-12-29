import { onTestFinished, vi } from "vitest";
import type { CacheEntryMetadata } from "@biliscript/core/ports/storage";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

export function workerTasks() {
  const jobs = new Map<string, string>();
  return {
    saveConversation(this: { write(scope: string, data: string): void }, key: string, json: string) {
      this.write("user-asset", JSON.stringify([{ key, json }]));
      return "[]";
    },
    pending: (kind: string, key: string) => jobs.get(kind + ":" + key),
    stage: (kind: string, key: string, data: string) => { jobs.set(kind + ":" + key, data); },
    finish: (kind: string, key: string) => { jobs.delete(kind + ":" + key); }
  };
}

export function createTestCacheStorage() {
  type Row = CacheEntryMetadata & { json: string };
  const rows = new Map<string, Row>();
  const remove = (keys: string) => (JSON.parse(keys) as string[]).forEach(key => rows.delete(key));
  vi.stubGlobal("__bsStorage", {
    ...workerTasks(),
    activeClips: () => "[]",
    metadata: () => JSON.stringify([...rows.values()]),
    totalBytes: () => [...rows.values()].reduce((sum, row) => sum + row.bytes, 0),
    read: (scope: string, key: string) => scope === "cache" ? rows.get(key)?.json : null,
    write(_scope: string, data: string) {
      (JSON.parse(data) as Row[]).forEach(row => rows.set(row.key, row));
    },
    remove: (_scope: string, keys: string) => remove(keys)
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  return createStoragePort();
}
