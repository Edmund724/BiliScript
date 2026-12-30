import {
  clusterYoutubeFrameWindows,
  createHistoricalVideoFrameSession,
  type HistoricalVideoFrameSession
} from "../chat/historical-video-frame.js";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  CONTACT_SHEET_DEFAULT_PEAK_COUNT,
  isContactSheetMode,
  selectPeakTimestamps,
  selectStoryboardTimestamps,
  type ContactSheetMode,
  type DanmakuPeakInputItem
} from "@biliscript/core/shared/contact-sheet";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import {
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  toVideoStorageKey,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import {
  buildVideoFrameProvenance,
  expandAndDedupeFrameTargets,
  parseVideoFrameDetail,
  type HistoricalFrameRequestSpec,
  type VideoFrameDetail
} from "@biliscript/core/shared/video-frame-detail";
import {
  MAX_BRIDGE_FRAMES_PER_REQUEST,
  type AgentBridgeFrame,
  type AgentBridgeFrameMode,
  type AgentBridgeFramesResult
} from "./protocol.js";
import { createBridgeError } from "./error-meta.js";

export { MAX_BRIDGE_FRAMES_PER_REQUEST } from "./protocol.js";

export interface AgentBridgeFrameInput {
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  targetTime?: number;
  times?: number[];
  spanSeconds?: number;
  detail?: VideoFrameDetail;
  mode?: AgentBridgeFrameMode;
  durationSec?: number;
  peakItems?: DanmakuPeakInputItem[];
}

export interface AgentBridgeFrameOptions {
  timeoutMs?: number;
}

export interface AgentBridgeFrameCapturerDeps {
  resolveSite: () => SiteId;
  captureCurrentFrame?: (detail?: VideoFrameDetail) => Promise<AgentBridgeFrame>;
  fetchPeakItems?: (input: { cid: string; durationSec: number }) => Promise<DanmakuPeakInputItem[]>;
}

interface QueuedFrameRequest {
  input: AgentBridgeFrameInput;
  spec: HistoricalFrameRequestSpec | null;
  sheetMode?: ContactSheetMode;
  sheetRanks?: number[];
  sheetCounts?: number[];
  usedFallback?: boolean;
  timeoutMs: number;
  resolve: (result: AgentBridgeFramesResult) => void;
  reject: (error: unknown) => void;
}

const FRAME_TIMEOUT_MS = 45_000;
const EXTRA_CLUSTER_TIMEOUT_MS = 15_000;
const MAX_FRAME_TIMEOUT_MS = 90_000;

export function computeBridgeFrameTimeoutMs(clusterCount: number): number {
  return Math.min(
    MAX_FRAME_TIMEOUT_MS,
    FRAME_TIMEOUT_MS + Math.max(0, clusterCount - 1) * EXTRA_CLUSTER_TIMEOUT_MS
  );
}

function parseFrameVideoRef(site: SiteId, input: AgentBridgeFrameInput): VideoRef | null {
  return fromLegacyVideoStoragePair({
    site,
    bvid: input.bvid,
    cid: input.cid
  });
}

function inputKey(site: SiteId, input: AgentBridgeFrameInput): string {
  const ref = parseFrameVideoRef(site, input);
  if (ref) {
    return toVideoStorageKey(ref);
  }
  return JSON.stringify([site, input.bvid, input.cid]);
}

function resolveAgentBridgeSheetMode(mode: AgentBridgeFrameMode | undefined): ContactSheetMode | undefined {
  if (mode === undefined || mode === "single") {
    return undefined;
  }
  if (isContactSheetMode(mode)) {
    return mode;
  }
  throw createBridgeError('mode 必须是 "single"、"storyboard"、"slides" 或 "peaks"', "INVALID_URL");
}

function resolveHistoricalSpecAndTimeout(
  site: SiteId,
  input: AgentBridgeFrameInput,
  explicitTimeoutMs?: number,
  autoPeakItems?: DanmakuPeakInputItem[]
): {
  spec: HistoricalFrameRequestSpec | null;
  sheetMode?: ContactSheetMode;
  sheetRanks?: number[];
  sheetCounts?: number[];
  usedFallback?: boolean;
  timeoutMs: number;
} {
  const explicitDetail = input.detail !== undefined ? parseVideoFrameDetail(input.detail) : undefined;
  const sheetMode = resolveAgentBridgeSheetMode(input.mode);
  if (input.times === undefined && input.targetTime === undefined) {
    if (!sheetMode) {
      return { spec: null, timeoutMs: explicitTimeoutMs ?? FRAME_TIMEOUT_MS };
    }
    const durationSec = input.durationSec;
    if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0) {
      throw createBridgeError(
        `mode="${sheetMode}" 未指定 times 时需要视频时长（durationSec）`,
        "INVALID_URL"
      );
    }
    const sampleCount = Math.min(CONTACT_SHEET_DEFAULT_PEAK_COUNT, MAX_BRIDGE_FRAMES_PER_REQUEST);
    let rawTimes: number[];
    let sheetRanks: number[] | undefined;
    let sheetCounts: number[] | undefined;
    let usedFallback = false;
    if (sheetMode === "peaks") {
      const peakResult = selectPeakTimestamps({
        durationSec,
        count: sampleCount,
        items: autoPeakItems ?? input.peakItems ?? []
      });
      rawTimes = [...peakResult.timestamps];
      sheetRanks = peakResult.items.map((item) => item.rank);
      sheetCounts = peakResult.items.map((item) => item.rawCount);
      usedFallback = peakResult.usedFallback;
    } else {
      rawTimes = selectStoryboardTimestamps(durationSec, sampleCount);
    }
    if (rawTimes.length === 0) {
      throw createBridgeError("无法从视频时长生成有效的拼图采样时间点", "INVALID_URL");
    }
    const spec: HistoricalFrameRequestSpec = {
      times: rawTimes,
      spanSeconds: 0,
      ...(explicitDetail !== undefined ? { detail: explicitDetail } : {}),
      sheetMode
    };
    const { targets } = expandAndDedupeFrameTargets(spec);
    const ref = parseFrameVideoRef(site, input);
    const effectiveSite: SiteId = ref ? ref.site : site;
    const clusters =
      effectiveSite === "youtube"
        ? clusterYoutubeFrameWindows(targets)
        : clusterYoutubeFrameWindows(targets, { maxClusters: Number.POSITIVE_INFINITY });
    return {
      spec,
      sheetMode,
      ...(sheetRanks ? { sheetRanks } : {}),
      ...(sheetCounts ? { sheetCounts } : {}),
      ...(usedFallback ? { usedFallback } : {}),
      timeoutMs: explicitTimeoutMs ?? computeBridgeFrameTimeoutMs(clusters.length)
    };
  }
  let rawTimes: number[];
  if (input.times !== undefined) {
    if (!Array.isArray(input.times) || input.times.length === 0) {
      throw createBridgeError("目标时间点列表不能为空", "INVALID_URL");
    }
    rawTimes = input.times.map((value) => Number(value));
  } else {
    rawTimes = [Number(input.targetTime)];
  }
  const spanSeconds = input.spanSeconds === undefined ? 0 : Number(input.spanSeconds);
  const spec: HistoricalFrameRequestSpec = {
    times: rawTimes,
    spanSeconds,
    ...(explicitDetail !== undefined ? { detail: explicitDetail } : {}),
    ...(sheetMode !== undefined ? { sheetMode } : {})
  };
  const { targets } = expandAndDedupeFrameTargets(spec);
  if (targets.length > MAX_BRIDGE_FRAMES_PER_REQUEST) {
    throw createBridgeError(
      `单次截帧最多支持 ${MAX_BRIDGE_FRAMES_PER_REQUEST} 帧（当前展开后为 ${targets.length} 帧），请分批请求或减小 spanSeconds`,
      "INVALID_URL"
    );
  }
  const ref = parseFrameVideoRef(site, input);
  const effectiveSite: SiteId = ref ? ref.site : site;
  let clusters;
  switch (effectiveSite) {
    case "youtube":
      clusters = clusterYoutubeFrameWindows(targets);
      break;
    case "bilibili":
      clusters = clusterYoutubeFrameWindows(targets, { maxClusters: Number.POSITIVE_INFINITY });
      break;
    default: {
      const _exhaustive: never = effectiveSite;
      return _exhaustive;
    }
  }
  return {
    spec,
    ...(sheetMode !== undefined ? { sheetMode } : {}),
    timeoutMs: explicitTimeoutMs ?? computeBridgeFrameTimeoutMs(clusters.length)
  };
}

