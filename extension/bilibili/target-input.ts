import { parseBvid } from "../shared/brand.js";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import {
  isMedialistPage,
  parseBiliUrlTarget,
  type BiliResolvedTarget
} from "./video-id-shared.js";

export type BiliTargetInputParseResult =
  | { ok: true; target: BiliResolvedTarget }
  | { ok: false; code: "ambiguous-episode-id" | "medialist-requires-item" | "invalid"; message: string };

const BARE_AV_RE = /^av([1-9]\d*)$/i;
const BARE_EP_OR_SS_RE = /^(ep|ss)([1-9]\d*)$/i;
const PREFIXED_EP_OR_SS_RE = /^(bangumi|pgc|cheese|pugv):(ep|ss)([1-9]\d*)$/i;

export function buildAmbiguousEpisodeIdMessage(raw: string): string {
  const normalized = String(raw || "").trim().toLowerCase();
  const exampleType = normalized.startsWith("ss") ? "ss" : "ep";
  const exampleId = normalized.replace(/^(?:ep|ss)/, "") || "12345";
  return `无法区分 ${raw.trim()} 属于番剧还是课堂（两套编号空间独立）。请传入完整链接，或使用显式前缀 bangumi:${exampleType}${exampleId} / cheese:${exampleType}${exampleId}。`;
}

export function buildMedialistWithoutItemMessage(raw: string): string {
  return `链接 ${raw.trim()} 是不含具体单集参数（bvid/oid）的播单入口，无法直接执行单视频操作。请改用 collections 命令检索播单，或指定具体单集链接。`;
}

export function parseBiliTargetInput(raw: string): BiliTargetInputParseResult {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return { ok: false, code: "invalid", message: "视频目标不能为空。" };
  }

  const bareBvid = parseBvid(trimmed);
  if (bareBvid) {
    return { ok: true, target: { kind: "ugc", bvid: bareBvid } };
  }

  const bareAv = trimmed.match(BARE_AV_RE);
  if (bareAv?.[1]) {
    return { ok: true, target: { kind: "ugc-av", aid: bareAv[1] } };
  }

  const episodeStorage = decodeBiliEpisodeStorageKey(trimmed);
  if (episodeStorage) {
    return {
      ok: true,
      target: {
        kind: episodeStorage.kind,
        targetType: "ep",
        id: episodeStorage.epId
      }
    };
  }

  const prefixed = trimmed.match(PREFIXED_EP_OR_SS_RE);
  if (prefixed?.[1] && prefixed[2] && prefixed[3]) {
    const ns = prefixed[1].toLowerCase();
    const kind = ns === "bangumi" || ns === "pgc" ? "bangumi" : "cheese";
    return {
      ok: true,
      target: {
        kind,
        targetType: prefixed[2].toLowerCase() === "ep" ? "ep" : "ss",
        id: prefixed[3]
      }
    };
  }

  if (BARE_EP_OR_SS_RE.test(trimmed)) {
    return {
      ok: false,
      code: "ambiguous-episode-id",
      message: buildAmbiguousEpisodeIdMessage(trimmed)
    };
  }

  const fromUrl = parseBiliUrlTarget(trimmed);
  if (fromUrl) {
    return { ok: true, target: fromUrl };
  }

  if (isMedialistPage(trimmed)) {
    return {
      ok: false,
      code: "medialist-requires-item",
      message: buildMedialistWithoutItemMessage(trimmed)
    };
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
      return `https://www.bilibili.com/bangumi/play/${target.targetType}${target.id}${t >= 0 ? `?t=${t}` : ""}`;
    case "cheese":
      return `https://www.bilibili.com/cheese/play/${target.targetType}${target.id}${t >= 0 ? `?t=${t}` : ""}`;
    case "ugc": {
      const p = target.pageIndex && target.pageIndex > 1 ? target.pageIndex : 1;
      const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
      return q ? `https://www.bilibili.com/video/${target.bvid}/?${q}` : `https://www.bilibili.com/video/${target.bvid}/`;
    }
    case "ugc-av": {
      const p = target.pageIndex && target.pageIndex > 1 ? target.pageIndex : 1;
      const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
      return q ? `https://www.bilibili.com/video/av${target.aid}/?${q}` : `https://www.bilibili.com/video/av${target.aid}/`;
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}
