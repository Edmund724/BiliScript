import { describe, expect, it } from "vitest";
import {
  runSpeechSession,
  type SpeechChunk,
  type SpeechWindow
} from "../../apps/extension/src/ocr/speech-session.js";

const left = { from: 0, to: 2, content: "大家准备" };
const right = { from: 2.375, to: 4, content: "继续往下" };
const picture = [left, right];
const signal = new AbortController().signal;

function emit(batches: readonly (readonly SpeechChunk[])[]): (
  window: SpeechWindow,
  onChunk: (chunk: SpeechChunk) => Promise<void>
) => Promise<void> {
  let index = 0;
  return async (_window, onChunk) => {
    const chunks = batches[index++] ?? [];
    for (const chunk of chunks) await onChunk(chunk);
  };
}

describe("按语音窗口编排字幕评审", () => {
  it("跨 chunk 重叠区按 seam 丢弃旧词并换用新词", async () => {
    const result = await runSpeechSession({
      lines: picture, duration: 4, mode: "gaps", windows: [{ from: 0, to: 4 }], signal,
      progress: () => {},
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 3, overlapLeadSec: 0, transcribe: async () => [
          { startSec: 0, endSec: 2, text: "大家准备" },
          { startSec: 2.2, endSec: 2.4, text: "想错" }
        ] },
        { startSec: 2, durationSec: 2, overlapLeadSec: 0.2, transcribe: async () => [
          { startSec: 0.2, endSec: 0.4, text: "想想" },
          { startSec: 0.375, endSec: 2, text: "继续往下" }
        ] }
      ]])
    });
    expect(result).toEqual({
      kind: "done",
      lines: [
        left,
        { from: 2, to: 2.375, content: "想想", speechReview: { speech: "想想" } },
        right
      ]
    });
  });

  it("丢弃窗口终点及之后的词", async () => {
    const result = await runSpeechSession({
      lines: picture, duration: 6, mode: "gaps", windows: [{ from: 0, to: 4 }], signal,
      progress: () => {},
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 4, overlapLeadSec: 0, transcribe: async () => [
          { startSec: 0, endSec: 2, text: "大家准备" },
          { startSec: 2.2, endSec: 2.4, text: "想想" },
          { startSec: 2.375, endSec: 4, text: "继续往下" },
          { startSec: 4, endSec: 4.5, text: "越界" }
        ] }
      ]])
    });
    expect(result).toEqual({
      kind: "done",
      lines: [
        left,
        { from: 2, to: 2.375, content: "想想", speechReview: { speech: "想想" } },
        right
      ]
    });
  });

  it("将跨越窗口终点的词裁剪到窗口终点", async () => {
    const later = { from: 3.5, to: 4, content: "继续往下" };
    const result = await runSpeechSession({
      lines: [left, later], duration: 4, mode: "gaps", windows: [{ from: 0, to: 3 }], signal,
      progress: () => {},
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 3, overlapLeadSec: 0, transcribe: async () => [
          { startSec: 0, endSec: 2, text: "大家准备" },
          { startSec: 2.5, endSec: 5, text: "想想" }
        ] }
      ]])
    });
    expect(result).toEqual({
      kind: "done",
      lines: [
        left,
        { from: 2.5, to: 3, content: "想想", speechReview: { speech: "想想" } },
        later
      ]
    });
  });

  it("拼接分片词并保留前导边界空格", async () => {
    const result = await runSpeechSession({
      lines: picture, duration: 4, mode: "gaps", windows: [{ from: 0, to: 4 }], signal,
      progress: () => {},
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 4, overlapLeadSec: 0, transcribe: async () => [
          { startSec: 0, endSec: 2, text: "大家准备" },
          { startSec: 2, endSec: 2.2, text: "想想" },
          { startSec: 2.2, endSec: 2.375, text: "吧", hasLeadingBoundary: true },
          { startSec: 2.375, endSec: 4, text: "继续往下" }
        ] }
      ]])
    });
    expect(result).toEqual({
      kind: "done",
      lines: [
        left,
        { from: 2, to: 2.375, content: "想想 吧", speechReview: { speech: "想想 吧" } },
        right
      ]
    });
  });

  it("按窗口累计进度并以总窗口时长封顶", async () => {
    const events: Array<[number, number]> = [];
    const result = await runSpeechSession({
      lines: picture, duration: 6, mode: "gaps", windows: [{ from: 0, to: 4 }, { from: 4, to: 6 }], signal,
      progress: (seconds, duration) => { events.push([seconds, duration]); },
      transcribeWindow: emit([
        [
          { startSec: 0, durationSec: 2.5, overlapLeadSec: 0, transcribe: async () => [] },
          { startSec: 2, durationSec: 2, overlapLeadSec: 1, transcribe: async () => [] }
        ],
        [
          { startSec: 0, durationSec: 3, overlapLeadSec: 0, transcribe: async () => [] }
        ]
      ])
    });
    expect(events).toEqual([[0, 6], [2.5, 6], [4, 6], [4, 6], [6, 6]]);
    expect(result).toEqual({ kind: "miss" });
  });

  it("首个分片先上报窗口起点进度再转写", async () => {
    const steps: string[] = [];
    const result = await runSpeechSession({
      lines: picture, duration: 6, mode: "gaps", windows: [{ from: 1, to: 3 }], signal,
      progress: (seconds, duration) => { steps.push(`progress:${seconds}/${duration}`); },
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 2, overlapLeadSec: 0, transcribe: async () => {
          steps.push("transcribe");
          return [];
        } }
      ]])
    });
    expect(steps).toEqual(["progress:0/2", "transcribe", "progress:2/2"]);
    expect(result).toEqual({ kind: "miss" });
  });

  it("未指定窗口时按字幕缺口推导窗口和总时长", async () => {
    const seen: SpeechWindow[] = [];
    const events: Array<[number, number]> = [];
    const result = await runSpeechSession({
      lines: picture, duration: 4, mode: "gaps", signal,
      progress: (seconds, duration) => { events.push([seconds, duration]); },
      transcribeWindow: async (window, onChunk) => {
        seen.push(window);
        await onChunk({ startSec: 0, durationSec: 3.375, overlapLeadSec: 0, transcribe: async () => [] });
      }
    });
    expect(seen).toEqual([{ from: 0.5, to: 3.875 }]);
    expect(events).toEqual([[0, 3.375], [3.375, 3.375]]);
    expect(result).toEqual({ kind: "miss" });
  });

  it("转写词与画面一致但没有语音评审标记时返回未命中", async () => {
    const result = await runSpeechSession({
      lines: picture, duration: 4, mode: "gaps", windows: [{ from: 0, to: 4 }], signal,
      progress: () => {},
      transcribeWindow: emit([[
        { startSec: 0, durationSec: 4, overlapLeadSec: 0, transcribe: async () => [
          { startSec: 0, endSec: 2, text: "大家准备" },
          { startSec: 2.375, endSec: 4, text: "继续往下" }
        ] }
      ]])
    });
    expect(result).toEqual({ kind: "miss" });
  });
});
