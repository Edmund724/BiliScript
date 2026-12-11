// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { ids } from "../shared/dom-ids.js";

export { ids };

import { state } from "../core/state.js";

export function isReaderViewOpen() {
  return state.reader.readingViewOpen;
}

export type ReaderScriptTab = "subtitle" | "overview" | "chat";

let readingActiveScriptTab: ReaderScriptTab = "subtitle";

export function setReaderActiveScriptTab(tab: ReaderScriptTab) {
  readingActiveScriptTab = tab;
}

export function getReaderActiveScriptTab(): ReaderScriptTab {
  return readingActiveScriptTab;
}

export function isReadingSubtitleBodyVisible(): boolean {
  return (
    state.reader.readingViewOpen &&
    readingActiveScriptTab === "subtitle" &&
    !state.reader.readingSettingsExpanded
  );
}

export function isReadingOverviewBodyVisible(): boolean {
  return (
    state.reader.readingViewOpen &&
    readingActiveScriptTab === "overview" &&
    !state.reader.readingSettingsExpanded
  );
}

import { getReaderShellState, uiState } from "../core/state.js";
import {
  avToBvid,
  computeCurrentClipSignature,
  isReaderMode,
  isSupportedVideoPage,
  parseBiliUrlTarget,
  supportsReaderModeUrlSync
} from "../bilibili/video-id-shared.js";
import { detectSiteFromUrl } from "../shared/site.js";
import { READER_GUARD_CLEAR_ATTRS, READER_GUARD_FILTER } from "./presentation-fields.js";

const RELOAD_RESTORE_KEY = "biliscript:reload-open";
const RELOAD_NAVIGATE_WINDOW_MS = 15_000;
const AUTO_OPEN_SUPPRESSION_SLOT_KEY = "__BILISCRIPT_AUTO_OPEN_SUPPRESSION__";
const BILI_COLLECTION_PARAM_KEYS = [
  "season_id",
  "sid",
  "list_id",
  "collection_id",
  "business_id"
] as const;
const BILI_BVID_RE = /^BV[0-9A-Za-z]+$/;
const BILI_HREF_BVID_RE = /\/video\/(BV[0-9A-Za-z]+)/;
const POS_INT_RE = /^[1-9]\d*$/;

interface AutoOpenSuppressionContext {
  keys: Set<string>;
  collectionBvids: Set<string>;
  episodeIds: Set<string>;
}

interface AutoOpenSuppressionSlot {
  context: AutoOpenSuppressionContext | null;
}

declare global {
  var __BILISCRIPT_AUTO_OPEN_SUPPRESSION__: AutoOpenSuppressionSlot | undefined;
}

function getAutoOpenSuppressionSlot(): AutoOpenSuppressionSlot {
  return (globalThis[AUTO_OPEN_SUPPRESSION_SLOT_KEY] ??= { context: null });
}

function tryParseUrl(url: string): URL | null {
  try {
    return new URL(String(url || ""));
  } catch {
    return null;
  }
}

function resolveCanonicalUgcId(url: string): string {
  const target = parseBiliUrlTarget(url);
  if (target?.kind === "ugc") return target.bvid;
  if (target?.kind === "ugc-av") return avToBvid(target.aid) || `av${target.aid}`;
  return "";
}

