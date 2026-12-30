import {
  createActiveClipHistoricalFrameSession,
  type ClipHistoricalFrameSession,
  type ClipHistoricalFrameSnapshot
} from "../chat/clip-video-frame-capture.js";
import { getActiveReaderDocument, getActiveReaderWindow } from "@biliscript/reader/shared/active-host";
import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  extractYoutubeVideoId,
  getSiteCapabilities,
  normalizeSiteId,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import {
  filterDistinctFrames,
  isDarkFrame,
  type FrameDedupeOptions,
  type FrameVisualFingerprint
} from "@biliscript/core/shared/frame-dedupe";
import { drawSourceFrameFingerprint } from "../live/frame-fingerprint.js";
import {
  DEFAULT_NOTE_KEYFRAME_CAPTION,
  parseNoteKeyframeMarkerLine,
  type ParsedNoteKeyframeMarkerLine
} from "@biliscript/core/notes/keyframe-marker";
import { scanMarkdownBodyLines } from "@biliscript/core/notes/markdown-scan";
import { buildNoteTimestampDeepLink } from "@biliscript/core/notes/template";
import type { NoteKeyframeCandidate } from "@biliscript/reader/notes/turn-frame-cache";

export type { NoteKeyframeCandidate } from "@biliscript/reader/notes/turn-frame-cache";
export { DEFAULT_NOTE_KEYFRAME_CAPTION, parseNoteKeyframeMarkerLine };

export const MAX_NOTE_KEYFRAMES = 6;
export const NOTE_KEYFRAME_CACHE_TOLERANCE_SECONDS = 2;
export const NOTE_KEYFRAME_MAX_WIDTH = 800;
export const NOTE_KEYFRAME_WEBP_QUALITY = 0.72;
export const NOTE_KEYFRAME_JPEG_QUALITY = 0.75;

const BASE64_DATA_URL_RE = /^data:([^;,]+);base64,([\s\S]+)$/i;

export interface NoteKeyframeResolveContext {
  site: SiteId;
  bvid: string;
  videoId: string;
  cid: string;
  pageUrl: string;
  includeKeyframes: boolean;
  capturedFrames?: readonly NoteKeyframeCandidate[];
}

export type ResolveNoteKeyframesFn = (
  markdown: string,
  context: NoteKeyframeResolveContext
) => Promise<string> | string;

export interface ParsedNoteKeyframeMarker extends ParsedNoteKeyframeMarkerLine {
  lineIndex: number;
}

export type NoteKeyframeHistoricalSession = ClipHistoricalFrameSession;

export interface NoteKeyframeEncodeInput {
  dataUrl: string;
  maxWidth: number;
  webpQuality: number;
  jpegQuality: number;
}

export interface DecodedKeyframeImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose?: () => void;
}

export interface ReencodeKeyframeDeps {
  decodeImage?: (dataUrl: string) => Promise<DecodedKeyframeImage>;
  createCanvas?: () => HTMLCanvasElement;
}

export interface ResolveNoteKeyframesOptions {
  supportsHistoricalFrameCapture?: boolean;
  maxKeyframes?: number;
  cacheToleranceSeconds?: number;
  maxWidth?: number;
  webpQuality?: number;
  jpegQuality?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  dedupeOptions?: FrameDedupeOptions;
  probeFingerprint?: (dataUrl: string) => Promise<FrameVisualFingerprint | null>;
  createHistoricalSession?: (input: {
    site: SiteId;
    bvid: string;
    cid: string;
  }) => NoteKeyframeHistoricalSession;
  reencodeDataUrl?: (input: NoteKeyframeEncodeInput) => Promise<string>;
}

export function sanitizeKeyframeAlt(text: string): string {
  return String(text ?? "")
    .replace(/[\[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fitKeyframeDimensions(
  width: number,
  height: number,
  maxWidth: number = NOTE_KEYFRAME_MAX_WIDTH
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("无效的关键帧尺寸");
  }
  const safeMaxWidth = Math.max(1, Math.round(maxWidth));
  if (width <= safeMaxWidth) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height))
    };
  }
  const scale = safeMaxWidth / width;
  return {
    width: safeMaxWidth,
    height: Math.max(1, Math.round(height * scale))
  };
}

