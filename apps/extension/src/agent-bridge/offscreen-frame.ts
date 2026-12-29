import {
  clusterYoutubeFrameWindows,
  createHistoricalVideoFrameSession,
  type HistoricalVideoFrameSession
} from "../chat/historical-video-frame.js";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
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
}

export interface AgentBridgeFrameOptions {
  timeoutMs?: number;
}

export interface AgentBridgeFrameCapturerDeps {
  resolveSite: () => SiteId;
  captureCurrentFrame?: (detail?: VideoFrameDetail) => Promise<AgentBridgeFrame>;
}

interface QueuedFrameRequest {
  input: AgentBridgeFrameInput;
  spec: HistoricalFrameRequestSpec | null;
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

function resolveHistoricalSpecAndTimeout(
  site: SiteId,
  input: AgentBridgeFrameInput,
  explicitTimeoutMs?: number
): { spec: HistoricalFrameRequestSpec | null; timeoutMs: number } {
  const explicitDetail = input.detail !== undefined ? parseVideoFrameDetail(input.detail) : undefined;
  if (input.times === undefined && input.targetTime === undefined) {
    return { spec: null, timeoutMs: explicitTimeoutMs ?? FRAME_TIMEOUT_MS };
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
    ...(explicitDetail !== undefined ? { detail: explicitDetail } : {})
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
    { input, spec, timeoutMs }: QueuedFrameRequest,
    signal: AbortSignal
  ): Promise<AgentBridgeFramesResult> {
    const site = deps.resolveSite();
    const ref = parseFrameVideoRef(site, input);
    const resolvedSite: SiteId = ref ? ref.site : site;
    const pair = ref ? toLegacyVideoStoragePair(ref) : { bvid: input.bvid, cid: input.cid };
    const explicitDetail = input.detail !== undefined ? parseVideoFrameDetail(input.detail) : undefined;
    let frames: AgentBridgeFrame[];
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
    if (!frames.length) throw new Error("目标时间点附近没有截取到可用画面");
    const provenance = buildVideoFrameProvenance(frames, explicitDetail ?? "low");
    return { site: resolvedSite, bvid: pair.bvid, cid: pair.cid, frames, provenance };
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
    let resolved: { spec: HistoricalFrameRequestSpec | null; timeoutMs: number };
    try {
      resolved = resolveHistoricalSpecAndTimeout(deps.resolveSite(), input, options.timeoutMs);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      queue.push({
        input,
        spec: resolved.spec,
        timeoutMs: resolved.timeoutMs,
        resolve,
        reject
      });
      void drain();
    });
  };
}

const offscreenCapturer = createAgentBridgeFrameCapturer({
  resolveSite: () => "bilibili"
});

export function captureAgentBridgeFrames(
  input: AgentBridgeFrameInput,
  options: AgentBridgeFrameOptions = {}
): Promise<AgentBridgeFramesResult> {
  return offscreenCapturer(input, options);
}