function extractAutoOpenContextKeys(
  url: string,
  clipHint?: { contentKind?: string; seasonId?: string }
): string[] {
  const parsed = tryParseUrl(url);
  if (!parsed) return [];
  if (detectSiteFromUrl(url) === "youtube") {
    const listId = (parsed.searchParams.get("list") || "").trim();
    return listId ? [`youtube:list:${listId}`] : [];
  }
  if (parsed.hostname !== "www.bilibili.com") return [];

  const keys = new Set<string>();
  const medialistMatch = parsed.pathname.match(/^\/medialist\/play\/([^/]+)/);
  if (medialistMatch?.[1]) {
    const extra = [
      parsed.searchParams.get("business"),
      parsed.searchParams.get("business_id"),
      parsed.searchParams.get("sid"),
      parsed.searchParams.get("season_id")
    ]
      .map((v) => (v || "").trim())
      .filter(Boolean)
      .join(":");
    keys.add(`bili:medialist:${medialistMatch[1]}${extra ? `:${extra}` : ""}`);
  }

  const listMatch = parsed.pathname.match(/^\/list\/([^/]+)/);
  if (listMatch?.[1]) {
    const extra = [
      parsed.searchParams.get("sid"),
      parsed.searchParams.get("season_id"),
      parsed.searchParams.get("business_id")
    ]
      .map((v) => (v || "").trim())
      .filter(Boolean)
      .join(":");
    keys.add(`bili:list:${listMatch[1]}${extra ? `:${extra}` : ""}`);
  }

  const target = parseBiliUrlTarget(url);
  if (target?.kind === "ugc" || target?.kind === "ugc-av") {
    const canonical = resolveCanonicalUgcId(url);
    if (canonical) keys.add(`bili:ugc:${canonical}`);
  } else if (target && (target.kind === "bangumi" || target.kind === "cheese")) {
    if (target.targetType === "ss") {
      keys.add(`bili:${target.kind}:ss:${target.id}`);
    } else if (clipHint?.contentKind === target.kind && clipHint.seasonId) {
      keys.add(`bili:${target.kind}:ss:${clipHint.seasonId.trim()}`);
    }
  }

  for (const param of BILI_COLLECTION_PARAM_KEYS) {
    const value = (parsed.searchParams.get(param) || "").trim();
    if (value) keys.add(`bili:param:${param}:${value}`);
  }

  return [...keys];
}

function collectDomCollectionBvids(url: string): Set<string> {
  const result = new Set<string>();
  if (typeof document === "undefined") return result;
  const parsed = tryParseUrl(url);
  if (!parsed || parsed.hostname !== "www.bilibili.com" || !parsed.pathname.startsWith("/video/")) {
    return result;
  }
  const currentId = resolveCanonicalUgcId(url);
  if (!currentId || !BILI_BVID_RE.test(currentId)) return result;

  const containers = document.querySelectorAll<HTMLElement>(
    ".video-pod, .base-video-sections-v1, .video-sections-v1, .pod-list"
  );
  for (const container of containers) {
    const found = new Set<string>();
    container.querySelectorAll<HTMLElement>('[data-key^="BV"]').forEach((el) => {
      const key = (el.getAttribute("data-key") || "").trim();
      if (BILI_BVID_RE.test(key)) found.add(key);
    });
    container.querySelectorAll<HTMLAnchorElement>('a[href*="/video/BV"]').forEach((a) => {
      const match = (a.getAttribute("href") || "").match(BILI_HREF_BVID_RE);
      if (match?.[1]) found.add(match[1]);
    });
    if (found.has(currentId) && found.size >= 2) {
      found.forEach((bv) => result.add(bv));
    }
  }
  return result;
}

function collectDomEpisodeIds(url: string): Set<string> {
  const result = new Set<string>();
  if (typeof document === "undefined") return result;
  const target = parseBiliUrlTarget(url);
  if (!target || (target.kind !== "bangumi" && target.kind !== "cheese")) return result;

  const epRe = new RegExp(`/${target.kind}/play/ep([1-9]\\d*)`, "i");
  const found = new Set<string>();
  document.querySelectorAll<HTMLAnchorElement>(`a[href*="/${target.kind}/play/ep"]`).forEach((a) => {
    const id = (a.getAttribute("href") || "").match(epRe)?.[1];
    if (id) found.add(id);
  });
  document.querySelectorAll<HTMLElement>("[data-ep-id]").forEach((el) => {
    const id = (el.getAttribute("data-ep-id") || "").trim();
    if (POS_INT_RE.test(id)) found.add(id);
  });
  if (found.size < 2) return result;
  if (target.targetType === "ep" && !found.has(target.id)) return result;
  found.forEach((id) => result.add(`${target.kind}:${id}`));
  return result;
}

function matchesAutoOpenSuppression(
  ctx: AutoOpenSuppressionContext | null,
  url: string
): boolean {
  if (!ctx) return false;
  const nextKeys = extractAutoOpenContextKeys(url);
  for (const key of nextKeys) {
    if (ctx.keys.has(key)) return true;
  }
  if (ctx.collectionBvids.size > 0) {
    const parsed = tryParseUrl(url);
    if (parsed?.hostname === "www.bilibili.com" && parsed.pathname.startsWith("/video/")) {
      const nextBvid = resolveCanonicalUgcId(url);
      if (nextBvid && ctx.collectionBvids.has(nextBvid)) return true;
    }
  }
  if (ctx.episodeIds.size > 0) {
    const target = parseBiliUrlTarget(url);
    if (
      target &&
      (target.kind === "bangumi" || target.kind === "cheese") &&
      target.targetType === "ep" &&
      ctx.episodeIds.has(`${target.kind}:${target.id}`)
    ) {
      return true;
    }
  }
  return false;
}

