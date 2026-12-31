const fs = require("fs");
const path = require("path");
const { build, transformSync } = require("esbuild");

const EXTENSION_SRC_META_PREFIX = "apps/extension/src/";
const CORE_PACKAGE_PREFIX = "@biliscript/core/";
const READER_PACKAGE_PREFIX = "@biliscript/reader/";
const workspaceSourceRoots = [CORE_PACKAGE_PREFIX, READER_PACKAGE_PREFIX].map((prefix) => {
  const metaPrefix = "packages/" + prefix.slice("@biliscript/".length) + "src/";
  return { prefix, metaPrefix, root: path.join(__dirname, "..", metaPrefix) };
});

function workspaceOwner(id) {
  return workspaceSourceRoots.find(({ prefix }) => id.startsWith(prefix) || id === prefix.slice(0, -1));
}

function normalizeMetaPath(rawPath) {
  return String(rawPath || "").replace(/\\/g, "/");
}

function metaInputToModuleId(rawInputPath) {
  const norm = normalizeMetaPath(rawInputPath);
  if (!norm || norm.endsWith(".json") || /(?:^|\/)(?:g-[^/]+|content-resident)-entry\.ts$/.test(norm) || norm.includes("b2-probe") || norm.includes(":")) {
    return null;
  }
  if (norm.startsWith(EXTENSION_SRC_META_PREFIX)) {
    return norm.slice(EXTENSION_SRC_META_PREFIX.length);
  }
  for (const { prefix, metaPrefix } of workspaceSourceRoots) {
    for (const marker of [metaPrefix, "node_modules/" + prefix + "src/"]) {
      const start = ("/" + norm).lastIndexOf("/" + marker);
      if (start !== -1) return prefix + norm.slice(start + marker.length);
    }
  }
  return null;
}

function moduleIdToAbsPath(moduleId, extensionRoot) {
  const owner = workspaceOwner(moduleId);
  if (owner) return path.join(owner.root, moduleId.slice(owner.prefix.length));
  return path.join(extensionRoot, moduleId);
}

async function collectInputs({ entries, extensionRoot, esbuildTarget, targetDefine, plugins = [] }, all) {
  const code =
    entries
      .map((f, i) => {
        const spec = workspaceOwner(f) ? f.replace(/\.ts$/, "") : `./${f}`;
        return `import * as m_${i} from ${JSON.stringify(spec)};`;
      })
      .join("\n") +
    `\nglobalThis.__B2_PROBE__ = [${entries.map((_, i) => `m_${i}`).join(",")}];`;
  const res = await build({
    stdin: { contents: code, resolveDir: extensionRoot, loader: "ts", sourcefile: "b2-probe.ts" },
    bundle: true,
    minify: true,
    metafile: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: esbuildTarget,
    define: targetDefine,
    plugins: all ? plugins : [
      ...plugins,
      {
        name: "b2-probe-ext-dyn",
        setup(b) {
          b.onResolve({ filter: /^(?:\.\.?\/|@biliscript\/(?:core|reader)(?:\/|$))/ }, (a) =>
            a.kind === "dynamic-import" ? { path: "b2-dyn:" + a.path, external: true } : undefined
          );
        },
      },
    ],
  });
  if (all) return new Set(Object.keys(res.metafile.inputs).map(metaInputToModuleId).filter(Boolean));
  const out = Object.values(res.metafile.outputs)[0];
  const result = new Set();
  for (const [inp, info] of Object.entries(out.inputs || {})) {
    if (!info || info.bytesInOutput <= 0) continue;
    const moduleId = metaInputToModuleId(inp);
    if (moduleId) {
      result.add(moduleId);
    }
  }
  return result;
}

function collectStaticInputs(options) {
  return collectInputs(options, false);
}

function collectConsumers(options) {
  return collectInputs(options, true);
}

async function computeSharedModules({
  appEntries,
  liveEntries,
  onboardingEntries,
  excludeModules = new Set(),
  extensionRoot,
  targetPlatform,
  esbuildTarget,
  targetDefine,
  plugins = [],
}) {
  const shared = new Set();
  const appSet = await collectStaticInputs({
    entries: appEntries,
    extensionRoot,
    targetPlatform,
    esbuildTarget,
    targetDefine,
    plugins,
  });

  if (targetPlatform !== "firefox") {
    const liveSet = await collectStaticInputs({
      entries: liveEntries,
      extensionRoot,
      targetPlatform,
      esbuildTarget,
      targetDefine,
      plugins,
    });
    for (const m of liveSet) {
      if (appSet.has(m) && !excludeModules.has(m)) {
        shared.add(m);
      }
    }
  }

  const onbSet = await collectStaticInputs({
    entries: onboardingEntries,
    extensionRoot,
    targetPlatform,
    esbuildTarget,
    targetDefine,
    plugins,
  });
  for (const m of onbSet) {
    if (appSet.has(m) && !excludeModules.has(m)) {
      if (targetPlatform === "firefox" && m.startsWith("live/")) continue;
      shared.add(m);
    }
  }

  return [...shared].sort();
}