async function decodeKeyframeDataUrlDefault(dataUrl: string): Promise<DecodedKeyframeImage> {
  const trimmed = String(dataUrl ?? "").trim();
  const match = trimmed.match(BASE64_DATA_URL_RE);
  const base64Payload = match?.[2];
  if (match && base64Payload && typeof globalThis.createImageBitmap === "function") {
    const mime = match[1] || "image/jpeg";
    const bytes = new Uint8Array(base64ToBytes(base64Payload));
    const activeWin = getActiveReaderWindow() as Window & { Blob?: typeof Blob };
    const BlobCtor = activeWin?.Blob ?? Blob;
    const blob = new BlobCtor([bytes], { type: mime });
    const bitmap = await globalThis.createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      dispose: () => {
        try {
          bitmap.close?.();
        } catch {
        }
      }
    };
  }

  const activeWin = getActiveReaderWindow() as Window & { Image?: typeof Image };
  const ImageCtor = activeWin?.Image ?? Image;
  return await new Promise<DecodedKeyframeImage>((resolve, reject) => {
    const img = new ImageCtor();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height
      });
    };
    img.onerror = () => {
      reject(new Error("关键帧图像解码失败"));
    };
    img.src = trimmed;
  });
}

function encodeDecodedKeyframe(
  decoded: DecodedKeyframeImage,
  input: NoteKeyframeEncodeInput,
  createCanvas: () => HTMLCanvasElement
): string {
  const { width, height } = fitKeyframeDimensions(
    decoded.width,
    decoded.height,
    input.maxWidth
  );
  const canvas = createCanvas();
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("canvas 2d 上下文不可用");
  }
  ctx.drawImage(decoded.source, 0, 0, width, height);

  const webpUrl = canvas.toDataURL("image/webp", input.webpQuality);
  if (typeof webpUrl === "string" && webpUrl.startsWith("data:image/webp")) {
    return webpUrl;
  }
  const jpegUrl = canvas.toDataURL("image/jpeg", input.jpegQuality);
  if (typeof jpegUrl === "string" && jpegUrl.startsWith("data:image/jpeg")) {
    return jpegUrl;
  }
  throw new Error("关键帧画布重编码失败");
}

export async function reencodeKeyframeDataUrl(
  input: NoteKeyframeEncodeInput,
  deps: ReencodeKeyframeDeps = {}
): Promise<string> {
  const decodeImage = deps.decodeImage ?? decodeKeyframeDataUrlDefault;
  const createCanvas =
    deps.createCanvas ?? (() => getActiveReaderDocument().createElement("canvas"));

  const decoded = await decodeImage(input.dataUrl);
  try {
    return encodeDecodedKeyframe(decoded, input, createCanvas);
  } finally {
    decoded.dispose?.();
  }
}

function scanKeyframeMarkers(lines: readonly string[]): ParsedNoteKeyframeMarker[] {
  const markers: ParsedNoteKeyframeMarker[] = [];
  scanMarkdownBodyLines(lines, (line, index, inBody) => {
    if (!inBody) {
      return;
    }
    const parsed = parseNoteKeyframeMarkerLine(line);
    if (parsed) {
      markers.push({ lineIndex: index, ...parsed });
    }
  });
  return markers;
}

interface PooledKeyframeCandidate extends NoteKeyframeCandidate {
  fingerprint?: FrameVisualFingerprint;
}

function findClosestCandidateWithinTolerance(
  pool: readonly PooledKeyframeCandidate[],
  targetSeconds: number,
  toleranceSeconds: number,
  dedupeOptions?: FrameDedupeOptions
): PooledKeyframeCandidate | null {
  let bestLit: PooledKeyframeCandidate | null = null;
  let bestLitDelta = Number.POSITIVE_INFINITY;
  let bestAny: PooledKeyframeCandidate | null = null;
  let bestAnyDelta = Number.POSITIVE_INFINITY;
  for (const candidate of pool) {
    const delta = Math.abs(candidate.seconds - targetSeconds);
    if (delta > toleranceSeconds) {
      continue;
    }
    if (delta < bestAnyDelta) {
      bestAny = candidate;
      bestAnyDelta = delta;
    }
    if (!candidate.fingerprint || !isDarkFrame(candidate.fingerprint, dedupeOptions)) {
      if (delta < bestLitDelta) {
        bestLit = candidate;
        bestLitDelta = delta;
      }
    }
  }
  return bestLit ?? bestAny;
}

