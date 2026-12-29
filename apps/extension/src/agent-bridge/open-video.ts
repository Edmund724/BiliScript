import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import { buildUrlFromBiliTarget, parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  buildCanonicalVideoUrl,
  cleanVideoUrl,
  extractBvid,
  extractPageIndex,
  isMedialistPage,
  parseBiliUrlTarget,
  type BiliResolvedTarget
} from "../bilibili/video-id-shared.js";
import { parseBvid, parseYoutubeVideoId, type Bvid, type YoutubeVideoId } from "@biliscript/core/shared/brand";
import { extractYoutubeVideoIdFromTarget, type SiteId } from "@biliscript/reader/shared/site";
import { createBridgeError } from "./error-meta.js";

export interface OpenVideoInput {
  video: string;
  page?: number;
  time?: number | string;
  active?: boolean;
}

export interface ParsedOpenVideoInput {
  video: string;
  page?: number;
  timeSec?: number;
  active: boolean;
}

export interface OpenVideoResult {
  site: SiteId;
  videoId: string;
  url: string;
  tabId: number;
  windowId?: number;
  reusedExistingTab: boolean;
  seekAppliedInPage: boolean;
  active: boolean;
}

export interface OpenVideoHostAdapter {
  queryTabs: (queryInfo: Parameters<typeof chrome.tabs.query>[0]) => Promise<chrome.tabs.Tab[]>;
  createTab: (createProperties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
  updateTab: (tabId: number, updateProperties: chrome.tabs.UpdateProperties) => Promise<chrome.tabs.Tab>;
  focusWindow: (windowId: number) => Promise<void>;
  seekTabVideo: (tabId: number, timeSeconds: number) => Promise<boolean>;
}

export interface ResolvedOpenVideoTarget {
  readonly site: SiteId;
  readonly videoId: Bvid | YoutubeVideoId | string;
  readonly urlPage?: number;
  readonly biliTarget?: BiliResolvedTarget;
  readonly medialistUrl?: string;
}

export const VIDEO_TAB_URL_PATTERNS = [
  "https://www.bilibili.com/video/*",
  "https://www.bilibili.com/list/*",
  "https://www.bilibili.com/festival/*",
  "https://www.bilibili.com/bangumi/play/*",
  "https://www.bilibili.com/cheese/play/*",
  "https://www.bilibili.com/medialist/play/*",
  "https://www.youtube.com/watch*",
  "https://www.youtube.com/shorts/*",
  "https://www.youtube.com/live/*"
];
const ERR_DISALLOWED = "仅支持 B 站与 YouTube 视频页";
const ERR_TIME = "time 格式无效";

export function parseOpenVideoTimeSeconds(time?: number | string): number | undefined {
  if (time === undefined) return undefined;
  if (typeof time === "number") {
    if (Number.isFinite(time) && time >= 0) return time;
    throw createBridgeError(ERR_TIME, "INVALID_URL");
  }
  if (typeof time !== "string") throw createBridgeError(ERR_TIME, "INVALID_URL");
  const s = time.trim();
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const m = s.match(/^(?:(\d+):)?(\d+):([0-5]\d(?:\.\d+)?)$/);
  if (m) {
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    if (!m[1] || min < 60) return h * 3600 + min * 60 + Number(m[3]);
  }
  throw createBridgeError(ERR_TIME, "INVALID_URL");
}

export function parseOpenVideoInput(
  raw: unknown,
  opts?: { allowBvidAlias?: boolean }
): ParsedOpenVideoInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw createBridgeError("video 必须是非空字符串", "INVALID_URL");
  }
  const rec = raw as Record<string, unknown>;
  const videoCandidate = rec.video !== undefined ? rec.video : opts?.allowBvidAlias ? rec.bvid : undefined;
  if (typeof videoCandidate !== "string" || !videoCandidate.trim()) {
    throw createBridgeError("video 必须是非空字符串", "INVALID_URL");
  }
  const parsed: ParsedOpenVideoInput = {
    video: videoCandidate.trim(),
    active: true
  };
  if (rec.page !== undefined) {
    const page =
      typeof rec.page === "number" || (typeof rec.page === "string" && rec.page.trim() !== "")
        ? Number(rec.page)
        : Number.NaN;
    if (!Number.isInteger(page) || page < 1) {
      throw createBridgeError("page 必须是大于等于 1 的整数", "INVALID_URL");
    }
    parsed.page = page;
  }
  if (rec.time !== undefined) {
    if (typeof rec.time !== "number" && typeof rec.time !== "string") {
      throw createBridgeError("time 必须是非负秒数或 mm:ss / hh:mm:ss 字符串", "INVALID_URL");
    }
    const timeSec = parseOpenVideoTimeSeconds(rec.time);
    if (timeSec !== undefined) parsed.timeSec = timeSec;
  } else if (rec.timeSec !== undefined) {
    if (typeof rec.timeSec !== "number" || !Number.isFinite(rec.timeSec) || rec.timeSec < 0) {
      throw createBridgeError(ERR_TIME, "INVALID_URL");
    }
    parsed.timeSec = rec.timeSec;
  }
  if (rec.active !== undefined) {
    if (typeof rec.active !== "boolean") {
      throw createBridgeError("active 必须是布尔值", "INVALID_URL");
    }
    parsed.active = rec.active;
  }
  return parsed;
}

