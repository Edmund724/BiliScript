import type { CapturedVideoFrame, VideoFrameCaptureRequest } from "@biliscript/core/ai/types";
import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import type { VideoFrameDetail } from "@biliscript/core/shared/video-frame-detail";
import { getSiteCapabilities, type BiliContentKind, type SiteId } from "@biliscript/reader/shared/site";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import {
  capturePageVideoFrame,
  type PageVideoFrameSnapshot
} from "../live/page-video-frame-capture.js";
import {
  getSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../shared/side-panel-runtime-hooks.js";
import {
  captureHistoricalVideoFrame,
  createHistoricalVideoFrameSession,
  type HistoricalFrameRequestSpec,
  type HistoricalVideoFrameInput,
  type HistoricalVideoFrameOptions,
  type HistoricalVideoFrameSessionInput,
  type HistoricalVideoFrameSnapshot
} from "./historical-video-frame.js";

export interface ClipVideoFrameTarget {
  readonly site: SiteId;
  readonly bvid: string;
  readonly cid: string;
  readonly contentKind?: BiliContentKind;
  readonly aid?: string;
  readonly epId?: string;
}

export interface LocalClipVideoFrameCaptureDeps {
  readonly getVideo?: () => HTMLVideoElement | null;
  readonly captureCurrent?: typeof capturePageVideoFrame;
  readonly captureHistorical?: (
    input: HistoricalVideoFrameInput,
    options?: HistoricalVideoFrameOptions
  ) => Promise<HistoricalVideoFrameSnapshot[]>;
}

export interface ActiveClipVideoFrameCaptureDeps extends LocalClipVideoFrameCaptureDeps {
  readonly getSidePanelBridge?: () => Pick<SidePanelBridgeRuntime, "captureVideoFrames"> | null;
  readonly createLocalHistoricalSession?: typeof createHistoricalVideoFrameSession;
}

export type ClipHistoricalFrameSnapshot = Pick<
  HistoricalVideoFrameSnapshot,
  "jpegBytes" | "currentTime" | "targetTime" | "fingerprint"
>;

export interface ClipHistoricalFrameSession {
  capture(
    targetTime: number,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<readonly ClipHistoricalFrameSnapshot[]>;
  close(): void;
}

export class UnsupportedHistoricalFrameCaptureError extends Error {
  constructor(site: SiteId) {
    super(`当前站点不支持历史时间点截帧: ${site}`);
    this.name = "UnsupportedHistoricalFrameCaptureError";
  }
}

export function isCurrentVideoFrameRequest(
  request: VideoFrameCaptureRequest | undefined
): request is undefined | { readonly detail?: VideoFrameDetail } {
  return request === undefined || (typeof request === "object" && !("times" in request));
}

export function toCapturedVideoFrame(
  frame: PageVideoFrameSnapshot | HistoricalVideoFrameSnapshot
): CapturedVideoFrame {
  return {
    image: { mime: "image/jpeg", data: bytesToBase64(frame.jpegBytes) },
    currentTime: frame.currentTime,
    ...("targetTime" in frame && frame.targetTime !== undefined
      ? { targetTime: frame.targetTime }
      : {}),
    ...("anchorTime" in frame && frame.anchorTime !== undefined
      ? { anchorTime: frame.anchorTime }
      : {}),
    detail: frame.detail,
    sourceResolution: frame.sourceResolution,
    outputResolution: frame.outputResolution,
    ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
  };
}

export async function captureLocalClipVideoFrames(options: {
  readonly target: ClipVideoFrameTarget;
  readonly request?: VideoFrameCaptureRequest;
  readonly signal?: AbortSignal;
  readonly deps?: LocalClipVideoFrameCaptureDeps;
}): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
  const { target, request, signal, deps } = options;
  if (isCurrentVideoFrameRequest(request)) {
    const detail = typeof request === "object" ? request.detail : undefined;
    const captureCurrentFn = deps?.captureCurrent ?? capturePageVideoFrame;
    const frame = await captureCurrentFn({
      getVideo: deps?.getVideo ?? getSiteRuntimeVideoElement,
      ...(detail !== undefined ? { detail } : {})
    });
    return toCapturedVideoFrame(frame);
  }

  if (!getSiteCapabilities(target.site).supportsHistoricalFrameCapture) {
    throw new UnsupportedHistoricalFrameCaptureError(target.site);
  }

  const spec: HistoricalFrameRequestSpec =
    typeof request === "number" ? { times: [request], spanSeconds: 0 } : request;
  const captureHistoricalFn = deps?.captureHistorical ?? captureHistoricalVideoFrame;
  const frames = await captureHistoricalFn(
    {
      site: target.site,
      bvid: target.bvid,
      cid: target.cid,
      ...(target.contentKind && target.contentKind !== "ugc"
        ? { contentKind: target.contentKind }
        : {}),
      ...(target.aid ? { aid: target.aid } : {}),
      ...(target.epId ? { epId: target.epId } : {}),
      times: spec.times,
      ...(spec.spanSeconds !== undefined ? { spanSeconds: spec.spanSeconds } : {}),
      ...(spec.maxFrames !== undefined ? { maxFrames: spec.maxFrames } : {}),
      ...(spec.detail !== undefined ? { detail: spec.detail } : {})
    },
    signal !== undefined ? { signal } : {}
  );
  if (spec.sheetMode && frames.length > 0) {
    const { renderContactSheet } = await import("../live/contact-sheet-renderer.js");
    const sheet = await renderContactSheet(
      frames.map((frame, index) => ({
        source: frame.jpegBytes,
        timestampSec: frame.currentTime,
        currentTime: frame.currentTime,
        ...(frame.fingerprint !== undefined ? { fingerprint: frame.fingerprint } : {}),
        ...(spec.sheetMode === "peaks" ? { rank: index + 1 } : {})
      })),
      {
        mode: spec.sheetMode,
        preferredMime: "image/jpeg"
      }
    );
    const first = frames[0];
    if (first) {
      return [
        {
          image: { mime: sheet.mime, data: bytesToBase64(sheet.bytes) },
          currentTime: first.currentTime,
          targetTime: first.targetTime,
          ...(first.anchorTime !== undefined ? { anchorTime: first.anchorTime } : {}),
          detail: first.detail,
          sourceResolution: first.sourceResolution,
          outputResolution: { width: sheet.width, height: sheet.height },
          ...(first.qualityWarning !== undefined ? { qualityWarning: first.qualityWarning } : {}),
          contactSheet: true,
          sheetMode: sheet.mode,
          layoutKind: sheet.layoutKind,
          sheetTimestamps: [...sheet.timestamps],
          ...(sheet.usedDedupeFallback ? { sheetFallback: true } : {})
        }
      ];
    }
  }
  return frames.map(toCapturedVideoFrame);
}

export async function captureActiveClipVideoFrames(options: {
  readonly target: ClipVideoFrameTarget;
  readonly request?: VideoFrameCaptureRequest;
  readonly signal?: AbortSignal;
  readonly deps?: ActiveClipVideoFrameCaptureDeps;
}): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
  const { target, request, signal, deps } = options;
  const bridge = (deps?.getSidePanelBridge ?? getSidePanelBridgeRuntime)();
  if (bridge) {
    return bridge.captureVideoFrames(
      {
        ...(request !== undefined ? { request } : {}),
        site: target.site,
        bvid: target.bvid,
        cid: target.cid,
        ...(target.contentKind && target.contentKind !== "ugc"
          ? { contentKind: target.contentKind }
          : {}),
        ...(target.aid ? { aid: target.aid } : {}),
        ...(target.epId ? { epId: target.epId } : {})
      },
      signal
    );
  }
  return captureLocalClipVideoFrames({
    target,
    ...(request !== undefined ? { request } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(deps !== undefined ? { deps } : {})
  });
}

export function createActiveClipHistoricalFrameSession(
  input: HistoricalVideoFrameSessionInput,
  options: Omit<HistoricalVideoFrameOptions, "signal"> = {},
  deps: Pick<ActiveClipVideoFrameCaptureDeps, "getSidePanelBridge" | "createLocalHistoricalSession"> = {}
): ClipHistoricalFrameSession {
  const bridge = (deps.getSidePanelBridge ?? getSidePanelBridgeRuntime)();
  if (bridge) {
    return {
      async capture(targetTime, captureOptions) {
        const result = await bridge.captureVideoFrames(
          {
            request: { times: [targetTime], spanSeconds: 0 },
            ...(input.site !== undefined ? { site: input.site } : {}),
            bvid: input.bvid,
            cid: input.cid,
            ...(input.contentKind && input.contentKind !== "ugc"
              ? { contentKind: input.contentKind }
              : {}),
            ...(input.aid ? { aid: input.aid } : {}),
            ...(input.epId ? { epId: input.epId } : {})
          },
          captureOptions?.signal
        );
        const list = Array.isArray(result) ? result : [result];
        return list
          .filter((item) => Boolean(item?.image?.data))
          .map((item) => ({
            jpegBytes: new Uint8Array(base64ToBytes(item.image.data)),
            currentTime: item.currentTime,
            targetTime: item.targetTime ?? targetTime
          }));
      },
      close() {}
    };
  }
  const createLocalSession = deps.createLocalHistoricalSession ?? createHistoricalVideoFrameSession;
  return createLocalSession(input, options);
}