function formatCaptionLine(
  marker: ParsedNoteKeyframeMarker,
  context: Pick<NoteKeyframeResolveContext, "site" | "bvid" | "videoId" | "pageUrl">
): string {
  const deepLink = buildNoteTimestampDeepLink(marker.seconds, {
    site: context.site,
    pageUrl: context.pageUrl,
    bvid: context.bvid,
    videoId: context.videoId
  });
  if (deepLink) {
    return `*▲ [${marker.clock}](${deepLink}) ${marker.caption}*`;
  }
  return `*▲ ${marker.clock} ${marker.caption}*`;
}

export function formatNoteKeyframeCaptionLines(
  markdown: string,
  context: Pick<NoteKeyframeResolveContext, "site" | "bvid" | "videoId" | "pageUrl">
): string {
  const source = String(markdown ?? "");
  if (!source) {
    return source;
  }
  const lineBreak = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const markers = scanKeyframeMarkers(lines);
  if (markers.length === 0) {
    return source;
  }
  for (const marker of markers) {
    lines[marker.lineIndex] = formatCaptionLine(marker, context);
  }
  return lines.join(lineBreak);
}

function formatEmbeddedKeyframe(
  marker: ParsedNoteKeyframeMarker,
  dataUrl: string,
  context: NoteKeyframeResolveContext,
  lineBreak: string
): string {
  const alt = sanitizeKeyframeAlt(`${marker.clock} ${marker.caption}`) || marker.clock;
  const captionLine = formatCaptionLine(marker, context);
  return `![${alt}](${dataUrl})${lineBreak}${captionLine}`;
}

function snapshotToCandidate(
  snapshot: ClipHistoricalFrameSnapshot
): PooledKeyframeCandidate | null {
  if (!snapshot?.jpegBytes || snapshot.jpegBytes.length === 0) {
    return null;
  }
  const seconds = Number(snapshot.currentTime);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return {
    seconds,
    dataUrl: `data:image/jpeg;base64,${bytesToBase64(snapshot.jpegBytes)}`,
    ...(snapshot.fingerprint ? { fingerprint: snapshot.fingerprint } : {})
  };
}

