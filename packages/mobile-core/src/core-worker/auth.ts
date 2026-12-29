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
import { extractWbiKeysFromNavPayload, signWbiUrl, type WbiKeys } from "@biliscript/core/bilibili/wbi";
import type { AndroidHttpPort } from "./http";

export { deriveWbiMixinKey, extractWbiKeySegment, md5Hex, signWbiUrl, type WbiKeys } from "@biliscript/core/bilibili/wbi";

const WBI_CACHE_TTL_MS = 30 * 60 * 1000;
export const ANDROID_LOGIN_REQUIRED_ERROR = "当前未登录 B 站，请先登录账号后重试。";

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
