const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const BVID_RE = /^BV[0-9A-Za-z]+$/;
const BARE_AV_RE = /^av([1-9]\d*)$/i;
const BARE_EP_OR_SS_RE = /^(ep|ss)([1-9]\d*)$/i;
const PREFIXED_EP_OR_SS_RE = /^(bangumi|pgc|cheese|pugv):(ep|ss)([1-9]\d*)$/i;
const EPISODE_STORAGE_KEY_RE = /^(pgc|cheese)~([1-9]\d*)$/;
const PLAY_PATH_RE = /^\/(bangumi|cheese)\/play\/(ep|ss)([1-9]\d*)\/?$/i;
const MEDIALIST_PATH_RE = /^\/medialist\/play\/.+$/;
const ANY_PLAYLIST_PATH_RE = /^\/(?:list\/(?:watchlater|ml\d+|\d+)\/?|medialist\/play\/.+|festival\/[^/]+\/?)$/;
const MEDIALIST_BVID_PATH_RE = /^\/medialist\/play\/[^/]+\/(BV[0-9A-Za-z]+)(?:\/|$)/;
const AV_PATH_RE = /^\/(?:video|medialist\/play\/[^/]+)\/av([1-9]\d*)(?:\/|$)/i;
const POS_INT_RE = /^[1-9]\d*$/;

export function buildAmbiguousEpisodeIdMessage(raw) {
  const trimmed = String(raw || "").trim();
  const normalized = trimmed.toLowerCase();
  const exampleType = normalized.startsWith("ss") ? "ss" : "ep";
  const exampleId = normalized.replace(/^(?:ep|ss)/, "") || "12345";
  return `无法区分 ${trimmed} 属于番剧还是课堂（两套编号空间独立）。请传入完整链接，或使用显式前缀 bangumi:${exampleType}${exampleId} / cheese:${exampleType}${exampleId}。`;
}

export function buildMedialistWithoutItemMessage(raw) {
  return `链接 ${String(raw || "").trim()} 是不含具体单集参数（bvid/oid）的播单入口，无法直接执行单视频操作。请改用 collections 命令检索播单，或指定具体单集链接。`;
}

function isBiliHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "bilibili.com" || host === "www.bilibili.com" || host === "m.bilibili.com";
}

export function parseBiliBridgeTarget(value) {
  const input = String(value || "").trim();
  if (!input) {
    return { ok: false, code: "invalid", message: "视频目标不能为空。" };
  }

  if (BVID_RE.test(input)) {
    return { ok: true, kind: "ugc", bvid: input, matchKey: input };
  }

  const bareAv = input.match(BARE_AV_RE);
  if (bareAv?.[1]) {
    return { ok: true, kind: "ugc-av", aid: bareAv[1], matchKey: `av${bareAv[1]}` };
  }

  const storageKey = input.match(EPISODE_STORAGE_KEY_RE);
  if (storageKey?.[1] && storageKey[2]) {
    const kind = storageKey[1] === "pgc" ? "bangumi" : "cheese";
    return {
      ok: true,
      kind,
      targetType: "ep",
      id: storageKey[2],
      matchKey: `${storageKey[1]}~${storageKey[2]}`
    };
  }

  const prefixed = input.match(PREFIXED_EP_OR_SS_RE);
  if (prefixed?.[1] && prefixed[2] && prefixed[3]) {
    const ns = prefixed[1].toLowerCase();
    const kind = ns === "bangumi" || ns === "pgc" ? "bangumi" : "cheese";
    const targetType = prefixed[2].toLowerCase() === "ep" ? "ep" : "ss";
    const id = prefixed[3];
    const matchKey = targetType === "ep" ? `${kind === "bangumi" ? "pgc" : "cheese"}~${id}` : `${kind}:ss${id}`;
    return { ok: true, kind, targetType, id, matchKey };
  }

  if (BARE_EP_OR_SS_RE.test(input)) {
    return {
      ok: false,
      code: "ambiguous-episode-id",
      message: buildAmbiguousEpisodeIdMessage(input)
    };
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, code: "invalid", message: "无法解析目标。" };
  }

  if (!isBiliHostname(parsed.hostname)) {
    return { ok: false, code: "not-bilibili", message: "非 B 站目标。" };
  }

  const playMatch = parsed.pathname.match(PLAY_PATH_RE);
  if (playMatch?.[1] && playMatch[2] && playMatch[3]) {
    const kind = playMatch[1].toLowerCase() === "bangumi" ? "bangumi" : "cheese";
    const targetType = playMatch[2].toLowerCase() === "ep" ? "ep" : "ss";
    const id = playMatch[3];
    const matchKey = targetType === "ep" ? `${kind === "bangumi" ? "pgc" : "cheese"}~${id}` : `${kind}:ss${id}`;
    return { ok: true, kind, targetType, id, matchKey };
  }

  const videoBvid = parsed.pathname.match(/^\/video\/(BV[0-9A-Za-z]+)(?:\/|$)/)?.[1];
  if (videoBvid && BVID_RE.test(videoBvid)) {
    return { ok: true, kind: "ugc", bvid: videoBvid, matchKey: videoBvid };
  }

  const medialistBvid = parsed.pathname.match(MEDIALIST_BVID_PATH_RE)?.[1];
  if (medialistBvid && BVID_RE.test(medialistBvid)) {
    return { ok: true, kind: "ugc", bvid: medialistBvid, matchKey: medialistBvid };
  }

  const queryBvid = String(parsed.searchParams.get("bvid") || "").trim();
  if (BVID_RE.test(queryBvid)) {
    return { ok: true, kind: "ugc", bvid: queryBvid, matchKey: queryBvid };
  }

  const pathAv = parsed.pathname.match(AV_PATH_RE)?.[1];
  if (pathAv) {
    return { ok: true, kind: "ugc-av", aid: pathAv, matchKey: `av${pathAv}` };
  }

  if (ANY_PLAYLIST_PATH_RE.test(parsed.pathname)) {
    const oid = String(parsed.searchParams.get("oid") || "").trim();
    if (POS_INT_RE.test(oid)) {
      return { ok: true, kind: "ugc-av", aid: oid, matchKey: `av${oid}` };
    }
  }

  const queryAid = String(parsed.searchParams.get("aid") || "").trim();
  if (POS_INT_RE.test(queryAid)) {
    return { ok: true, kind: "ugc-av", aid: queryAid, matchKey: `av${queryAid}` };
  }

  if (MEDIALIST_PATH_RE.test(parsed.pathname)) {
    return {
      ok: false,
      code: "medialist-requires-item",
      message: buildMedialistWithoutItemMessage(input)
    };
  }

  return { ok: false, code: "invalid", message: "不支持的 B 站链接。" };
}

