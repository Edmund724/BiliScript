import type {
  AuthPort,
  AuthRequestHeadersOptions,
  AuthSite,
  AuthStateSnapshot
} from "@biliscript/core/ports/auth";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import {
  probeBiliAccountIdentity,
  type BiliAccountIdentity
} from "@biliscript/core/bilibili/account-probe";
import {
  createBiliTicketProvider,
  type BiliTicketProvider
} from "@biliscript/core/bilibili/bili-ticket";
import {
  BILI_DEFAULT_REFERRER,
  BILI_JSON_REQUEST_HEADERS,
  isBiliUrl
} from "@biliscript/core/bilibili/gateway-core";
import { createExtensionHttpStreamPort } from "./http-stream-port.js";

export const YOUTUBE_DEFAULT_REFERRER = "https://www.youtube.com/" as const;

const YOUTUBE_AUTH_COOKIE_RE = /(?:^|;\s*)(?:SAPISID|SID|__Secure-3PAPISID|LOGIN_INFO)=/;

export function isHttpsBiliUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return false;
    }
    return isBiliUrl(url);
  } catch {
    return false;
  }
}

export function isYouTubeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return hostname === "youtube.com" || hostname.endsWith(".youtube.com");
  } catch {
    return false;
  }
}

export interface ExtensionAuthPortOptions {
  readonly http?: HttpStreamPort;
  readonly biliTicketProvider?: BiliTicketProvider;
  readonly biliCsrf?: string | (() => string | undefined | Promise<string | undefined>);
  readonly probeBiliAccount?: (http: HttpStreamPort) => Promise<BiliAccountIdentity>;
  readonly probeYouTubeAuth?: (http: HttpStreamPort) => Promise<AuthStateSnapshot>;
  readonly readCookies?: (
    site: AuthSite,
    url: string
  ) => string | undefined | Promise<string | undefined>;
  readonly onClearAuth?: (site: AuthSite) => void | Promise<void>;
  readonly nowMs?: () => number;
  readonly bilibiliReferrer?: string;
  readonly youtubeReferrer?: string;
  readonly extraHeaders?: Partial<Record<AuthSite, Readonly<Record<string, string>>>>;
}

function mergeCookieHeader(baseCookie: string | undefined, ticketCookie: string | undefined): string {
  const parts: string[] = [];
  const rawBase = typeof baseCookie === "string" ? baseCookie.trim() : "";
  const hasTicket = typeof ticketCookie === "string" && ticketCookie.trim().length > 0;
  if (rawBase) {
    for (const segment of rawBase.split(";")) {
      const cleaned = segment.trim();
      if (!cleaned) {
        continue;
      }
      if (hasTicket && cleaned.startsWith("bili_ticket=")) {
        continue;
      }
      parts.push(cleaned);
    }
  }
  if (hasTicket) {
    parts.push(ticketCookie.trim());
  }
  return parts.join("; ");
}

