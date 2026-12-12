import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  API,
  DiagnosticCategory,
  type Diagnostic,
  type Program,
  type Snapshot
} from "typescript/unstable/sync";
import type { FileSystem, FileSystemEntries } from "typescript/unstable/fs";

const ROOT_DIR = process.cwd();
const CORE_DIR = resolve(ROOT_DIR, "packages", "core");
const CORE_SRC_DIR = resolve(CORE_DIR, "src");
const CORE_TSCONFIG_PATH = resolve(CORE_DIR, "tsconfig.json");
const CORE_PACKAGE_JSON_PATH = resolve(CORE_DIR, "package.json");
const WINTERCG_DTS_SUFFIX = "packages/core/env/wintercg-minimal.d.ts";
const UNRESOLVED_NAME_DIAGNOSTIC_CODES = new Set([2304, 2584]);

interface VirtualProbeCase {
  readonly symbolName: string;
  readonly fileName: string;
  readonly source: string;
}

const FORBIDDEN_HOST_GLOBAL_PROBES: readonly VirtualProbeCase[] = [
  {
    symbolName: "window",
    fileName: "__compile_boundary_probe_window__.ts",
    source: "export const probeWindow = window.location;\n"
  },
  {
    symbolName: "document",
    fileName: "__compile_boundary_probe_document__.ts",
    source: 'export const probeDocument = document.createElement("div");\n'
  },
  {
    symbolName: "chrome",
    fileName: "__compile_boundary_probe_chrome__.ts",
    source: "export const probeChrome = chrome.runtime;\n"
  },
  {
    symbolName: "fetch",
    fileName: "__compile_boundary_probe_fetch__.ts",
    source: 'export const probeFetch = fetch("https://example.com");\n'
  },
  {
    symbolName: "WebSocket",
    fileName: "__compile_boundary_probe_websocket__.ts",
    source: 'export const probeWebSocket = new WebSocket("wss://example.com");\n'
  },
  {
    symbolName: "XMLHttpRequest",
    fileName: "__compile_boundary_probe_xhr__.ts",
    source: "export const probeXhr = new XMLHttpRequest();\n"
  }
];

const ALLOWED_WINTERCG_PROBE_FILE = "__compile_boundary_probe_wintercg_ok__.ts";
const ALLOWED_WINTERCG_PROBE_SOURCE = [
  'export const parsedUrl = new URL("https://example.com/path?a=1");',
  "export const query = new URLSearchParams(parsedUrl.search);",
  "export const controller = new AbortController();",
  'export const encoded = new TextEncoder().encode("biliscript");',
  "export const decoded = new TextDecoder().decode(encoded);",
  "export const subtle = crypto.subtle;",
  ""
].join("\n");

function normalizeFsKey(filePath: string): string {
  const normalized = resolve(filePath).replace(/\\/g, "/");
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

function formatDiagnostics(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((diag) => `${diag.fileName ?? "<global>"} TS${diag.code}: ${diag.text}`);
}

function readRealDirectoryEntries(dirPath: string): FileSystemEntries {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  const directories: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      directories.push(entry.name);
    } else {
      files.push(entry.name);
    }
  }
  return { files, directories };
}

