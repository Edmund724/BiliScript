import type { DanmakuPeakInputItem } from "@biliscript/core/shared/contact-sheet";
import { createBiliHistoricalVideoFrameSession } from "../chat/historical-video-frame.js";
import {
  createAgentBridgeFrameCapturer,
  type AgentBridgeFrameInput,
  type AgentBridgeFrameOptions
} from "./offscreen-frame.js";
import type { AgentBridgeFramesResult } from "./protocol.js";

const offscreenCapturer = createAgentBridgeFrameCapturer({
  resolveSite: () => "bilibili",
  createSession: createBiliHistoricalVideoFrameSession,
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
    const hotspotRanges: Array<[number, number]> = [];
    for (const spot of digest.hotspots ?? []) {
      hotspotRanges.push([spot.startSec, spot.endSec]);
      const mid = Math.round((spot.startSec + spot.endSec) / 2);
      const exampleText = spot.examples[0]?.content;
      items.push({
        timeSec: mid,
        ...(exampleText ? { content: exampleText } : {}),
        count: spot.count
      });
    }
    const inHotspot = (timeSec: number): boolean =>
      hotspotRanges.some(([start, end]) => timeSec >= start && timeSec <= end);
    for (const entry of digest.upItems) {
      if (!inHotspot(entry.timeSec)) {
        items.push({ timeSec: entry.timeSec, content: entry.content, count: entry.count });
      }
    }
    for (const entry of digest.featuredItems) {
      if (!inHotspot(entry.timeSec)) {
        items.push({ timeSec: entry.timeSec, content: entry.content, count: entry.count });
      }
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