export function createAgentBridgeFrameCapturer(deps: AgentBridgeFrameCapturerDeps) {
  const queue: QueuedFrameRequest[] = [];
  let draining = false;
  let historicalSession: HistoricalVideoFrameSession | null = null;
  let historicalSessionKey = "";

  function closeHistoricalSession(): void {
    historicalSession?.close();
    historicalSession = null;
    historicalSessionKey = "";
  }

  async function captureQueued(
    { input, spec, sheetMode, sheetRanks, sheetCounts, usedFallback, timeoutMs }: QueuedFrameRequest,
    signal: AbortSignal
  ): Promise<AgentBridgeFramesResult> {
    const site = deps.resolveSite();
    const ref = parseFrameVideoRef(site, input);
    const resolvedSite: SiteId = ref ? ref.site : site;
    const pair = ref ? toLegacyVideoStoragePair(ref) : { bvid: input.bvid, cid: input.cid };
    const explicitDetail = input.detail !== undefined ? parseVideoFrameDetail(input.detail) : undefined;
    let frames: AgentBridgeFrame[];
    let sheetMeta: Omit<AgentBridgeFramesResult, "site" | "bvid" | "cid" | "frames" | "provenance"> | undefined;
    if (spec === null) {
      if (!deps.captureCurrentFrame) {
        throw createBridgeError("离屏截帧必须指定 targetTime 或 times", "INVALID_URL");
      }
      frames = [await deps.captureCurrentFrame(explicitDetail)];
    } else {
      const key = inputKey(site, input);
      if (historicalSession && historicalSessionKey !== key) {
        closeHistoricalSession();
      }
      if (!historicalSession) {
        historicalSession = createHistoricalVideoFrameSession({
          site: resolvedSite,
          bvid: pair.bvid,
          cid: pair.cid,
          ...(input.contentKind !== undefined ? { contentKind: input.contentKind } : {}),
          ...(input.aid !== undefined ? { aid: input.aid } : {}),
          ...(input.epId !== undefined ? { epId: input.epId } : {})
        });
        historicalSessionKey = key;
      }
      const snapshots = await historicalSession.capture(spec, { timeoutMs, signal });
      if (sheetMode && snapshots.length > 0) {
        const { renderContactSheet } = await import("../live/contact-sheet-renderer.js");
        const sheet = await renderContactSheet(
          snapshots.map((frame, index) => ({
            source: frame.jpegBytes,
            timestampSec: frame.currentTime,
            currentTime: frame.currentTime,
            ...(frame.fingerprint !== undefined ? { fingerprint: frame.fingerprint } : {}),
            ...(sheetMode === "peaks" ? { rank: sheetRanks?.[index] ?? index + 1 } : {}),
            ...(sheetMode === "peaks" && sheetCounts?.[index] !== undefined
              ? { danmakuCount: sheetCounts[index] }
              : {})
          })),
          {
            mode: sheetMode,
            preferredMime: "image/jpeg"
          }
        );
        const first = snapshots[0];
        if (!first) {
          throw new Error("目标时间点附近没有截取到可用画面");
        }
        frames = [
          {
            data: bytesToBase64(sheet.bytes),
            anchorTime: first.anchorTime ?? first.targetTime,
            targetTime: first.targetTime,
            currentTime: first.currentTime,
            ...(first.detail !== undefined ? { detail: first.detail } : {}),
            ...(first.sourceResolution !== undefined ? { sourceResolution: first.sourceResolution } : {}),
            outputResolution: { width: sheet.width, height: sheet.height },
            ...(first.qualityWarning !== undefined ? { qualityWarning: first.qualityWarning } : {})
          }
        ];
        sheetMeta = {
          contactSheet: true,
          mode: sheet.mode,
          layoutKind: sheet.layoutKind,
          timestamps: [...sheet.timestamps],
          ...(usedFallback || sheet.usedDedupeFallback ? { usedFallback: true } : {}),
          droppedDarkCount: sheet.droppedDarkCount,
          droppedDuplicateCount: sheet.droppedDuplicateCount
        };
      } else {
        frames = snapshots.map((frame) => ({
          data: bytesToBase64(frame.jpegBytes),
          anchorTime: frame.anchorTime ?? frame.targetTime,
          targetTime: frame.targetTime,
          currentTime: frame.currentTime,
          ...(frame.detail !== undefined ? { detail: frame.detail } : {}),
          ...(frame.sourceResolution !== undefined ? { sourceResolution: frame.sourceResolution } : {}),
          ...(frame.outputResolution !== undefined ? { outputResolution: frame.outputResolution } : {}),
          ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
        }));
      }
    }
    if (!frames.length) throw new Error("目标时间点附近没有截取到可用画面");
    const provenance = buildVideoFrameProvenance(
      [
        ...frames,
        ...(sheetMeta
          ? [
              {
                contactSheet: true,
                sheetMode: sheetMeta.mode,
                layoutKind: sheetMeta.layoutKind,
                timestamps: sheetMeta.timestamps,
                ...(sheetMeta.usedFallback !== undefined ? { usedFallback: sheetMeta.usedFallback } : {})
              }
            ]
          : [])
      ],
      explicitDetail ?? "low"
    );
    return {
      site: resolvedSite,
      bvid: pair.bvid,
      cid: pair.cid,
      frames,
      provenance,
      ...(sheetMeta ?? {})
    };
  }

  async function captureWithTimeout(request: QueuedFrameRequest): Promise<AgentBridgeFramesResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(createBridgeError(`视频截帧超时（${request.timeoutMs} 毫秒）`, "TIMEOUT"));
        controller.abort();
      }, request.timeoutMs);
    });
    try {
      return await Promise.race([captureQueued(request, controller.signal), timedOut]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (true) {
        const request = queue.shift();
        if (!request) break;
        if (
          request.spec === null ||
          (historicalSession && historicalSessionKey !== inputKey(deps.resolveSite(), request.input))
        ) {
          closeHistoricalSession();
        }
        try {
          request.resolve(await captureWithTimeout(request));
        } catch (error) {
          closeHistoricalSession();
          request.reject(error);
        }
      }
    } finally {
      draining = false;
      closeHistoricalSession();
    }
  }

  return function capture(
    input: AgentBridgeFrameInput,
    options: AgentBridgeFrameOptions = {}
  ): Promise<AgentBridgeFramesResult> {
    const start = async (): Promise<AgentBridgeFramesResult> => {
      let autoPeakItems: DanmakuPeakInputItem[] | undefined;
  if (
    input.mode === "peaks" &&
    input.times === undefined &&
    input.targetTime === undefined &&
    input.peakItems === undefined &&
    typeof input.durationSec === "number" &&
    input.durationSec > 0 &&
    deps.fetchPeakItems
  ) {
        try {
          autoPeakItems = await deps.fetchPeakItems({
            cid: input.cid,
            durationSec: input.durationSec
          });
        } catch {
          autoPeakItems = [];
        }
      }
      const resolved = resolveHistoricalSpecAndTimeout(
        deps.resolveSite(),
        input,
        options.timeoutMs,
        autoPeakItems
      );
      return new Promise((resolve, reject) => {
        queue.push({
          input,
          spec: resolved.spec,
          ...(resolved.sheetMode !== undefined ? { sheetMode: resolved.sheetMode } : {}),
          ...(resolved.sheetRanks !== undefined ? { sheetRanks: resolved.sheetRanks } : {}),
          ...(resolved.sheetCounts !== undefined ? { sheetCounts: resolved.sheetCounts } : {}),
          ...(resolved.usedFallback !== undefined ? { usedFallback: resolved.usedFallback } : {}),
          timeoutMs: resolved.timeoutMs,
          resolve,
          reject
        });
        void drain();
      });
    };
    return start();
  };
}

