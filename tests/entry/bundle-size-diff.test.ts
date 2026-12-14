import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeBundleDiff,
  computeSnapshotDiff,
  formatDiffReport,
  getBundleLimits,
  normalizeInputPath,
  normalizeOutputName,
  parseMetaLog,
  resolveBundleFilter,
} from "../../scripts/bundle-size-diff.mjs";

describe("bundle-size-diff", () => {
  it("normalizes output names for chromium and firefox and ignores scratch outputs", () => {
    const workDir = path.resolve("repo-root");
    expect(
      normalizeOutputName("extension/entry/content-resident.iife.js", workDir, workDir, "dist")
    ).toEqual({
      name: "content-resident.iife.js",
      absPath: path.resolve(workDir, "extension/entry/content-resident.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("extension/entry/chunks/g-core.iife.js", workDir, workDir, "dist")
    ).toEqual({
      name: "chunks/g-core.iife.js",
      absPath: path.resolve(workDir, "extension/entry/chunks/g-core.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist-firefox/entry/background.js", workDir, workDir, "dist-firefox")
    ).toEqual({
      name: "background.js",
      absPath: path.resolve(workDir, "dist-firefox/entry/background.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist/entry/offscreen-chunks/ladder-E7V5FARJ.js", workDir, workDir, "dist")
    ).toEqual({
      name: "offscreen-chunks/*",
      absPath: path.resolve(workDir, "dist/entry/offscreen-chunks/ladder-E7V5FARJ.js"),
      aggregate: true,
    });
    expect(
      normalizeOutputName("dist/entry/content-resident.iife.js", workDir, workDir, "dist")
    ).toEqual({
      name: "content-resident.iife.js",
      absPath: path.resolve(workDir, "dist/entry/content-resident.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist/entry/chunks/g-core.iife.js", workDir, workDir, "dist")
    ).toEqual({
      name: "chunks/g-core.iife.js",
      absPath: path.resolve(workDir, "dist/entry/chunks/g-core.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist/entry/chunks/pcm-capture-worklet.mjs", workDir, workDir, "dist")
    ).toEqual({
      name: "chunks/pcm-capture-worklet.mjs",
      absPath: path.resolve(workDir, "dist/entry/chunks/pcm-capture-worklet.mjs"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist-firefox/entry/content-resident.iife.js", workDir, workDir, "dist-firefox")
    ).toEqual({
      name: "content-resident.iife.js",
      absPath: path.resolve(workDir, "dist-firefox/entry/content-resident.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist-firefox/entry/chunks/g-core.iife.js", workDir, workDir, "dist-firefox")
    ).toEqual({
      name: "chunks/g-core.iife.js",
      absPath: path.resolve(workDir, "dist-firefox/entry/chunks/g-core.iife.js"),
      aggregate: false,
    });
    expect(
      normalizeOutputName("dist/entry/content-resident.iife.js.map", workDir, workDir, "dist")
    ).toBeNull();
    expect(
      normalizeOutputName("tmp/probe.js", workDir, workDir, "dist")
    ).toBeNull();
  });

  it("normalizes regular, node_modules realpath, and virtual input paths", () => {
    const workDir = path.resolve("repo-root");
    expect(normalizeInputPath("extension/shared/site.ts", workDir, workDir)).toBe(
      "extension/shared/site.ts"
    );
    expect(
      normalizeInputPath("D:/src/BiliScript/node_modules/.pnpm/katex@0.16.47/node_modules/katex/dist/katex.mjs", workDir, workDir)
    ).toBe("node_modules/katex/dist/katex.mjs");
    expect(
      normalizeInputPath("node_modules/.pnpm/katex@0.16.47/node_modules/katex/dist/katex.mjs", workDir, workDir)
    ).toBe("node_modules/katex/dist/katex.mjs");
    expect(
      normalizeInputPath("b2-resident-prelude:b2-resident-prelude", workDir, workDir)
    ).toBe("[b2-resident-prelude] b2-resident-prelude");
  });

  it("parses JSONL metafile log and computes attributed vs overhead bytes", () => {
    const workDir = path.resolve("repo-root");
    const jsonl = [
      JSON.stringify({
        cwd: workDir,
        outputs: {
          "extension/entry/content-resident.iife.js": {
            bytes: 4000,
            inputs: {
              "extension/shared/site.ts": 1500,
              "extension/entry/content.ts": 2200,
            },
          },
        },
      }),
      JSON.stringify({
        cwd: workDir,
        outputs: {
          "dist/entry/background.js": {
            bytes: 10000,
            inputs: {
              "extension/entry/background.ts": 9500,
            },
          },
        },
      }),
    ].join("\n");

    const diskSizes = new Map([
      [path.resolve(workDir, "extension/entry/content-resident.iife.js"), 4120],
      [path.resolve(workDir, "dist/entry/background.js"), 10000],
    ]);
    const snap = parseMetaLog(jsonl, workDir, "chromium", (p) => diskSizes.get(p) ?? null);

    expect(snap.bundles["content-resident.iife.js"]).toEqual({
      bytes: 4120,
      attributedBytes: 3700,
      overheadBytes: 420,
      modules: {
        "extension/shared/site.ts": 1500,
        "extension/entry/content.ts": 2200,
      },
    });
    expect(snap.bundles["background.js"].bytes).toBe(10000);
    expect(snap.bundles["background.js"].overheadBytes).toBe(500);

    const distJsonl = [
      JSON.stringify({
        cwd: workDir,
        outputs: {
          "dist/entry/content-resident.iife.js": {
            bytes: 4000,
            inputs: {
              "extension/shared/site.ts": 1500,
              "extension/entry/content.ts": 2200,
            },
          },
          "dist/entry/chunks/g-core.iife.js": {
            bytes: 9000,
            inputs: {
              "extension/core/defaults.ts": 8400,
            },
          },
        },
      }),
    ].join("\n");
    const distSizes = new Map([
      [path.resolve(workDir, "dist/entry/content-resident.iife.js"), 4180],
      [path.resolve(workDir, "dist/entry/chunks/g-core.iife.js"), 9120],
    ]);
    const distSnap = parseMetaLog(distJsonl, workDir, "chromium", (p) => distSizes.get(p) ?? null);
    expect(distSnap.bundles["content-resident.iife.js"]).toEqual({
      bytes: 4180,
      attributedBytes: 3700,
      overheadBytes: 480,
      modules: {
        "extension/shared/site.ts": 1500,
        "extension/entry/content.ts": 2200,
      },
    });
    expect(distSnap.bundles["chunks/g-core.iife.js"]).toEqual({
      bytes: 9120,
      attributedBytes: 8400,
      overheadBytes: 720,
      modules: {
        "extension/core/defaults.ts": 8400,
      },
    });
  });

  it("computes module diffs sorted by absolute delta and flags over-limit bundles", () => {
    const base = {
      bytes: 45500,
      overheadBytes: 300,
      modules: {
        "extension/shared/site.ts": 1800,
        "extension/entry/content.ts": 4000,
        "extension/shared/old.ts": 200,
      },
    };
    const current = {
      bytes: 46200,
      overheadBytes: 320,
      modules: {
        "extension/shared/site.ts": 2300,
        "extension/entry/content.ts": 4050,
        "extension/shared/new.ts": 330,
      },
    };

    const diff = computeBundleDiff(base, current, { limit: 46080, minDelta: 1 });
    expect(diff.deltaBytes).toBe(700);
    expect(diff.overLimit).toBe(true);
    expect(diff.headroom).toBe(-120);
    expect(diff.overheadDelta).toBe(20);
    expect(diff.moduleDiffs.map((m) => [m.module, m.status, m.deltaBytes])).toEqual([
      ["extension/shared/site.ts", "changed", 500],
      ["extension/shared/new.ts", "added", 330],
      ["extension/shared/old.ts", "removed", -200],
      ["extension/entry/content.ts", "changed", 50],
    ]);
  });

  it("formats diff report with status markers and supports sameAsCurrent top modules", () => {
    const residentLimit = getBundleLimits("chromium")["content-resident.iife.js"];
    const baseResidentBytes = residentLimit - 896;
    const contentEntryBytes = baseResidentBytes - 2200;
    const baseSnap = {
      target: "chromium",
      bundles: {
        "content-resident.iife.js": {
          bytes: baseResidentBytes,
          overheadBytes: 200,
          modules: { "extension/shared/site.ts": 2000, "extension/entry/content.ts": contentEntryBytes },
        },
        "background.js": {
          bytes: 305000,
          overheadBytes: 500,
          modules: { "extension/entry/background.ts": 304500 },
        },
      },
    };
    const currentSnap = {
      target: "chromium",
      bundles: {
        "content-resident.iife.js": {
          bytes: baseResidentBytes + 1000,
          overheadBytes: 200,
          modules: {
            "extension/shared/site.ts": 2800,
            "extension/entry/content.ts": contentEntryBytes,
            "extension/shared/extra.ts": 200,
          },
        },
        "background.js": {
          bytes: 305000,
          overheadBytes: 500,
          modules: { "extension/entry/background.ts": 304500 },
        },
      },
    };

    const diffReport = computeSnapshotDiff(baseSnap, currentSnap, {
      baseLabel: "HEAD (abc1234)",
    });
    const text = formatDiffReport(diffReport, { top: 10 });
    expect(text).toContain("[OVER]");
    expect(text).toContain("+1,000 B");
    expect(text).toContain("extension/shared/site.ts");
    expect(text).toContain("[NEW]");

    const sameReport = computeSnapshotDiff(baseSnap, baseSnap, {
      baseLabel: "HEAD (abc1234)",
      sameAsCurrent: true,
    });
    const sameText = formatDiffReport(sameReport, { top: 5 });
    expect(sameText).toContain("Top 5 modules");
    expect(sameText).toContain("extension/entry/content.ts");
  });

  it("resolves bundle filter aliases", () => {
    const all = ["content-resident.iife.js", "background.js", "chunks/g-core.iife.js"];
    const filtered = resolveBundleFilter(["resident", "bg"], all);
    expect(filtered ? [...filtered] : []).toEqual(["content-resident.iife.js", "background.js"]);
  });
});
