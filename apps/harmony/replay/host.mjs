// 只实现离线样本用到的宿主能力。所有数据按 JSVM 环境隔离。
const tables = new Map();
const holds = new Map();
let locks = 0;
let serial = 0;

function table(scope) {
  if (!tables.has(scope)) tables.set(scope, new Map());
  return tables.get(scope);
}

const storage = {
  lockCache() { locks++; },
  unlockCache() { locks--; },
  acquireClip(key) { holds.set(key, (holds.get(key) ?? 0) + 1); },
  releaseClip(key) {
    if (holds.get(key) === 1) holds.delete(key);
    else holds.set(key, holds.get(key) - 1);
  },
  activeClips: () => JSON.stringify([...holds.keys()]),
  keys: scope => JSON.stringify([...table(scope).keys()]),
  read: (scope, key) => table(scope).get(key)?.json ?? null,
  write(scope, rows, evicted) {
    this.remove(scope, evicted);
    for (const row of JSON.parse(rows)) table(scope).set(row.key, row);
    return null;
  },
  remove(scope, keys) {
    for (const key of JSON.parse(keys)) table(scope).delete(key);
    return null;
  },
  metadata: () => JSON.stringify([...table("cache").values()]),
  totalBytes: () => [...table("cache").values()].reduce((n, row) => n + row.bytes, 0),
  touch(key, time) { table("cache").get(key).lastUsedAtMs = time; }
};

// 固定样本只有合法 UTF-8。把跨块码点的尾部长度交还给 worker 的 TextDecoder。
function decode(bytes, _fatal, stream) {
  let end = bytes.length;
  if (stream && end) {
    let start = end - 1;
    while (start && (bytes[start] & 192) === 128) start--;
    const first = bytes[start];
    const length = first < 128 ? 1 : first < 224 ? 2 : first < 240 ? 3 : 4;
    if (start + length > end) end = start;
  }
  const escaped = Array.from(bytes.subarray(0, end), byte => "%" + byte.toString(16).padStart(2, "0"));
  return JSON.stringify([decodeURIComponent(escaped.join("")), bytes.length - end]);
}

function encode(text) {
  return Uint8Array.from(encodeURIComponent(text).replace(/%([a-f\d]{2})/gi,
    (_, hex) => String.fromCharCode(parseInt(hex, 16))), char => char.charCodeAt(0));
}

function url(input, base) {
  const absolute = input.startsWith("//") ? "https:" + input : input.startsWith("/") ? base.replace(/^(https?:\/\/[^/]+).*$/, "$1") + input : input;
  const parts = /^(https?:)\/\/([^/:?#]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(absolute);
  if (!parts) return null;
  const [, protocol, hostname, port = "", path, search = "", hash = ""] = parts;
  return JSON.stringify({ protocol, hostname, port, pathname: path || "/", search, hash, username: "", password: "" });
}

let due = -1;
let now = 0;
let wake;
let token = 0;

Object.assign(globalThis, {
  __bsStorage: storage,
  __winterEncode: encode,
  __winterDecode: decode,
  __winterUrl: url,
  __winterUuid: () => "00000000-0000-4000-8000-" + String(++serial).padStart(12, "0"),
  __winterNow: () => now,
  __winterSchedule(delay) {
    wake?.(false);
    wake = undefined;
    due = delay;
    return ++token;
  },
  __winterWait: id => new Promise(resolve => {
    if (id === token) wake = resolve;
    else resolve(false);
  })
});

export function advanceClock() {
  if (due < 0) return;
  now += due;
  if (wake) wake(true);
  else globalThis.__winterTick();
}

export function checkIdle() {
  if (locks || holds.size || due >= 0 || wake) throw new Error("host-resources");
}
