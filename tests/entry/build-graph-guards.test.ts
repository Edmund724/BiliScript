import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findForbiddenInputs } from "../../scripts/build-guards.js";

const ROOT = process.cwd();
const toFileUrl = (relPath: string): string =>
  `file:///${resolve(ROOT, relPath).replace(/\\/g, "/")}`;

function resolveExportedFn<T extends (...args: never[]) => unknown>(
  mod: Record<string, unknown>,
  name: string
): T {
  const direct = mod[name];
  if (typeof direct === "function") return direct as T;
  const fallback =
    mod.default && typeof mod.default === "object"
      ? (mod.default as Record<string, unknown>)[name]
      : undefined;
  if (typeof fallback === "function") return fallback as T;
  throw new Error(`Missing exported helper "${name}"`);
}

const FORBIDDEN = ["notes/render.ts", "subtitle/selection.ts", "core/cache-lru.ts"];

type Meta = {
  inputs?: Record<
    string,
    {
      imports?: Array<{ path: string; kind: string; external?: boolean }>;
    }
  >;
  outputs: Record<
    string,
    {
      inputs: Record<string, unknown>;
      imports?: Array<{ path: string; kind: string; external?: boolean }>;
    }
  >;
};

const metaWith = (outputs: Meta["outputs"]): Meta => ({ outputs });

describe("构建图禁区判据（findForbiddenInputs）", () => {
  it("种子产物的模块图命中禁区 → 报违例，hits 按禁区书写顺序", () => {
    const violations = findForbiddenInputs(
      metaWith({
        "entry/chunks/ladder.js": {
          inputs: {
            "extension/ai/ladder.ts": {},
            "extension/core/cache-lru.ts": {},
            "extension/notes/render.ts": {}
          }
        }
      }),
      { seed: "ai/ladder.ts", forbidden: FORBIDDEN, outputExtensions: [".js"] }
    );
    expect(violations).toEqual([
      { output: "entry/chunks/ladder.js", hits: ["notes/render.ts", "core/cache-lru.ts"] }
    ]);
  });

  it("不含种子的产物不参与判定（别的 chunk 引用禁区不算违例）", () => {
    const violations = findForbiddenInputs(
      metaWith({
        "entry/chunks/other.js": { inputs: { "extension/core/cache-lru.ts": {} } }
      }),
      { seed: "ai/ladder.ts", forbidden: FORBIDDEN, outputExtensions: [".js"] }
    );
    expect(violations).toEqual([]);
  });

  it("扩展名过滤：只看 .js 的守卫不判 .mjs 产物，反之亦然", () => {
    const outputs = {
      "entry/chunks/reader.mjs": {
        inputs: { "extension/reader/lifecycle.ts": {}, "extension/ai/analysis.ts": {} }
      }
    };
    expect(
      findForbiddenInputs(metaWith(outputs), {
        seed: "reader/lifecycle.ts",
        forbidden: ["ai/analysis.ts"],
        outputExtensions: [".js"]
      })
    ).toEqual([]);
    expect(
      findForbiddenInputs(metaWith(outputs), {
        seed: "reader/lifecycle.ts",
        forbidden: ["ai/analysis.ts"],
        outputExtensions: [".mjs"]
      })
    ).toEqual([{ output: "entry/chunks/reader.mjs", hits: ["ai/analysis.ts"] }]);
  });

  it("splitting:true 共享 chunk：沿静态 import-statement 传递命中禁区，忽略 dynamic-import", () => {
    const outputs: Meta["outputs"] = {
      "entry/chunks/player-ai.mjs": {
        inputs: { "extension/ai/player-ai.ts": {} },
        imports: [
          { path: "entry/chunks/chunk-shared.mjs", kind: "import-statement" },
          { path: "entry/chunks/player-interpret.mjs", kind: "dynamic-import" }
        ]
      },
      "entry/chunks/chunk-shared.mjs": {
        inputs: { "extension/subtitle/cache.ts": {} },
        imports: []
      },
      "entry/chunks/player-interpret.mjs": {
        inputs: { "extension/live/player-interpret.ts": {}, "extension/ai/l0-bm25.ts": {} },
        imports: []
      }
    };
    expect(
      findForbiddenInputs(metaWith(outputs), {
        seed: "ai/player-ai.ts",
        forbidden: ["live/player-interpret.ts", "subtitle/cache.ts", "ai/l0-bm25.ts"],
        outputExtensions: [".mjs"]
      })
    ).toEqual([{ output: "entry/chunks/player-ai.mjs", hits: ["subtitle/cache.ts"] }]);
  });
});

