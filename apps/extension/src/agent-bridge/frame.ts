import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { createHistoricalVideoFrameSession } from "../chat/historical-video-frame.js";
import { state } from "@biliscript/reader/state/page-state";
import { capturePageVideoFrame } from "../live/page-video-frame-capture.js";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { detectActiveSite, type SiteId } from "@biliscript/reader/shared/site";
import {
  MAX_BRIDGE_FRAMES_PER_REQUEST,
  computeBridgeFrameTimeoutMs,
  createAgentBridgeFrameCapturer,
  type AgentBridgeFrameInput,
  type AgentBridgeFrameOptions
} from "./offscreen-frame.js";
import type { AgentBridgeFramesResult } from "./protocol.js";

export {
  MAX_BRIDGE_FRAMES_PER_REQUEST,
  computeBridgeFrameTimeoutMs,
  type AgentBridgeFrameInput,
  type AgentBridgeFrameOptions
};

function resolveSite(): SiteId {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube" ? "youtube" : "bilibili";
}

const pageCapturer = createAgentBridgeFrameCapturer({
  resolveSite,
  createSession: createHistoricalVideoFrameSession,
  captureCurrentFrame: async (explicitDetail) => {
    const frame = await capturePageVideoFrame({
      getVideo: () => getSiteRuntimeVideoElement(),
      ...(explicitDetail !== undefined ? { detail: explicitDetail } : {})
    });
    return {
      data: bytesToBase64(frame.jpegBytes),
      anchorTime: frame.currentTime,
      targetTime: frame.currentTime,
      currentTime: frame.currentTime,
      ...(frame.detail !== undefined ? { detail: frame.detail } : {}),
      ...(frame.sourceResolution !== undefined ? { sourceResolution: frame.sourceResolution } : {}),
      ...(frame.outputResolution !== undefined ? { outputResolution: frame.outputResolution } : {}),
      ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
    };
  }
});

export function captureAgentBridgeFrames(
  input: AgentBridgeFrameInput,
  options: AgentBridgeFrameOptions = {}
): Promise<AgentBridgeFramesResult> {
  return pageCapturer(input, options);
}
