import { describe, expect, it, vi } from "vitest";
import {
  renderContactSheet,
  type ContactSheetFrameInput,
  type DecodedSheetImage
} from "../../apps/extension/src/live/contact-sheet-renderer.js";

function makeSpyCanvas(encodedSizeByQuality: (quality: number, width: number) => number) {
  const fillTexts: Array<{ text: string; x: number; y: number }> = [];
  const strokeStyles: string[] = [];
  const drawCalls: number[] = [];
  const toBlobCalls: Array<{ mime: string; quality: number; width: number; height: number }> = [];

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "",
    textAlign: "",
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokeStyles.push(String(ctx.strokeStyle));
    }),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    fillText: vi.fn((text: string, x: number, y: number) => {
      fillTexts.push({ text, x, y });
    }),
    drawImage: vi.fn(() => {
      drawCalls.push(1);
    })
  };

  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toBlob: vi.fn((cb: (blob: Blob | null) => void, mime: string, quality: number) => {
      toBlobCalls.push({ mime, quality, width: canvas.width, height: canvas.height });
      const size = Math.max(4, encodedSizeByQuality(quality, canvas.width));
      const payload = new Uint8Array(size);
      payload[0] = 0xff;
      payload[1] = 0xd8;
      payload[2] = 0xff;
      payload[size - 1] = 0xd9;
      cb(new Blob([payload], { type: mime }));
    })
  } as unknown as HTMLCanvasElement;

  return { canvas, ctx, fillTexts, strokeStyles, drawCalls, toBlobCalls };
}

function fakeDecode(): Promise<DecodedSheetImage> {
  return Promise.resolve({
    drawable: {} as CanvasImageSource,
    width: 1280,
    height: 720,
    release: vi.fn()
  });
}

describe("live/contact-sheet-renderer 32px 对齐拼图合成", () => {
  it("peaks 模式输出 32px 对齐 weighted(2+4) 拼图并绘制排名/弹幕数胶囊", async () => {
    const spy = makeSpyCanvas(() => 120 * 1024);
    const frames: ContactSheetFrameInput[] = Array.from({ length: 6 }, (_, index) => ({
      source: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      timestampSec: (index + 1) * 45,
      rank: index + 1,
      danmakuCount: 50 - index * 5
    }));

    const result = await renderContactSheet(frames, {
      mode: "peaks",
      targetWidth: 960,
      gapPx: 4,
      createCanvas: () => spy.canvas,
      decodeFrame: fakeDecode
    });

    expect(result.width % 32).toBe(0);
    expect(result.height % 32).toBe(0);
    expect(result.width).toBe(960);
    expect(result.height).toBe(416);
    expect(result.layoutKind).toBe("weighted(2+4)");
    expect(result.cellCount).toBe(6);
    expect(result.mime).toBe("image/jpeg");
    expect(spy.drawCalls).toHaveLength(6);
    expect(spy.fillTexts.map((entry) => entry.text)).toEqual([
      "#1 00:45 · 50",
      "#2 01:30 · 45",
      "#3 02:15 · 40",
      "#4 03:00 · 35",
      "#5 03:45 · 30",
      "#6 04:30 · 25"
    ]);
    expect(spy.strokeStyles.filter((style) => style.includes("251, 191, 36"))).toHaveLength(2);
  });

  it("slides 模式在合成前过滤暗帧与 dHash 重复帧", async () => {
    const spy = makeSpyCanvas(() => 80 * 1024);
    const frames: ContactSheetFrameInput[] = [
      {
        source: new Uint8Array([1]),
        timestampSec: 5,
        fingerprint: { dhash: "0000000000000000", meanLuma: 4, lumaStdDev: 2 }
      },
      {
        source: new Uint8Array([2]),
        timestampSec: 15,
        fingerprint: { dhash: "0f0f0f0f0f0f0f0f", meanLuma: 120, lumaStdDev: 40 }
      },
      {
        source: new Uint8Array([3]),
        timestampSec: 25,
        fingerprint: { dhash: "0f0f0f0f0f0f0f0e", meanLuma: 122, lumaStdDev: 39 }
      },
      {
        source: new Uint8Array([4]),
        timestampSec: 40,
        fingerprint: { dhash: "f0f0f0f0f0f0f0f0", meanLuma: 150, lumaStdDev: 55 }
      }
    ];

    const result = await renderContactSheet(frames, {
      mode: "slides",
      targetWidth: 960,
      createCanvas: () => spy.canvas,
      decodeFrame: fakeDecode
    });

    expect(result.cellCount).toBe(2);
    expect(result.droppedDarkCount).toBe(1);
    expect(result.droppedDuplicateCount).toBe(1);
    expect(result.timestamps).toEqual([15, 40]);
    expect(result.width % 32).toBe(0);
    expect(result.height % 32).toBe(0);
    expect(spy.fillTexts.map((entry) => entry.text)).toEqual(["00:15", "00:40"]);
  });

  it("超出体积上限时逐级降质并在必要时按 32px 对齐缩放", async () => {
    const spy = makeSpyCanvas((quality, width) => Math.round(width * 900 * quality));
    const frames: ContactSheetFrameInput[] = [
      { source: new Uint8Array([1]), timestampSec: 10 },
      { source: new Uint8Array([2]), timestampSec: 20 }
    ];

    const result = await renderContactSheet(frames, {
      mode: "storyboard",
      targetWidth: 960,
      maxBytes: 300 * 1024,
      createCanvas: () => spy.canvas,
      decodeFrame: fakeDecode
    });

    expect(result.width).toBe(736);
    expect(result.width % 32).toBe(0);
    expect(result.height % 32).toBe(0);
    expect(result.bytes.byteLength).toBeLessThanOrEqual(300 * 1024);
    expect(spy.toBlobCalls.length).toBeGreaterThan(2);
  });
});
