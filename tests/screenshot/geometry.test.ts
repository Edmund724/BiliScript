import { describe, expect, it } from "vitest";
import {
  MIN_SELECTION_SIZE,
  computeCropSourceRect,
  computeSizeLabelPosition,
  computeToolbarPosition,
  formatSelectionDimensions,
  isValidSelectionRect,
  moveSelectionRect,
  normalizeDragRect,
  resizeSelectionRect
} from "../../apps/extension/src/screenshot/geometry.js";

const VIEWPORT = { width: 1280, height: 720 };

describe("screenshot geometry", () => {
  it("normalizes drag coordinates in any direction and clamps to viewport", () => {
    expect(normalizeDragRect({ x: 300, y: 200 }, { x: 100, y: 50 }, VIEWPORT)).toEqual({
      x: 100,
      y: 50,
      width: 200,
      height: 150
    });

    expect(normalizeDragRect({ x: -40, y: 700 }, { x: 1400, y: 800 }, VIEWPORT)).toEqual({
      x: 0,
      y: 700,
      width: 1280,
      height: 20
    });
  });

  it("validates minimum selection threshold", () => {
    expect(isValidSelectionRect({ x: 10, y: 10, width: MIN_SELECTION_SIZE - 1, height: 40 })).toBe(false);
    expect(isValidSelectionRect({ x: 10, y: 10, width: 40, height: MIN_SELECTION_SIZE - 1 })).toBe(false);
    expect(isValidSelectionRect({ x: 10, y: 10, width: MIN_SELECTION_SIZE, height: MIN_SELECTION_SIZE })).toBe(true);
  });

  it("clamps selection movement inside viewport bounds", () => {
    const rect = { x: 100, y: 100, width: 200, height: 150 };
    expect(moveSelectionRect(rect, -500, -500, VIEWPORT)).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 150
    });
    expect(moveSelectionRect(rect, 2000, 2000, VIEWPORT)).toEqual({
      x: 1080,
      y: 570,
      width: 200,
      height: 150
    });
  });

  it("resizes across all 8 handles including reverse-drag flipping and minimum size preservation", () => {
    const origin = { x: 200, y: 200, width: 100, height: 80 };

    expect(resizeSelectionRect(origin, "nw", -30, -20, VIEWPORT)).toEqual({
      x: 170,
      y: 180,
      width: 130,
      height: 100
    });
    expect(resizeSelectionRect(origin, "n", 99, -40, VIEWPORT)).toEqual({
      x: 200,
      y: 160,
      width: 100,
      height: 120
    });
    expect(resizeSelectionRect(origin, "ne", 50, -30, VIEWPORT)).toEqual({
      x: 200,
      y: 170,
      width: 150,
      height: 110
    });
    expect(resizeSelectionRect(origin, "e", 40, 99, VIEWPORT)).toEqual({
      x: 200,
      y: 200,
      width: 140,
      height: 80
    });
    expect(resizeSelectionRect(origin, "se", 60, 40, VIEWPORT)).toEqual({
      x: 200,
      y: 200,
      width: 160,
      height: 120
    });
    expect(resizeSelectionRect(origin, "s", 99, 50, VIEWPORT)).toEqual({
      x: 200,
      y: 200,
      width: 100,
      height: 130
    });
    expect(resizeSelectionRect(origin, "sw", -25, 35, VIEWPORT)).toEqual({
      x: 175,
      y: 200,
      width: 125,
      height: 115
    });
    expect(resizeSelectionRect(origin, "w", -20, 99, VIEWPORT)).toEqual({
      x: 180,
      y: 200,
      width: 120,
      height: 80
    });

    const flipped = resizeSelectionRect(origin, "se", -180, -140, VIEWPORT);
    expect(flipped).toEqual({
      x: 120,
      y: 140,
      width: 80,
      height: 60
    });

    const collapsed = resizeSelectionRect(origin, "e", -98, 0, VIEWPORT);
    expect(collapsed.width).toBe(MIN_SELECTION_SIZE);
    expect(collapsed.x).toBe(200);
  });

  it("places size badge above selection normally and shifts inside near top edge", () => {
    const normal = computeSizeLabelPosition({ x: 120, y: 120, width: 300, height: 200 }, VIEWPORT);
    expect(normal.inside).toBe(false);
    expect(normal.y).toBeLessThan(120);

    const nearTop = computeSizeLabelPosition({ x: 120, y: 10, width: 300, height: 200 }, VIEWPORT);
    expect(nearTop.inside).toBe(true);
    expect(nearTop.y).toBeGreaterThan(10);

    expect(formatSelectionDimensions({ x: 0, y: 0, width: 956.4, height: 749.6 })).toBe("956 × 750");
  });

  it("places toolbar below, flips above near bottom, falls back inside-bottom, and clamps horizontally", () => {
    const toolbar = { width: 120, height: 44 };

    const below = computeToolbarPosition({ x: 300, y: 100, width: 400, height: 200 }, toolbar, VIEWPORT);
    expect(below.placement).toBe("below");
    expect(below.x).toBe(580);
    expect(below.y).toBe(310);

    const above = computeToolbarPosition({ x: 300, y: 460, width: 400, height: 240 }, toolbar, VIEWPORT);
    expect(above.placement).toBe("above");
    expect(above.y).toBe(406);

    const inside = computeToolbarPosition({ x: 20, y: 10, width: 1240, height: 700 }, toolbar, VIEWPORT);
    expect(inside.placement).toBe("inside-bottom");
    expect(inside.y).toBeLessThan(710);

    const clampedLeft = computeToolbarPosition({ x: 0, y: 100, width: 40, height: 100 }, toolbar, VIEWPORT);
    expect(clampedLeft.x).toBe(8);
  });

  it("maps selection CSS coordinates to high-DPI captured image coordinates", () => {
    const crop = computeCropSourceRect(
      { x: 100, y: 50, width: 300, height: 200 },
      { width: 1280, height: 720 },
      { width: 2560, height: 1440 }
    );
    expect(crop).toEqual({
      x: 200,
      y: 100,
      width: 600,
      height: 400
    });

    const edgeCrop = computeCropSourceRect(
      { x: 1279.6, y: 719.6, width: 20, height: 20 },
      { width: 1280, height: 720 },
      { width: 2560, height: 1440 }
    );
    expect(edgeCrop.x).toBeLessThan(2560);
    expect(edgeCrop.y).toBeLessThan(1440);
    expect(edgeCrop.x + edgeCrop.width).toBeLessThanOrEqual(2560);
    expect(edgeCrop.y + edgeCrop.height).toBeLessThanOrEqual(1440);
    expect(edgeCrop.width).toBeGreaterThanOrEqual(1);
    expect(edgeCrop.height).toBeGreaterThanOrEqual(1);
  });
});
