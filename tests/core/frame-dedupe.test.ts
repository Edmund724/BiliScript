import { describe, expect, it } from "vitest";
import fixture from "../fixtures/vision/frame-dedupe-cases.json" with { type: "json" };
import {
  DEFAULT_DARK_FRAME_LUMA_THRESHOLD,
  DEFAULT_DARK_FRAME_STDDEV_THRESHOLD,
  DEFAULT_DHASH_MAX_DISTANCE,
  DHASH_GRAY_LENGTH,
  DHASH_HEIGHT,
  DHASH_WIDTH,
  computeDHashFromGray,
  computeDHashFromRgba,
  computeFrameFingerprintFromGray,
  computeFrameFingerprintFromRgba,
  dhashHexToBigInt,
  downsampleRgbaToGray,
  filterDistinctFrames,
  hammingDistance,
  isDarkFrame
} from "@biliscript/core/shared/frame-dedupe";

function buildRgbaFixture(width: number, height: number, pattern: string): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (pattern === "rgb_columns") {
        const mod = x % 3;
        rgba[idx] = mod === 0 ? 255 : 0;
        rgba[idx + 1] = mod === 1 ? 255 : 0;
        rgba[idx + 2] = mod === 2 ? 255 : 0;
        rgba[idx + 3] = 255;
      } else {
        const val = Math.min(255, Math.round((x * 200) / Math.max(1, width - 1) + (y * 40) / Math.max(1, height - 1)));
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

describe("core/shared/frame-dedupe offline fixture alignment", () => {
  it("exports consistent constants matching the shared fixture", () => {
    expect(DHASH_WIDTH).toBe(fixture.constants.dhashWidth);
    expect(DHASH_HEIGHT).toBe(fixture.constants.dhashHeight);
    expect(DHASH_GRAY_LENGTH).toBe(fixture.constants.dhashGrayLength);
    expect(DEFAULT_DHASH_MAX_DISTANCE).toBe(fixture.constants.defaultMaxHammingDistance);
    expect(DEFAULT_DARK_FRAME_LUMA_THRESHOLD).toBe(fixture.constants.defaultDarkLumaThreshold);
    expect(DEFAULT_DARK_FRAME_STDDEV_THRESHOLD).toBe(fixture.constants.defaultDarkStdDevThreshold);
  });

  it("matches all grayCases fingerprints and dark-frame classifications", () => {
    for (const tc of fixture.grayCases) {
      const fp = computeFrameFingerprintFromGray(tc.gray);
      expect(fp.dhash, tc.name).toBe(tc.expected.dhash);
      expect(fp.meanLuma, tc.name).toBe(tc.expected.meanLuma);
      expect(fp.lumaStdDev, tc.name).toBe(tc.expected.lumaStdDev);
      expect(isDarkFrame(fp), tc.name).toBe(tc.expected.isDark);
    }
  });

  it("matches all rgbaCases box downsampling and fingerprints", () => {
    for (const tc of fixture.rgbaCases) {
      const rgba = buildRgbaFixture(tc.width, tc.height, tc.pattern);
      const gray = downsampleRgbaToGray(rgba, tc.width, tc.height);
      if ("row0Gray" in tc.expected && tc.expected.row0Gray) {
        expect(Array.from(gray.slice(0, DHASH_WIDTH)), tc.name).toEqual(tc.expected.row0Gray);
      }
      const fp = computeFrameFingerprintFromRgba(rgba, tc.width, tc.height);
      expect(computeDHashFromRgba(rgba, tc.width, tc.height), tc.name).toBe(tc.expected.dhash);
      expect(fp.dhash, tc.name).toBe(tc.expected.dhash);
      expect(fp.meanLuma, tc.name).toBe(tc.expected.meanLuma);
      expect(fp.lumaStdDev, tc.name).toBe(tc.expected.lumaStdDev);
      expect(isDarkFrame(fp), tc.name).toBe(tc.expected.isDark);
    }
  });

  it("matches all hammingCases and bigint conversion", () => {
    for (const tc of fixture.hammingCases) {
      expect(hammingDistance(tc.a, tc.b)).toBe(tc.distance);
      expect(hammingDistance(tc.b, tc.a)).toBe(tc.distance);
    }
    expect(dhashHexToBigInt("0000000000000000")).toBe(0n);
    expect(dhashHexToBigInt("ffffffffffffffff")).toBe(0xffffffffffffffffn);
    expect(dhashHexToBigInt("8000000000000001")).toBe(0x8000000000000001n);
  });

  it("matches all dedupeCases including revisit dedupe and sparse fallback", () => {
    for (const tc of fixture.dedupeCases) {
      const res = filterDistinctFrames(tc.candidates, tc.options);
      expect(
        res.kept.map((item) => item.timestampSec),
        tc.name
      ).toEqual(tc.expected.keptTimestamps);
      expect(
        res.dropped.map((entry) => ({
          timestampSec: entry.item.timestampSec,
          reason: entry.reason,
          ...(entry.distance !== undefined ? { distance: entry.distance } : {}),
          ...(entry.matchedTimestampSec !== undefined
            ? { matchedTimestampSec: entry.matchedTimestampSec }
            : {})
        })),
        tc.name
      ).toEqual(tc.expected.droppedReasons);
      expect(res.usedFallback, tc.name).toBe(tc.expected.usedFallback);
      expect(res.darkDroppedCount, tc.name).toBe(tc.expected.darkDroppedCount);
      expect(res.duplicateDroppedCount, tc.name).toBe(tc.expected.duplicateDroppedCount);
    }
  });

  it("rejects malformed inputs explicitly", () => {
    expect(() => downsampleRgbaToGray(new Uint8Array(10), 4, 4)).toThrow("RGBA 像素长度不足");
    expect(() => downsampleRgbaToGray(new Uint8Array(16), 0, 1)).toThrow("无效的源图像尺寸");
    expect(() => computeDHashFromGray(new Uint8Array(10))).toThrow("灰度数组长度不足");
    expect(() => hammingDistance("not-a-hash", "0000000000000000")).toThrow("无效的 64 位 dHash");
  });
});
