import { bgFetchJson, type JsonTransport } from "../bilibili/gateway-core.js";
import { extractBvid, extractPageIndex } from "../bilibili/video-id-shared.js";
import { parseBvid, parseYoutubeVideoId, type Bvid, type YoutubeVideoId } from "../shared/brand.js";
import { extractYoutubeVideoId, type SiteId } from "../shared/site.js";

export interface OpenVideoInput {
  video: string;
  page?: number;
  time?: number | string;
  active?: boolean;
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
  readonly videoId: Bvid | YoutubeVideoId;
  readonly urlPage?: number;
}

const TAB_PATTERNS = [
  "https://www.bilibili.com/video/*",
  "https://www.bilibili.com/list/*",
  "https://www.bilibili.com/festival/*",
  "https://www.youtube.com/watch*",
  "https://www.youtube.com/shorts/*"
];
const ERR_DISALLOWED = "仅支持 B 站与 YouTube 视频页";
const ERR_TIME = "time 格式无效";

export function parseOpenVideoTimeSeconds(time?: number | string): number | undefined {
  if (time === undefined) return undefined;
  if (typeof time === "number") {
    if (Number.isFinite(time) && time >= 0) return time;
    throw new Error(ERR_TIME);
  }
  if (typeof time !== "string") throw new Error(ERR_TIME);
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
  throw new Error(ERR_TIME);
}

async function resolveAid(aid: string, transport: JsonTransport): Promise<Bvid> {
  const res = (await transport(`https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(aid)}`)) as
    | { code?: number; message?: string; data?: { bvid?: unknown } }
    | null;
  const bvid = res?.code === 0 ? parseBvid(res.data?.bvid) : null;
  if (!bvid) throw new Error(res?.message || `无法解析 av${aid}`);
  return bvid;
}

function extractYtId(raw: string): YoutubeVideoId | null {
  const direct = parseYoutubeVideoId(extractYoutubeVideoId(raw));
  if (direct) return direct;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const h = u.hostname.toLowerCase();
    if (h === "youtu.be") return parseYoutubeVideoId(u.pathname.slice(1).split("/")[0]);
    if (h === "www.youtube.com" || h === "youtube.com" || h === "m.youtube.com") {
      if (u.pathname.replace(/\/+$/, "") === "/watch") return parseYoutubeVideoId(u.searchParams.get("v"));
      return parseYoutubeVideoId(u.pathname.match(/^\/shorts\/([^/?#]+)(?:\/|$)/)?.[1]);
    }
  } catch {
  }
  return null;
}

export async function resolveOpenVideoTarget(
  rawVideo: unknown,
  transport: JsonTransport = bgFetchJson
): Promise<ResolvedOpenVideoTarget> {
  const raw = typeof rawVideo === "string" ? rawVideo.trim() : "";
  if (!raw) throw new Error("video 必须是非空字符串");

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new Error(ERR_DISALLOWED);
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(ERR_DISALLOWED);
    const h = u.hostname.toLowerCase();
    if (h === "www.bilibili.com" || h === "bilibili.com" || h === "m.bilibili.com") {
      const urlPage = u.searchParams.has("p") ? extractPageIndex(raw) : undefined;
      const p = urlPage !== undefined ? { urlPage } : {};
      const bv = parseBvid(u.pathname.match(/^\/video\/(BV[0-9A-Za-z]+)(?:\/|$)/)?.[1]);
      if (bv) return { site: "bilibili", videoId: bv, ...p };
      const av = u.pathname.match(/^\/video\/av([1-9]\d*)(?:\/|$)/i)?.[1];
      if (av) return { site: "bilibili", videoId: await resolveAid(av, transport), ...p };
      const lbv = /^\/(?:list|festival|medialist)\//.test(u.pathname) ? parseBvid(extractBvid(raw)) : null;
      if (lbv) return { site: "bilibili", videoId: lbv, ...p };
      throw new Error(ERR_DISALLOWED);
    }
    const yt = extractYtId(raw);
    if (yt) return { site: "youtube", videoId: yt };
    throw new Error(ERR_DISALLOWED);
  }

  const bv = parseBvid(raw);
  if (bv) return { site: "bilibili", videoId: bv };
  const av = raw.match(/^av([1-9]\d*)$/i)?.[1];
  if (av) return { site: "bilibili", videoId: await resolveAid(av, transport) };
  const yt = parseYoutubeVideoId(raw);
  if (yt) return { site: "youtube", videoId: yt };
  throw new Error(ERR_DISALLOWED);
}

export function buildCanonicalVideoUrl(params: {
  site: SiteId;
  videoId: string;
  page?: number;
  timeSec?: number;
}): string {
  const { site, videoId, page, timeSec } = params;
  const u = new URL(site === "bilibili" ? `https://www.bilibili.com/video/${videoId}` : "https://www.youtube.com/watch");
  if (site === "bilibili") {
    if (page !== undefined && page > 1) u.searchParams.set("p", String(page));
    if (timeSec !== undefined) u.searchParams.set("t", String(Math.floor(timeSec)));
  } else {
    u.searchParams.set("v", videoId);
    if (timeSec !== undefined) u.searchParams.set("t", `${Math.floor(timeSec)}s`);
  }
  return u.toString();
}

export async function openOrFocusVideoTab(
  input: OpenVideoInput,
  deps: { host: OpenVideoHostAdapter; transport?: JsonTransport }
): Promise<OpenVideoResult> {
  if (input.active !== undefined && typeof input.active !== "boolean") throw new Error("active 必须是布尔值");
  if (input.page !== undefined && (!Number.isInteger(input.page) || input.page < 1)) throw new Error("page 必须是正整数");
  const active = input.active !== false;
  const timeSec = parseOpenVideoTimeSeconds(input.time);
  const target = await resolveOpenVideoTarget(input.video, deps.transport ?? bgFetchJson);
  const page = target.site === "bilibili" ? (input.page ?? target.urlPage) : undefined;
  const url = buildCanonicalVideoUrl({
    site: target.site,
    videoId: target.videoId,
    ...(page !== undefined ? { page } : {}),
    ...(timeSec !== undefined ? { timeSec } : {})
  });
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

  const tabs = await deps.host.queryTabs({ url: TAB_PATTERNS });
  const matched = tabs.filter((t) =>
    typeof t.id === "number" && Boolean(t.url) &&
    (target.site === "bilibili" ? parseBvid(extractBvid(t.url!)) === target.videoId : extractYtId(t.url!) === target.videoId)
  );
  const tab = matched.find((t) => t.active === true) ?? matched[0];
  const focus = async (wid: number | undefined) => {
    if (active && wid !== undefined && wid >= 0) await deps.host.focusWindow(wid);
  };

  if (tab && typeof tab.id === "number") {
    const wid = typeof tab.windowId === "number" ? tab.windowId : undefined;
    if (target.site === "bilibili" && page !== undefined && extractPageIndex(tab.url || "") !== page) {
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