function resolveKeyframeVideoRef(context: NoteKeyframeResolveContext): VideoRef | null {
  const site = normalizeSiteId(context.site);
  const primaryId =
    site === "youtube" ? context.videoId || context.bvid : context.bvid || context.videoId;
  const fromPair = fromLegacyVideoStoragePair({
    site,
    bvid: primaryId,
    cid: context.cid
  });
  if (fromPair) {
    return fromPair;
  }
  switch (site) {
    case "youtube":
      return createYoutubeVideoRef(extractYoutubeVideoId(context.pageUrl));
    case "bilibili":
      return null;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

function toHistoricalSessionInput(ref: VideoRef): { site: SiteId; bvid: string; cid: string } {
  const pair = toLegacyVideoStoragePair(ref);
  switch (ref.site) {
    case "bilibili":
      return { site: "bilibili", bvid: pair.bvid, cid: pair.cid };
    case "youtube":
      return { site: "youtube", bvid: pair.bvid, cid: pair.cid };
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

export async function resolveNoteKeyframes(
  markdown: string,
  context: NoteKeyframeResolveContext,
  options: ResolveNoteKeyframesOptions = {}
): Promise<string> {
  const source = String(markdown ?? "");
  if (!source) {
    return source;
  }

  const lineBreak = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const markers = scanKeyframeMarkers(lines);
  if (markers.length === 0) {
    return source;
  }

  if (!context.includeKeyframes) {
    for (const marker of markers) {
      lines[marker.lineIndex] = formatCaptionLine(marker, context);
    }
    return lines.join(lineBreak);
  }

  const site = normalizeSiteId(context.site);
  const maxKeyframes = Math.max(0, options.maxKeyframes ?? MAX_NOTE_KEYFRAMES);
  const toleranceSeconds = Math.max(
    0,
    options.cacheToleranceSeconds ?? NOTE_KEYFRAME_CACHE_TOLERANCE_SECONDS
  );
  const maxWidth = options.maxWidth ?? NOTE_KEYFRAME_MAX_WIDTH;
  const webpQuality = options.webpQuality ?? NOTE_KEYFRAME_WEBP_QUALITY;
  const jpegQuality = options.jpegQuality ?? NOTE_KEYFRAME_JPEG_QUALITY;
  const supportsHistorical =
    options.supportsHistoricalFrameCapture ??
    getSiteCapabilities(site).supportsHistoricalFrameCapture;
  const createSession =
    options.createHistoricalSession ??
    ((input) =>
      createActiveClipHistoricalFrameSession(
        input,
        options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}
      ));
  const decodedCache = new Map<string, Promise<DecodedKeyframeImage>>();
  const getDecodedDefault = (dataUrl: string): Promise<DecodedKeyframeImage> => {
    let pending = decodedCache.get(dataUrl);
    if (!pending) {
      pending = decodeKeyframeDataUrlDefault(dataUrl);
      decodedCache.set(dataUrl, pending);
    }
    return pending;
  };
  const useSharedDecode =
    options.reencodeDataUrl === undefined && options.probeFingerprint === undefined;
  const reencode =
    options.reencodeDataUrl ??
    ((input) =>
      useSharedDecode
        ? getDecodedDefault(input.dataUrl).then((decoded) =>
            encodeDecodedKeyframe(decoded, input, () =>
              getActiveReaderDocument().createElement("canvas")
            )
          )
        : reencodeKeyframeDataUrl(input));
  const probeFingerprint =
    options.probeFingerprint ??
    (options.reencodeDataUrl === undefined
      ? async (dataUrl) => {
          try {
            const decoded = await getDecodedDefault(dataUrl);
            return (
              drawSourceFrameFingerprint(decoded.source, () =>
                getActiveReaderDocument().createElement("canvas")
              ) ?? null
            );
          } catch {
            return null;
          }
        }
      : undefined);

  const candidatePool: PooledKeyframeCandidate[] = [];
  for (const frame of context.capturedFrames ?? []) {
    if (
      frame &&
      Number.isFinite(frame.seconds) &&
      frame.seconds >= 0 &&
      typeof frame.dataUrl === "string" &&
      frame.dataUrl.trim().startsWith("data:image/")
    ) {
      candidatePool.push({ seconds: frame.seconds, dataUrl: frame.dataUrl.trim() });
    }
  }

  const videoRef = resolveKeyframeVideoRef(context);
  const canCaptureHistorical = supportsHistorical && videoRef !== null;

  const encodedCache = new Map<string, string>();
  const fingerprintCache = new Map<string, FrameVisualFingerprint | null>();
  const selectedEntries: Array<{
    marker: ParsedNoteKeyframeMarker;
    candidate: PooledKeyframeCandidate;
    fingerprint?: FrameVisualFingerprint;
  }> = [];
  let historicalSession: NoteKeyframeHistoricalSession | null = null;

  const resolveCandidateFingerprint = async (
    candidate: PooledKeyframeCandidate
  ): Promise<FrameVisualFingerprint | undefined> => {
    if (candidate.fingerprint) {
      return candidate.fingerprint;
    }
    if (!probeFingerprint) {
      return undefined;
    }
    const cached = fingerprintCache.get(candidate.dataUrl);
    if (cached !== undefined) {
      if (cached) {
        candidate.fingerprint = cached;
        return cached;
      }
      return undefined;
    }
    try {
      const probed = await probeFingerprint(candidate.dataUrl);
      fingerprintCache.set(candidate.dataUrl, probed ?? null);
      if (probed) {
        candidate.fingerprint = probed;
        return probed;
      }
      return undefined;
    } catch {
      fingerprintCache.set(candidate.dataUrl, null);
      return undefined;
    }
  };

  try {
    for (const [index, marker] of markers.entries()) {
      if (index >= maxKeyframes || options.signal?.aborted) {
        lines[marker.lineIndex] = formatCaptionLine(marker, context);
        continue;
      }

      let rawCandidate = findClosestCandidateWithinTolerance(
        candidatePool,
        marker.seconds,
        toleranceSeconds,
        options.dedupeOptions
      );

      if (!rawCandidate && canCaptureHistorical && videoRef) {
        try {
          if (!historicalSession) {
            historicalSession = createSession(toHistoricalSessionInput(videoRef));
          }
          const snapshots = await historicalSession.capture(marker.seconds, {
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(options.signal !== undefined ? { signal: options.signal } : {})
          });
          const captured: PooledKeyframeCandidate[] = [];
          for (const snapshot of snapshots ?? []) {
            const converted = snapshotToCandidate(snapshot);
            if (converted) {
              captured.push(converted);
              candidatePool.push(converted);
            }
          }
          if (captured.length > 0) {
            rawCandidate = findClosestCandidateWithinTolerance(
              captured,
              marker.seconds,
              Number.POSITIVE_INFINITY,
              options.dedupeOptions
            );
          }
        } catch (error) {
          logWarn("[BILISCRIPT] historical keyframe capture degraded", error);
        }
      }

      if (!rawCandidate) {
        lines[marker.lineIndex] = formatCaptionLine(marker, context);
        continue;
      }

      const fingerprint = await resolveCandidateFingerprint(rawCandidate);
      selectedEntries.push({
        marker,
        candidate: rawCandidate,
        ...(fingerprint ? { fingerprint } : {})
      });
    }

    const droppedLineIndices = new Set<number>();
    const fingerprinted = selectedEntries
      .filter(
        (entry): entry is typeof entry & { fingerprint: FrameVisualFingerprint } =>
          entry.fingerprint !== undefined
      )
      .map((entry) => ({
        lineIndex: entry.marker.lineIndex,
        timestampSec: entry.marker.seconds,
        dhash: entry.fingerprint.dhash,
        meanLuma: entry.fingerprint.meanLuma,
        lumaStdDev: entry.fingerprint.lumaStdDev
      }));
    const hasUnfingerprinted = selectedEntries.length > fingerprinted.length;
    if (fingerprinted.length > 0) {
      const deduped = filterDistinctFrames(fingerprinted, {
        ...options.dedupeOptions,
        keepFallbackWhenEmpty:
          options.dedupeOptions?.keepFallbackWhenEmpty ?? !hasUnfingerprinted
      });
      for (const dropped of deduped.dropped) {
        droppedLineIndices.add(dropped.item.lineIndex);
      }
    }

    for (const entry of selectedEntries) {
      if (droppedLineIndices.has(entry.marker.lineIndex)) {
        lines[entry.marker.lineIndex] = formatCaptionLine(entry.marker, context);
        continue;
      }

      try {
        let encodedUrl = encodedCache.get(entry.candidate.dataUrl);
        if (!encodedUrl) {
          encodedUrl = await reencode({
            dataUrl: entry.candidate.dataUrl,
            maxWidth,
            webpQuality,
            jpegQuality
          });
          if (!encodedUrl || !encodedUrl.startsWith("data:image/")) {
            throw new Error("重编码结果不是有效的图片 Data URL");
          }
          encodedCache.set(entry.candidate.dataUrl, encodedUrl);
        }
        lines[entry.marker.lineIndex] = formatEmbeddedKeyframe(
          entry.marker,
          encodedUrl,
          context,
          lineBreak
        );
      } catch (error) {
        logWarn("[BILISCRIPT] keyframe re-encode degraded", error);
        lines[entry.marker.lineIndex] = formatCaptionLine(entry.marker, context);
      }
    }
  } finally {
    for (const pending of decodedCache.values()) {
      try {
        const decoded = await pending;
        decoded.dispose?.();
      } catch {
      }
    }
    decodedCache.clear();
    if (historicalSession) {
      try {
        historicalSession.close();
      } catch {
      }
    }
  }

  return lines.join(lineBreak);
}
