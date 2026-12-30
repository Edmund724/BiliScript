import { describe, expect, it } from "vitest";
import fixture from "../fixtures/vision/contact-sheet-cases.json" with { type: "json" };
import {
  CONTACT_SHEET_DEFAULT_GAP_PX,
  CONTACT_SHEET_DEFAULT_PEAK_COUNT,
  CONTACT_SHEET_DEFAULT_WIDTH,
  CONTACT_SHEET_MAX_SIGNAL_BONUS,
  CONTACT_SHEET_PATCH_SIZE,
  CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS,
  CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU,
  DANMAKU_SIGNAL_TERMS,
  alignToPatch,
  computeDanmakuSignalWeight,
  formatContactSheetBadge,
  parseContactSheetMode,
  planContactSheetLayout,
  selectPeakTimestamps,
  selectStoryboardTimestamps,
  type ContactSheetLayout,
  type ContactSheetMode,
  type PeakTimestampSelection
} from "@biliscript/core/shared/contact-sheet";
import { createDanmakuDensity } from "@biliscript/core/bilibili/danmaku-density";

function assertLayoutInvariants(layout: ContactSheetLayout, label: string): void {
  expect(layout.canvasWidth % layout.patchSize, `${label} width aligned`).toBe(0);
  expect(layout.canvasHeight % layout.patchSize, `${label} height aligned`).toBe(0);
  expect(layout.canvasWidth, `${label} width > 0`).toBeGreaterThan(0);
  expect(layout.canvasHeight, `${label} height > 0`).toBeGreaterThan(0);

  for (let i = 0; i < layout.cells.length; i += 1) {
    const a = layout.cells[i];
    if (!a) continue;
    expect(a.width, `${label} cell ${i} width`).toBeGreaterThan(0);
    expect(a.height, `${label} cell ${i} height`).toBeGreaterThan(0);
    expect(a.x, `${label} cell ${i} x >= 0`).toBeGreaterThanOrEqual(0);
    expect(a.y, `${label} cell ${i} y >= 0`).toBeGreaterThanOrEqual(0);
    expect(a.x + a.width, `${label} cell ${i} right`).toBeLessThanOrEqual(layout.canvasWidth);
    expect(a.y + a.height, `${label} cell ${i} bottom`).toBeLessThanOrEqual(layout.canvasHeight);

    for (let j = i + 1; j < layout.cells.length; j += 1) {
      const b = layout.cells[j];
      if (!b) continue;
      const disjoint =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y;
      expect(disjoint, `${label} cells ${i} & ${j} overlap`).toBe(true);
    }
  }
}

describe("core/shared/contact-sheet offline fixture alignment", () => {
  it("exports constants matching the shared offline fixture", () => {
    expect(CONTACT_SHEET_PATCH_SIZE).toBe(fixture.constants.patchSize);
    expect(CONTACT_SHEET_DEFAULT_WIDTH).toBe(fixture.constants.defaultWidth);
    expect(CONTACT_SHEET_DEFAULT_GAP_PX).toBe(fixture.constants.defaultGapPx);
    expect(CONTACT_SHEET_DEFAULT_PEAK_COUNT).toBe(fixture.constants.defaultPeakCount);
    expect(CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU).toBe(fixture.constants.sparseMinTotalDanmaku);
    expect(CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS).toBe(fixture.constants.sparseMinSignalBuckets);
    expect(CONTACT_SHEET_MAX_SIGNAL_BONUS).toBe(fixture.constants.maxSignalBonus);
    expect(DANMAKU_SIGNAL_TERMS).toEqual(fixture.constants.signalTerms);
  });

  it("matches all alignToPatch cases", () => {
    for (const tc of fixture.alignToPatchCases) {
      expect(alignToPatch(tc.input, tc.patchSize)).toBe(tc.expected);
    }
    expect(() => alignToPatch(100, 0)).toThrow("patchSize");
    expect(() => parseContactSheetMode("invalid")).toThrow("sheetMode");
  });

  it("matches all layoutCases and preserves 32px patch & non-overlap invariants", () => {
    for (const tc of fixture.layoutCases) {
      const layout = planContactSheetLayout({
        mode: tc.input.mode as ContactSheetMode,
        frameCount: tc.input.frameCount,
        targetWidth: tc.input.targetWidth,
        gapPx: tc.input.gapPx
      });
      expect(layout, tc.name).toEqual(tc.expected);
      assertLayoutInvariants(layout, tc.name);
      if (layout.layoutKind === "weighted(2+4)") {
        const primary = layout.cells[0];
        const secondary = layout.cells[2];
        expect(primary?.height, tc.name).toBeGreaterThan(secondary?.height ?? 0);
      }
    }
    expect(() => planContactSheetLayout({ mode: "storyboard", frameCount: 0 })).toThrow("frameCount");
  });

  it("matches all badge, storyboard timestamp, signal weight, and peak selection cases", () => {
    for (const tc of fixture.badgeCases) {
      expect(
        formatContactSheetBadge({
          timestampSec: tc.input.timestampSec,
          ...(tc.input.mode ? { mode: tc.input.mode as ContactSheetMode } : {}),
          ...(tc.input.rank !== undefined ? { rank: tc.input.rank } : {}),
          ...(tc.input.danmakuCount !== undefined ? { danmakuCount: tc.input.danmakuCount } : {})
        }),
        tc.name
      ).toBe(tc.expected);
    }

    for (const tc of fixture.storyboardTimestampCases) {
      expect(selectStoryboardTimestamps(tc.durationSec, tc.count), tc.name).toEqual(tc.expected);
    }

    for (const tc of fixture.signalWeightCases) {
      expect(computeDanmakuSignalWeight(tc.content), tc.content).toBe(tc.expected);
    }

    for (const tc of fixture.peakSelectionCases) {
      const actual: PeakTimestampSelection = selectPeakTimestamps(tc.input);
      expect(actual, tc.name).toEqual(tc.expected);
    }
  });

  it("danmaku-density keeps default behavior unchanged and boosts signal words when opted in", () => {
    const coverage = {
      durationSec: 200,
      segmentSec: 200,
      segments: new Set([1])
    };
    const plainDensity = createDanmakuDensity(coverage, 40);
    const boostedDensity = createDanmakuDensity(coverage, 40, { signalBoost: true });

    const neutralStarts = [10, 40, 70];
    for (const start of neutralStarts) {
      for (let i = 0; i < 10; i += 1) {
        plainDensity.record(start + (i % 4), `普通${start}_${i}`, `u${i}`);
        boostedDensity.record(start + (i % 4), `普通${start}_${i}`, `u${i}`);
      }
    }
    for (let i = 0; i < 9; i += 1) {
      plainDensity.record(120 + (i % 4), `截图记笔记${i}`, `s${i}`);
      boostedDensity.record(120 + (i % 4), `截图记笔记${i}`, `s${i}`);
    }
    const baseStarts = plainDensity.select([], []).map((spot) => spot.startSec);
    const boostStarts = boostedDensity.select([], []).map((spot) => spot.startSec);
    expect(baseStarts).toEqual([10, 40, 70]);
    expect(boostStarts).toContain(120);
  });
});
