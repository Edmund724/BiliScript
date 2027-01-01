import { DamagedIndex } from "./general-index-codec.js";
import { pageKey, type Header } from "./general-index-directory.js";
import type { GeneralIndexStore } from "./general-history-port.js";

const GROUP_SIZE = 16;

export function groupOf(block: number) {
  return Math.floor(block / GROUP_SIZE);
}

function physicalKey(key: string, tail: number) {
  if (!key.startsWith("l:") && !key.startsWith("p:")) return;
  const end = key.indexOf(":", 2);
  const block = Number(end < 0 ? key.slice(2) : key.slice(2, end));
  const group = groupOf(block);
  if (group >= tail) return;
  return {
    name: (end < 0 ? "L:" : "P:") + group + (end < 0 ? "" : key.slice(end)),
    slot: block % GROUP_SIZE
  };
}

function unpack(raw: string | undefined) {
  if (raw === undefined) return [];
  const rows = raw.split("\n");
  if (rows.length > GROUP_SIZE || !rows[rows.length - 1]) throw new DamagedIndex();
  return rows;
}

export function indexPages(store: Pick<GeneralIndexStore, "read">, tail: number) {
  let cached = new Map<string, string[]>();

  async function read(keys: Iterable<string>) {
    const needed = new Set<string>();
    const slots = new Map<string, { name: string; slot: number }>();
    for (const key of keys) {
      const address = physicalKey(key, tail);
      if (!address) {
        needed.add(key);
        continue;
      }
      slots.set(key, address);
      if (!cached.has(address.name)) needed.add(address.name);
    }
    const raw = needed.size ? await store.read([...needed]) : {};
    const current = new Map<string, string[]>();
    for (const [key, { name, slot }] of slots) {
      let rows = current.get(name);
      if (!rows) {
        rows = cached.get(name) ?? unpack(raw[name]);
        current.set(name, rows);
      }
      const value = rows[slot];
      if (value) raw[key] = value;
    }
    cached = current;
    return raw;
  }

  function pack(writes: Record<string, string | null>, nextTail: number) {
    const modified = new Map<string, string[]>();
    for (const key of Object.keys(writes)) {
      const address = physicalKey(key, nextTail);
      if (!address) continue;
      const { name, slot } = address;
      const rows = modified.get(name) ?? cached.get(name) ?? [];
      rows[slot] = writes[key] ?? "";
      modified.set(name, rows);
      if (physicalKey(key, tail)) delete writes[key];
      else writes[key] = null;
    }
    for (const [name, rows] of modified) {
      while (rows.length && !rows[rows.length - 1]) rows.pop();
      writes[name] = rows.length ? rows.join("\n") : null;
    }
  }
  return { read, pack };
}

export function sealKeys(meta: Header) {
  const keys: string[] = [];
  for (const [block, shards] of Object.entries(meta.open)) {
    keys.push("l:" + block);
    for (const shard of shards) keys.push(pageKey(Number(block), shard));
  }
  return keys;
}
