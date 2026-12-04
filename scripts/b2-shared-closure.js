const fs = require("fs");
const path = require("path");
const { build, transformSync } = require("esbuild");

async function collectStaticInputs({ entries, extensionRoot, targetPlatform, esbuildTarget, targetDefine, plugins = [] }) {
  const code =
    entries.map((f, i) => `import * as m_${i} from "./${f}";`).join("\n") +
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
    plugins: [
      ...plugins,
      {
        name: "b2-probe-ext-dyn",
        setup(b) {
          b.onResolve({ filter: /^\.\.?\// }, (a) =>
            a.kind === "dynamic-import" ? { path: "b2-dyn:" + a.path, external: true } : undefined
          );
        },
      },
    ],
  });
  const out = Object.values(res.metafile.outputs)[0];
  const result = new Set();
  for (const [inp, info] of Object.entries(out.inputs || {})) {
    if (!info || info.bytesInOutput <= 0) continue;
    const norm = inp.split(path.sep).join("/");
    if (norm.startsWith("extension/") && !norm.endsWith("-entry.ts") && !norm.includes("b2-probe")) {
      result.add(norm.slice("extension/".length));
    }
  }
  return result;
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

function resolveExtensionRelative(extensionRoot, fromRel, specifier) {
  const resolved = path.resolve(path.dirname(path.join(extensionRoot, fromRel)), specifier);
  const tsPath = resolved.endsWith(".js") ? resolved.slice(0, -3) + ".ts" : resolved + ".ts";
  return path.relative(extensionRoot, tsPath).split(path.sep).join("/");
}

function collectNamedImportsForTargets({ consumerFiles, targetSet, extensionRoot }) {
  const used = new Map();
  const addSymbol = (target, sym) => {
    if (!targetSet.has(target)) return;
    let set = used.get(target);
    if (!set) {
      set = new Set();
      used.set(target, set);
    }
    set.add(sym);
  };
  const reStatic = /(?:import|export)\s+(?:(\*\s+as\s+\w+|\*)|(?:\{([^}]+)\})|(\w+)(?:\s*,\s*\{([^}]+)\})?)\s+from\s+["'](\.\.?\/[^"']+)["']/g;
  const reDynamic = /import\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;

  for (const rel of consumerFiles) {
    const src = fs.readFileSync(path.join(extensionRoot, rel), "utf8");
    const js = transformSync(src, { loader: "ts" }).code;
    for (const match of js.matchAll(reStatic)) {
      const target = resolveExtensionRelative(extensionRoot, rel, match[5]);
      if (!targetSet.has(target)) continue;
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
      const target = resolveExtensionRelative(extensionRoot, rel, match[1]);
      addSymbol(target, "*");
    }
  }
  return used;
}

const CORE_FORBIDDEN_PATTERNS = [
  /^ai\/catalog(?:\/|$|-)/,
  /^ai\/adapters\//,
  /^ai\/models-dev-/,
  /^live\//,
  /^ui\/provider-editor/,
];

function isCoreForbiddenModule(relPath) {
  const norm = relPath.split(path.sep).join("/");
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
        const norm = inputPath.split(path.sep).join("/");
        if (!norm.startsWith("extension/") || norm.endsWith("-entry.ts") || norm.includes(":")) {
          continue;
        }
        const rel = norm.slice("extension/".length);
        const bytes = Number(info?.bytesInOutput || 0);
        if (bytes <= 0) continue;
        let groupMap = perModule.get(rel);
        if (!groupMap) {
          groupMap = new Map();
          perModule.set(rel, groupMap);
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

async function computeCoreAndSharedModules({
  buttonsEntries,
  subtitleEntries,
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
  const probeCommon = {
    extensionRoot,
    targetPlatform,
    esbuildTarget,
    targetDefine,
    plugins,
  };
  const [buttonsSet, subtitleSet, appSet, onbSet, liveSet] = await Promise.all([
    collectStaticInputs({ entries: buttonsEntries, ...probeCommon }),
    collectStaticInputs({ entries: subtitleEntries, ...probeCommon }),
    collectStaticInputs({ entries: appEntries, ...probeCommon }),
    collectStaticInputs({ entries: onboardingEntries, ...probeCommon }),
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
  for (const m of onbSet) {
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
    onbSet,
    liveSet,
  };
}

module.exports = {
  CORE_FORBIDDEN_PATTERNS,
  isCoreForbiddenModule,
  findCoreForbiddenSources,
  computeCrossGroupDuplicateBytes,
  collectStaticInputs,
  computeSharedModules,
  computeCoreAndSharedModules,
  collectNamedImportsForTargets,
};
