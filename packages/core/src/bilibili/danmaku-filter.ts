import { MAX_DANMAKU_EXCERPTS, MAX_DANMAKU_VARIANTS, rankDanmakuItems } from "../shared/danmaku-digest.js";
import type { DanmakuDigest, DanmakuDigestItem } from "../shared/video-dto.js";
import { createDanmakuDensity, type DanmakuCoverage } from "./danmaku-density.js";

export const DANMAKU_SEGMENT_DURATION_SEC = 360;
const MERGE_WINDOW_MS = 30_000;
export const DEFAULT_DANMAKU_UP_QUOTA = 30;
export const DEFAULT_DANMAKU_FEATURED_QUOTA = 50;

export interface RawDanmakuElem {
  progress: number;
  mode: number;
  midHash: string;
  content: string;
  likes: number;
}

export interface DanmakuSegmentPlan {
  totalSegments: number;
  segmentIndices: number[];
}

export interface FilterDanmakuOptions {
  coverage?: DanmakuCoverage;
  authorMid?: string;
  maxUpItems?: number;
  maxFeaturedItems?: number;
  sampledSegments?: number;
  totalSegments?: number;
}

const textDecoder = new TextDecoder("utf-8", { fatal: false });
const textEncoder = new TextEncoder();

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

const HEX_MID_HASH_RE = /^[0-9a-fA-F]{1,8}$/;
const HAS_MEANINGFUL_CHAR_RE = /[\p{Script=Han}a-zA-Z]/u;
const STRIP_PUNCT_AND_SPACE_RE = /[\s\p{P}\p{S}]+/gu;
const REPEATED_CHAR_RE = /^(.)\1+$/u;
const REPEATED_PAIR_RE = /^(.{1,2})\1{2,}$/u;

const WATER_WORDS = new Set<string>([
  "前方高能",
  "高能预警",
  "高能",
  "全程高能",
  "核能",
  "空降",
  "空降成功",
  "打卡",
  "签到",
  "来了",
  "我来了",
  "第一",
  "前排",
  "前排围观",
  "awsl",
  "哈哈",
  "哈哈哈",
  "哈哈哈哈",
  "笑死",
  "笑死我了",
  "好笑",
  "好耶",
  "牛逼",
  "牛批",
  "nb",
  "nice",
  "泪目",
  "泪目了",
  "破防了",
  "确实",
  "真实",
  "懂了",
  "学废了",
  "下次一定",
  "三连",
  "一键三连",
  "白嫖",
  "完结撒花",
  "撒花",
  "感谢up",
  "谢谢up",
  "up主辛苦了",
  "辛苦了",
  "好听",
  "好看",
  "太强了",
  "绝了",
  "离谱",
  "好家伙",
  "我测",
  "卧槽",
  "wc",
  "woc",
  "啊这",
  "就这",
  "逆天",
  "绷不住了",
  "冲冲冲",
  "加油",
  "支持",
  "爱了",
  "爱了爱了",
  "梦回",
  "爷青回",
  "名场面",
  "致敬",
  "排面",
  "好活",
  "整活",
  "烂活",
  "什么鬼",
  "太好了",
  "真不错",
  "不错",
  "厉害",
  "强啊",
  "牛啊",
  "神作",
  "经典",
  "常规操作",
  "基本操作",
  "梦幻联动",
  "双厨狂喜",
  "DNA动了",
  "dna动了"
]);

