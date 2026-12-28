import { onTestFinished, vi } from "vitest";
import type { CacheEntryMetadata } from "@biliscript/core/ports/storage";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

export function createTestCacheStorage() {
  type Row = CacheEntryMetadata & { json: string };
  const rows = new Map<string, Row>();
  const remove = (keys: string) => (JSON.parse(keys) as string[]).forEach(key => rows.delete(key));
  vi.stubGlobal("__bsStorage", {
    lockCache() {},
    unlockCache() {},
    activeClips: () => "[]",
    metadata: () => JSON.stringify([...rows.values()]),
    totalBytes: () => [...rows.values()].reduce((sum, row) => sum + row.bytes, 0),
    read: (scope: string, key: string) => scope === "cache" ? rows.get(key)?.json : null,
    write(_scope: string, data: string, evicted: string) {
      (JSON.parse(data) as Row[]).forEach(row => rows.set(row.key, row));
      remove(evicted);
    },
    remove: (_scope: string, keys: string) => remove(keys)
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  return createStoragePort();
}
