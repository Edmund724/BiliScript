import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { resolveTargetLang } from "@biliscript/core/subtitle/selection";
import { createTranslationStore } from "./translation";
import { createHistory } from "./history";
import type { AiContext } from "@biliscript/core/ai/types";
import { buildBiliJsonRequest, type JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { buildUrlFromBiliTarget, parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  resolveBiliSubtitleAccessBlocker,
  type ResolvedBiliTargetUnit,
  type SubtitleTrack
} from "@biliscript/core/bilibili/video-api";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { isCid } from "@biliscript/core/shared/brand";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import { loadPreferredNativeSubtitleCore, type SubtitleBodyCacheAdapter } from "@biliscript/core/subtitle/body";
import { resolveClipChapters } from "@biliscript/core/subtitle/chapters";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import type { AndroidHttpPort } from "./http";

interface ActiveClip {
  clipKey: string;
  unit: ResolvedBiliTargetUnit;
  transport: JsonTransport;
  tracks: SubtitleTrack[] | null;
}

async function resolveInput(http: AndroidHttpPort, input: string) {
  if (!/^https?:\/\//i.test(input)) return parseBiliTargetInput(input);
  const source = new URL(input);
  const target = source.hostname === "b23.tv" || source.hostname === "bili2233.cn"
    ? await http.resolveShortLink(source.href) : source;
  if (target.protocol !== "https:" || target.port || target.username || target.password ||
      !["www.bilibili.com", "m.bilibili.com", "bilibili.com"].includes(target.hostname)) {
    throw new Error("无法识别视频地址，请使用 B 站官方 HTTPS 链接。");
  }
  return parseBiliTargetInput(target.href);
}

function subtitleCache(storage: StoragePort, clipKey: string): SubtitleBodyCacheAdapter<SubtitleBodyItem> {
  return {
    getCacheKey: ({ bvid, cid, identity }) =>
      `${SUBTITLE_CACHE_KEY_PREFIX}${bvid}_${cid}_${subtitleSourceKey(identity)}`,
    async load(key) {
      const items = normalizeSubtitleItems(await storage.get("cache", key));
      if (items.length) await storage.touchCacheEntry(key);
      return items;
    },
    save: (key, body) => storage.writeCacheEntry(key, body, { family: SUBTITLE_CACHE_KEY_PREFIX, clipKey }),
    clear: (key) => storage.remove("cache", key)
  };
}

function videoTransport(http: AndroidHttpPort, referrer: string): JsonTransport {
  return async (url) => {
    const target = new URL(url);
    if (!/(^|\.)(?:bilibili|hdslb)\.com$/i.test(target.hostname)) {
      throw new Error("字幕地址不属于 B 站，请选择其他字幕。");
    }
    const response = await http.request({ ...buildBiliJsonRequest(url), referrer });
    if (response.ok) return response.json();
    await response.cancel();
    throw new Error(`B 站请求失败，HTTP ${response.status}`);
  };
}

export function createPublicReader(http: AndroidHttpPort, storage: StoragePort) {
  let active: ActiveClip | undefined;
  const translations = createTranslationStore(storage);
  const history = createHistory(storage);

  async function getSettings() {
    const value = await storage.get("sync", "androidPreferences") as { mode?: string; palette?: string } | undefined;
    return {
      ...DEFAULT_SETTINGS,
      readerTheme: value?.mode ?? "system",
      readerPalette: value?.palette ?? DEFAULT_SETTINGS.readerPalette
    };
  }

  async function readTrack({ clipKey, unit, tracks, transport }: ActiveClip, trackId?: string) {
    if (!tracks) throw new Error("未能获取字幕列表，请重新打开视频。");
    const candidates = trackId === undefined ? tracks : tracks.filter(track => track.id === trackId);
    if (trackId !== undefined && !candidates.length) throw new Error("字幕轨道不存在，请重新选择。");
    const lease = storage.acquireActiveClipLock(clipKey);
    try {
      return await loadPreferredNativeSubtitleCore({
        site: "bilibili",
        bvid: unit.storageBvid,
        cid: unit.cid,
        videoDuration: unit.duration,
        isPreview: unit.isPreview,
        tracks: candidates,
        cache: subtitleCache(storage, clipKey),
        fetchBodyForUrl: async url => normalizeSubtitleItems(await fetchSubtitleBodyJson(transport, url))
      });
    } finally {
      lease.release();
    }
  }

  async function open(input: string) {
    const parsed = await resolveInput(http, input.trim());
    if (!parsed.ok) throw new Error("无法识别视频，请检查 B 站链接或视频编号。");
    const { target } = parsed;
    const options = "pageIndex" in target ? { pageIndex: target.pageIndex } : {};
    const metadata = videoTransport(http, buildUrlFromBiliTarget(target));
    const unit = await fetchBiliTargetUnit(metadata, target, options);
    const { meta, storageBvid, cid, page, pageCount, pageIndex, duration } = unit;
    const expectedPage = unit.contentKind === "ugc" ? options.pageIndex ?? 1 : pageIndex;
    const invalidPage = page ? page.cid !== cid || page.page !== expectedPage : expectedPage !== 1;
    if (!isCid(cid) || invalidPage) {
      throw new Error("无法定位视频分 P，请检查链接。");
    }
    const url = buildCanonicalVideoUrl(storageBvid, pageIndex, "bilibili");
    const transport = videoTransport(http, url);
    const clipKey = buildBilingualVideoKey("bilibili", storageBvid, cid);
    const bundle = await fetchSubtitleBundle(transport, unit.subtitleBundleParams).catch(() => null);
    const tracks = bundle?.tracks ?? null;
    const clip: AiContext = {
      site: "bilibili",
      bvid: storageBvid,
      cid,
      aid: unit.aid,
      url,
      title: meta.title,
      author: meta.author,
      ...(meta.authorMid ? { authorMid: meta.authorMid } : {}),
      uploadDate: meta.uploadDate,
      description: meta.description,
      tags: meta.tags,
      tagsStatus: meta.tagsStatus,
      pageIndex,
      pageCount,
      pageTitle: unit.pageTitle,
      videoDuration: duration,
      chapters: resolveClipChapters({
        site: "bilibili",
        nativeChapters: bundle?.chapters ?? [],
        description: meta.description,
        duration,
        pageIndex,
        pageCount
      }),
      subtitleOptions: (tracks ?? []).map(track => ({ ...track, subtitleUrl: "" })),
      subtitleBody: [],
      subtitleFetchState: bundle ? "empty" : "error",
      noSubtitleReason: tracks?.length === 0 ? resolveBiliSubtitleAccessBlocker(meta, bundle) : null
    };
    active = { clipKey, unit, tracks, transport };
    if (tracks?.length) {
      const loaded = await readTrack(active).catch(() => null);
      clip.subtitleFetchState = loaded ? "ready" : "error";
      if (loaded) {
        clip.subtitleBody = loaded.body;
        clip.selectedSubtitleId = loaded.track.id;
        clip.selectedSubtitleLang = loaded.track.lan;
      }
    }
    const pages = meta.pages.map(({ page, part, epId }) => ({
      title: part || `第${page}集`,
      input: unit.contentKind === "ugc"
        ? buildCanonicalVideoUrl(storageBvid, page, "bilibili")
        : `${unit.contentKind}:ep${epId}`
    }));
    const secondary = clip.selectedSubtitleId && clip.subtitleBody?.length
      ? await translations.restore(clipKey, clip.selectedSubtitleId, clip.subtitleBody,
          resolveTargetLang(clip.selectedSubtitleLang, DEFAULT_SETTINGS.readerBilingualTargetLang))
      : undefined;
    return { clipKey, clip, pages, secondary, ...await history.record(clipKey, clip) };
  }

  async function loadSubtitles(clipKey: string, trackId?: string) {
    if (active?.clipKey !== clipKey) throw new Error("当前视频已切换，请重新打开视频。");
    const loaded = await readTrack(active, trackId);
    return loaded ? { body: loaded.body, trackId: loaded.track.id, language: loaded.track.lan } : { body: [] };
  }

  async function prepareTranslation(clipKey: string, trackId: string | null, targetLanguage: string) {
    const { body, trackId: selected, language } = await loadSubtitles(clipKey, trackId ?? undefined);
    if (!body.length || !selected) throw new Error("没有可翻译的字幕，请选择其他字幕轨。");
    return translations.prepare(clipKey, selected, body, language, targetLanguage);
  }

  return { history, open, getSettings, loadSubtitles, prepareTranslation, finishTranslation: translations.finish };
}