export function computeCrc32(input: string): number {
  const bytes = textEncoder.encode(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    const entry = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = (entry ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isUpDanmakuMidHash(midHash: string, authorMid: string): boolean {
  const normalizedMid = authorMid.trim();
  const normalizedHash = midHash.trim();
  if (!normalizedMid || !normalizedHash || !HEX_MID_HASH_RE.test(normalizedHash)) {
    return false;
  }
  const parsedHash = parseInt(normalizedHash, 16) >>> 0;
  return parsedHash === computeCrc32(normalizedMid);
}

export function planDanmakuSegments(durationSeconds: number): DanmakuSegmentPlan {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return { totalSegments: 0, segmentIndices: [1] };
  }
  const totalSegments = Math.ceil(durationSeconds / DANMAKU_SEGMENT_DURATION_SEC);
  return {
    totalSegments,
    segmentIndices: Array.from({ length: totalSegments }, (_, index) => index + 1)
  };
}

function readVarint(bytes: Uint8Array, start: number, end: number): [number, number] {
  let pos = start;
  let value = 0;
  let factor = 1;
  let count = 0;
  while (pos < end && count < 10) {
    const byte = bytes[pos++] ?? 0;
    if (count < 7) {
      value += (byte & 0x7f) * factor;
      factor *= 128;
    }
    count += 1;
    if ((byte & 0x80) === 0) {
      return [value, pos];
    }
  }
  return [value, end];
}

function skipWireField(bytes: Uint8Array, pos: number, end: number, wireType: number): number {
  switch (wireType) {
    case 0:
      return readVarint(bytes, pos, end)[1];
    case 1:
      return Math.min(end, pos + 8);
    case 2: {
      const [len, nextPos] = readVarint(bytes, pos, end);
      if (len < 0 || nextPos + len > end) {
        return end;
      }
      return nextPos + len;
    }
    case 5:
      return Math.min(end, pos + 4);
    default:
      return end;
  }
}

function decodeDanmakuElem(bytes: Uint8Array, start: number, end: number): RawDanmakuElem | null {
  let pos = start;
  let progress = 0;
  let mode = 0;
  let midHash = "";
  let content = "";
  let likes = 0;

  while (pos < end) {
    const [tag, afterTag] = readVarint(bytes, pos, end);
    if (afterTag <= pos || tag <= 0) {
      break;
    }
    pos = afterTag;
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;

    if (fieldNumber === 2 && wireType === 0) {
      const [val, nextPos] = readVarint(bytes, pos, end);
      progress = Math.max(0, Math.floor(val));
      pos = nextPos;
    } else if (fieldNumber === 3 && wireType === 0) {
      const [val, nextPos] = readVarint(bytes, pos, end);
      mode = Math.floor(val);
      pos = nextPos;
    } else if (fieldNumber === 6 && wireType === 2) {
      const [len, dataStart] = readVarint(bytes, pos, end);
      const dataEnd = Math.min(end, dataStart + Math.max(0, len));
      midHash = textDecoder.decode(bytes.subarray(dataStart, dataEnd));
      pos = dataEnd;
    } else if (fieldNumber === 7 && wireType === 2) {
      const [len, dataStart] = readVarint(bytes, pos, end);
      const dataEnd = Math.min(end, dataStart + Math.max(0, len));
      content = textDecoder.decode(bytes.subarray(dataStart, dataEnd));
      pos = dataEnd;
    } else if (fieldNumber === 15 && wireType === 0) {
      const [val, nextPos] = readVarint(bytes, pos, end);
      likes = val;
      pos = nextPos;
    } else {
      const nextPos = skipWireField(bytes, pos, end, wireType);
      if (nextPos <= pos) {
        break;
      }
      pos = nextPos;
    }
  }

  const trimmed = content.replace(/\s+/g, " ").trim();
  if (!trimmed) {
    return null;
  }
  return {
    progress,
    mode,
    midHash: midHash.trim(),
    content: trimmed,
    likes
  };
}

export function decodeDmSegMobileReply(bytes: Uint8Array): RawDanmakuElem[] {
  const elems: RawDanmakuElem[] = [];
  const end = bytes.length;
  let pos = 0;

  while (pos < end) {
    const [tag, afterTag] = readVarint(bytes, pos, end);
    if (afterTag <= pos || tag <= 0) {
      break;
    }
    pos = afterTag;
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;

    if (fieldNumber === 1 && wireType === 2) {
      const [len, dataStart] = readVarint(bytes, pos, end);
      if (len < 0 || dataStart + len > end) {
        break;
      }
      const dataEnd = dataStart + len;
      const elem = decodeDanmakuElem(bytes, dataStart, dataEnd);
      if (elem) {
        elems.push(elem);
      }
      pos = dataEnd;
    } else {
      const nextPos = skipWireField(bytes, pos, end, wireType);
      if (nextPos <= pos) {
        break;
      }
      pos = nextPos;
    }
  }

  return elems;
}

function normalizePunctuation(content: string): string {
  return content
    .replace(/(\p{Script=Han})[！!。.…~～]+$/u, "$1")
    .replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, "$1")
    .replace(/，/gu, ",")
    .replace(/？/gu, "?");
}

function buildSimilarityKey(content: string, isUp: boolean): string {
  const key = normalizePunctuation(content).replace(/(\p{Script=Han})\1{2,}/gu, "$1$1");
  return isUp ? key : key.replace(/^(?:这里|此处|这儿)的(?=\p{Script=Han}{6})/u, "这个");
}

function isLowSignalDanmaku(content: string): boolean {
  const compact = content.replace(STRIP_PUNCT_AND_SPACE_RE, "");
  if (compact.length <= 1) {
    return true;
  }
  if (!HAS_MEANINGFUL_CHAR_RE.test(compact)) {
    return true;
  }
  if (REPEATED_CHAR_RE.test(compact) || REPEATED_PAIR_RE.test(compact)) {
    return true;
  }
  const normalized = compact.toLowerCase();
  if (WATER_WORDS.has(normalized)) {
    return true;
  }
  return false;
}

interface DanmakuCluster extends DanmakuDigestItem {
  isUp: boolean;
  likes: number;
  maxSingleLikes: number;
  startMs: number;
}

function mergeDanmaku(cluster: DanmakuCluster, content: string, timeSec: number, likes: number): void {
  cluster.count++;
  cluster.likes += likes;
  const replace = likes > cluster.maxSingleLikes;
  const other = replace ? { timeSec: cluster.timeSec, content: cluster.content } : { timeSec, content };
  if (replace) {
    cluster.content = content;
    cluster.timeSec = timeSec;
    cluster.maxSingleLikes = likes;
  }
  if (other.content === cluster.content) return;
  const key = normalizePunctuation(other.content);
  const mainKey = normalizePunctuation(cluster.content);
  if (key === mainKey) return;
  const variants = cluster.variants ?? [];
  if (replace) {
    cluster.variants = [other, ...variants.filter(item => normalizePunctuation(item.content) !== mainKey)]
      .slice(0, MAX_DANMAKU_EXCERPTS);
  } else if (variants.length < MAX_DANMAKU_EXCERPTS && !variants.some(item => normalizePunctuation(item.content) === key)) {
    cluster.variants = [...variants, other];
  }
}

function selectByLikes(items: DanmakuCluster[], limit: number, group: "up" | "viewer"): DanmakuDigestItem[] {
  const selected = items.length > limit ? rankDanmakuItems(items, limit, group) : items;
  return selected
    .sort((a, b) => a.timeSec - b.timeSec)
    .map(({ timeSec, content, count, likes, isUp, variants }) => ({
      timeSec, content, count, likes, isUp, ...(variants ? { variants } : {})
    }));
}

export function filterDanmakuElems(
  elems: readonly RawDanmakuElem[],
  options: FilterDanmakuOptions = {}
): DanmakuDigest {
  const maxUpItems = Math.max(0, Math.floor(options.maxUpItems ?? DEFAULT_DANMAKU_UP_QUOTA));
  const maxFeaturedItems = Math.max(0, Math.floor(options.maxFeaturedItems ?? DEFAULT_DANMAKU_FEATURED_QUOTA));
  const authorMid = options.authorMid?.trim();
  const authorCrc32 = authorMid ? computeCrc32(authorMid) : null;
  const latest = new Map<string, DanmakuCluster>();
  const up: DanmakuCluster[] = [];
  const featured: DanmakuCluster[] = [];
  const density = options.coverage ? createDanmakuDensity(options.coverage, elems.length) : null;

  for (const elem of [...elems].sort((a, b) => a.progress - b.progress)) {
    const content = elem.content.replace(/\s+/g, " ").trim();
    if (!content) continue;
    const isUp = authorCrc32 !== null && HEX_MID_HASH_RE.test(elem.midHash) &&
      (parseInt(elem.midHash, 16) >>> 0) === authorCrc32;
    const timeSec = Math.floor(elem.progress / 1000);
    const normalized = buildSimilarityKey(content, isUp);
    if (!isUp) {
      density?.record(timeSec, normalized, elem.midHash);
      if (isLowSignalDanmaku(content)) continue;
    }
    const key = (isUp ? "up:" : "viewer:") + normalized;
    const existing = latest.get(key);
    if (existing && elem.progress - existing.startMs <= MERGE_WINDOW_MS) {
      mergeDanmaku(existing, content, timeSec, elem.likes);
      continue;
    }
    const cluster = {
      startMs: elem.progress, timeSec, content, count: 1, likes: elem.likes, maxSingleLikes: elem.likes, isUp
    };
    latest.set(key, cluster);
    (isUp ? up : featured).push(cluster);
  }

  const upItems = selectByLikes(up, maxUpItems, "up");
  const featuredItems = selectByLikes(featured.filter(item => item.likes > 0), maxFeaturedItems, "viewer");
  let remaining = MAX_DANMAKU_VARIANTS;
  for (const item of [...upItems, ...featuredItems]) {
    if (!item.variants) continue;
    if (!remaining) delete item.variants;
    else {
      item.variants = item.variants.slice(0, remaining);
      remaining -= item.variants.length;
    }
  }
  const hotspots = density?.select(featuredItems, featured);
  return {
    upItems,
    featuredItems,
    ...(hotspots?.length ? { hotspots } : {}),
    sampledSegments: Math.max(0, Math.floor(options.sampledSegments ?? 0)),
    totalSegments: Math.max(0, Math.floor(options.totalSegments ?? 0)),
    totalRawCount: elems.length
  };
}