function resolveImportToModuleId(fromRel, specifier) {
  const imported = workspaceOwner(specifier);
  const owner = imported ?? workspaceOwner(fromRel);
  const rel = imported
    ? specifier.slice(imported.prefix.length)
    : path.posix.join(path.posix.dirname(fromRel.slice(owner?.prefix.length ?? 0)), specifier);
  const prefix = owner?.prefix ?? "";
  if (rel.endsWith(".ts")) return prefix + rel;
  if (rel.endsWith(".js")) return prefix + rel.slice(0, -3) + ".ts";
  if (owner && (!rel || !fs.existsSync(path.join(owner.root, rel + ".ts")))) {
    return prefix + path.posix.join(rel, "index.ts");
  }
  return prefix + rel + ".ts";
}

function collectNamedImportsForTargets({ consumerFiles, targetSet, extensionRoot, internal = new Set(), transformed = new Map() }) {
  const used = new Map();
  const addSymbol = (target, sym) => {
    if (!target || !targetSet.has(target)) return;
    let set = used.get(target);
    if (!set) {
      set = new Set();
      used.set(target, set);
    }
    set.add(sym);
  };
  const reStatic = /(?:import|export)\s+(?:(\*\s+as\s+\w+|\*)|(?:\{([^}]+)\})|(\w+)(?:\s*,\s*\{([^}]+)\})?)\s+from\s+["']((?:\.\.?\/[^"']+|@biliscript\/(?:core|reader)(?:\/[^"']+)?))["']/g;
  const reDynamic = /import\(\s*["']((?:\.\.?\/[^"']+|@biliscript\/(?:core|reader)(?:\/[^"']+)?))["']\s*\)/g;

  for (const rel of consumerFiles) {
    if (!transformed.has(rel)) {
      const src = fs.readFileSync(moduleIdToAbsPath(rel, extensionRoot), "utf8");
      transformed.set(rel, transformSync(src, { loader: "ts" }).code);
    }
    const js = transformed.get(rel);
    for (const match of internal.has(rel) ? [] : js.matchAll(reStatic)) {
      const target = resolveImportToModuleId(rel, match[5]);
      if (!target || !targetSet.has(target)) continue;
      if (match[1]) {
        addSymbol(target, "*");
      }
      if (match[3]) {
        addSymbol(target, "default");
      }
      const braceList = match[2] || match[4];
      if (braceList) {
        for (const item of braceList.split(",")) {
          const name = item.trim().split(/\s+as\s+/)[0].trim();
          if (name) addSymbol(target, name);
        }
      }
    }
    for (const match of js.matchAll(reDynamic)) {
      const target = resolveImportToModuleId(rel, match[1]);
      addSymbol(target, "*");
    }
  }
  return used;
}

const CORE_FORBIDDEN_PATTERNS = [
  /^(?:@biliscript\/(?:core|reader)\/)?ai\/catalog(?:\/|$|-)/,
  /^(?:@biliscript\/(?:core|reader)\/)?ai\/adapters\//,
  /^(?:@biliscript\/(?:core|reader)\/)?ai\/models-dev-/,
  /^(?:@biliscript\/(?:core|reader)\/)?ai\/model-catalog(?:\.ts)?$/,
  /^live\//,
  /^ui\/provider-editor/,
];

function isCoreForbiddenModule(relPath) {
  const raw = relPath.split(path.sep).join("/");
  const norm = raw.slice(workspaceOwner(raw)?.prefix.length ?? 0);
  return CORE_FORBIDDEN_PATTERNS.some((re) => re.test(norm));
}

function findCoreForbiddenSources(sources) {
  return [...new Set(sources.filter((src) => isCoreForbiddenModule(src)))].sort();
}

