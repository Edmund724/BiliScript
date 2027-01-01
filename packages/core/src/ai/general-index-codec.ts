export const PAGE_SIZE = 64;

export class DamagedIndex extends Error {}

export interface Location {
  seq: number;
  msgId: string;
  role: "user" | "assistant";
  segmentId: string;
  segmentPosition: number;
  createdAt: number;
  pageTitle: string;
  pageOrigin: string;
  docLen: number;
}

export interface Reverse extends Location {
  terms: [term: string, tf: number][];
}

export type Posting = [term: string, seq: number, tf: number];

export function parseIndexValue(raw: string | undefined): unknown {
  if (raw === undefined) throw new DamagedIndex("历史索引记录缺失。");
  try {
    return JSON.parse(raw);
  } catch {
    throw new DamagedIndex("历史索引记录损坏。");
  }
}

function fields(row: Location) {
  return [row.seq, row.msgId, row.role === "user" ? 0 : 1, row.segmentId, row.segmentPosition,
    row.createdAt, row.pageTitle, row.pageOrigin];
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function decodeLocation(value: unknown[], docLen: unknown): Location {
  const [seq, msgId, role, segmentId, segmentPosition, createdAt, pageTitle, pageOrigin] = value;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || typeof msgId !== "string" || !msgId ||
      (role !== 0 && role !== 1) || typeof segmentId !== "string" ||
      typeof segmentPosition !== "number" || !Number.isSafeInteger(segmentPosition) || segmentPosition < 0 ||
      typeof createdAt !== "number" || !Number.isFinite(createdAt) ||
      typeof pageTitle !== "string" || typeof pageOrigin !== "string" || !isPositive(docLen)) {
    throw new DamagedIndex("历史索引消息位置无效。");
  }
  return { seq, msgId, role: role === 0 ? "user" : "assistant", segmentId, segmentPosition,
    createdAt, pageTitle, pageOrigin, docLen };
}

export function encodeReverse(value: Reverse): string {
  const terms: (string | number)[] = [];
  for (const [term, tf] of value.terms) {
    terms.push(term);
    if (tf !== 1) terms.push(tf);
  }
  return JSON.stringify([[...fields(value), value.docLen], terms]);
}

export function loadReverse(raw: string | undefined): Reverse {
  const row = parseIndexValue(raw);
  if (!Array.isArray(row) || row.length !== 2 || !Array.isArray(row[0]) ||
      row[0].length !== 9 || !Array.isArray(row[1])) throw new DamagedIndex();
  const entries: unknown[] = row[1];
  const terms: Reverse["terms"] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const term = entries[i];
    if (typeof term !== "string" || !term || seen.has(term)) throw new DamagedIndex("历史索引词项无效。");
    seen.add(term);
    const tf = typeof entries[i + 1] === "number" ? entries[++i] : 1;
    if (!isPositive(tf)) throw new DamagedIndex("历史索引消息词频无效。");
    terms.push([term, tf]);
  }
  return { ...decodeLocation(row[0], row[0][8]), terms };
}