describe("SW 禁止动态 import() 守卫（build.js）", () => {
  type FindBackgroundDynamicImports = (
    meta: Meta,
    backgroundText?: string
  ) => Array<{ output: string; source: string; specifier: string }>;

  it("entry/background.js 含 dynamic-import 元数据或输出残留 import() 时报违例，其他入口豁免", async () => {
    const mod: Record<string, unknown> = await import(toFileUrl("scripts/build.js"));
    const findBackgroundDynamicImports = resolveExportedFn<FindBackgroundDynamicImports>(
      mod,
      "findBackgroundDynamicImports"
    );

    expect(
      findBackgroundDynamicImports(
        {
          inputs: {
            "extension/entry/background.ts": {
              imports: [{ path: "extension/core/provider-store.ts", kind: "import-statement" }]
            },
            "extension/entry/offscreen.ts": {
              imports: [{ path: "extension/ai/analysis.ts", kind: "dynamic-import" }]
            }
          },
          outputs: {
            "dist/entry/background.js": {
              inputs: { "extension/entry/background.ts": {} },
              imports: []
            },
            "dist/entry/offscreen.js": {
              inputs: { "extension/entry/offscreen.ts": {} },
              imports: [{ path: "./offscreen-chunks/chunk.js", kind: "dynamic-import" }]
            }
          }
        },
        "const ok = true; export { ok };"
      )
    ).toEqual([]);

    expect(
      findBackgroundDynamicImports({
        outputs: {
          "dist/entry/background.js": {
            inputs: { "extension/entry/background.ts": {} },
            imports: [{ path: "./lazy-chunk.js", kind: "dynamic-import" }]
          }
        }
      })
    ).toEqual([
      {
        output: "dist/entry/background.js",
        source: "dist/entry/background.js",
        specifier: "./lazy-chunk.js"
      }
    ]);

    expect(
      findBackgroundDynamicImports({
        inputs: {
          "extension/core/lazy-helper.ts": {
            imports: [{ path: "../ai/model-catalog.ts", kind: "dynamic-import" }]
          }
        },
        outputs: {
          "dist-firefox/entry/background.js": {
            inputs: {
              "extension/entry/background.ts": {},
              "extension/core/lazy-helper.ts": {}
            },
            imports: []
          }
        }
      })
    ).toEqual([
      {
        output: "dist-firefox/entry/background.js",
        source: "extension/core/lazy-helper.ts",
        specifier: "../ai/model-catalog.ts"
      }
    ]);

    expect(
      findBackgroundDynamicImports(
        metaWith({ "dist/entry/background.js": { inputs: {} } }),
        'async function boot(){ return import("./lazy.js"); }'
      )
    ).toEqual([
      {
        output: "entry/background.js",
        source: "output-text",
        specifier: "import("
      }
    ]);

    const buildJs = readFileSync(resolve(ROOT, "scripts/build.js"), "utf8");
    expect(buildJs).toContain("assertBackgroundNoDynamicImport(jsResult.metafile)");
    expect(buildJs).toContain("Chromium MV3 Service Worker 禁止动态导入");
  });
});

describe("Content Script 禁止 new ReadableStream 守卫（build-content.js）", () => {
  type FindContentReadableStreamViolations = (
    entries: Array<{ file: string; text: string }>
  ) => string[];

  it("常驻包或任一内容分组产物包含 new ReadableStream( 时报违例，纯 JS 队列放行", async () => {
    const mod: Record<string, unknown> = await import(toFileUrl("scripts/build-content.js"));
    const findContentReadableStreamViolations = resolveExportedFn<FindContentReadableStreamViolations>(
      mod,
      "findContentReadableStreamViolations"
    );

    expect(
      findContentReadableStreamViolations([
        { file: "content-resident.iife.js", text: "const queue = []; function push(x) { queue.push(x); }" },
        { file: "g-core.iife.js", text: "const label = 'ReadableStream';" }
      ])
    ).toEqual([]);

    expect(
      findContentReadableStreamViolations([
        { file: "content-resident.iife.js", text: "const ok = 1;" },
        { file: "g-core.iife.js", text: "const s = new ReadableStream({ start(c) { c.close(); } });" },
        { file: "g-app.iife.js", text: "function mk(){ return new  ReadableStream(); }" }
      ])
    ).toEqual(["g-core.iife.js", "g-app.iife.js"]);

    const buildContentJs = readFileSync(resolve(ROOT, "scripts/build-content.js"), "utf8");
    expect(buildContentJs).toContain("!assertNoContentReadableStream(groupResults)");
    expect(buildContentJs).toContain("Firefox XrayWrapper 跨 compartment 权限错误");
  });
});

describe("Firefox 无 WASM/ORT 产物守卫与 SW 离线 ASR 禁区（scripts/build.js）", () => {
  type FindFirefoxWasmViolations = (files: string[]) => string[];

  it("findFirefoxWasmViolations 检出 .wasm 与 entry/ort/ 产物，放行常规脚本与样式", async () => {
    const mod: Record<string, unknown> = await import(toFileUrl("scripts/build.js"));
    const findFirefoxWasmViolations = resolveExportedFn<FindFirefoxWasmViolations>(
      mod,
      "findFirefoxWasmViolations"
    );

    expect(
      findFirefoxWasmViolations([
        "manifest.json",
        "entry/background.js",
        "entry/offscreen.js",
        "entry/styles/reader.css"
      ])
    ).toEqual([]);

    expect(
      findFirefoxWasmViolations([
        "manifest.json",
        "entry/ort",
        "entry/ort/ort-wasm-simd-threaded.wasm",
        "entry/ort/ort-wasm-simd-threaded.mjs",
        "assets/foo.wasm"
      ])
    ).toEqual([
      "entry/ort",
      "entry/ort/ort-wasm-simd-threaded.wasm",
      "entry/ort/ort-wasm-simd-threaded.mjs",
      "assets/foo.wasm"
    ]);

    const ortAssets = mod.ORT_WASM_ASSETS;
    expect(ortAssets).toEqual([
      "ort.wasm.bundle.min.mjs",
      "ort-wasm-simd-threaded.wasm",
      "ort-wasm-simd-threaded.mjs"
    ]);
    expect(mod.ORT_WASM_MAX_BYTES).toBeLessThanOrEqual(18000000);

    const buildJs = readFileSync(resolve(ROOT, "scripts/build.js"), "utf8");
    expect(buildJs).toContain("assertFirefoxNoWasmAssets()");
    expect(buildJs).toContain("onnxruntime-web");
    expect(buildJs).toContain("onnx-runtime-manager");
    expect(buildJs).toContain("offline-model-downloader");
    expect(buildJs).toContain("ORT_WASM_MAX_BYTES");
  });
});