function computeCrossGroupDuplicateBytes(groupMetafiles) {
  const perModule = new Map();
  for (const [groupName, metafile] of Object.entries(groupMetafiles)) {
    if (!metafile || !metafile.outputs) continue;
    for (const [outFile, outMeta] of Object.entries(metafile.outputs)) {
      if (!outFile.endsWith(".js") || !outMeta || !outMeta.inputs) continue;
      for (const [inputPath, info] of Object.entries(outMeta.inputs)) {
        const moduleId = metaInputToModuleId(inputPath);
        if (!moduleId) {
          continue;
        }
        const bytes = Number(info?.bytesInOutput || 0);
        if (bytes <= 0) continue;
        let groupMap = perModule.get(moduleId);
        if (!groupMap) {
          groupMap = new Map();
          perModule.set(moduleId, groupMap);
        }
        groupMap.set(groupName, (groupMap.get(groupName) || 0) + bytes);
      }
    }
  }

  let totalDuplicateBytes = 0;
  const duplicates = [];
  for (const [moduleId, groupMap] of perModule.entries()) {
    if (groupMap.size < 2) continue;
    const entries = [...groupMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const sum = entries.reduce((acc, [, b]) => acc + b, 0);
    const max = entries.reduce((acc, [, b]) => Math.max(acc, b), 0);
    const dupBytes = sum - max;
    if (dupBytes > 0) {
      totalDuplicateBytes += dupBytes;
      duplicates.push({
        moduleId,
        duplicateBytes: dupBytes,
        groups: entries.map(([group, bytes]) => ({ group, bytes })),
      });
    }
  }
  duplicates.sort((a, b) => b.duplicateBytes - a.duplicateBytes || a.moduleId.localeCompare(b.moduleId));
  return { totalDuplicateBytes, duplicates };
}

function formatMetaDisplayPath(normPath) {
  if (normPath.startsWith(EXTENSION_SRC_META_PREFIX)) return normPath.slice(EXTENSION_SRC_META_PREFIX.length);
  return metaInputToModuleId(normPath) ?? normPath;
}

function bfsStaticImportChain(inputsMap, startNodes, targetNode, allowedNodes) {
  const queue = [];
  const parent = new Map();
  for (const start of startNodes) {
    if (!inputsMap.has(start) || parent.has(start)) continue;
    if (allowedNodes && !allowedNodes.has(start)) continue;
    parent.set(start, null);
    queue.push(start);
  }
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (current === targetNode) {
      const chain = [];
      let cursor = current;
      while (cursor !== null) {
        chain.push(formatMetaDisplayPath(cursor));
        cursor = parent.get(cursor) ?? null;
      }
      chain.reverse();
      return chain;
    }
    const neighbors = inputsMap.get(current) || [];
    for (const next of neighbors) {
      if (parent.has(next)) continue;
      if (allowedNodes && !allowedNodes.has(next)) continue;
      parent.set(next, current);
      queue.push(next);
    }
  }
  return null;
}

function findShortestStaticImportChain(metafile, moduleId) {
  if (!metafile || !metafile.inputs) return null;
  const normId = normalizeMetaPath(moduleId);
  let targetNorm;
  const owner = workspaceOwner(normId);
  if (owner) {
    targetNorm = owner.metaPrefix + normId.slice(owner.prefix.length);
  } else if (normId.startsWith(EXTENSION_SRC_META_PREFIX) || workspaceSourceRoots.some(({ metaPrefix }) => normId.startsWith(metaPrefix))) {
    targetNorm = normId;
  } else {
    targetNorm = EXTENSION_SRC_META_PREFIX + normId;
  }
  const inputsMap = new Map();
  const incomingCount = new Map();
  for (const [rawKey, inputInfo] of Object.entries(metafile.inputs)) {
    const key = normalizeMetaPath(rawKey);
    if (!incomingCount.has(key)) incomingCount.set(key, 0);
    const rawImports = Array.isArray(inputInfo?.imports) ? inputInfo.imports : [];
    const targets = [];
    for (const imp of rawImports) {
      if (!imp || imp.external || imp.kind === "dynamic-import") continue;
      const impPath = normalizeMetaPath(imp.path);
      if (!impPath) continue;
      targets.push(impPath);
    }
    targets.sort();
    inputsMap.set(key, targets);
    for (const t of targets) {
      incomingCount.set(t, (incomingCount.get(t) || 0) + 1);
    }
  }
  if (!inputsMap.has(targetNorm)) return null;

  const entryPoints = [];
  const liveNodes = new Set();
  if (metafile.outputs) {
    for (const [outFile, outMeta] of Object.entries(metafile.outputs)) {
      if (!outFile.endsWith(".js") || !outMeta) continue;
      if (outMeta.entryPoint) {
        const ep = normalizeMetaPath(outMeta.entryPoint);
        entryPoints.push(ep);
        liveNodes.add(ep);
      }
      if (outMeta.inputs) {
        for (const [inp, info] of Object.entries(outMeta.inputs)) {
          if (Number(info?.bytesInOutput || 0) > 0) {
            liveNodes.add(normalizeMetaPath(inp));
          }
        }
      }
    }
  }
  if (entryPoints.length === 0) {
    for (const key of inputsMap.keys()) {
      if (key.endsWith("-entry.ts")) entryPoints.push(key);
    }
  }
  if (entryPoints.length === 0) {
    for (const [key, count] of incomingCount.entries()) {
      if (count === 0) entryPoints.push(key);
    }
  }
  entryPoints.sort();

  if (liveNodes.size > 0 && liveNodes.has(targetNorm)) {
    const liveChain = bfsStaticImportChain(inputsMap, entryPoints, targetNorm, liveNodes);
    if (liveChain) return liveChain;
  }
  return bfsStaticImportChain(inputsMap, entryPoints, targetNorm, null);
}