export function rememberAutoOpenSuppression(url: string = location.href): void {
  const keys = extractAutoOpenContextKeys(url, state.clip);
  const collectionBvids = collectDomCollectionBvids(url);
  const episodeIds = collectDomEpisodeIds(url);
  const slot = getAutoOpenSuppressionSlot();
  if (keys.length === 0 && collectionBvids.size === 0 && episodeIds.size === 0) {
    slot.context = null;
    return;
  }
  slot.context = {
    keys: new Set(keys),
    collectionBvids,
    episodeIds
  };
}

export function clearAutoOpenSuppression(): void {
  getAutoOpenSuppressionSlot().context = null;
}

export function isAutoOpenSuppressedForUrl(url: string = location.href): boolean {
  return matchesAutoOpenSuppression(getAutoOpenSuppressionSlot().context, url);
}

export function reconcileAutoOpenSuppressionForUrl(nextUrl: string = location.href): boolean {
  const slot = getAutoOpenSuppressionSlot();
  if (!slot.context) return false;
  if (matchesAutoOpenSuppression(slot.context, nextUrl)) {
    return true;
  }
  slot.context = null;
  return false;
}

export function persistReaderReloadRestoreState(
  shouldRestore: boolean,
  url: string = location.href
): void {
  try {
    if (!shouldRestore || !isSupportedVideoPage(url) || supportsReaderModeUrlSync(url)) {
      sessionStorage.removeItem(RELOAD_RESTORE_KEY);
      return;
    }
    const p = new URL(url).pathname.replace(/\/+$/, "") || "/";
    sessionStorage.setItem(
      RELOAD_RESTORE_KEY,
      `${p}\n${computeCurrentClipSignature(url)}\n${Date.now()}`
    );
  } catch {
  }
}

export function consumeReaderReloadRestoreState(url: string = location.href): boolean {
  try {
    const raw = sessionStorage.getItem(RELOAD_RESTORE_KEY);
    if (!raw) return false;
    const [p, sig, t] = raw.split("\n");
    const nav = (
      performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined
    )?.type;
    const dt = t !== undefined ? Date.now() - +t : Number.NaN;
    const hit =
      isSupportedVideoPage(url) &&
      !supportsReaderModeUrlSync(url) &&
      p === (new URL(url).pathname.replace(/\/+$/, "") || "/") &&
      (nav === "reload" ||
        (nav === "navigate" &&
          !document.referrer &&
          sig === computeCurrentClipSignature(url) &&
          dt >= 0 &&
          dt <= RELOAD_NAVIGATE_WINDOW_MS));
    if (!hit) sessionStorage.removeItem(RELOAD_RESTORE_KEY);
    return hit;
  } catch {
    return false;
  }
}

export function clearReaderModePageState() {
  for (const attr of READER_GUARD_CLEAR_ATTRS.html) {
    document.documentElement.removeAttribute(attr);
  }
  for (const attr of READER_GUARD_CLEAR_ATTRS.body) {
    document.body.removeAttribute(attr);
  }
}

function shouldForceNormalPageState(url = location.href) {
  return (
    !isSupportedVideoPage(url) ||
    (!isReaderMode(url) && !state.reader.readingViewOpen && getReaderShellState() !== "entering")
  );
}

export function enforceNormalPageStateIfNeeded(url = location.href) {
  if (!shouldForceNormalPageState(url)) {
    return;
  }
  clearReaderModePageState();
}

export function bindNormalPageStateGuard() {
  if (state.ui.normalPageStateGuardBound) {
    return;
  }
  uiState.setNormalPageStateGuardBound(true);

  const observer = new MutationObserver(() => {
    enforceNormalPageStateIfNeeded();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: READER_GUARD_FILTER.html
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: READER_GUARD_FILTER.body
  });
  enforceNormalPageStateIfNeeded();
}
