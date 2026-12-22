import { describe, expect, it } from "vitest";
import type { OcrLine } from "@biliscript/core/subtitle/ocr-lines";
import type { Reading } from "@biliscript/core/subtitle/ocr-region";
import {
  createOcrScanSession, OcrNotice, type OcrProgress
} from "../../apps/android/src/core-worker/ocr-scan-session";

const reading = (text: string, y = 264): Reading => ({
  text, score: 0.98, box: { x: 220, y, width: 200, height: 22 }
});

const frames = (texts: Array<string | null>, y = 264): Reading[][] =>
  texts.map(text => text === null ? [] : [reading(text, y)]);

const repeated = (phrases: ReadonlyArray<string | null>, y = 264): Reading[][] =>
  phrases.flatMap(text => text === null
    ? [[], []]
    : [[reading(text, y)], [reading(text, y)]]);

function previewOf(progress: OcrProgress) {
  if (!progress.preview) throw new Error("expected preview progress");
  return progress.preview;
}

describe("Android 画面扫描窗口编排", () => {
  it("未满 30 秒的窗口跨 chunk 累计并在 done 时合成字幕", () => {
    const session = createOcrScanSession({ duration: 1 });
    const first = session.push({
      ticks: repeated(["春夏秋冬", "东南西北"]),
      done: false
    });
    expect(first).toEqual({
      done: false,
      progress: { message: "已识别 0 秒画面", fraction: 0.5 }
    });

    const second = session.push({
      ticks: repeated(["金木水火", "风花雪月"]),
      done: true
    });
    const expectedLines: OcrLine[] = [
      { from: 0, to: 0.1875, content: "春夏秋冬" },
      { from: 0.1875, to: 0.4375, content: "东南西北" },
      { from: 0.4375, to: 0.6875, content: "金木水火" },
      { from: 0.6875, to: 1, content: "风花雪月" }
    ];
    expect(second).toEqual({
      done: true,
      progress: {
        message: "已识别 1 秒画面",
        fraction: 1,
        preview: {
          islands: [{
            startChunkIndex: 0, endChunkIndex: 0, startSec: 0, endSec: 1,
            items: expectedLines, itemStartOffset: 0, itemEndOffset: 4
          }],
          completedChunkIndices: [0],
          totalChunks: 1,
          coveredDurationSec: 1
        }
      }
    });
    expect(session.finish()).toEqual(expectedLines);
  });

  it("进度 payload 的预览字段在未完成与完成窗口间保持一致", () => {
    const session = createOcrScanSession({ duration: 2, windowSeconds: 1 });
    const first = session.push({
      ticks: repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"]),
      done: false
    });
    const firstPreview = previewOf(first.progress);
    expect(first.done).toBe(false);
    expect(first.progress.message).toBe("已识别 1 秒画面");
    expect(first.progress.fraction).toBe(0.5);
    expect(firstPreview.completedChunkIndices).toEqual([0]);
    expect(firstPreview.totalChunks).toBeNull();
    expect(firstPreview.coveredDurationSec).toBe(1);
    expect(firstPreview.islands).toEqual([{
      startChunkIndex: 0, endChunkIndex: 0, startSec: 0, endSec: 1,
      items: [
        { from: 0, to: 0.1875, content: "春夏秋冬" },
        { from: 0.1875, to: 0.4375, content: "东南西北" },
        { from: 0.4375, to: 0.6875, content: "金木水火" }
      ],
      itemStartOffset: 0, itemEndOffset: 3
    }]);

    const second = session.push({
      ticks: repeated(["梅兰竹菊", "琴棋书画", "诗词歌赋", "笔墨纸砚"]),
      done: true
    });
    const secondPreview = previewOf(second.progress);
    const expectedLines: OcrLine[] = [
      { from: 0, to: 0.1875, content: "春夏秋冬" },
      { from: 0.1875, to: 0.4375, content: "东南西北" },
      { from: 0.4375, to: 0.6875, content: "金木水火" },
      { from: 0.6875, to: 1, content: "风花雪月" },
      { from: 1, to: 1.1875, content: "梅兰竹菊" },
      { from: 1.1875, to: 1.4375, content: "琴棋书画" },
      { from: 1.4375, to: 1.6875, content: "诗词歌赋" },
      { from: 1.6875, to: 2, content: "笔墨纸砚" }
    ];
    expect(second.done).toBe(true);
    expect(second.progress.message).toBe("已识别 2 秒画面");
    expect(second.progress.fraction).toBe(1);
    expect(secondPreview.completedChunkIndices).toEqual([0, 1]);
    expect(secondPreview.totalChunks).toBe(2);
    expect(secondPreview.coveredDurationSec).toBe(2);
    expect(secondPreview.islands).toEqual([{
      startChunkIndex: 0, endChunkIndex: 1, startSec: 0, endSec: 2,
      items: expectedLines, itemStartOffset: 0, itemEndOffset: 8
    }]);
    expect(session.finish()).toEqual(expectedLines);
  });

  it("跨窗口把 pending 尾句与下一窗口首句拼接", () => {
    const session = createOcrScanSession({ duration: 2, windowSeconds: 1 });
    const first = session.push({
      ticks: repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"]),
      done: false
    });
    expect(previewOf(first.progress).islands).toEqual([{
      startChunkIndex: 0, endChunkIndex: 0, startSec: 0, endSec: 1,
      items: [
        { from: 0, to: 0.1875, content: "春夏秋冬" },
        { from: 0.1875, to: 0.4375, content: "东南西北" },
        { from: 0.4375, to: 0.6875, content: "金木水火" }
      ],
      itemStartOffset: 0, itemEndOffset: 3
    }]);

    const second = session.push({
      ticks: repeated(["风花雪月", "梅兰竹菊", "琴棋书画", "诗词歌赋"]),
      done: false
    });
    const secondPreview = previewOf(second.progress);
    expect(second.done).toBe(false);
    expect(second.progress.message).toBe("已识别 2 秒画面");
    expect(second.progress.fraction).toBe(0.99);
    expect(secondPreview.islands).toEqual([{
      startChunkIndex: 0, endChunkIndex: 1, startSec: 0, endSec: 2,
      items: [
        { from: 0, to: 0.1875, content: "春夏秋冬" },
        { from: 0.1875, to: 0.4375, content: "东南西北" },
        { from: 0.4375, to: 0.6875, content: "金木水火" },
        { from: 0.6875, to: 1.1875, content: "风花雪月" },
        { from: 1.1875, to: 1.4375, content: "梅兰竹菊" },
        { from: 1.4375, to: 1.6875, content: "琴棋书画" }
      ],
      itemStartOffset: 0, itemEndOffset: 6
    }]);

    const final = session.push({ ticks: [], done: true });
    expect(final.done).toBe(true);
    expect(final.progress).toEqual({ message: "已识别 2 秒画面", fraction: 1 });
    expect(session.finish().map(line => line.content)).toEqual([
      "春夏秋冬", "东南西北", "金木水火", "风花雪月", "梅兰竹菊", "琴棋书画", "诗词歌赋"
    ]);
  });

  it("仅当未完成且尾句恰好结束于窗口末尾时才把尾句留作 pending", () => {
    const held = createOcrScanSession({ duration: 4, windowSeconds: 1 });
    held.push({ ticks: repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"]), done: false });
    const heldNext = held.push({
      ticks: repeated(["风花雪月", "梅兰竹菊", "琴棋书画", "诗词歌赋"]),
      done: false
    });
    expect(previewOf(heldNext.progress).islands[0]?.items.filter(line => line.content === "风花雪月"))
      .toEqual([{ from: 0.6875, to: 1.1875, content: "风花雪月" }]);

    const tailEmpty = createOcrScanSession({ duration: 4, windowSeconds: 1 });
    const tailEmptyFirst = tailEmpty.push({
      ticks: repeated(["春夏秋冬", "东南西北", "风花雪月", null]),
      done: false
    });
    expect(previewOf(tailEmptyFirst.progress).islands).toEqual([{
      startChunkIndex: 0, endChunkIndex: 0, startSec: 0, endSec: 1,
      items: [
        { from: 0, to: 0.1875, content: "春夏秋冬" },
        { from: 0.1875, to: 0.4375, content: "东南西北" },
        { from: 0.4375, to: 0.6875, content: "风花雪月" }
      ],
      itemStartOffset: 0, itemEndOffset: 3
    }]);
    const tailEmptyNext = tailEmpty.push({
      ticks: repeated(["风花雪月", "梅兰竹菊", "琴棋书画", "诗词歌赋"]),
      done: false
    });
    expect(previewOf(tailEmptyNext.progress).islands[0]?.items.filter(line => line.content === "风花雪月"))
      .toEqual([
        { from: 0.4375, to: 0.6875, content: "风花雪月" },
        { from: 1, to: 1.1875, content: "风花雪月" }
      ]);
  });

  it("定位不确定且窗口不足 10 秒时继承上一窗口区域读取字幕", () => {
    const session = createOcrScanSession({ duration: 2, windowSeconds: 1 });
    const first = session.push({
      ticks: repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"]),
      done: false
    });
    expect(previewOf(first.progress).islands[0]?.itemEndOffset).toBe(3);

    const inherited = session.push({
      ticks: Array.from({ length: 8 }, () => [reading("好的")]),
      done: true
    });
    expect(previewOf(inherited.progress).islands[0]?.items.at(-1))
      .toEqual({ from: 1, to: 2, content: "好的" });
    expect(session.finish().at(-1)).toEqual({ from: 1, to: 2, content: "好的" });
  });

  it("窗口达到 10 秒阈值时不再继承上一窗口区域", () => {
    const firstWindow = () => {
      const session = createOcrScanSession({ duration: 11, windowSeconds: 1 });
      session.push({
        ticks: repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"]),
        done: false
      });
      return session;
    };

    const inherited = firstWindow();
    const short = inherited.push({
      ticks: Array.from({ length: 79 }, () => [reading("好的")]),
      done: true
    });
    expect(previewOf(short.progress).islands[0]?.items.at(-1))
      .toEqual({ from: 1, to: 10.875, content: "好的" });
    expect(inherited.finish().at(-1)).toEqual({ from: 1, to: 10.875, content: "好的" });

    const notInherited = firstWindow();
    const long = notInherited.push({
      ticks: Array.from({ length: 80 }, () => [reading("好的")]),
      done: true
    });
    expect(previewOf(long.progress).islands[0]?.items.at(-1))
      .toEqual({ from: 0.6875, to: 1, content: "风花雪月" });
    expect(notInherited.finish().some(line => line.content === "好的")).toBe(false);
  });

  it("窗口内对白区域上下变化时按变化前后切段读取", () => {
    const session = createOcrScanSession({ duration: 2, windowSeconds: 2 });
    const step = session.push({
      ticks: [
        ...repeated(["春夏秋冬", "东南西北", "金木水火", "风花雪月"], 264),
        ...repeated(["梅兰竹菊", "琴棋书画", "诗词歌赋", "笔墨纸砚"], 80)
      ],
      done: true
    });
    expect(previewOf(step.progress).islands[0]?.items).toEqual([
      { from: 0, to: 0.1875, content: "春夏秋冬" },
      { from: 0.1875, to: 0.4375, content: "东南西北" },
      { from: 0.4375, to: 0.6875, content: "金木水火" },
      { from: 0.6875, to: 1, content: "风花雪月" },
      { from: 1, to: 1.1875, content: "梅兰竹菊" },
      { from: 1.1875, to: 1.4375, content: "琴棋书画" },
      { from: 1.4375, to: 1.6875, content: "诗词歌赋" },
      { from: 1.6875, to: 2, content: "笔墨纸砚" }
    ]);
    expect(session.finish()).toHaveLength(8);
  });

  it("读取提前结束与空结果抛出既有 OcrNotice 文案", () => {
    const early = () => createOcrScanSession({ duration: 10 }).push({
      ticks: frames(["春夏秋冬"]),
      done: true
    });
    expect(early).toThrowError(OcrNotice);
    expect(early).toThrowError("视频读取提前结束，请检查网络后重新识别。");

    expect(() => createOcrScanSession({ duration: 2.125 }).push({
      ticks: frames(["春夏秋冬"]),
      done: true
    })).not.toThrow();

    const empty = () => {
      const session = createOcrScanSession({ duration: 1, windowSeconds: 1 });
      const step = session.push({
        ticks: frames([null, null, null, null, null, null, null, null]),
        done: true
      });
      expect(step.done).toBe(true);
      expect(previewOf(step.progress).islands[0]?.itemEndOffset).toBe(0);
      return session.finish();
    };
    expect(empty).toThrowError(OcrNotice);
    expect(empty).toThrowError("未定位到稳定的中文画面字幕，可尝试语音转写。");
  });
});