export function encodeLocations(rows: Location[]): string {
  return JSON.stringify(rows.map(fields));
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const sextet = new Uint8Array(128).fill(255);
for (let i = 0; i < ALPHABET.length; i++) sextet[ALPHABET.charCodeAt(i)] = i;

function base64(bytes: Uint8Array): string {
  let result = "";
  let bits = 0;
  let held = 0;
  for (const byte of bytes) {
    bits = (bits << 8) | byte;
    held += 8;
    while (held >= 6) {
      held -= 6;
      result += ALPHABET.charAt((bits >>> held) & 63);
    }
  }
  if (held) result += ALPHABET.charAt((bits << (6 - held)) & 63) + (held === 2 ? "==" : "=");
  return result;
}

function binary(raw: string | undefined): DataView {
  if (!raw || raw.length % 4) throw new DamagedIndex();
  const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  const end = raw.length - padding;
  const bytes = new Uint8Array(raw.length / 4 * 3 - padding);
  let offset = 0;
  for (let i = 0; i < end; i += 4) {
    const a = sextet[raw.charCodeAt(i)] ?? 255;
    const b = sextet[raw.charCodeAt(i + 1)] ?? 255;
    const c = i + 2 < end ? sextet[raw.charCodeAt(i + 2)] ?? 255 : 0;
    const d = i + 3 < end ? sextet[raw.charCodeAt(i + 3)] ?? 255 : 0;
    if ((a | b | c | d) > 63 || (i + 2 === end && (b & 15)) || (i + 3 === end && (c & 3))) {
      throw new DamagedIndex();
    }
    bytes[offset++] = (a << 2) | (b >>> 4);
    if (i + 2 < end) bytes[offset++] = (b << 4) | (c >>> 2);
    if (i + 3 < end) bytes[offset++] = (c << 6) | d;
  }
  return new DataView(bytes.buffer);
}

export function encodeLengths(rows: Location[], block: number): string {
  const values = new DataView(new ArrayBuffer(PAGE_SIZE * 8));
  let size = 0;
  for (const { seq, docLen } of rows) {
    const offset = seq - block * PAGE_SIZE - 1;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= PAGE_SIZE || values.getFloat64(offset * 8, true) ||
        !Number.isFinite(docLen) || docLen < 1) throw new DamagedIndex();
    values.setFloat64(offset * 8, docLen, true);
    size = Math.max(size, offset + 1);
  }
  return base64(new Uint8Array(values.buffer, 0, size * 8));
}

export function lengths(raw: string | undefined): number[] {
  const data = binary(raw);
  if (data.byteLength % 8 || data.byteLength > PAGE_SIZE * 8) throw new DamagedIndex();
  const values: number[] = [];
  for (let i = 0; i < data.byteLength; i += 8) {
    const length = data.getFloat64(i, true);
    if (length !== 0 && (!Number.isFinite(length) || length < 1)) throw new DamagedIndex();
    values.push(length);
  }
  if (values[values.length - 1] === 0) throw new DamagedIndex();
  return values;
}

export function locations(raw: string | undefined, block: number, docLengths: number[]): Location[] {
  const rows = parseIndexValue(raw);
  if (!Array.isArray(rows) || !rows.length || rows.length !== docLengths.filter(Boolean).length) throw new DamagedIndex();
  const sequences = new Set<number>();
  const ids = new Set<string>();
  return rows.map(value => {
    if (!Array.isArray(value) || value.length !== 8 || !Number.isSafeInteger(value[0])) throw new DamagedIndex();
    const row = decodeLocation(value, docLengths[value[0] - block * PAGE_SIZE - 1]);
    if (sequences.has(row.seq) || ids.has(row.msgId)) {
      throw new DamagedIndex("历史索引消息不属于当前块或重复。");
    }
    sequences.add(row.seq);
    ids.add(row.msgId);
    return row;
  });
}

function writeUint(bytes: number[], value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new DamagedIndex();
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value = Math.floor(value / 128);
  }
  bytes.push(value);
}

