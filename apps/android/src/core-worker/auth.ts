import {
  BILI_LOGIN_REQUIRED_ERROR,
  queryBiliCollections,
  queryBiliFolderPreview,
  type CollectionFolderKind,
  type CollectionsQueryResult
} from "@biliscript/core/bilibili/collections-api";
import {
  queryBiliWatchHistory,
  type BiliWatchHistoryPage,
  type BiliWatchHistoryQueryInput
} from "@biliscript/core/bilibili/history-api";
import { buildBiliJsonRequest, type JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import type { AndroidHttpPort } from "./http";

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
] as const;

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
] as const;

const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

const WBI_CACHE_TTL_MS = 30 * 60 * 1000;
const WBI_FILTER_RE = /[!'()*]/g;
const WBI_DEFAULT_DM_IMG_STR = "bm8gd2ViZ2";
const WBI_DEFAULT_DM_COVER_IMG_STR = "bm8gd2ViZ2wgZXh0ZW5zaW";
const WBI_DEFAULT_DM_IMG_LIST = "[]";
export const ANDROID_LOGIN_REQUIRED_ERROR = "当前未登录 B 站，请先登录账号后重试。";

export interface WbiKeys {
  imgKey: string;
  subKey: string;
  mixinKey: string;
  fetchedAtMs: number;
}

export interface AndroidBiliAccountProbe {
  isLogin: boolean;
  mid?: number;
  uname?: string;
  face?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function parseNumericInput(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

function parseNonNegativeInt(value: unknown): number | undefined {
  const num = parseNumericInput(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : undefined;
}

function parsePositiveInt(value: unknown): number | undefined {
  const num = parseNumericInput(value);
  return Number.isFinite(num) && num >= 1 ? Math.floor(num) : undefined;
}

function parseWatchHistoryQueryInput(raw?: Record<string, unknown>): BiliWatchHistoryQueryInput {
  if (!raw) return {};
  const input: BiliWatchHistoryQueryInput = {};
  const max = parseNonNegativeInt(raw.max);
  if (max !== undefined) input.max = max;
  const viewAt = parseNonNegativeInt(raw.viewAt ?? raw.view_at);
  if (viewAt !== undefined) input.viewAt = viewAt;
  const business = typeof raw.business === "string" ? raw.business.trim() : "";
  if (business) input.business = business;
  const pageSize = parsePositiveInt(raw.pageSize ?? raw.ps);
  if (pageSize !== undefined) input.pageSize = pageSize;
  const keyword = typeof raw.keyword === "string" ? raw.keyword.trim() : "";
  if (keyword) input.keyword = keyword;
  return input;
}

function toLittleEndianHex(word: number): string {
  let out = "";
  for (let shift = 0; shift < 32; shift += 8) {
    out += ((word >>> shift) & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const msgLen = bytes.length;
  const paddedLen = (((msgLen + 8) >>> 6) + 1) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[msgLen] = 0x80;

  const lowBits = (msgLen << 3) >>> 0;
  const highBits = (msgLen >>> 29) >>> 0;
  padded[paddedLen - 8] = lowBits & 0xff;
  padded[paddedLen - 7] = (lowBits >>> 8) & 0xff;
  padded[paddedLen - 6] = (lowBits >>> 16) & 0xff;
  padded[paddedLen - 5] = (lowBits >>> 24) & 0xff;
  padded[paddedLen - 4] = highBits & 0xff;
  padded[paddedLen - 3] = (highBits >>> 8) & 0xff;
  padded[paddedLen - 2] = (highBits >>> 16) & 0xff;
  padded[paddedLen - 1] = (highBits >>> 24) & 0xff;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const words = new Uint32Array(16);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      const idx = offset + j * 4;
      words[j] =
        ((padded[idx] ?? 0) |
          ((padded[idx + 1] ?? 0) << 8) |
          ((padded[idx + 2] ?? 0) << 16) |
          ((padded[idx + 3] ?? 0) << 24)) >>> 0;
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const k = MD5_K[i] ?? 0;
      const w = words[g] ?? 0;
      const shift = MD5_SHIFTS[i] ?? 0;
      const sum = (a + f + k + w) >>> 0;
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return toLittleEndianHex(a0) + toLittleEndianHex(b0) + toLittleEndianHex(c0) + toLittleEndianHex(d0);
}

export function extractWbiKeySegment(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
  const slash = withoutQuery.lastIndexOf("/");
  const fileName = slash >= 0 ? withoutQuery.slice(slash + 1) : withoutQuery;
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

export function deriveWbiMixinKey(imgKey: string, subKey: string): string {
  const combined = imgKey + subKey;
  let mixed = "";
  for (const index of MIXIN_KEY_ENC_TAB) {
    const ch = combined[index];
    if (ch !== undefined) mixed += ch;
  }
  return mixed.slice(0, 32);
}

export function signWbiUrl(
  rawUrl: string,
  keys: Pick<WbiKeys, "mixinKey">,
  nowMs: number = Date.now()
): string {
  if (!keys.mixinKey) return rawUrl;
  const target = new URL(rawUrl);
  const params = new Map<string, string>();
  target.searchParams.forEach((value, key) => {
    if (key !== "w_rid" && key !== "wts") {
      params.set(key, value);
    }
  });
  if (!params.has("dm_img_str")) params.set("dm_img_str", WBI_DEFAULT_DM_IMG_STR);
  if (!params.has("dm_cover_img_str")) params.set("dm_cover_img_str", WBI_DEFAULT_DM_COVER_IMG_STR);
  if (!params.has("dm_img_list")) params.set("dm_img_list", WBI_DEFAULT_DM_IMG_LIST);
  params.set("wts", String(Math.floor(nowMs / 1000)));
  const sortedKeys = [...params.keys()].sort();
  const query = sortedKeys
    .map(key => {
      const sanitized = (params.get(key) ?? "").replace(WBI_FILTER_RE, "");
      return `${encodeURIComponent(key)}=${encodeURIComponent(sanitized)}`;
    })
    .join("&");
  const wRid = md5Hex(query + keys.mixinKey);
  const base = `${target.origin}${target.pathname}`;
  return `${base}?${query}&w_rid=${wRid}${target.hash}`;
}

function extractWbiKeysFromNavPayload(payload: unknown, nowMs: number): WbiKeys | null {
  const root = asRecord(payload);
  const data = asRecord(root?.data);
  const wbiImg = asRecord(data?.wbi_img);
  const imgUrl = typeof wbiImg?.img_url === "string" ? wbiImg.img_url : "";
  const subUrl = typeof wbiImg?.sub_url === "string" ? wbiImg.sub_url : "";
  const imgKey = extractWbiKeySegment(imgUrl);
  const subKey = extractWbiKeySegment(subUrl);
  if (!imgKey || !subKey) return null;
  const mixinKey = deriveWbiMixinKey(imgKey, subKey);
  if (mixinKey.length < 32) return null;
  return { imgKey, subKey, mixinKey, fetchedAtMs: nowMs };
}

function createBiliJsonTransport(http: AndroidHttpPort, referrer = "https://www.bilibili.com/"): JsonTransport {
  return async (url: string) => {
    const target = new URL(url);
    if (!/(^|\.)(?:bilibili|hdslb)\.com$/i.test(target.hostname)) {
      throw new Error("请求地址不属于 B 站官方域名。");
    }
    const response = await http.request({ ...buildBiliJsonRequest(url), referrer });
    if (response.ok) return response.json();
    await response.cancel();
    throw new Error(`B 站请求失败，HTTP ${response.status}`);
  };
}

export function createBiliAuthService(
  http: AndroidHttpPort,
  nowMs: () => number = Date.now
) {
  let cachedWbi: WbiKeys | null = null;
  const transport = createBiliJsonTransport(http);

  function clearWbiCache() {
    cachedWbi = null;
  }

  async function fetchWbiKeys(force = false): Promise<WbiKeys | null> {
    const current = nowMs();
    if (!force && cachedWbi && current - cachedWbi.fetchedAtMs < WBI_CACHE_TTL_MS) {
      return cachedWbi;
    }
    try {
      const payload = await transport("https://api.bilibili.com/x/web-interface/nav");
      const parsed = extractWbiKeysFromNavPayload(payload, current);
      if (parsed) {
        cachedWbi = parsed;
      }
      return parsed;
    } catch {
      return cachedWbi;
    }
  }

  async function signUrl(rawUrl: string, timestampMs?: number): Promise<string> {
    const keys = await fetchWbiKeys();
    if (!keys) return rawUrl;
    return signWbiUrl(rawUrl, keys, timestampMs ?? nowMs());
  }

  async function probeAccount(): Promise<AndroidBiliAccountProbe> {
    try {
      const payload = await transport("https://api.bilibili.com/x/web-interface/nav");
      const parsedWbi = extractWbiKeysFromNavPayload(payload, nowMs());
      if (parsedWbi) {
        cachedWbi = parsedWbi;
      }
      const root = asRecord(payload);
      const data = root && Number(root.code) === 0 ? asRecord(root.data) : null;
      const midNum = Number(data?.mid);
      const mid = Number.isFinite(midNum) && midNum > 0 ? Math.floor(midNum) : undefined;
      if (data?.isLogin === true && mid) {
        const uname = String(data.uname ?? "").trim();
        const face = typeof data.face === "string" ? data.face.trim() : "";
        return {
          isLogin: true,
          mid,
          ...(uname ? { uname } : {}),
          ...(face ? { face } : {})
        };
      }
      return { isLogin: false };
    } catch {
      return { isLogin: false };
    }
  }

  async function queryPersonalLibrary(
    rawInput: Record<string, unknown> = {}
  ): Promise<CollectionsQueryResult> {
    try {
      return await queryBiliCollections(transport, rawInput);
    } catch (error) {
      if (error instanceof Error && error.message === BILI_LOGIN_REQUIRED_ERROR) {
        throw new Error(ANDROID_LOGIN_REQUIRED_ERROR);
      }
      throw error;
    }
  }

  async function queryWatchHistory(
    rawInput: Record<string, unknown> = {}
  ): Promise<BiliWatchHistoryPage> {
    try {
      return await queryBiliWatchHistory(transport, parseWatchHistoryQueryInput(rawInput));
    } catch (error) {
      if (error instanceof Error && error.message === BILI_LOGIN_REQUIRED_ERROR) {
        throw new Error(ANDROID_LOGIN_REQUIRED_ERROR);
      }
      throw error;
    }
  }

  return {
    clearWbiCache,
    fetchWbiKeys,
    signUrl,
    probeAccount,
    queryPersonalLibrary,
    queryFolderPreview: (id: string, kind: CollectionFolderKind) => queryBiliFolderPreview(transport, id, kind),
    queryWatchHistory
  };
}

export type BiliAuthService = ReturnType<typeof createBiliAuthService>;
