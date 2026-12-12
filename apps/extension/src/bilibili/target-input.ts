import { parseBvid } from "@biliscript/core/shared/brand";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import { isMedialistPage, parseBiliUrlTarget, type BiliResolvedTarget } from "./video-id-shared.js";

export type BiliTargetInputParseResult =
  | { ok: true; target: BiliResolvedTarget }
  | { ok: false; code: "ambiguous-episode-id" | "medialist-requires-item" | "invalid"; message: string };

const BARE_AV_RE = /^av([1-9]\d*)$/i;
const BARE_EP_OR_SS_RE = /^(ep|ss)([1-9]\d*)$/i;
const PREFIXED_RE = /^(bangumi|pgc|cheese|pugv):(ep|ss)([1-9]\d*)$/i;

export function buildAmbiguousEpisodeIdMessage(raw: string): string {
  const t = String(raw || "").trim();
  const n = t.toLowerCase();
  const p = n.startsWith("ss") ? "ss" : "ep";
  const id = n.replace(/^(?:ep|ss)/, "") || "12345";
  return `无法区分 ${t} 属于番剧还是课堂（两套编号空间独立）。请传入完整链接，或使用显式前缀 bangumi:${p}${id} / cheese:${p}${id}。`;
}

export function buildMedialistWithoutItemMessage(raw: string): string {
  return `链接 ${raw.trim()} 是不含具体单集参数（bvid/oid）的播单入口，无法直接执行单视频操作。请改用 collections 命令检索播单，或指定具体单集链接。`;
}

function normalizeBiliInputUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host === "bilibili.com" || host === "m.bilibili.com") {
      parsed.hostname = "www.bilibili.com";
      return parsed.toString();
    }
  } catch {
    return raw;
  }
  return raw;
}

export function parseBiliTargetInput(raw: string): BiliTargetInputParseResult {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, code: "invalid", message: "视频目标不能为空。" };
  const bv = parseBvid(s);
  if (bv) return { ok: true, target: { kind: "ugc", bvid: bv } };
  const av = s.match(BARE_AV_RE)?.[1];
  if (av) return { ok: true, target: { kind: "ugc-av", aid: av } };
  const epKey = decodeBiliEpisodeStorageKey(s);
  if (epKey) return { ok: true, target: { kind: epKey.kind, targetType: "ep", id: epKey.epId } };
  const pre = s.match(PREFIXED_RE);
  if (pre?.[1] && pre[2] && pre[3]) {
    const ns = pre[1].toLowerCase();
    return {
      ok: true,
      target: {
        kind: ns === "bangumi" || ns === "pgc" ? "bangumi" : "cheese",
        targetType: pre[2].toLowerCase() === "ep" ? "ep" : "ss",
        id: pre[3]
      }
    };
  }
  if (BARE_EP_OR_SS_RE.test(s)) {
    return { ok: false, code: "ambiguous-episode-id", message: buildAmbiguousEpisodeIdMessage(s) };
  }
  const normalizedUrl = normalizeBiliInputUrl(s);
  const fromUrl = parseBiliUrlTarget(normalizedUrl);
  if (fromUrl) return { ok: true, target: fromUrl };
  if (isMedialistPage(normalizedUrl)) {
    return { ok: false, code: "medialist-requires-item", message: buildMedialistWithoutItemMessage(s) };
  }
  return {
    ok: false,
    code: "invalid",
    message: "请传入有效的 B 站链接、BV 号、av 号、bangumi:ep|ss<id>、cheese:ep|ss<id> 或 YouTube 视频 ID。"
  };
}

export function buildUrlFromBiliTarget(target: BiliResolvedTarget, timeSec?: number): string {
  const t = typeof timeSec === "number" && Number.isFinite(timeSec) && timeSec >= 0 ? Math.floor(timeSec) : -1;
  switch (target.kind) {
    case "bangumi":
    case "cheese":
      return `https://www.bilibili.com/${target.kind}/play/${target.targetType}${target.id}${t >= 0 ? `?t=${t}` : ""}`;
    case "ugc":
    case "ugc-av": {
      const p = target.pageIndex && target.pageIndex > 1 ? target.pageIndex : 1;
      const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
      const seg = target.kind === "ugc" ? target.bvid : `av${target.aid}`;
      return `https://www.bilibili.com/video/${seg}/${q ? `?${q}` : ""}`;
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}