function createVirtualOverlayFs(srcDir: string, virtualFilesByBaseName: ReadonlyMap<string, string>): FileSystem {
  const srcKey = normalizeFsKey(srcDir);
  const virtualContentByKey = new Map<string, string>();
  for (const [baseName, content] of virtualFilesByBaseName.entries()) {
    virtualContentByKey.set(normalizeFsKey(resolve(srcDir, baseName)), content);
  }
  const virtualFileNames = [...virtualFilesByBaseName.keys()];

  return {
    fileExists(fileName: string): boolean | undefined {
      if (virtualContentByKey.has(normalizeFsKey(fileName))) {
        return true;
      }
      return undefined;
    },
    readFile(fileName: string): string | null | undefined {
      const content = virtualContentByKey.get(normalizeFsKey(fileName));
      if (content !== undefined) {
        return content;
      }
      return undefined;
    },
    getAccessibleEntries(directoryName: string): FileSystemEntries | undefined {
      if (normalizeFsKey(directoryName) !== srcKey) {
        return undefined;
      }
      const real = readRealDirectoryEntries(srcDir);
      return {
        files: [...new Set([...real.files, ...virtualFileNames])].sort(),
        directories: real.directories.sort()
      };
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return value;
}

function requireCoreProgram(snapshot: Snapshot): Program {
  const project = snapshot.getProject(CORE_TSCONFIG_PATH);
  if (!project) {
    throw new Error(`无法加载核心包 TypeScript 工程：${CORE_TSCONFIG_PATH}`);
  }
  return project.program;
}

describe("@biliscript/core 包契约与编译期无头边界", () => {
  let probeApi: API | null = null;
  let probeSnapshot: Snapshot | null = null;
  let probeProgram: Program | null = null;

  function requireProbeProgram(): Program {
    if (!probeProgram) {
      throw new Error("编译期边界探针 Program 未初始化");
    }
    return probeProgram;
  }

  beforeAll(() => {
    const virtualFiles = new Map<string, string>([
      [ALLOWED_WINTERCG_PROBE_FILE, ALLOWED_WINTERCG_PROBE_SOURCE]
    ]);
    for (const item of FORBIDDEN_HOST_GLOBAL_PROBES) {
      virtualFiles.set(item.fileName, item.source);
    }
    probeApi = new API({
      cwd: ROOT_DIR,
      fs: createVirtualOverlayFs(CORE_SRC_DIR, virtualFiles)
    });
    probeSnapshot = probeApi.updateSnapshot({ openProject: CORE_TSCONFIG_PATH });
    const project = probeSnapshot.getProject(CORE_TSCONFIG_PATH);
    if (!project) {
      throw new Error(`无法加载核心包 TypeScript 工程：${CORE_TSCONFIG_PATH}`);
    }
    probeProgram = project.program;
  });

  afterAll(() => {
    probeSnapshot?.dispose();
    probeApi?.close();
    probeSnapshot = null;
    probeProgram = null;
    probeApi = null;
  });

  it("packages/core/package.json 声明 sideEffects: false 且禁止顶层 '.' barrel 导出", () => {
    const pkg = requireRecord(
      JSON.parse(readFileSync(CORE_PACKAGE_JSON_PATH, "utf8")),
      "packages/core/package.json"
    );
    const exportsMap = requireRecord(pkg.exports, "packages/core/package.json#exports");
    const exportKeys = Object.keys(exportsMap);

    expect(pkg.name).toBe("@biliscript/core");
    expect(pkg.sideEffects).toBe(false);
    expect(exportKeys.length).toBeGreaterThan(0);
    expect(Object.prototype.hasOwnProperty.call(exportsMap, ".")).toBe(false);
    expect(exportKeys.every((key) => key.startsWith("./"))).toBe(true);
  });

  it("packages/core/tsconfig.json 锁定纯 ES2022 + wintercg-minimal.d.ts 编译环", () => {
    const config = requireRecord(
      JSON.parse(readFileSync(CORE_TSCONFIG_PATH, "utf8")),
      "packages/core/tsconfig.json"
    );
    const compilerOptions = requireRecord(
      config.compilerOptions,
      "packages/core/tsconfig.json#compilerOptions"
    );

    expect(compilerOptions.lib).toEqual(["ES2022"]);
    expect(compilerOptions.types).toEqual([]);
    expect(config.include).toEqual(["env/wintercg-minimal.d.ts", "src/**/*.ts"]);
  });

  it("真实 packages/core/tsconfig.json 下现有全部源文件零编译错误", () => {
    const api = new API({ cwd: ROOT_DIR });
    try {
      const snapshot = api.updateSnapshot({ openProject: CORE_TSCONFIG_PATH });
      try {
        const program = requireCoreProgram(snapshot);
        const sourceFileNames = program
          .getSourceFileNames()
          .map((fileName) => fileName.replace(/\\/g, "/"));

        expect(sourceFileNames.some((name) => name.endsWith(WINTERCG_DTS_SUFFIX))).toBe(true);
        expect(sourceFileNames.some((name) => name.includes("/packages/core/src/"))).toBe(true);

        const allDiagnostics = [
          ...program.getProgramDiagnostics(),
          ...program.getSyntacticDiagnostics(),
          ...program.getBindDiagnostics(),
          ...program.getSemanticDiagnostics()
        ];
        expect(formatDiagnostics(allDiagnostics)).toEqual([]);
      } finally {
        snapshot.dispose();
      }
    } finally {
      api.close();
    }
  });

  it("虚拟探针使用 wintercg-minimal.d.ts 白名单全局符号时零语义错误", () => {
    const program = requireProbeProgram();
    const probePath = resolve(CORE_SRC_DIR, ALLOWED_WINTERCG_PROBE_FILE);
    expect(program.getSourceFile(probePath)).toBeDefined();
    const diagnostics = [
      ...program.getSyntacticDiagnostics(probePath),
      ...program.getSemanticDiagnostics(probePath)
    ];
    expect(formatDiagnostics(diagnostics)).toEqual([]);
  });

  it.each(FORBIDDEN_HOST_GLOBAL_PROBES)(
    "在 packages/core/src/ 作用域下引用宿主全局符号 $symbolName 必须在编译期报错",
    ({ symbolName, fileName }) => {
      const program = requireProbeProgram();
      const probePath = resolve(CORE_SRC_DIR, fileName);
      expect(program.getSourceFile(probePath)).toBeDefined();

      const diagnostics = program.getSemanticDiagnostics(probePath);
      expect(diagnostics.length).toBeGreaterThan(0);
      expect(
        diagnostics.some(
          (diag) =>
            diag.category === DiagnosticCategory.Error &&
            UNRESOLVED_NAME_DIAGNOSTIC_CODES.has(diag.code) &&
            diag.text.includes(`Cannot find name '${symbolName}'`)
        )
      ).toBe(true);
    }
  );
});

it("reader 可访问 DOM 且无法访问扩展全局对象", () => {
  const readerDir = resolve(ROOT_DIR, "packages", "reader");
  const srcDir = resolve(readerDir, "src");
  const config = resolve(readerDir, "tsconfig.json");
  const name = "__reader_boundary_probe__.ts";
  const probe = resolve(srcDir, name);
  const fs = createVirtualOverlayFs(srcDir, new Map([[name, "document.createElement('div'); chrome.runtime;"]]));
  const api = new API({ cwd: ROOT_DIR, fs });
  const snapshot = api.updateSnapshot({ openProject: config });
  try {
    const program = snapshot.getProject(config)?.program;
    expect(program?.getSourceFile(probe)).toBeDefined();
    expect(program?.getSourceFileNames().some((path) => path.endsWith("chrome-types.d.ts"))).toBe(false);
    expect(program?.getSemanticDiagnostics(probe).map(({ code, text }) => ({ code, text }))).toEqual([
      { code: 2304, text: "Cannot find name 'chrome'." }
    ]);
  } finally {
    snapshot.dispose();
    api.close();
  }
});