const offscreenCapturer = createAgentBridgeFrameCapturer({
  resolveSite: () => "bilibili",
  fetchPeakItems: async ({ cid, durationSec }) => {
    const [{ fetchBiliDanmakuResult }, { fetchDanmakuSegmentBytes }] = await Promise.all([
      import("@biliscript/core/bilibili/danmaku"),
      import("../bilibili/bg-transport.js")
    ]);
    const result = await fetchBiliDanmakuResult(
      { cid, durationSeconds: durationSec },
      { fetchSegmentBytes: fetchDanmakuSegmentBytes }
    );
    const digest = result.digest;
    if (!digest) {
      return [];
    }
    const items: DanmakuPeakInputItem[] = [];
    for (const entry of digest.upItems) {
      items.push({ timeSec: entry.timeSec, content: entry.content, count: entry.count });
    }
    for (const entry of digest.featuredItems) {
      items.push({ timeSec: entry.timeSec, content: entry.content, count: entry.count });
    }
    for (const spot of digest.hotspots ?? []) {
      const mid = Math.round((spot.startSec + spot.endSec) / 2);
      const exampleText = spot.examples[0]?.content;
      items.push({
        timeSec: mid,
        ...(exampleText ? { content: exampleText } : {}),
        count: spot.count
      });
    }
    return items;
  }
});

export function captureAgentBridgeFrames(
  input: AgentBridgeFrameInput,
  options: AgentBridgeFrameOptions = {}
): Promise<AgentBridgeFramesResult> {
  return offscreenCapturer(input, options);
}
