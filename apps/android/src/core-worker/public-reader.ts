import { createTranslationStore } from "./translation";
import { createHistory } from "./history";
import type { AiContext } from "@biliscript/core/ai/types";
import { BILI_DM_VIEW_URL, buildBiliJsonRequest, type JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { buildUrlFromBiliTarget, parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  fetchBiliTargetUnit,
  fetchSubtitleBundle,
  fetchVideoMetaByAid,
  resolveBiliSubtitleAccessBlocker,
  type SubtitleTrack
} from "@biliscript/core/bilibili/video-api";
import { avToBvid, buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { isCid } from "@biliscript/core/shared/brand";
import { isRecord } from "@biliscript/core/shared/record";
import { hasReliableSubtitleTimestamps } from "@biliscript/core/shared/provenance";
import { createDanmakuDigestCache } from "@biliscript/core/shared/danmaku-digest";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import { resolveClipChapters } from "@biliscript/core/subtitle/chapters";
import { parseSubtitleCacheKey, SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { segmentSubtitles } from "@biliscript/core/subtitle/segmentation";
import {
  ASR_SUBTITLE_TRACK_ID,
  createAsrPseudoTrack,
  getLangFamily,
  isSameLangFamily,
  parseInterpretTargetLang,
  resolveAsrTrackLan,
  resolveSubtitleTrackOrigin,
  resolveTargetLang,
  sortSubtitleBodyByFrom
} from "@biliscript/core/subtitle/selection";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import {
  extractAsrLangFromTrackKey,
  isAsrVariantSourceKey,
  localTrackPrefix,
  subtitleSourceKey
} from "@biliscript/core/subtitle/source-key";
import type { ReaderLoadedSubtitles, ReaderSubtitles } from "./host-contracts";
import type { AndroidHttpPort } from "./http";
import { createSubtitleCacheAdapter, loadNativeSubtitles, type NativeSubtitleSource } from "./native-subtitles";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { OCR_MODEL_ID } from "@biliscript/core/settings/ocr-model";

interface ActiveClip extends NativeSubtitleSource {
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

function subtitleListState(payload: unknown) {
  if (!isRecord(payload) || payload.code !== 0) return "error";
  const subtitle = isRecord(payload.data) ? payload.data.subtitle : null;
  const tracks = isRecord(subtitle) ? subtitle.subtitles : null;
  return Array.isArray(tracks) && tracks.length === 0 ? "empty" : "unconfirmed";
}

function isReaderSubtitles(value: unknown): value is ReaderSubtitles {
  if (!value || typeof value !== "object") return false;
  const body = Reflect.get(value, "body");
  if (!Array.isArray(body)) return false;
  const trackId = Reflect.get(value, "trackId");
  const language = Reflect.get(value, "language");
  return (
    (trackId === undefined || typeof trackId === "string") &&
    (language === undefined || typeof language === "string")
  );
}

function resolveAsrMetadata(language: string, body: readonly SubtitleBodyItem[]) {
  const trackLan = resolveAsrTrackLan({ configuredLanguage: language, items: body });
  return {
    trackLan,
    language: getLangFamily(trackLan) || language || "auto"
  };
}

function asrReadingTrack(rawBody: SubtitleBodyItem[], language: string): Required<ReaderSubtitles> {
  const resolved = resolveAsrMetadata(language, rawBody);
  return {
    body: segmentForReading(rawBody, { kind: "asr", ...resolved }),
    language: resolved.language,
    trackId: ASR_SUBTITLE_TRACK_ID
  };
}

function asrFields({ body, language, trackId }: Required<ReaderSubtitles>) {
  const resolved = resolveAsrMetadata(language, body);
  return {
    subtitleBody: body,
    timestampsReliable: hasReliableSubtitleTimestamps(body),
    subtitleOptions: [createAsrPseudoTrack("语音转写", resolved.trackLan)],
    selectedSubtitleId: trackId,
    selectedSubtitleLang: resolved.language,
    subtitleSource: "offscreen_asr",
    subtitleFetchState: "ready",
    noSubtitleReason: null
  } satisfies AiContext;
}

function segmentForReading(
  rawBody: SubtitleBodyItem[],
  meta:
    | { kind: "asr"; language: string; trackLan: string }
    | { kind: "native"; track: SubtitleTrack }
): SubtitleBodyItem[] {
  const sortedInput = sortSubtitleBodyByFrom(rawBody) ?? [];
  if (sortedInput.length === 0) {
    return [];
  }
  const strategy = DEFAULT_SETTINGS.subtitleSegmentationStrategy;
  const segmented =
    meta.kind === "asr"
      ? segmentSubtitles(sortedInput, {
          strategy,
          selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
          selectedSubtitleLang: meta.language,
          trackLan: meta.trackLan,
          origin: "asr"
        })
      : segmentSubtitles(sortedInput, {
          strategy,
          selectedSubtitleId: meta.track.id,
          selectedSubtitleLang: meta.track.lan,
          trackLan: meta.track.lan,
          origin: meta.track.origin ?? resolveSubtitleTrackOrigin(meta.track),
          ...(meta.track.kind !== undefined ? { kind: meta.track.kind } : {}),
          ...(meta.track.source !== undefined ? { source: meta.track.source } : {})
        });
  return sortSubtitleBodyByFrom(segmented) ?? [];
}

export async function saveAsr(
  storage: StoragePort, clipKey: string, clip: AiContext,
  result: { sourceKey: string; body: SubtitleBodyItem[]; language: string }
) {
  const body = normalizeSubtitleItems(result.body);
  if (!body.length) throw new Error("未识别到有效字幕，请检查音轨和转写语言。");
  const key = `${SUBTITLE_CACHE_KEY_PREFIX}${clip.bvid}_${clip.cid}_${result.sourceKey}`;
  await createSubtitleCacheAdapter(storage, clipKey).save(key, body);
  return asrFields(asrReadingTrack(body, result.language));
}

const ocrTrack = {
  id: localTrackPrefix("ocr") + OCR_MODEL_ID, lan: "zh", lanDoc: "画面字幕",
  subtitleUrl: "", origin: "ocr", source: "ocr"
} satisfies SubtitleTrack;

function ocrCacheKey(bvid: string, cid: string) {
  const key = subtitleSourceKey({ kind: "track", trackId: ocrTrack.id });
  return `${SUBTITLE_CACHE_KEY_PREFIX}${bvid}_${cid}_${key}`;
}

function ocrFields(body: SubtitleBodyItem[]) {
  return {
    subtitleBody: body,
    timestampsReliable: hasReliableSubtitleTimestamps(body),
    subtitleOptions: [ocrTrack],
    selectedSubtitleId: ocrTrack.id,
    selectedSubtitleLang: ocrTrack.lan,
    subtitleFetchState: "ready",
    noSubtitleReason: null
  } satisfies AiContext;
}

export async function saveOcr(storage: StoragePort, clipKey: string, clip: AiContext, lines: SubtitleBodyItem[]) {
  const body = normalizeSubtitleItems(lines);
  if (!body.length || !clip.bvid || !clip.cid) throw new Error("无法保存画面字幕，请重新识别。");
  await createSubtitleCacheAdapter(storage, clipKey).save(ocrCacheKey(clip.bvid, clip.cid), body);
  return ocrFields(body);
}

async function readGenerated(storage: StoragePort, { clipKey, unit }: ActiveClip, trackId?: string) {
  if (unit.isPreview) return null;
  if (!trackId || trackId === ocrTrack.id) {
    const body = await createSubtitleCacheAdapter(storage, clipKey).load(ocrCacheKey(unit.storageBvid, unit.cid));
    if (body?.length) return { body, trackId: ocrTrack.id, language: ocrTrack.lan };
    if (trackId) return null;
  }
  const entries = await storage.listCacheEntries(SUBTITLE_CACHE_KEY_PREFIX);
  const latest = entries.filter(item => item.clipKey === clipKey)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  for (const { key } of latest) {
    const parsed = parseSubtitleCacheKey(key);
    if (parsed?.kind !== "raw" || !isAsrVariantSourceKey(parsed.trackKey)) continue;
    const body = await createSubtitleCacheAdapter(storage, clipKey).load(key);
    if (body?.length) return asrReadingTrack(body, extractAsrLangFromTrackKey(parsed.trackKey));
  }
  return null;
}

function videoTransport(http: AndroidHttpPort, referrer: string): JsonTransport {
  return async (url, options) => {
    const target = new URL(url);
    if (!/(^|\.)(?:bilibili|hdslb)\.com$/i.test(target.hostname)) {
      throw new Error("字幕地址不属于 B 站，请选择其他字幕。");
    }
    const response = await http.request({ ...buildBiliJsonRequest(url), ...options, referrer });
    if (response.ok) return response.json();
    await response.cancel();
    throw new Error(`B 站请求失败，HTTP ${response.status}`);
  };
}

export interface PlaybackLookup {
  mediaId: string;
  title: string;
  durationMs: number;
  coverPath: string;
}

export async function resolvePlayback(http: AndroidHttpPort, { mediaId, title, durationMs, coverPath }: PlaybackLookup) {
  if (!/^[1-9]\d{0,15}0$/.test(mediaId) || !Number.isSafeInteger(durationMs) || durationMs <= 0) return [];
  const aid = mediaId.slice(0, -1);
  const bvid = avToBvid(aid);
  const sessionTitle = title.trim();
  if (!bvid || !sessionTitle) return [];

  const transport = videoTransport(http, buildCanonicalVideoUrl(bvid, 1, "bilibili"));
  const meta = await fetchVideoMetaByAid(transport, aid);
  if (meta.aid !== aid || meta.bvid !== bvid) return [];

  if (meta.pages.some((page, index) => page.page !== index + 1 || !isCid(page.cid) ||
      !Number.isFinite(page.duration) || page.duration <= 0)) return [];
  const cover = /^\/bfs\/archive\/[a-f0-9]{40}(?=\.|$)/.exec(coverPath)?.[0];
  const sameCover = cover && meta.coverUrl && new URL(meta.coverUrl).pathname.startsWith(cover + ".");
  return meta.pages.filter(page =>
    (meta.title.trim() === sessionTitle || page.part === sessionTitle || sameCover) &&
    Math.abs(page.duration * 1000 - durationMs) <= 1000
  ).map(page => ({
    input: buildCanonicalVideoUrl(bvid, page.page, "bilibili"),
    title: `P${page.page} ${page.part || meta.title}`
  }));
}

export function createPublicReader(
  http: AndroidHttpPort,
  storage: StoragePort,
  signWbiUrl?: (url: string) => Promise<string>
) {
  let active: ActiveClip | undefined;
  let prepared: ActiveClip | undefined;
  const translations = createTranslationStore(storage, http);
  const history = createHistory(storage);
  const danmakuCache = createDanmakuDigestCache(storage);

  async function readTrack(source: ActiveClip, trackId?: string) {
    const { tracks } = source;
    if (!tracks) throw new Error("未能获取字幕列表，请重新打开视频。");
    const candidates = trackId === undefined ? tracks : tracks.filter(track => track.id === trackId);
    if (trackId !== undefined && !candidates.length) throw new Error("字幕轨道不存在，请重新选择。");
    return loadNativeSubtitles(storage, source, candidates);
  }

  async function readVideo(input: string) {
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
    let anonymousLookup = false;
    let lastResponse: unknown;
    const bundle = await fetchSubtitleBundle(async request => {
      const targetUrl =
        signWbiUrl && request.includes("/x/player/wbi/")
          ? await signWbiUrl(request).catch(() => request)
          : request;
      anonymousLookup = request.startsWith(`${BILI_DM_VIEW_URL}?`);
      lastResponse = undefined;
      lastResponse = await transport(targetUrl);
      return lastResponse;
    }, unit.subtitleBundleParams).catch(() => null);
    const tracks = bundle?.tracks ?? null;
    const listState = subtitleListState(lastResponse);
    const clip: AiContext = {
      site: "bilibili",
      bvid: storageBvid,
      cid,
      aid: unit.aid,
      url,
      title: meta.title,
      author: meta.author,
      ...(meta.authorMid ? { authorMid: meta.authorMid } : {}),
      ...(meta.coverUrl ? { coverUrl: meta.coverUrl } : {}),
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
      subtitleFetchState: bundle && listState !== "error" ? "empty" : "error",
      noSubtitleReason: unit.isPreview && !tracks?.length ? "bili-preview-only" :
        tracks?.length === 0 ? resolveBiliSubtitleAccessBlocker(meta, bundle) : null
    };
    const source = { clipKey, unit, tracks, transport };
    if (tracks?.length) {
      const loaded = await readTrack(source).catch(() => null);
      clip.subtitleFetchState = loaded ? "ready" : "error";
      if (loaded) {
        clip.subtitleBody = segmentForReading(loaded.body, { kind: "native", track: loaded.track });
        clip.timestampsReliable = hasReliableSubtitleTimestamps(clip.subtitleBody);
        clip.selectedSubtitleId = loaded.track.id;
        clip.selectedSubtitleLang = loaded.track.lan;
      }
    } else {
      const cached = await readGenerated(storage, source);
      if (cached) Object.assign(clip, cached.trackId === ocrTrack.id ? ocrFields(cached.body) : asrFields(cached));
    }
    const canTranscribe = !clip.noSubtitleReason || (anonymousLookup && clip.noSubtitleReason === "bili-login-required");
    const asrEligible = !unit.isPreview && canTranscribe && listState === "empty" && clip.subtitleFetchState === "empty";
    return { source, clip, asrEligible };
  }

  async function readForShare(input: string) {
    const { source: { clipKey }, clip } = await readVideo(input);
    await history.record(clipKey, clip);
    return { clipKey, clip };
  }

  async function prepareOpen(input: string) {
    const { source, clip, asrEligible } = await readVideo(input);
    const { unit, clipKey } = source;
    const { meta, storageBvid } = unit;
    const pages = meta.pages.map(({ page, part, epId }) => ({
      title: part || `第${page}集`,
      input: unit.contentKind === "ugc"
        ? buildCanonicalVideoUrl(storageBvid, page, "bilibili")
        : `${unit.contentKind}:ep${epId}`
    }));
    const secondary = clip.selectedSubtitleId && clip.subtitleBody?.length
      ? await translations.restore(clipKey, clip.selectedSubtitleId, clip.subtitleBody, clip.selectedSubtitleLang)
      : undefined;
    const cachedDanmaku = await danmakuCache.load(clipKey).catch(() => null);
    if (cachedDanmaku) {
      clip.danmakuDigest = cachedDanmaku;
      clip.danmakuStatus = "present";
    }
    const snapshot = { clipKey, clip, asrEligible, pages, secondary, ...await history.record(clipKey, clip) };
    prepared = source;
    return snapshot;
  }

  function finishOpen(clipKey: string | null) {
    const source = prepared;
    prepared = undefined;
    if (clipKey === null) return;
    if (source?.clipKey !== clipKey) throw new Error("视频已切换，请重新打开。");
    active = source;
  }

  async function open(input: string) {
    const snapshot = await prepareOpen(input);
    finishOpen(snapshot.clipKey);
    return snapshot;
  }

  async function loadSubtitleTrack(clipKey: string, trackId?: string): Promise<ReaderSubtitles> {
    if (active?.clipKey !== clipKey) throw new Error("当前视频已切换，请重新打开视频。");
    if (trackId === ASR_SUBTITLE_TRACK_ID || trackId === ocrTrack.id || (trackId === undefined && !active.tracks?.length)) {
      const cached = await readGenerated(storage, active, trackId);
      if (cached) return cached;
    }
    const loaded = await readTrack(active, trackId);
    if (!loaded) {
      return { body: [] };
    }
    const body = segmentForReading(loaded.body, { kind: "native", track: loaded.track });
    return { body, trackId: loaded.track.id, language: loaded.track.lan };
  }

  async function loadSubtitles(clipKey: string, trackId?: string): Promise<ReaderLoadedSubtitles> {
    const track = await loadSubtitleTrack(clipKey, trackId);
    const timestampsReliable = hasReliableSubtitleTimestamps(track.body);
    if (!track.trackId || !track.body.length) return { ...track, timestampsReliable };
    const restored = await translations.restore(clipKey, track.trackId, track.body, track.language);
    return {
      ...track, timestampsReliable,
      ...(isReaderSubtitles(restored) && restored.body.length > 0 ? { secondary: restored } : {})
    };
  }

  async function prepareTranslation(clipKey: string, trackId: string | null, targetLanguage: string) {
    const { body, trackId: selected, language } = await loadSubtitleTrack(clipKey, trackId ?? undefined);
    if (!body.length || !selected) throw new Error("没有可翻译的字幕，请选择其他字幕轨。");
    const parsedTarget = parseInterpretTargetLang(targetLanguage);
    const effectiveTarget =
      parsedTarget && isSameLangFamily(language, parsedTarget)
        ? resolveTargetLang(language, parsedTarget)
        : targetLanguage;
    const source = await translations.prepare(clipKey, selected, body, language, effectiveTarget);
    return { ...source, timestampsReliable: hasReliableSubtitleTimestamps(body) };
  }

  return { history, open, prepareOpen, finishOpen, readForShare, loadSubtitles, prepareTranslation, finishTranslation: translations.finish };
}
