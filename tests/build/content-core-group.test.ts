// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeCrossGroupDuplicateBytes,
  findCoreForbiddenSources,
  findShortestStaticImportChain,
  formatCrossGroupDuplicateReport,
} from "../../scripts/b2-shared-closure.js";

const ROOT = process.cwd();

describe("g-core 分组加载顺序与两道构建守卫", () => {
  it("onboarding.html 按 g-core -> g-shared -> onboarding-entry 顺序加载脚本", () => {
    const html = readFileSync(resolve(ROOT, "apps/extension/public/onboarding.html"), "utf8");
    const coreIdx = html.indexOf('<script src="./entry/chunks/g-core.iife.js"></script>');
    const sharedIdx = html.indexOf('<script src="./entry/chunks/g-shared.iife.js"></script>');
    const entryIdx = html.indexOf('<script src="./entry/onboarding-entry.js"></script>');

    expect(coreIdx).toBeGreaterThan(-1);
    expect(sharedIdx).toBeGreaterThan(coreIdx);
    expect(entryIdx).toBeGreaterThan(sharedIdx);
  });

  it("__BILISCRIPT_LOAD_CHUNK__ 在加载依赖分组前先幂等注入 g-core，并复用 inflight 去重", async () => {
    const buildContentText = readFileSync(resolve(ROOT, "scripts/build-content.js"), "utf8");
    const match = /function buildLoadChunkRuntimeSnippet\(\) \{\s*return `([\s\S]*?)`;\s*\}/.exec(
      buildContentText
    );
    expect(match).not.toBeNull();

    const loadOrder: string[] = [];
    const sandbox: Record<string, unknown> = {
      chrome: {
        runtime: {
          lastError: null,
          sendMessage(msg: { type: string; chunkId: string }, cb: (resp: { ok: boolean }) => void) {
            loadOrder.push(msg.chunkId);
            queueMicrotask(() => {
              if (msg.chunkId === "g-core") {
                sandbox.__BILISCRIPT_CORE_READY__ = true;
              } else if (msg.chunkId === "g-shared") {
                sandbox.__BILISCRIPT_SHARED_READY__ = true;
              } else if (msg.chunkId === "g-subtitle") {
                sandbox.__BILISCRIPT_SUBTITLE_READY__ = true;
              } else if (msg.chunkId === "g-app") {
                const factories = sandbox.__BILISCRIPT_CHUNK_FACTORIES__ as Record<
                  string,
                  () => unknown
                >;
                factories["ui/ui-renderer.ts"] = () => ({ rendered: true });
              }
              cb({ ok: true });
            });
          },
        },
      },
    };
    sandbox.globalThis = sandbox;

    const runSnippet = new Function("globalThis", "chrome", match![1]) as (
      g: Record<string, unknown>,
      c: unknown
    ) => void;
    runSnippet(sandbox, sandbox.chrome);
    const loadChunk = sandbox.__BILISCRIPT_LOAD_CHUNK__ as (
      groupId: string,
      moduleId: string,
      needsCore: boolean,
      needsShared: boolean,
      needsSubtitle: boolean
    ) => Promise<unknown>;

    const [m1, m2] = await Promise.all([
      loadChunk("g-app", "ui/ui-renderer.ts", true, true, true),
      loadChunk("g-app", "ui/ui-renderer.ts", true, true, true),
    ]);

    expect(m1).toEqual({ rendered: true });
    expect(m2).toBe(m1);
    expect(loadOrder[0]).toBe("g-core");
    expect(loadOrder.slice(1, 3).sort()).toEqual(["g-shared", "g-subtitle"]);
    expect(loadOrder[3]).toBe("g-app");
    expect(loadOrder).toHaveLength(4);
  });

  it("g-core 禁区守卫严格拦截五类重域路径（零例外白名单），并放行已迁移的字幕/核心值叶", () => {
    const hits = findCoreForbiddenSources([
      "core/defaults.ts",
      "core/live-voice-speed.ts",
      "subtitle/interpret-subtitle-values.ts",
      "ai/catalog/models-dev-catalog.generated.ts",
      "@biliscript/core/ai/catalog/models-dev-catalog.generated.ts",
      "@biliscript/core/ai/model-catalog.ts",
      "@biliscript/core/ai/adapters/openai.ts",
      "ai/models-dev-snapshot.ts",
      "live/player-live-toggle.ts",
      "ui/provider-editor.ts",
      "@biliscript/reader/ui/provider-editor.ts",
    ]);

    expect(hits).toEqual([
      "@biliscript/core/ai/adapters/openai.ts",
      "@biliscript/core/ai/catalog/models-dev-catalog.generated.ts",
      "@biliscript/core/ai/model-catalog.ts",
      "@biliscript/reader/ui/provider-editor.ts",
      "ai/catalog/models-dev-catalog.generated.ts",
      "ai/models-dev-snapshot.ts",
      "live/player-live-toggle.ts",
      "ui/provider-editor.ts",
    ]);
  });

  it("跨组重复字节守卫排除桥接 shim 与合成入口，汇总扩展与两个工作区包的重复字节", () => {
    const { totalDuplicateBytes, duplicates } = computeCrossGroupDuplicateBytes({
      "g-core": {
        outputs: {
          "dist/entry/chunks/g-core.iife.js": {
            inputs: {
              "apps/extension/src/shared/utils.ts": { bytesInOutput: 1200 },
              "apps/extension/src/g-core-entry.ts": { bytesInOutput: 400 },
            },
          },
        },
      },
      "g-buttons": {
        outputs: {
          "dist/entry/chunks/g-buttons.iife.js": {
            inputs: {
              "b2-core-sync:shared/utils.ts": { bytesInOutput: 80 },
              "apps/extension/src/live/player-live-toggle.ts": { bytesInOutput: 1700 },
              "packages/core/src/ports/storage.ts": { bytesInOutput: 300 },
              "packages/reader/src/ui/icon-registry.ts": { bytesInOutput: 150 },
            },
          },
        },
      },
      "g-shared": {
        outputs: {
          "dist/entry/chunks/g-shared.iife.js": {
            inputs: {
              "b2-core-sync:shared/utils.ts": { bytesInOutput: 80 },
              "apps/extension/src/live/player-live-toggle.ts": { bytesInOutput: 1750 },
              "packages/core/src/ports/storage.ts": { bytesInOutput: 320 },
              "node_modules/@biliscript/reader/src/ui/icon-registry.ts": { bytesInOutput: 180 },
            },
          },
        },
      },
    });

    expect(totalDuplicateBytes).toBe(2150);
    expect(duplicates).toHaveLength(3);
    expect(duplicates[0]?.moduleId).toBe("live/player-live-toggle.ts");
    expect(duplicates[1]?.moduleId).toBe("@biliscript/core/ports/storage.ts");
    expect(duplicates[2]?.moduleId).toBe("@biliscript/reader/ui/icon-registry.ts");
  });

  it("跨组重复字节超限诊断输出超出字节数及各分组最短静态引入链（跳过动态 import 与已 tree-shake 路径）", () => {
    const groupMetafiles = {
      "g-core": {
        inputs: {
          "apps/extension/src/g-core-entry.ts": {
            imports: [
              { path: "apps/extension/src/core/dead-branch.ts", kind: "import-statement" },
              { path: "apps/extension/src/core/live-branch.ts", kind: "import-statement" },
              { path: "apps/extension/src/bilibili/bili-api-shared.ts", kind: "dynamic-import" },
            ],
          },
          "apps/extension/src/core/dead-branch.ts": {
            imports: [{ path: "apps/extension/src/bilibili/bili-api-shared.ts", kind: "import-statement" }],
          },
          "apps/extension/src/core/live-branch.ts": {
            imports: [{ path: "apps/extension/src/bilibili/bili-api-shared.ts", kind: "import-statement" }],
          },
          "apps/extension/src/bilibili/bili-api-shared.ts": { imports: [] },
        },
        outputs: {
          "dist/entry/chunks/g-core.iife.js": {
            entryPoint: "apps/extension/src/g-core-entry.ts",
            inputs: {
              "apps/extension/src/g-core-entry.ts": { bytesInOutput: 100 },
              "apps/extension/src/core/dead-branch.ts": { bytesInOutput: 0 },
              "apps/extension/src/core/live-branch.ts": { bytesInOutput: 400 },
              "apps/extension/src/bilibili/bili-api-shared.ts": { bytesInOutput: 3895 },
            },
          },
        },
      },
      "g-subtitle": {
        inputs: {
          "apps/extension/src/g-subtitle-entry.ts": {
            imports: [{ path: "apps/extension/src/subtitle/fetcher.ts", kind: "require-call" }],
          },
          "apps/extension/src/subtitle/fetcher.ts": {
            imports: [{ path: "apps/extension/src/bilibili/bili-api-shared.ts", kind: "import-statement" }],
          },
          "apps/extension/src/bilibili/bili-api-shared.ts": { imports: [] },
        },
        outputs: {
          "dist/entry/chunks/g-subtitle.iife.js": {
            entryPoint: "apps/extension/src/g-subtitle-entry.ts",
            inputs: {
              "apps/extension/src/g-subtitle-entry.ts": { bytesInOutput: 100 },
              "apps/extension/src/subtitle/fetcher.ts": { bytesInOutput: 900 },
              "apps/extension/src/bilibili/bili-api-shared.ts": { bytesInOutput: 4883 },
            },
          },
        },
      },
    };

    expect(
      findShortestStaticImportChain(groupMetafiles["g-core"], "bilibili/bili-api-shared.ts")
    ).toEqual(["g-core-entry.ts", "core/live-branch.ts", "bilibili/bili-api-shared.ts"]);
    expect(findShortestStaticImportChain({ outputs: {} }, "bilibili/bili-api-shared.ts")).toBeNull();

    const { totalDuplicateBytes, duplicates } = computeCrossGroupDuplicateBytes(groupMetafiles);
    const report = formatCrossGroupDuplicateReport({
      totalDuplicateBytes,
      duplicates,
      maxBytes: 3000,
      groupMetafiles,
    });

    expect(report).toContain("当前 3895 B > 上限 3000 B（超出 +895 B）");
    expect(report).toContain("bilibili/bili-api-shared.ts: +3895 B (g-core=3895, g-subtitle=4883)");
    expect(report).toContain(
      "g-core: g-core-entry.ts -> core/live-branch.ts -> bilibili/bili-api-shared.ts"
    );
    expect(report).toContain(
      "g-subtitle: g-subtitle-entry.ts -> subtitle/fetcher.ts -> bilibili/bili-api-shared.ts"
    );
  });
});
