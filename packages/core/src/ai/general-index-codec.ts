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

export function encodeLengths(rows: Location[], block: number): string {
  const values = new Array<number>(PAGE_SIZE).fill(0);
  let size = 0;
  for (const { seq, docLen } of rows) {
    const offset = seq - block * PAGE_SIZE - 1;
    if (values[offset] !== 0) throw new DamagedIndex("历史索引消息不属于当前块或重复。");
    values[offset] = docLen;
    size = Math.max(size, offset + 1);
  }
  values.length = size;
  return JSON.stringify(values);
}

export function lengths(raw: string | undefined): number[] {
  const values = parseIndexValue(raw);
  if (!Array.isArray(values) || !values.length || values.length > PAGE_SIZE ||
      values[values.length - 1] === 0) throw new DamagedIndex();
  for (const length of values) {
    if (length !== 0 && !(Number.isFinite(length) && length >= 1)) throw new DamagedIndex();
  }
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

export function encodePostings(rows: Posting[], block: number): string {
  const groups = new Map<string, Posting[]>();
  for (const row of rows) {
    const group = groups.get(row[0]);
    if (group) group.push(row);
    else groups.set(row[0], [row]);
  }
  const result: (string | number)[][] = [];
  for (const [term, group] of groups) {
    const packed: (string | number)[] = [term];
    let previous = block * PAGE_SIZE;
    group.sort((a, b) => a[1] - b[1]);
    for (const [, seq, tf] of group) {
      if (seq <= previous || seq > (block + 1) * PAGE_SIZE) throw new DamagedIndex("历史索引序号冲突。");
      packed.push(seq - previous, tf);
      previous = seq;
    }
    result.push(packed);
  }
  return JSON.stringify(result);
}

export type PostingGroup = [term: string, ...pairs: number[]];

export function postingGroups(raw: string | undefined): PostingGroup[] {
  const groups = parseIndexValue(raw);
  if (!Array.isArray(groups) || !groups.length) throw new DamagedIndex();
  const seen = groups.length > 1 ? new Set<string>() : undefined;
  for (const group of groups) {
    if (!Array.isArray(group) || group.length < 3 || group.length % 2 !== 1) throw new DamagedIndex();
    const term = group[0];
    if (typeof term !== "string" || !term || seen?.has(term)) throw new DamagedIndex();
    seen?.add(term);
    let seq = 0;
    for (let i = 1; i < group.length; i += 2) {
      const delta = group[i];
      const tf = group[i + 1];
      if (!Number.isSafeInteger(delta) || delta <= 0 || !isPositive(tf)) throw new DamagedIndex();
      seq += delta;
      if (seq > PAGE_SIZE) throw new DamagedIndex();
    }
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