export function extractBridgeTargetId(value) {
  const input = String(value || "").trim();
  if (!input) return "";

  const parsedBili = parseBiliBridgeTarget(input);
  if (parsedBili.ok) {
    return parsedBili.matchKey;
  }

  if (YOUTUBE_VIDEO_ID_RE.test(input)) return input;
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
      if (YOUTUBE_VIDEO_ID_RE.test(id)) return id;
    } else if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      if (parsed.pathname.replace(/\/+$/, "") === "/watch") {
        const ytId = String(parsed.searchParams.get("v") || "").trim();
        if (YOUTUBE_VIDEO_ID_RE.test(ytId)) return ytId;
      }
      const shortsMatch = parsed.pathname.match(/^\/shorts\/([^/?#]+)(?:\/|$)/);
      if (shortsMatch?.[1] && YOUTUBE_VIDEO_ID_RE.test(shortsMatch[1])) {
        return shortsMatch[1];
      }
    }
  } catch {
  }
  return "";
}

export function detectBridgeTargetSite(value) {
  const input = String(value || "").trim();
  if (!input) return "";
  const parsedBili = parseBiliBridgeTarget(input);
  if (
    parsedBili.ok ||
    parsedBili.code === "ambiguous-episode-id" ||
    parsedBili.code === "medialist-requires-item"
  ) {
    return "bilibili";
  }
  if (YOUTUBE_VIDEO_ID_RE.test(input)) return "youtube";
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (host === "bilibili.com" || host.endsWith(".bilibili.com")) return "bilibili";
    if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) return "youtube";
  } catch {
  }
  return "";
}

const BILI_SHORT_LINK_RE = /^https?:\/\/(?:b23\.tv|bili2233\.cn)\/[a-zA-Z0-9_-]+\/?(?:[?#].*)?$/i;
const BILI_ARTICLE_URL_RE = /^https?:\/\/(?:t\.bilibili\.com\/|www\.bilibili\.com\/(?:opus\/|read\/cv))[1-9]\d*\/?(?:[?#]\S*)?$/i;
const YOUTUBE_EXT_PATH_RE = /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/;

function isYoutubeHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com");
}

function isAnyBiliHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "bilibili.com" || host.endsWith(".bilibili.com") || host === "b23.tv" || host === "bili2233.cn";
}

export function isBiliShortLink(value) {
  return BILI_SHORT_LINK_RE.test(String(value || "").trim());
}

export function isBiliArticleUrl(value) {
  return BILI_ARTICLE_URL_RE.test(String(value || "").trim());
}

export function isGenericPublicWebUrl(value) {
  const input = String(value || "").trim();
  if (!input) return false;
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (isAnyBiliHostname(parsed.hostname) || isYoutubeHostname(parsed.hostname)) return false;
  return true;
}

export function classifyBridgeTarget(value) {
  const input = String(value || "").trim();
  if (!input) return "none";
  if (isBiliShortLink(input)) return "bili-short-link";
  if (isBiliArticleUrl(input)) return "bili-article";
  const parsedBili = parseBiliBridgeTarget(input);
  if (parsedBili.ok) {
    return parsedBili.kind === "bangumi" || parsedBili.kind === "cheese"
      ? "bili-auth-video"
      : "bili-video";
  }
  if (YOUTUBE_VIDEO_ID_RE.test(input)) return "youtube-video";
  try {
    const parsed = new URL(input);
    if (isYoutubeHostname(parsed.hostname)) {
      if (parsed.hostname.toLowerCase() === "youtu.be") {
        const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
        if (YOUTUBE_VIDEO_ID_RE.test(id)) return "youtube-video";
      } else {
        const cleanPath = parsed.pathname.replace(/\/+$/, "");
        if (cleanPath === "/watch") {
          const ytId = String(parsed.searchParams.get("v") || "").trim();
          if (YOUTUBE_VIDEO_ID_RE.test(ytId)) return "youtube-video";
        }
        if (YOUTUBE_EXT_PATH_RE.test(cleanPath)) return "youtube-video";
      }
    }
  } catch {
  }
  if (isGenericPublicWebUrl(input)) return "web-url";
  return "other";
}

export function validateBridgeVideoArg(value, { allowBareMedialist = false } = {}) {
  const parsed = parseBiliBridgeTarget(value);
  if (parsed.ok) return;
  if (parsed.code === "ambiguous-episode-id") {
    return parsed.message;
  }
  if (parsed.code === "medialist-requires-item" && !allowBareMedialist) {
    return parsed.message;
  }
  return undefined;
}
