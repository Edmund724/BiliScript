import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CACHE_LRU_MAX_BYTES } from "@biliscript/core/ports";
import { DEFAULT_CACHE_LRU_MAX_BYTES as STORAGE_DEFAULT_MAX_BYTES } from "@biliscript/core/ports/storage";

const ROOT = process.cwd();

describe("@biliscript/core 包边界与 monorepo 工作区契约", () => {
  it("子路径导出解析正常，且禁止顶层 '.' 大桶导出并启用 sideEffects: false", () => {
    expect(DEFAULT_CACHE_LRU_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(STORAGE_DEFAULT_MAX_BYTES).toBe(DEFAULT_CACHE_LRU_MAX_BYTES);

    const pkg = JSON.parse(
      readFileSync(resolve(ROOT, "packages/core/package.json"), "utf8")
    ) as {
      name: string;
      private: boolean;
      type: string;
      sideEffects: boolean;
      exports: Record<string, string>;
    };

    expect(pkg.name).toBe("@biliscript/core");
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe("module");
    expect(pkg.sideEffects).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(pkg.exports, ".")).toBe(false);
    expect(pkg.exports["./ports"]).toBe("./src/ports/index.ts");
    expect(pkg.exports["./ports/*"]).toBe("./src/ports/*.ts");
  });

  it("packages/core/tsconfig.json 与 wintercg-minimal.d.ts 严格隔离浏览器与宿主全局符号", () => {
    const tsconfig = JSON.parse(
      readFileSync(resolve(ROOT, "packages/core/tsconfig.json"), "utf8")
    ) as {
      compilerOptions: { lib: string[]; types: string[] };
      include: string[];
    };

    expect(tsconfig.compilerOptions.lib).toEqual(["ES2022"]);
    expect(tsconfig.compilerOptions.types).toEqual([]);
    expect(tsconfig.include).toContain("env/wintercg-minimal.d.ts");

    const envDts = readFileSync(resolve(ROOT, "packages/core/env/wintercg-minimal.d.ts"), "utf8");
    const forbiddenGlobals = [
      "window",
      "document",
      "chrome",
      "fetch",
      "Request",
      "Response",
      "WebSocket",
      "XMLHttpRequest",
      "navigator",
      "location",
      "localStorage",
      "indexedDB",
      "HTMLElement",
      "DOMParser"
    ];
    for (const symbol of forbiddenGlobals) {
      expect(
        new RegExp(`\\b${symbol}\\b`).test(envDts),
        `wintercg-minimal.d.ts 不得声明禁用全局符号 ${symbol}`
      ).toBe(false);
    }
  });

  it("pnpm-workspace.yaml 与 build_release.py 保持 AMO 多包归档范围一致并排除 dsh-plugin 与移动端包", () => {
    const workspaceYaml = readFileSync(resolve(ROOT, "pnpm-workspace.yaml"), "utf8");
    expect(workspaceYaml).toContain('"apps/*"');
    expect(workspaceYaml).toContain('"packages/*"');
    expect(workspaceYaml).toContain('"!packages/dsh-plugin"');

    const releasePy = readFileSync(resolve(ROOT, "scripts/build_release.py"), "utf8");
    expect(releasePy).toContain('"apps/extension/"');
    expect(releasePy).toContain('"packages/core/"');
    expect(releasePy).not.toContain('"packages/dsh-plugin"');
    expect(releasePy).not.toContain('"apps/android"');
    expect(releasePy).toContain('"packages/mobile-core/"');
    expect(releasePy).toContain('"packages/mobile-ui/"');
    expect(existsSync(resolve(ROOT, "packages/mobile-core/package.json"))).toBe(false);
  });
});