function formatCrossGroupDuplicateReport({
  totalDuplicateBytes,
  duplicates,
  maxBytes,
  groupMetafiles = {},
  topN = 10,
}) {
  const overflowBytes = totalDuplicateBytes - maxBytes;
  const lines = [
    `Self-check failed: 跨 g-* 分组业务模块重复总字节超限！当前 ${totalDuplicateBytes} B > 上限 ${maxBytes} B（超出 +${overflowBytes} B）`,
  ];
  for (const item of duplicates.slice(0, topN)) {
    const groupSummary = item.groups.map((g) => `${g.group}=${g.bytes}`).join(", ");
    lines.push(`  ${item.moduleId}: +${item.duplicateBytes} B (${groupSummary})`);
    for (const g of item.groups) {
      const chain = findShortestStaticImportChain(groupMetafiles[g.group], item.moduleId);
      if (chain && chain.length > 0) {
        lines.push(`    ${g.group}: ${chain.join(" -> ")}`);
      }
    }
  }
  return lines.join("\n");
}

async function computeCoreAndSharedModules({
  buttonsEntries,
  subtitleEntries,
  appEntries,
  liveEntries,
  pageEntries,
  excludeModules = new Set(),
  extensionRoot,
  targetPlatform,
  esbuildTarget,
  targetDefine,
  plugins = [],
}) {
  const probeCommon = {
    extensionRoot,
    targetPlatform,
    esbuildTarget,
    targetDefine,
    plugins,
  };
  const [buttonsSet, subtitleSet, appSet, pageSet, liveSet] = await Promise.all([
    collectStaticInputs({ entries: buttonsEntries, ...probeCommon }),
    collectStaticInputs({ entries: subtitleEntries, ...probeCommon }),
    collectStaticInputs({ entries: appEntries, ...probeCommon }),
    collectStaticInputs({ entries: pageEntries, ...probeCommon }),
    targetPlatform !== "firefox"
      ? collectStaticInputs({ entries: liveEntries, ...probeCommon })
      : Promise.resolve(new Set()),
  ]);

  const rawShared = new Set();
  if (targetPlatform !== "firefox") {
    for (const m of liveSet) {
      if (appSet.has(m) && !excludeModules.has(m)) {
        rawShared.add(m);
      }
    }
  }
  for (const m of pageSet) {
    if (appSet.has(m) && !excludeModules.has(m)) {
      if (targetPlatform === "firefox" && m.startsWith("live/")) continue;
      rawShared.add(m);
    }
  }

  const firstFrame = new Set([...buttonsSet, ...subtitleSet]);
  const coreSet = new Set();
  for (const m of firstFrame) {
    if (excludeModules.has(m) || isCoreForbiddenModule(m)) continue;
    const inBothFirstFrame = buttonsSet.has(m) && subtitleSet.has(m);
    const inButtonsAndApp = buttonsSet.has(m) && appSet.has(m);
    const inFirstFrameAndShared = rawShared.has(m);
    if (inBothFirstFrame || inButtonsAndApp || inFirstFrameAndShared) {
      coreSet.add(m);
    }
  }

  const sharedModules = [...rawShared].filter((m) => !coreSet.has(m)).sort();
  const coreModules = [...coreSet].sort();

  return {
    coreModules,
    sharedModules,
    buttonsSet,
    subtitleSet,
    appSet,
    pageSet,
    liveSet,
  };
}

module.exports = {
  CORE_FORBIDDEN_PATTERNS,
  CORE_PACKAGE_PREFIX,
  READER_PACKAGE_PREFIX,
  workspaceSourceRoots,
  workspaceOwner,
  CORE_SRC_META_PREFIX: workspaceSourceRoots[0].metaPrefix,
  EXTENSION_SRC_META_PREFIX,
  metaInputToModuleId,
  moduleIdToAbsPath,
  isCoreForbiddenModule,
  findCoreForbiddenSources,
  computeCrossGroupDuplicateBytes,
  findShortestStaticImportChain,
  formatCrossGroupDuplicateReport,
  collectStaticInputs,
  collectConsumers,
  computeSharedModules,
  computeCoreAndSharedModules,
  collectNamedImportsForTargets,
};