async function tryResolveAid(aid: string, transport: JsonTransport): Promise<Bvid | null> {
  try {
    const res = (await transport(`https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(aid)}`)) as
      | { code?: number; message?: string; data?: { bvid?: unknown } }
      | null;
    return res?.code === 0 ? parseBvid(res.data?.bvid) : null;
  } catch {
    return null;
  }
}

function normalizeBiliHostUrl(u: URL): string {
  const normalized = new URL(u.toString());
  normalized.protocol = "https:";
  normalized.hostname = "www.bilibili.com";
  return normalized.toString();
}

function normalizeMedialistPath(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function buildResolvedFromBiliTarget(
  target: BiliResolvedTarget,
  urlPage?: number
): ResolvedOpenVideoTarget {
  switch (target.kind) {
    case "ugc":
      return {
        site: "bilibili",
        videoId: target.bvid,
        ...(urlPage !== undefined ? { urlPage } : {})
      };
    case "ugc-av":
      return {
        site: "bilibili",
        videoId: `av${target.aid}`,
        biliTarget: target,
        ...(urlPage !== undefined ? { urlPage } : {})
      };
    case "bangumi":
    case "cheese":
      return {
        site: "bilibili",
        videoId: `${target.kind}:${target.targetType}${target.id}`,
        biliTarget: target
      };
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

async function resolveBiliTargetForOpen(
  target: BiliResolvedTarget,
  transport: JsonTransport,
  urlPage?: number
): Promise<ResolvedOpenVideoTarget> {
  if (target.kind === "ugc-av") {
    const bvid = await tryResolveAid(target.aid, transport);
    if (bvid) {
      return {
        site: "bilibili",
        videoId: bvid,
        ...(urlPage !== undefined ? { urlPage } : {})
      };
    }
  }
  return buildResolvedFromBiliTarget(target, urlPage);
}

function parseYoutubeUrlTimeParam(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/);
  if (!s || !m || (!m[1] && !m[2] && !m[3])) return undefined;
  return Math.floor(Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0));
}

export async function resolveOpenVideoTarget(
  rawVideo: unknown,
  transport: JsonTransport = bgFetchJson
): Promise<ResolvedOpenVideoTarget> {
  const raw = typeof rawVideo === "string" ? rawVideo.trim() : "";
  if (!raw) throw createBridgeError("video 必须是非空字符串", "INVALID_URL");

  if (/^https?:\/\//i.test(raw)) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw createBridgeError(ERR_DISALLOWED, "INVALID_URL");
    }
    const h = u.hostname.toLowerCase();
    if (h === "www.bilibili.com" || h === "bilibili.com" || h === "m.bilibili.com") {
      const normalizedUrl = normalizeBiliHostUrl(u);
      const urlPage = u.searchParams.has("p") ? extractPageIndex(normalizedUrl) : undefined;
      const biliTarget = parseBiliUrlTarget(normalizedUrl);
      if (biliTarget) {
        return resolveBiliTargetForOpen(biliTarget, transport, urlPage);
      }
      if (isMedialistPage(normalizedUrl)) {
        const cleaned = cleanVideoUrl(normalizedUrl);
        const slug = normalizeMedialistPath(cleaned).replace(/^\/medialist\/play\//, "") || "list";
        return {
          site: "bilibili",
          videoId: `medialist:${slug}`,
          medialistUrl: cleaned
        };
      }
      throw createBridgeError(ERR_DISALLOWED, "INVALID_URL");
    }
    const yt = extractYoutubeVideoIdFromTarget(raw);
    if (yt) return { site: "youtube", videoId: yt };
    throw createBridgeError(ERR_DISALLOWED, "INVALID_URL");
  }

  const parsedBili = parseBiliTargetInput(raw);
  if (parsedBili.ok) {
    const urlPage =
      (parsedBili.target.kind === "ugc" || parsedBili.target.kind === "ugc-av") && parsedBili.target.pageIndex
        ? parsedBili.target.pageIndex
        : undefined;
    return resolveBiliTargetForOpen(parsedBili.target, transport, urlPage);
  }
  if (parsedBili.code === "ambiguous-episode-id") {
    throw createBridgeError(parsedBili.message, "INVALID_URL");
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    throw createBridgeError(ERR_DISALLOWED, "INVALID_URL");
  }

  const yt = parseYoutubeVideoId(raw);
  if (yt) return { site: "youtube", videoId: yt };
  throw createBridgeError(ERR_DISALLOWED, "INVALID_URL");
}

function buildOpenTargetUrl(
  target: ResolvedOpenVideoTarget,
  page: number | undefined,
  timeSec: number | undefined
): string {
  if (target.medialistUrl) {
    const parsed = new URL(target.medialistUrl);
    if (typeof timeSec === "number" && Number.isFinite(timeSec) && timeSec >= 0) {
      parsed.searchParams.set("t", String(Math.floor(timeSec)));
    }
    return parsed.toString();
  }
  if (target.biliTarget) {
    const effectiveTarget: BiliResolvedTarget =
      (target.biliTarget.kind === "ugc" || target.biliTarget.kind === "ugc-av") && page && page > 1
        ? { ...target.biliTarget, pageIndex: page }
        : target.biliTarget;
    return buildUrlFromBiliTarget(effectiveTarget, timeSec);
  }
  return buildCanonicalVideoUrl(target.videoId, page ?? 1, target.site, timeSec);
}

function tabMatchesOpenTarget(tabUrl: string, target: ResolvedOpenVideoTarget): boolean {
  if (target.site === "youtube") {
    return extractYoutubeVideoIdFromTarget(tabUrl) === target.videoId;
  }
  if (target.medialistUrl) {
    return (
      isMedialistPage(tabUrl) &&
      !parseBiliUrlTarget(tabUrl) &&
      normalizeMedialistPath(tabUrl) === normalizeMedialistPath(target.medialistUrl)
    );
  }
  if (target.biliTarget) {
    const tabTarget = parseBiliUrlTarget(tabUrl);
    if (!tabTarget || tabTarget.kind !== target.biliTarget.kind) return false;
    if (tabTarget.kind === "bangumi" || tabTarget.kind === "cheese") {
      return (
        (target.biliTarget.kind === "bangumi" || target.biliTarget.kind === "cheese") &&
        tabTarget.targetType === target.biliTarget.targetType &&
        tabTarget.id === target.biliTarget.id
      );
    }
    if (tabTarget.kind === "ugc-av" && target.biliTarget.kind === "ugc-av") {
      return tabTarget.aid === target.biliTarget.aid;
    }
    return false;
  }
  return parseBvid(extractBvid(tabUrl)) === target.videoId;
}

export async function openOrFocusVideoTab(
  rawInput: OpenVideoInput | ParsedOpenVideoInput,
  deps: { host: OpenVideoHostAdapter; transport?: JsonTransport }
): Promise<OpenVideoResult> {
  const { video, page: inputPage, timeSec: explicitTimeSec, active } = parseOpenVideoInput(rawInput);
  const target = await resolveOpenVideoTarget(video, deps.transport ?? bgFetchJson);
  let urlTimeSec: number | undefined;
  if (target.site === "youtube" && explicitTimeSec === undefined && /^https?:/i.test(video)) {
    try {
      const u = new URL(video);
      urlTimeSec = parseYoutubeUrlTimeParam(u.searchParams.get("t") || u.searchParams.get("start") || "");
    } catch {}
  }
  const timeSec = explicitTimeSec ?? urlTimeSec;
  const isUgcTarget =
    target.site === "bilibili" &&
    !target.medialistUrl &&
    (!target.biliTarget || target.biliTarget.kind === "ugc" || target.biliTarget.kind === "ugc-av");
  const page = isUgcTarget ? (inputPage ?? target.urlPage) : undefined;
  const url = buildOpenTargetUrl(target, page, timeSec);
  const done = (tabId: number, windowId: number | undefined, reusedExistingTab: boolean, seekAppliedInPage: boolean): OpenVideoResult => ({
    site: target.site,
    videoId: target.videoId,
    url,
    tabId,
    ...(windowId !== undefined ? { windowId } : {}),
    reusedExistingTab,
    seekAppliedInPage,
    active
  });

  const tabs = await deps.host.queryTabs({ url: VIDEO_TAB_URL_PATTERNS });
  const matched = tabs.filter((t) =>
    typeof t.id === "number" && typeof t.url === "string" && Boolean(t.url) && tabMatchesOpenTarget(t.url, target)
  );
  const tab = matched.find((t) => t.active === true) ?? matched[0];
  const focus = async (wid: number | undefined) => {
    if (active && wid !== undefined && wid >= 0) await deps.host.focusWindow(wid);
  };

  if (tab && typeof tab.id === "number") {
    const wid = typeof tab.windowId === "number" ? tab.windowId : undefined;
    if (isUgcTarget && page !== undefined && extractPageIndex(tab.url || "") !== page) {
      await deps.host.updateTab(tab.id, { url, ...(active ? { active: true } : {}) });
      await focus(wid);
      return done(tab.id, wid, true, false);
    }
    if (active) {
      await deps.host.updateTab(tab.id, { active: true });
      await focus(wid);
    }
    if (timeSec !== undefined) {
      let ok = false;
      try {
        ok = Boolean(await deps.host.seekTabVideo(tab.id, timeSec));
      } catch {
      }
      if (!ok) await deps.host.updateTab(tab.id, { url, ...(active ? { active: true } : {}) });
      return done(tab.id, wid, true, ok);
    }
    return done(tab.id, wid, true, false);
  }

  const created = await deps.host.createTab({ url, active });
  if (typeof created?.id !== "number") throw new Error("新建标签页失败");
  const wid = typeof created.windowId === "number" ? created.windowId : undefined;
  await focus(wid);
  return done(created.id, wid, false, false);
}
