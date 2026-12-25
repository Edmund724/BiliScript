const path = require("path");

const BUILD_TARGET = "chrome120";
const FIREFOX_READER_SHORTCUT = "Alt+R";
const RESIDENT_BYTE_LIMIT = Object.freeze({ chromium: 61440, firefox: 63488 });
const BUILD_TARGETS = Object.freeze({
  chromium: "chrome120",
  firefox: "firefox153",
});

function resolveTargetPlatform(argv = process.argv) {
  const flag = argv.find((arg) => arg.startsWith("--target="));
  if (!flag) return "chromium";
  const value = flag.slice("--target=".length);
  if (value === "chromium" || value === "firefox") return value;
  throw new Error(`Unsupported --target="${value}". Expected "chromium" or "firefox".`);
}

function getEsbuildTarget(platform = "chromium") {
  const target = BUILD_TARGETS[platform];
  if (!target) {
    throw new Error(`Unsupported target platform "${platform}". Expected "chromium" or "firefox".`);
  }
  return target;
}

function getTargetDefine(platform = "chromium") {
  getEsbuildTarget(platform);
  return {
    __BILISCRIPT_TARGET__: JSON.stringify(platform),
    ...(platform === "firefox" ? { __BILISCRIPT_READER_SHORTCUT__: JSON.stringify(FIREFOX_READER_SHORTCUT) } : {}),
  };
}

function getDistDirName(platform = "chromium") {
  getEsbuildTarget(platform);
  return platform === "firefox" ? "dist-firefox" : "dist";
}

function shouldEnforceSizeBudget(argv = process.argv, env = process.env) {
  if (env.BILISCRIPT_ALLOW_SIZE_OVERFLOW === "1") return false;
  return argv.includes("--check-budget") || env.BILISCRIPT_ENFORCE_SIZE_BUDGET === "1";
}

function normalizeExtraSourceRoots(extraRoots = []) {
  return extraRoots
    .filter(Boolean)
    .map((entry) => {
      if (typeof entry === "string") {
        return { prefix: "", rootAbs: path.resolve(entry) };
      }
      return {
        prefix: typeof entry.prefix === "string" ? entry.prefix : "",
        rootAbs: path.resolve(entry.root),
      };
    });
}

function createLocalImportGuard(extensionRoot, extraRoots = []) {
  const allowedRoots = [
    path.resolve(extensionRoot),
    ...normalizeExtraSourceRoots(extraRoots).map((entry) => entry.rootAbs),
  ];
  return {
    name: "extension-local-import-guard",
    setup(build) {
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        const importerAbs = path.resolve(args.importer);
        const ownerRoot = allowedRoots.find((rootAbs) =>
          importerAbs.startsWith(rootAbs + path.sep)
        );
        if (!ownerRoot) return undefined;
        const resolved = path.resolve(args.resolveDir, args.path);
        if (resolved.startsWith(ownerRoot + path.sep)) return undefined;
        const relFromOwner = path.relative(ownerRoot, resolved);
        return {
          errors: [
            {
              text:
                `Import "${args.path}" in "${args.importer}" resolves to "${resolved}", ` +
                `which is outside ${ownerRoot} (${relFromOwner || resolved}).`,
            },
          ],
        };
      });
    },
  };
}

function sourcesFromMap(mapJson, mapDir, extensionRoot, extraRoots = []) {
  const extensionRootAbs = path.resolve(extensionRoot);
  const extras = normalizeExtraSourceRoots(extraRoots);
  const results = [];
  for (const rawSource of mapJson.sources) {
    const normalized = path.normalize(path.join(mapDir, rawSource));
    if (!normalized.endsWith(".ts") || normalized.endsWith(".d.ts")) {
      continue;
    }
    if (normalized.startsWith(extensionRootAbs + path.sep)) {
      results.push(path.relative(extensionRootAbs, normalized).split(path.sep).join("/"));
      continue;
    }
    for (const extra of extras) {
      if (normalized.startsWith(extra.rootAbs + path.sep)) {
        const rel = path.relative(extra.rootAbs, normalized).split(path.sep).join("/");
        results.push(`${extra.prefix}${rel}`);
        break;
      }
    }
  }
  return results;
}

function collectStaticClosureInputs(outputs, startFile) {
  const visitedFiles = new Set();
  const inputs = new Set();
  const queue = [startFile];
  while (queue.length > 0) {
    const file = queue.pop();
    if (visitedFiles.has(file)) continue;
    visitedFiles.add(file);
    const out = outputs[file];
    if (!out) continue;
    for (const input of Object.keys(out.inputs || {})) {
      inputs.add(input);
    }
    for (const imp of out.imports || []) {
      if (imp.external || imp.kind !== "import-statement" || !imp.path) continue;
      if (outputs[imp.path]) {
        queue.push(imp.path);
      } else {
        const resolved = path.posix.join(path.posix.dirname(file), imp.path);
        if (outputs[resolved]) queue.push(resolved);
      }
    }
  }
  return [...inputs];
}

function findForbiddenInputs(meta, { seed, forbidden, outputExtensions }) {
  const outputs = (meta && meta.outputs) || {};
  const violations = [];
  for (const [file, out] of Object.entries(outputs)) {
    if (outputExtensions && !outputExtensions.some((ext) => file.endsWith(ext))) continue;
    const directInputs = Object.keys((out && out.inputs) || {});
    if (!directInputs.some((input) => input.includes(seed))) continue;
    const closureInputs = collectStaticClosureInputs(outputs, file);
    const hits = forbidden.filter((name) => closureInputs.some((input) => input.includes(name)));
    if (hits.length > 0) violations.push({ output: file, hits });
  }
  return violations;
}

function diffDualInstanceAllowlist(actualSources, allowlistSources) {
  const actual = new Set(actualSources);
  const allowlisted = new Set(allowlistSources);
  return {
    unexpected: [...actual].filter((source) => !allowlisted.has(source)).sort(),
    missing: [...allowlisted].filter((source) => !actual.has(source)).sort(),
  };
}

function assertMermaidInputs(metafile) {
  const required = new Set(["core", "shared", "diagram-flowchart", "diagram-sequence"]);
  const found = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const input of Object.keys(output.inputs)) {
      const source = input.replaceAll("\\", "/");
      const name = /(?:^|\/)node_modules\/@mermaid-js\/([^/]+)\//.exec(source)?.[1];
      if (name && required.has(name)) {
        found.add(name);
      } else if (name || /(?:^|\/)node_modules\/(?:mermaid|d3|marked)\//.test(source)) {
        throw new Error("图表产物包含未声明的依赖，请核对 Mermaid 导入路径：" + input);
      }
    }
  }
  for (const name of required) {
    if (!found.has(name)) throw new Error("图表产物缺少 @mermaid-js/" + name + "，请核对图表插件注册。");
  }
}

module.exports = {
  assertMermaidInputs,
  createLocalImportGuard,
  sourcesFromMap,
  findForbiddenInputs,
  diffDualInstanceAllowlist,
  BUILD_TARGET,
  BUILD_TARGETS,
  FIREFOX_READER_SHORTCUT,
  RESIDENT_BYTE_LIMIT,
  resolveTargetPlatform,
  getEsbuildTarget,
  getTargetDefine,
  getDistDirName,
  shouldEnforceSizeBudget,
};
