import { state } from "@biliscript/reader/state/page-state";
import { avToBvid, parseBiliUrlTarget } from "../bilibili/video-id-shared.js";
import { detectSiteFromUrl } from "@biliscript/reader/shared/site";

const AUTO_OPEN_SUPPRESSION_SLOT_KEY = "__BILISCRIPT_AUTO_OPEN_SUPPRESSION__";
const BILI_COLLECTION_PARAM_KEYS = ["season_id", "sid", "list_id", "collection_id", "business_id"] as const;
const BILI_BVID_RE = /^BV[0-9A-Za-z]+$/;
const BILI_HREF_BVID_RE = /\/video\/(BV[0-9A-Za-z]+)/;
const POS_INT_RE = /^[1-9]\d*$/;

interface AutoOpenSuppressionSlot {
  keys: Set<string> | null;
}

declare global {
  var __BILISCRIPT_AUTO_OPEN_SUPPRESSION__: AutoOpenSuppressionSlot | undefined;
}

function getAutoOpenSuppressionSlot(): AutoOpenSuppressionSlot {
  return (globalThis[AUTO_OPEN_SUPPRESSION_SLOT_KEY] ??= { keys: null });
}

function extractAutoOpenContextKeys(
  url: string,
  mode: "remember" | "match",
  clipHint?: { contentKind?: string; seasonId?: string }
): Set<string> {
  const keys = new Set<string>();
  let parsed: URL;
  try {
    parsed = new URL(String(url || ""));
  } catch {
    return keys;
  }
  const sp = parsed.searchParams;
  if (detectSiteFromUrl(url) === "youtube") {
    const listId = (sp.get("list") || "").trim();
    if (listId) keys.add(`yt:${listId}`);
    return keys;
  }
  if (parsed.hostname !== "www.bilibili.com") return keys;

  const listMatch = parsed.pathname.match(/^\/(medialist\/play|list)\/([^/]+)/);
  if (listMatch?.[1] && listMatch[2]) {
    const prefix = listMatch[1] === "list" ? "l" : "m";
    const extraKeys =
      prefix === "m"
        ? ["business", "business_id", "sid", "season_id"]
        : ["sid", "season_id", "business_id"];
    const extra = extraKeys.map((k) => (sp.get(k) || "").trim()).filter(Boolean).join(":");
    keys.add(`${prefix}:${listMatch[2]}${extra ? `:${extra}` : ""}`);
  }

  const target = parseBiliUrlTarget(url);
  const canonicalUgc =
    target?.kind === "ugc"
      ? target.bvid
      : target?.kind === "ugc-av"
        ? avToBvid(target.aid) || `av${target.aid}`
        : "";
  if (canonicalUgc) {
    keys.add(`u:${canonicalUgc}`);
    if (
      mode === "remember" &&
      typeof document !== "undefined" &&
      parsed.pathname.startsWith("/video/") &&
      BILI_BVID_RE.test(canonicalUgc)
    ) {
      for (const container of document.querySelectorAll(
        ".video-pod, .base-video-sections-v1, .video-sections-v1, .pod-list"
      )) {
        const found = new Set<string>();
        container.querySelectorAll('[data-key^="BV"]').forEach((el) => {
          const k = (el.getAttribute("data-key") || "").trim();
          if (BILI_BVID_RE.test(k)) found.add(k);
        });
        container.querySelectorAll('a[href*="/video/BV"]').forEach((a) => {
          const m = (a.getAttribute("href") || "").match(BILI_HREF_BVID_RE);
          if (m?.[1]) found.add(m[1]);
        });
        if (found.has(canonicalUgc) && found.size >= 2) {
          found.forEach((bv) => keys.add(`u:${bv}`));
        }
      }
    }
  } else if (target && (target.kind === "bangumi" || target.kind === "cheese")) {
    const ssId =
      target.targetType === "ss"
        ? target.id
        : clipHint?.contentKind === target.kind
          ? clipHint.seasonId?.trim()
          : "";
    if (ssId) keys.add(`${target.kind}:ss:${ssId}`);
    if (mode === "match" && target.targetType === "ep") {
      keys.add(`${target.kind}:ep:${target.id}`);
    } else if (mode === "remember" && typeof document !== "undefined") {
      const epRe = new RegExp(`/${target.kind}/play/ep([1-9]\\d*)`, "i");
      const found = new Set<string>();
      document.querySelectorAll(`a[href*="/${target.kind}/play/ep"]`).forEach((a) => {
        const id = (a.getAttribute("href") || "").match(epRe)?.[1];
        if (id) found.add(id);
      });
      document.querySelectorAll("[data-ep-id]").forEach((el) => {
        const id = (el.getAttribute("data-ep-id") || "").trim();
        if (POS_INT_RE.test(id)) found.add(id);
      });
      if (found.size >= 2 && (target.targetType !== "ep" || found.has(target.id))) {
        found.forEach((id) => keys.add(`${target.kind}:ep:${id}`));
      }
    }
  }

  for (const param of BILI_COLLECTION_PARAM_KEYS) {
    const value = (sp.get(param) || "").trim();
    if (value) keys.add(`p:${param}:${value}`);
  }
  return keys;
}

function matchesAutoOpenSuppression(ctx: Set<string> | null, url: string): boolean {
  if (!ctx) return false;
  for (const key of extractAutoOpenContextKeys(url, "match")) {
    if (ctx.has(key)) return true;
  }
  return false;
}

export function rememberAutoOpenSuppression(url: string = location.href): void {
  const keys = extractAutoOpenContextKeys(url, "remember", state.clip);
  getAutoOpenSuppressionSlot().keys = keys.size > 0 ? keys : null;
}

export function clearAutoOpenSuppression(): void {
  getAutoOpenSuppressionSlot().keys = null;
}

export function isAutoOpenSuppressedForUrl(url: string = location.href): boolean {
  return matchesAutoOpenSuppression(getAutoOpenSuppressionSlot().keys, url);
}

export function reconcileAutoOpenSuppressionForUrl(nextUrl: string = location.href): boolean {
  const slot = getAutoOpenSuppressionSlot();
  if (!slot.keys) return false;
  if (matchesAutoOpenSuppression(slot.keys, nextUrl)) {
    return true;
  }
  slot.keys = null;
  return false;
}