export function encodePostings(rows: Posting[], block: number): string {
  const groups = new Map<string, Posting[]>();
  for (const row of rows) {
    const group = groups.get(row[0]);
    if (group) group.push(row);
    else groups.set(row[0], [row]);
  }
  const bytes: number[] = [];
  let fraction: DataView | undefined;
  for (const [term, group] of groups) {
    const bigram = term.length === 5 && term.startsWith("bg:");
    if (bigram) bytes.push(0);
    else writeUint(bytes, term.length);
    for (let i = bigram ? 3 : 0; i < term.length; i++) {
      const code = term.charCodeAt(i);
      bytes.push(code & 255, code >>> 8);
    }
    bytes.push(group.length);
    let previous = block * PAGE_SIZE;
    group.sort((a, b) => a[1] - b[1]);
    for (const [, seq, tf] of group) {
      if (!Number.isSafeInteger(seq) || seq <= previous || seq > (block + 1) * PAGE_SIZE) throw new DamagedIndex();
      const delta = seq - previous;
      previous = seq;
      if (tf === 1 || tf === 0.45 || (tf === 0.9 && delta < PAGE_SIZE)) {
        bytes.push(delta + PAGE_SIZE * (tf === 1 ? 1 : tf === 0.45 ? 2 : 3));
        continue;
      }
      bytes.push(delta);
      if (Number.isInteger(tf)) {
        writeUint(bytes, tf);
      } else {
        if (!isPositive(tf)) throw new DamagedIndex();
        fraction ??= new DataView(new ArrayBuffer(8));
        fraction.setFloat64(0, tf, true);
        bytes.push(0);
        for (let i = 0; i < 8; i++) bytes.push(fraction.getUint8(i));
      }
    }
  }
  return base64(new Uint8Array(bytes));
}

export type PostingGroup = [term: string, ...pairs: number[]];

export function postingGroups(raw: string | undefined): PostingGroup[] {
  const data = binary(raw);
  let cursor = 0;
  function readUint() {
    let value = 0;
    let scale = 1;
    while (cursor < data.byteLength && scale <= Number.MAX_SAFE_INTEGER) {
      const byte = data.getUint8(cursor++);
      value += (byte & 127) * scale;
      if (byte < 128) {
        if ((scale > 1 && byte === 0) || !Number.isSafeInteger(value)) throw new DamagedIndex();
        return value;
      }
      scale *= 128;
    }
    throw new DamagedIndex();
  }
  const groups: PostingGroup[] = [];
  let seen: Set<string> | undefined;
  while (cursor < data.byteLength) {
    const size = readUint();
    const end = cursor + (size || 2) * 2;
    if (end >= data.byteLength) throw new DamagedIndex();
    let term = size ? "" : "bg:";
    for (; cursor < end; cursor += 2) term += String.fromCharCode(data.getUint16(cursor, true));
    const count = data.getUint8(cursor++);
    if (!count || count > PAGE_SIZE) throw new DamagedIndex();
    const group: PostingGroup = [term];
    let seq = 0;
    for (let i = 0; i < count; i++) {
      if (cursor >= data.byteLength) throw new DamagedIndex();
      const entry = data.getUint8(cursor++) - 1;
      const delta = (entry & 63) + 1;
      seq += delta;
      if (entry < 0 || seq > PAGE_SIZE) throw new DamagedIndex();
      const tag = entry >>> 6;
      let tf = tag === 0 ? readUint() : tag === 1 ? 1 : tag === 2 ? 0.45 : 0.9;
      if (!tf) {
        if (cursor + 8 > data.byteLength) throw new DamagedIndex();
        tf = data.getFloat64(cursor, true);
        cursor += 8;
        if (!isPositive(tf) || Number.isInteger(tf)) throw new DamagedIndex();
      }
      group.push(delta, tf);
    }
    if (cursor < data.byteLength || seen) {
      seen ??= new Set();
      if (seen.has(term)) throw new DamagedIndex();
      seen.add(term);
    }
    groups.push(group);
  }
  return groups;
}

export function visitPostings(group: PostingGroup, visit: (offset: number, tf: number) => void) {
  let offset = -1;
  for (let i = 1; i < group.length; i += 2) {
    const delta = group[i];
    const tf = group[i + 1];
    if (typeof delta !== "number" || typeof tf !== "number") throw new DamagedIndex();
    offset += delta;
    visit(offset, tf);
  }
}

export function postings(raw: string | undefined, block: number): Posting[] {
  const rows: Posting[] = [];
  for (const group of postingGroups(raw)) {
    visitPostings(group, (offset, tf) => rows.push([group[0], block * PAGE_SIZE + offset + 1, tf]));
  }
  return rows;
}
