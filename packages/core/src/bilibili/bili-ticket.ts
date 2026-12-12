import type { HttpCredentialsMode, HttpStreamPort } from "../ports/http-stream.js";
import { BILI_DEFAULT_REFERRER } from "./gateway-core.js";

export const BILI_TICKET_HMAC_KEY = "XgwSnGZ1p" as const;
export const BILI_TICKET_KEY_ID = "ec02" as const;
export const BILI_TICKET_ENDPOINT =
  "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket" as const;
export const DEFAULT_BILI_TICKET_TTL_SEC = 259200;
export const DEFAULT_BILI_TICKET_RENEW_BEFORE_MS = 6 * 60 * 60 * 1000;

export interface BiliTicketNav {
  readonly img?: string;
  readonly sub?: string;
}

export interface BiliTicketRecord {
  readonly ticket: string;
  readonly createdAtSec: number;
  readonly ttlSec: number;
  readonly expiresAtMs: number;
  readonly nav?: BiliTicketNav;
}

export interface BuildGenWebTicketUrlInput {
  readonly unixSeconds: number;
  readonly hexsign: string;
  readonly keyId?: string;
  readonly csrf?: string;
  readonly endpoint?: string;
}

export interface FetchBiliTicketOptions {
  readonly http: HttpStreamPort;
  readonly csrf?: string;
  readonly nowMs?: () => number;
  readonly signal?: AbortSignal;
  readonly credentials?: HttpCredentialsMode;
  readonly hmacKey?: string;
  readonly keyId?: string;
  readonly endpoint?: string;
}

export interface BiliTicketProviderOptions {
  readonly http: HttpStreamPort;
  readonly csrf?: string | (() => string | undefined | Promise<string | undefined>);
  readonly nowMs?: () => number;
  readonly renewBeforeMs?: number;
  readonly credentials?: HttpCredentialsMode;
  readonly hmacKey?: string;
  readonly keyId?: string;
  readonly endpoint?: string;
}

export interface BiliTicketGetOptions {
  readonly forceRefresh?: boolean;
  readonly signal?: AbortSignal;
}

export interface BiliTicketProvider {
  getTicket(options?: BiliTicketGetOptions): Promise<BiliTicketRecord>;
  getCookieHeader(options?: BiliTicketGetOptions): Promise<string>;
  peek(): BiliTicketRecord | null;
  invalidate(): void;
}

const textEncoder = new TextEncoder();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function utf8ToBuffer(text: string): ArrayBuffer {
  const encoded = textEncoder.encode(text);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  return copy.buffer;
}

function bytesToLowerHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function normalizeUnixSeconds(unixSeconds: number): number {
  if (!Number.isFinite(unixSeconds) || unixSeconds < 0) {
    throw new Error("bili_ticket 时间戳必须是有效的非负整数秒");
  }
  return Math.floor(unixSeconds);
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export async function computeBiliTicketHexSign(
  unixSeconds: number,
  hmacKey: string = BILI_TICKET_HMAC_KEY
): Promise<string> {
  const ts = normalizeUnixSeconds(unixSeconds);
  const key = await crypto.subtle.importKey(
    "raw",
    utf8ToBuffer(hmacKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, utf8ToBuffer(`ts${ts}`));
  return bytesToLowerHex(signature);
}

export function buildGenWebTicketUrl({
  unixSeconds,
  hexsign,
  keyId = BILI_TICKET_KEY_ID,
  csrf,
  endpoint = BILI_TICKET_ENDPOINT
}: BuildGenWebTicketUrlInput): string {
  const ts = normalizeUnixSeconds(unixSeconds);
  const cleanCsrf = typeof csrf === "string" ? csrf.trim() : "";
  const queryParts = [
    `key_id=${encodeURIComponent(keyId)}`,
    `hexsign=${encodeURIComponent(hexsign)}`,
    `context[ts]=${encodeURIComponent(String(ts))}`
  ];
  if (cleanCsrf) {
    queryParts.push(`csrf=${encodeURIComponent(cleanCsrf)}`);
  }
  return `${endpoint}?${queryParts.join("&")}`;
}

export function parseBiliTicketResponse(
  payload: unknown,
  fallbackCreatedAtSec: number
): BiliTicketRecord {
  if (!isPlainRecord(payload)) {
    throw new Error("GenWebTicket 响应格式无效");
  }
  const code = Number(payload.code);
  if (!Number.isFinite(code) || code !== 0) {
    const message = typeof payload.message === "string" ? payload.message.trim() : "";
    throw new Error(message ? `GenWebTicket 失败（${code}）：${message}` : `GenWebTicket 失败（${code}）`);
  }
  const data = isPlainRecord(payload.data) ? payload.data : null;
  const ticket = typeof data?.ticket === "string" ? data.ticket.trim() : "";
  if (!ticket) {
    throw new Error("GenWebTicket 响应缺少 ticket");
  }
  const rawCreatedAt = Number(data?.created_at);
  const createdAtSec =
    Number.isFinite(rawCreatedAt) && rawCreatedAt > 0
      ? Math.floor(rawCreatedAt)
      : normalizeUnixSeconds(fallbackCreatedAtSec);
  const rawTtl = Number(data?.ttl);
  const ttlSec =
    Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : DEFAULT_BILI_TICKET_TTL_SEC;
  const expiresAtMs = (createdAtSec + ttlSec) * 1000;

  const rawNav = isPlainRecord(data?.nav) ? data.nav : null;
  const img = typeof rawNav?.img === "string" && rawNav.img.trim() ? rawNav.img.trim() : undefined;
  const sub = typeof rawNav?.sub === "string" && rawNav.sub.trim() ? rawNav.sub.trim() : undefined;
  const nav: BiliTicketNav | undefined =
    img || sub ? { ...(img ? { img } : {}), ...(sub ? { sub } : {}) } : undefined;

  return {
    ticket,
    createdAtSec,
    ttlSec,
    expiresAtMs,
    ...(nav ? { nav } : {})
  };
}

export async function fetchBiliTicket(options: FetchBiliTicketOptions): Promise<BiliTicketRecord> {
  const nowMs = options.nowMs ?? Date.now;
  const unixSeconds = normalizeUnixSeconds(Math.floor(nowMs() / 1000));
  const hexsign = await computeBiliTicketHexSign(unixSeconds, options.hmacKey ?? BILI_TICKET_HMAC_KEY);
  const url = buildGenWebTicketUrl({
    unixSeconds,
    hexsign,
    ...(options.keyId !== undefined ? { keyId: options.keyId } : {}),
    ...(options.csrf !== undefined ? { csrf: options.csrf } : {}),
    ...(options.endpoint !== undefined ? { endpoint: options.endpoint } : {})
  });
  const response = await options.http.request({
    url,
    method: "POST",
    headers: {
      Accept: "application/json, text/plain, */*"
    },
    referrer: BILI_DEFAULT_REFERRER,
    ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {})
  });
  if (!response.ok) {
    throw new Error(`GenWebTicket HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  return parseBiliTicketResponse(payload, unixSeconds);
}

export function createBiliTicketProvider(options: BiliTicketProviderOptions): BiliTicketProvider {
  const nowMs = options.nowMs ?? Date.now;
  const rawRenewBeforeMs = options.renewBeforeMs ?? DEFAULT_BILI_TICKET_RENEW_BEFORE_MS;
  const renewBeforeMs =
    Number.isFinite(rawRenewBeforeMs) && rawRenewBeforeMs >= 0 ? rawRenewBeforeMs : 0;

  let cached: BiliTicketRecord | null = null;
  let inFlight: { generation: number; promise: Promise<BiliTicketRecord> } | null = null;
  let generation = 0;

  const isFresh = (record: BiliTicketRecord): boolean => {
    const currentMs = nowMs();
    return currentMs < record.expiresAtMs - renewBeforeMs;
  };

  const resolveCsrf = async (): Promise<string | undefined> => {
    if (typeof options.csrf === "function") {
      return options.csrf();
    }
    return options.csrf;
  };

  const startRefresh = (): Promise<BiliTicketRecord> => {
    if (inFlight && inFlight.generation === generation) {
      return inFlight.promise;
    }
    const currentGen = generation;
    const promise = (async () => {
      const csrf = await resolveCsrf();
      const record = await fetchBiliTicket({
        http: options.http,
        ...(csrf !== undefined ? { csrf } : {}),
        nowMs,
        ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
        ...(options.hmacKey !== undefined ? { hmacKey: options.hmacKey } : {}),
        ...(options.keyId !== undefined ? { keyId: options.keyId } : {}),
        ...(options.endpoint !== undefined ? { endpoint: options.endpoint } : {})
      });
      if (generation === currentGen) {
        cached = record;
      }
      return record;
    })().finally(() => {
      if (inFlight?.promise === promise) {
        inFlight = null;
      }
    });
    inFlight = { generation: currentGen, promise };
    return promise;
  };

  return {
    async getTicket(getOptions: BiliTicketGetOptions = {}): Promise<BiliTicketRecord> {
      if (getOptions.signal?.aborted) {
        throw createAbortError(getOptions.signal);
      }
      if (!getOptions.forceRefresh && cached && isFresh(cached)) {
        return cached;
      }
      return raceWithSignal(startRefresh(), getOptions.signal);
    },

    async getCookieHeader(getOptions: BiliTicketGetOptions = {}): Promise<string> {
      const record = await this.getTicket(getOptions);
      return `bili_ticket=${record.ticket}`;
    },

    peek(): BiliTicketRecord | null {
      return cached;
    },

    invalidate(): void {
      generation += 1;
      cached = null;
      inFlight = null;
    }
  };
}