export function createExtensionAuthPort(options: ExtensionAuthPortOptions = {}): AuthPort {
  const http =
    options.http ??
    createExtensionHttpStreamPort({
      cache: "no-store",
      referrerPolicy: "strict-origin-when-cross-origin",
      useHeadersObject: true
    });
  const nowMs = options.nowMs ?? Date.now;
  const bilibiliReferrer = options.bilibiliReferrer ?? BILI_DEFAULT_REFERRER;
  const youtubeReferrer = options.youtubeReferrer ?? YOUTUBE_DEFAULT_REFERRER;

  const ticketProvider: BiliTicketProvider =
    options.biliTicketProvider ??
    createBiliTicketProvider({
      http,
      credentials: "include",
      nowMs,
      ...(options.biliCsrf !== undefined ? { csrf: options.biliCsrf } : {})
    });

  async function getAuthState(site: AuthSite): Promise<AuthStateSnapshot> {
    switch (site) {
      case "bilibili": {
        try {
          const identity = options.probeBiliAccount
            ? await options.probeBiliAccount(http)
            : await probeBiliAccountIdentity(http);
          if (identity.isLogin) {
            return {
              site: "bilibili",
              status: "authenticated",
              ...(identity.mid !== undefined ? { accountId: String(identity.mid) } : {})
            };
          }
          const peeked = ticketProvider.peek();
          const hasValidTicket = peeked !== null && nowMs() < peeked.expiresAtMs;
          return {
            site: "bilibili",
            status: "anonymous",
            ...(hasValidTicket ? { expiresAtMs: peeked.expiresAtMs } : {})
          };
        } catch {
          return {
            site: "bilibili",
            status: "unavailable"
          };
        }
      }
      case "youtube": {
        if (options.probeYouTubeAuth) {
          try {
            return await options.probeYouTubeAuth(http);
          } catch {
            return {
              site: "youtube",
              status: "unavailable"
            };
          }
        }
        if (options.readCookies) {
          try {
            const cookie = await options.readCookies("youtube", youtubeReferrer);
            if (typeof cookie === "string" && YOUTUBE_AUTH_COOKIE_RE.test(cookie)) {
              return { site: "youtube", status: "authenticated" };
            }
            return { site: "youtube", status: "anonymous" };
          } catch {
            return { site: "youtube", status: "unavailable" };
          }
        }
        return {
          site: "youtube",
          status: "unavailable"
        };
      }
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  }

  async function getRequestHeaders(
    requestOptions: AuthRequestHeadersOptions
  ): Promise<Readonly<Record<string, string>>> {
    const url = typeof requestOptions.url === "string" ? requestOptions.url.trim() : "";
    switch (requestOptions.site) {
      case "bilibili": {
        if (!isHttpsBiliUrl(url)) {
          return {
            Accept: BILI_JSON_REQUEST_HEADERS.Accept ?? "application/json, text/plain, */*"
          };
        }
        const headers: Record<string, string> = {
          ...BILI_JSON_REQUEST_HEADERS,
          Referer: bilibiliReferrer
        };
        if (options.extraHeaders?.bilibili) {
          Object.assign(headers, options.extraHeaders.bilibili);
        }
        const baseCookie = options.readCookies
          ? await options.readCookies("bilibili", url)
          : undefined;
        let ticketCookie: string | undefined;
        if (requestOptions.includeAnonymousTicket) {
          ticketCookie = await ticketProvider.getCookieHeader({
            ...(requestOptions.forceRefresh !== undefined
              ? { forceRefresh: requestOptions.forceRefresh }
              : {})
          });
        }
        const mergedCookie = mergeCookieHeader(baseCookie, ticketCookie);
        if (mergedCookie) {
          headers.Cookie = mergedCookie;
        }
        return headers;
      }
      case "youtube": {
        if (!isYouTubeUrl(url)) {
          return {
            Accept: "application/json, text/plain, */*"
          };
        }
        const headers: Record<string, string> = {
          Accept: "application/json, text/plain, */*",
          Referer: youtubeReferrer
        };
        if (options.extraHeaders?.youtube) {
          Object.assign(headers, options.extraHeaders.youtube);
        }
        const cookie = options.readCookies
          ? await options.readCookies("youtube", url)
          : undefined;
        if (typeof cookie === "string" && cookie.trim()) {
          headers.Cookie = cookie.trim();
        }
        return headers;
      }
      default: {
        const _exhaustive: never = requestOptions.site;
        return _exhaustive;
      }
    }
  }

  async function refreshAnonymousTicket(site: AuthSite, force?: boolean): Promise<string | null> {
    switch (site) {
      case "bilibili": {
        const record = await ticketProvider.getTicket({
          forceRefresh: force ?? true
        });
        return record.ticket;
      }
      case "youtube":
        return null;
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  }

  async function clearAuth(site: AuthSite): Promise<void> {
    switch (site) {
      case "bilibili":
        ticketProvider.invalidate();
        await options.onClearAuth?.("bilibili");
        return;
      case "youtube":
        await options.onClearAuth?.("youtube");
        return;
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  }

  return {
    getAuthState,
    getRequestHeaders,
    refreshAnonymousTicket,
    clearAuth
  };
}
