import { avToBvid, parseBiliUrlTarget, type BiliResolvedTarget } from "../bilibili/video-id-shared.js";
import { detectSiteFromUrl } from "@biliscript/reader/shared/site";

const AUTO_OPEN_SUPPRESSION_SLOT_KEY = "__BILISCRIPT_AUTO_OPEN_SUPPRESSION__";
const BILI_COLLECTION_PARAM_KEYS = ["season_id", "sid", "list_id", "collection_id", "business_id"] as const;

export type CollectSeriesKeys = (keys: Set<string>, target: Exclude<BiliResolvedTarget, { kind: "ugc-av" }>) => void;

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
  collectSeriesKeys?: CollectSeriesKeys,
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
    if (parsed.pathname.startsWith("/video/")) collectSeriesKeys?.(keys, { kind: "ugc", bvid: canonicalUgc });
  } else if (target && (target.kind === "bangumi" || target.kind === "cheese")) {
    const ssId =
      target.targetType === "ss"
        ? target.id
        : clipHint?.contentKind === target.kind
          ? clipHint.seasonId?.trim()
          : "";
    if (ssId) keys.add(`${target.kind}:ss:${ssId}`);
    if (collectSeriesKeys) collectSeriesKeys(keys, target);
    else if (target.targetType === "ep") keys.add(`${target.kind}:ep:${target.id}`);
  }

  for (const param of BILI_COLLECTION_PARAM_KEYS) {
    const value = (sp.get(param) || "").trim();
    if (value) keys.add(`p:${param}:${value}`);
  }
  return keys;
}

function matchesAutoOpenSuppression(ctx: Set<string> | null, url: string): boolean {
  if (!ctx) return false;
  for (const key of extractAutoOpenContextKeys(url)) {
    if (ctx.has(key)) return true;
  }
  return false;
}

export function rememberAutoOpenSuppression(
  url: string,
  clip: { contentKind?: string; seasonId?: string },
  collectSeriesKeys: CollectSeriesKeys
): void {
  const keys = extractAutoOpenContextKeys(url, collectSeriesKeys, clip);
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
