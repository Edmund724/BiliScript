const fs = require("fs");
const path = require("path");
const { Script } = require("node:vm");
const { createHash } = require("node:crypto");
const { build, context, transform } = require("esbuild");
const { mermaidThemePlugin } = require("./build-mermaid-theme.js");
const {
  assertMermaidInputs,
  RESIDENT_BYTE_LIMIT,
  createLocalImportGuard,
  sourcesFromMap,
  diffDualInstanceAllowlist,
  resolveTargetPlatform,
  getEsbuildTarget,
  getTargetDefine,
  getDistDirName,
  shouldEnforceSizeBudget,
} = require("./build-guards.js");
const {
  READER_PACKAGE_PREFIX,
  workspaceOwner,
  workspaceSourceRoots,
  metaInputToModuleId,
  moduleIdToAbsPath,
  isCoreForbiddenModule,
  collectStaticInputs,
  collectConsumers,
  computeCoreAndSharedModules,
  collectNamedImportsForTargets,
  findCoreForbiddenSources,
  computeCrossGroupDuplicateBytes,
  formatCrossGroupDuplicateReport,
} = require("./b2-shared-closure.js");

const targetPlatform = resolveTargetPlatform(process.argv);
const esbuildTarget = getEsbuildTarget(targetPlatform);
const targetDefine = getTargetDefine(targetPlatform);
const watchMode = process.argv.includes("--watch");
const sourcemap = watchMode ? "linked" : "external";
const enforceSizeBudget = shouldEnforceSizeBudget(process.argv, process.env);

const extensionDir = path.join(__dirname, "..", "apps", "extension");
const extensionRoot = path.join(extensionDir, "src");
const extensionPublicRoot = path.join(extensionDir, "public");
const distDirName = getDistDirName(targetPlatform);
const outDir = path.join(__dirname, "..", distDirName, "entry");
const legacyEntryDir = path.join(extensionRoot, "entry");
const residentOutfile = path.join(outDir, "content-resident.iife.js");
const chunksDir = path.join(outDir, "chunks");
const workletEntry = path.join(extensionRoot, "live", "pcm-capture-worklet.ts");
const workletOutfile = path.join(chunksDir, "pcm-capture-worklet.mjs");

const legacyFiles = [
  path.join(legacyEntryDir, "content-classic.js"),
  path.join(legacyEntryDir, "content-main.mjs"),
  path.join(legacyEntryDir, "content-main.mjs.map"),
  path.join(legacyEntryDir, "content-bootstrap.iife.js"),
  path.join(legacyEntryDir, "content-bootstrap.iife.js.map"),
  path.join(legacyEntryDir, "content-resident.iife.js"),
  path.join(legacyEntryDir, "content-resident.iife.js.map"),
];

const RESIDENT_RT_EXPORTS = [
  {
    id: "@biliscript/reader/state/page-state.ts",
    names: [
      "state",
      "clipState",
      "uiState",
      "getReaderShellState",
      "isReaderViewOpen",
      "transitionReaderShell",
      "triggerSubtitleSessionBoundary",
      "emptySecondarySubtitle",
      "registerSubtitleSessionBoundaryHooks",
    ],
  },
  {
    id: "@biliscript/core/shared/logging.ts",
    names: [
      "logError",
      "logInfo",
      "logInfoAlways",
      "logWarn",
      "logWarnAlways",
      "registerDebugGate",
      "shouldDebugLog",
    ],
  },
  {
    id: "shared/messaging.ts",
    names: [
      "sendRuntimeMessage",
      "sendRuntimeMessagePromise",
      "sendOffloadMessage",
      "registerContentScriptDispatcher",
      "dispatchContentScriptMessage",
      "safePostMessage",
      "consumeRuntimeLastError",
    ],
  },
  {
    id: "shared/content-event-bus.ts",
    names: [
      "contentEventBus",
      "getContentEventBus",
      "getCurrentClipScope",
      "getLastSubtitleStatusPhase",
      "resetClipScope",
      "setLastSubtitleStatusPhase",
    ],
  },
  {
    id: "@biliscript/reader/shared/lazy-import.ts",
    names: ["createLazyLoader"],
  },
  {
    id: "shared/watch-storage-keys.ts",
    names: ["watchStorageKeys"],
  },
  {
    id: "shared/side-panel-page-state.ts",
    names: [
      "isBrowserSidePanelModeEnabled",
      "isSidePanelOpenForTab",
      "syncSidePanelModePreference",
      "setSidePanelOpenForTab",
      "scheduleSidePanelStateReconcile",
      "initSidePanelPageState",
    ],
  },
  {
    id: "shared/side-panel-runtime-hooks.ts",
    names: [
      "registerSidePanelBridgeRuntime",
      "getSidePanelBridgeRuntime",
      "resolveActiveVideoUrl",
    ],
  },
  {
    id: "ai/lazy-player-ai.ts",
    names: ["loadPlayerAi", "isPlayerAiLoaded"],
  },
  {
    id: "reader/lazy-reader.ts",
    names: ["ensureReaderDomain"],
  },
  {
    id: "reader/lazy-shell.ts",
    names: ["ensureReaderShell"],
  },
  {
    id: "reader/auto-open-suppression.ts",
    names: [
      "rememberAutoOpenSuppression",
      "clearAutoOpenSuppression",
      "isAutoOpenSuppressedForUrl",
      "reconcileAutoOpenSuppressionForUrl",
    ],
  },
  {
    id: "subtitle/lazy.ts",
    names: ["ensureSummarizeChain"],
  },
  {
    id: "ui/lazy-ui.ts",
    names: ["ensureUiReady"],
  },
];

const ALL_GROUPS = {
  "g-buttons": {
    entries: [
      "ui/script-button.ts",
      "ui/player-control-bar.ts",
      "youtube/host-adapter.ts",
      "ai/player-ai.ts",
      "bilibili/playback-rate.ts",
      "bilibili/volume-boost.ts",
      "bilibili/watchlater-remove.ts",
    ],
  },
  "g-subtitle": {
    entries: [
      "subtitle/fetcher.ts",
      "subtitle/ui.ts",
      "subtitle/asr-translation.ts",
      "youtube/gateway.ts",
    ],
  },
  "g-app": {
    entries: [
      "ui/ui-renderer.ts",
      "reader/shell.ts",
      "reader/window/side-panel-tab-bridge.ts",
      "reader/presentation.ts",
      "reader/index.ts",
      "reader/overview/coordinator.ts",
      "@biliscript/reader/ui/confirm-dialog.ts",
      "bilibili/gateway.ts",
      "asr/active-fallback.ts",
      "asr/asr-trigger.ts",
      "asr/pipeline.ts",
      "asr/fallback.ts",
      "ai/subtitle-translate.ts",
      "reader/chat/tab.ts",
      "ai/analysis.ts",
      "ai/explain.ts",
      "ai/completion.ts",
      "ai/active-provider.ts",
      "chat/conversation-storage.ts",
      "@biliscript/reader/chat/chat-state.ts",
      "core/provider-http-offscreen.ts",
      "live/live-companion-session.ts",
      "live/player-interpret.ts",
      "agent-bridge/content.ts",
      "agent-bridge/content-subtitles.ts",
      "agent-bridge/frame.ts",
      "ui/provider-editor.ts",
      "@biliscript/core/ai/model-catalog.ts",
    ],
  },
  "g-settings": {
    entries: ["ui/settings-panel.ts"],
  },
  "g-mermaid": {
    entries: ["@biliscript/reader/ui/mermaid-render.ts"],
  },
  "g-math": {
    entries: ["@biliscript/reader/ui/math-render.ts"],
  },
  "g-live-room": {
    entries: [
      "live/live-room-entry.ts",
      "live/live-room-settings.ts",
      "ui/provider-editor.ts",
      "@biliscript/core/ai/model-catalog.ts",
    ],
    chromiumOnly: true,
  },
};

const ACTIVE_GROUPS = Object.fromEntries(
  Object.entries(ALL_GROUPS).filter(([, cfg]) => !(targetPlatform === "firefox" && cfg.chromiumOnly))
);

async function assertBuildVersions() {
  const { checkVersionSync } = await import("./check-version-sync.mjs");
  const result = checkVersionSync({ allowMissingAndroid: true });
  if (!result.ok) {
    throw new Error(result.errors.map((message) => `[version-sync] ${message}`).join("\n"));
  }
  if (targetPlatform !== "chromium") return;
  const manifestPath = path.join(extensionPublicRoot, "manifest.json");
  const manifestMinimumChromeVersion = JSON.parse(fs.readFileSync(manifestPath, "utf8")).minimum_chrome_version;
  const buildTargetChromeVersion = esbuildTarget.replace(/^chrome/, "");
  if (manifestMinimumChromeVersion !== buildTargetChromeVersion) {
    throw new Error(
      `Minimum-Chrome mismatch: ${manifestPath} has "minimum_chrome_version": ${manifestMinimumChromeVersion}, ` +
        `but BUILD_TARGET (${esbuildTarget}) implies ${buildTargetChromeVersion}`
    );
  }
}

const localImportGuard = createLocalImportGuard(extensionRoot, workspaceSourceRoots);

const settingsSearchIndexPlugin = {
  name: "settings-search-index",
  setup(api) {
    api.onLoad({ filter: /[\\/]settings[\\/]search-index\.json$/ }, ({ path: file }) => {
      const { items, ...metadata } = JSON.parse(fs.readFileSync(file, "utf8"));
      const dictionary = new Map();
      function intern(value) {
        const key = JSON.stringify(value);
        if (!dictionary.has(key)) dictionary.set(key, dictionary.size);
        return dictionary.get(key);
      }
      const rows = items.map(({ id, title, aliases, path, platforms }) =>
        [id, title, aliases, intern(path), intern(platforms)]
      );
      return {
        contents: `
          const data = [${[...dictionary.keys()].join(",")}];
          const items = ${JSON.stringify(rows)}.map(([id, title, aliases, path, platforms]) =>
            ({ id, title, aliases, path: data[path], platforms: data[platforms] }));
          export default { ...${JSON.stringify(metadata)}, items };`,
        loader: "js",
      };
    });
  },
};

const liveCompanionSessionSource = path.join(extensionRoot, "live", "live-companion-session.ts");
const liveCompanionFirefoxStubSource = path.join(extensionRoot, "live", "live-companion-firefox-stub.ts");
const firefoxLiveCompanionStubPlugin = {
  name: "firefox-live-companion-stub",
  setup(buildApi) {
    buildApi.onResolve({ filter: /live-companion-session/ }, (args) => {
      if (resolveCandidates(args.resolveDir, args.path).includes(liveCompanionSessionSource)) {
        return { path: liveCompanionFirefoxStubSource };
      }
    });
  },
};

function resolveCandidates(resolveDir, importPath) {
  const resolved = path.resolve(resolveDir, importPath);
  const candidates = [resolved];
  if (resolved.endsWith(".js")) {
    candidates.push(resolved.slice(0, -3) + ".ts");
  } else if (!resolved.endsWith(".ts")) {
    candidates.push(resolved + ".ts");
  }
  return candidates;
}

function toCanonicalAbsPath(rawPath) {
  const abs = path.resolve(rawPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

const registryPaths = new Map();
function registryKey(moduleId) {
  const key = createHash("sha256").update(moduleId).digest("base64url").slice(0, 7);
  const previous = registryPaths.get(key);
  if (previous && previous !== moduleId) throw new Error(`模块注册表键冲突 ${previous} / ${moduleId}`);
  registryPaths.set(key, moduleId);
  return JSON.stringify(key);
}

const residentRtMap = new Map(
  RESIDENT_RT_EXPORTS.map((item) => [
    toCanonicalAbsPath(moduleIdToAbsPath(item.id, extensionRoot)),
    item.id,
  ])
);

const targetToGroup = new Map();
for (const [groupName, cfg] of Object.entries(ACTIVE_GROUPS)) {
  for (const rel of cfg.entries) {
    const key = toCanonicalAbsPath(moduleIdToAbsPath(rel, extensionRoot));
    if (!targetToGroup.has(key)) {
      targetToGroup.set(key, { group: groupName, id: rel });
    }
  }
}

function buildLoadChunkRuntimeSnippet() {
  return `
const __bsChunks = (globalThis.__BILISCRIPT_CHUNKS__ = globalThis.__BILISCRIPT_CHUNKS__ || {});
const __bsFactories = (globalThis.__BILISCRIPT_CHUNK_FACTORIES__ = globalThis.__BILISCRIPT_CHUNK_FACTORIES__ || {});
const __bsInflight = (globalThis.__BILISCRIPT_CHUNK_INFLIGHT__ = globalThis.__BILISCRIPT_CHUNK_INFLIGHT__ || {});
globalThis.__BILISCRIPT_RESOLVE_CHUNK__ = function(moduleId) {
  if (__bsChunks[moduleId]) return __bsChunks[moduleId];
  const factory = __bsFactories[moduleId];
  if (!factory) return undefined;
  const mod = factory();
  __bsChunks[moduleId] = mod;
  return mod;
};
function __bsSendChunkLoad(id) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: "content-chunk-load", chunkId: id }, (resp) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!resp || !resp.ok) return reject(new Error(resp?.error || "chunk load failed: " + id));
      resolve();
    });
  });
}
function __bsEnsurePrereq(flagKey, chunkId) {
  if (globalThis[flagKey]) return Promise.resolve();
  if (!__bsInflight[chunkId]) {
    __bsInflight[chunkId] = __bsSendChunkLoad(chunkId).catch((err) => {
      delete __bsInflight[chunkId];
      throw err;
    });
  }
  return __bsInflight[chunkId];
}
globalThis.__BILISCRIPT_LOAD_CHUNK__ = function(groupId, moduleId, needsCore, needsShared, needsSubtitle) {
  const existing = globalThis.__BILISCRIPT_RESOLVE_CHUNK__(moduleId);
  if (existing) return Promise.resolve(existing);
  const key = groupId;
  if (!__bsInflight[key]) {
    __bsInflight[key] = (async () => {
      if (needsCore) await __bsEnsurePrereq("__BILISCRIPT_CORE_READY__", "g-core");
      const prereqs = [];
      if (needsShared) prereqs.push(__bsEnsurePrereq("__BILISCRIPT_SHARED_READY__", "g-shared"));
      if (needsSubtitle) prereqs.push(__bsEnsurePrereq("__BILISCRIPT_SUBTITLE_READY__", "g-subtitle"));
      if (prereqs.length > 0) await Promise.all(prereqs);
      await __bsSendChunkLoad(groupId);
    })().catch((err) => {
      delete __bsInflight[key];
      throw err;
    });
  }
  return __bsInflight[key].then(() => {
    const mod = globalThis.__BILISCRIPT_RESOLVE_CHUNK__(moduleId);
    if (!mod) throw new Error("Chunk loaded but module missing: " + moduleId);
    return mod;
  });
};
`;
}

function registryModule(slot, id, bindings, prelude = "") {
  const ref = `globalThis.${slot}[${registryKey(id)}]`;
  const names = bindings?.get(id);
  if (!names || names.has("*") || names.has("default")) return { contents: `${prelude}module.exports = ${ref};` };
  const list = [...names].sort().join(",");
  return { contents: `${prelude}const {${list}} = ${ref}; export {${list}};` };
}

function createDynamicGroupBridgePlugin(currentGroupName, options = {}) {
  const {
    shimResidentRt = false,
    coreModuleMap = null,
    shimCoreSync = Boolean(coreModuleMap),
    shimCoreDyn = Boolean(coreModuleMap),
    coreGroupActive = Boolean(coreModuleMap),
    sharedModuleMap = null,
    shimSharedSync = Boolean(sharedModuleMap),
    shimSharedDyn = Boolean(sharedModuleMap),
    sharedGroupActive = Boolean(sharedModuleMap),
    subtitleModuleMap = null,
    shimSubtitleSync = Boolean(subtitleModuleMap),
    shimSubtitleDyn = Boolean(subtitleModuleMap),
    subtitleGroupActive = false,
    appImports,
    appExports,
    bindings,
  } = options;
  function matchBridgeCandidates(candidates, kind) {
    if (kind === "dynamic-import") {
      for (const c of candidates) {
        if (shimSubtitleDyn && subtitleModuleMap && subtitleModuleMap.has(c)) {
          return { path: `__B2_SUBTITLE__/${subtitleModuleMap.get(c)}`, external: true };
        }
        if (shimCoreDyn && coreModuleMap && coreModuleMap.has(c)) {
          return { path: `__B2_CORE__/${coreModuleMap.get(c)}`, external: true };
        }
        if (shimSharedDyn && sharedModuleMap && sharedModuleMap.has(c)) {
          return { path: `__B2_SHARED__/${sharedModuleMap.get(c)}`, external: true };
        }
        if (targetToGroup.has(c)) {
          const info = targetToGroup.get(c);
          if (info.group === currentGroupName) {
            return { path: `__B2_SAME__/${info.id}`, external: true };
          }
          if (info.group === "g-settings" && currentGroupName !== "g-app") {
            throw new Error(`设置面板依赖阅读器，请从 g-app 加载，当前分组为 ${currentGroupName}`);
          }
          const needsCore = Boolean(coreGroupActive);
          const needsShared = Boolean(
            sharedGroupActive && (info.group === "g-app" || info.group === "g-live-room")
          );
          const needsSubtitle = Boolean(subtitleGroupActive && info.group === "g-app");
          return {
            path: `__B2_REMOTE__/${info.group}/${needsCore ? "1" : "0"}/${needsShared ? "1" : "0"}/${needsSubtitle ? "1" : "0"}/${info.id}`,
            external: true,
          };
        }
        if (shimResidentRt && residentRtMap.has(c)) {
          return { path: `__B2_RT__/${residentRtMap.get(c)}`, external: true };
        }
      }
      return undefined;
    }
    if (shimSubtitleSync && subtitleModuleMap) {
      for (const c of candidates) {
        if (subtitleModuleMap.has(c)) {
          return { path: subtitleModuleMap.get(c), namespace: "b2-subtitle-sync", sideEffects: false };
        }
      }
    }
    if (shimCoreSync && coreModuleMap) {
      for (const c of candidates) {
        if (coreModuleMap.has(c)) {
          return { path: coreModuleMap.get(c), namespace: "b2-core-sync", sideEffects: false };
        }
      }
    }
    if (shimSharedSync && sharedModuleMap) {
      for (const c of candidates) {
        if (sharedModuleMap.has(c)) {
          return { path: sharedModuleMap.get(c), namespace: "b2-shared-sync", sideEffects: false };
        }
      }
    }
    if (shimResidentRt) {
      for (const c of candidates) {
        if (residentRtMap.has(c)) {
          return { path: residentRtMap.get(c), namespace: "b2-rt-sync", sideEffects: false };
        }
      }
    }
    if (appImports) {
      for (const c of candidates) {
        if (appImports.has(c)) return { path: appImports.get(c), namespace: "b2-app-sync" };
      }
    }
    return undefined;
  }
  return {
    name: `b2-bridge-${currentGroupName}`,
    setup(buildApi) {
      buildApi.onResolve({ filter: /^__b2_module__\// }, (args) => ({
        path: moduleIdToAbsPath(args.path.slice("__b2_module__/".length), extensionRoot),
      }));
      if (appExports) {
        buildApi.onResolve({ filter: /^__app_exports__\// }, ({ path }) => ({
          path: path.slice("__app_exports__/".length), namespace: "app-exports",
        }));
        buildApi.onLoad({ filter: /.*/, namespace: "app-exports" }, ({ path: id }) => ({
          contents: `export { ${[...appExports.get(id)].sort().join(",")} } from ${JSON.stringify("__b2_module__/" + id)};`,
        }));
      }
      buildApi.onResolve({ filter: /^\.\.?\// }, (args) =>
        matchBridgeCandidates(resolveCandidates(args.resolveDir, args.path), args.kind)
      );
      buildApi.onResolve({ filter: /^@biliscript\/(?:core|reader)(?:\/|$)/ }, async (args) => {
        if (args.pluginData?.b2BridgeResolved) return undefined;
        const resolved = await buildApi.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          importer: args.importer,
          pluginData: { b2BridgeResolved: true },
        });
        if (!resolved.path) return undefined;
        return matchBridgeCandidates([toCanonicalAbsPath(resolved.path)], args.kind);
      });
      buildApi.onLoad({ filter: /.*/, namespace: "b2-rt-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_RT__[${JSON.stringify(args.path)}];`,
        loader: "js",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-app-sync" }, ({ path: id }) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_RESOLVE_CHUNK__(${JSON.stringify(id)});`,
      }));
      for (const group of ["core", "shared", "subtitle"]) {
        buildApi.onLoad({ filter: /.*/, namespace: `b2-${group}-sync` }, ({ path: id }) =>
          registryModule(`__BILISCRIPT_${group.toUpperCase()}__`, id, bindings)
        );
      }
    },
  };
}

function rewriteDynamicImportsInJs(code) {
  return code.replace(/import\("(__B2_[^"]+)"\)/g, (_, token) => {
    if (token.startsWith("__B2_SUBTITLE__/")) {
      const id = token.slice("__B2_SUBTITLE__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_SUBTITLE__[${registryKey(id)}])`;
    }
    if (token.startsWith("__B2_CORE__/")) {
      const id = token.slice("__B2_CORE__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_CORE__[${registryKey(id)}])`;
    }
    if (token.startsWith("__B2_SHARED__/")) {
      const id = token.slice("__B2_SHARED__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_SHARED__[${registryKey(id)}])`;
    }
    if (token.startsWith("__B2_SAME__/")) {
      const id = token.slice("__B2_SAME__/".length);
      return `Promise.resolve().then(()=>globalThis.__BILISCRIPT_RESOLVE_CHUNK__(${JSON.stringify(id)}))`;
    }
    if (token.startsWith("__B2_RT__/")) {
      const id = token.slice("__B2_RT__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_RT__[${JSON.stringify(id)}])`;
    }
    if (token.startsWith("__B2_REMOTE__/")) {
      const rest = token.slice("__B2_REMOTE__/".length);
      const slash1 = rest.indexOf("/");
      const slash2 = rest.indexOf("/", slash1 + 1);
      const slash3 = rest.indexOf("/", slash2 + 1);
      const slash4 = rest.indexOf("/", slash3 + 1);
      const groupId = rest.slice(0, slash1);
      const needsCore = rest.slice(slash1 + 1, slash2) === "1";
      const needsShared = rest.slice(slash2 + 1, slash3) === "1";
      const needsSubtitle = rest.slice(slash3 + 1, slash4) === "1";
      const moduleId = rest.slice(slash4 + 1);
      return `globalThis.__BILISCRIPT_LOAD_CHUNK__(${JSON.stringify(groupId)},${JSON.stringify(moduleId)},${needsCore ? "!0" : "!1"},${needsShared ? "!0" : "!1"},${needsSubtitle ? "!0" : "!1"})`;
    }
    throw new Error(`Unknown dynamic import token: ${token}`);
  });
}

function writeRewrittenOutputFiles(outputFiles) {
  for (const out of outputFiles) {
    fs.mkdirSync(path.dirname(out.path), { recursive: true });
    if (out.path.endsWith(".js")) {
      fs.writeFileSync(out.path, rewriteDynamicImportsInJs(out.text), "utf8");
    } else {
      fs.writeFileSync(out.path, out.contents);
    }
  }
}

function withDynamicRewrite(buildOptions) {
  return {
    ...buildOptions,
    write: false,
    plugins: [
      ...(buildOptions.plugins || []),
      {
        name: "b2-dynamic-rewrite",
        setup(buildApi) {
          buildApi.onEnd((result) => {
            if (result.errors.length === 0 && result.outputFiles) {
              writeRewrittenOutputFiles(result.outputFiles);
            }
          });
        },
      },
    ],
  };
}

function cleanLegacyOutput() {
  for (const stale of legacyFiles) {
    fs.rmSync(stale, { force: true });
  }
  fs.rmSync(path.join(legacyEntryDir, "chunks"), { recursive: true, force: true });
}

function cleanPreviousOutput() {
  for (const stale of [residentOutfile, residentOutfile + ".map"]) {
    fs.rmSync(stale, { force: true });
  }
  fs.rmSync(chunksDir, { recursive: true, force: true });
}

function sizeInBytes(file) {
  return fs.statSync(file).size;
}

function readMapExtensionSources(mapFile) {
  const mapJson = JSON.parse(fs.readFileSync(mapFile, "utf8"));
  return sourcesFromMap(mapJson, path.dirname(mapFile), extensionRoot, workspaceSourceRoots);
}

function collectContentRegionSources() {
  const residentSources = new Set(readMapExtensionSources(`${residentOutfile}.map`));
  const chunkMaps = fs.existsSync(chunksDir)
    ? fs.readdirSync(chunksDir).filter((file) => file.endsWith(".iife.js.map")).sort()
    : [];
  const chunkSources = new Set();
  for (const chunkMap of chunkMaps) {
    for (const source of readMapExtensionSources(path.join(chunksDir, chunkMap))) {
      chunkSources.add(source);
    }
  }
  return { residentSources, chunkSources };
}

function collectDualInstanceSources() {
  const { residentSources, chunkSources } = collectContentRegionSources();
  return [...residentSources].filter((source) => chunkSources.has(source));
}

const DUAL_INSTANCE_STATEFUL_MARKER = "BILISCRIPT_DUAL_INSTANCE_STATEFUL";

const DUAL_INSTANCE_ALLOWLIST = [
  { source: "@biliscript/reader/state/page-state.ts", mutable: true },
  { source: "reader/lazy-reader.ts", mutable: true },
  { source: "reader/event-bus.ts", mutable: true },
  { source: "reader/page-guard.ts", mutable: false },
  { source: "@biliscript/reader/shared/active-host.ts", mutable: true },
  { source: "shared/content-event-bus.ts", mutable: true, chromiumOnly: true },
  { source: "@biliscript/reader/shared/lazy-import.ts", mutable: true },
  { source: "@biliscript/core/shared/logging.ts", mutable: true },
  { source: "shared/messaging.ts", mutable: true },
  { source: "shared/style-injector.ts", mutable: true },
  { source: "shared/watch-storage-keys.ts", mutable: true, chromiumOnly: true },
  { source: "shared/runtime-capabilities.ts", mutable: false },
  { source: "shared/side-panel-protocol.ts", mutable: false },
  { source: "bilibili/video-id-shared.ts", mutable: false },
  { source: "@biliscript/core/bilibili/video-id-shared.ts", mutable: false },
  { source: "@biliscript/core/settings/defaults.ts", mutable: false },
  { source: "@biliscript/core/settings/version.ts", mutable: false },
  { source: "core/runtime.ts", mutable: false },
  { source: "@biliscript/core/shared/brand.ts", mutable: false },
  { source: "@biliscript/core/shared/error-helpers.ts", mutable: false },
  { source: "@biliscript/reader/shared/site.ts", mutable: false },
  { source: "@biliscript/core/shared/site.ts", mutable: false },
  { source: "@biliscript/core/shared/typed-event-bus.ts", mutable: false },
  { source: "shared/disposable-context.ts", mutable: false },
  { source: "subtitle/subtitle-in-hand.ts", mutable: false },
  { source: "subtitle/kick-subtitle-fetch.ts", mutable: false },
];

function assertDualInstanceAllowlist() {
  const activeAllowlist =
    targetPlatform === "firefox"
      ? DUAL_INSTANCE_ALLOWLIST.filter((entry) => !entry.chromiumOnly)
      : DUAL_INSTANCE_ALLOWLIST.filter((entry) => !entry.firefoxOnly);
  const { unexpected, missing } = diffDualInstanceAllowlist(
    collectDualInstanceSources(),
    activeAllowlist.map((entry) => entry.source)
  );
  const markerMismatches = [];
  for (const entry of activeAllowlist) {
    const text = fs.readFileSync(moduleIdToAbsPath(entry.source, extensionRoot), "utf8");
    const hasMarker = text.includes(DUAL_INSTANCE_STATEFUL_MARKER);
    if (entry.mutable && !hasMarker) {
      markerMismatches.push(
        `${entry.source}：清单标 mutable: true，头注缺少 ${DUAL_INSTANCE_STATEFUL_MARKER} 标记`
      );
    } else if (!entry.mutable && hasMarker) {
      markerMismatches.push(
        `${entry.source}：头注声明了 ${DUAL_INSTANCE_STATEFUL_MARKER}，清单未标 mutable: true`
      );
    }
  }
  if (unexpected.length + missing.length + markerMismatches.length === 0) {
    return true;
  }
  const details = [];
  for (const source of unexpected) {
    details.push(
      `${source} 变成了双实例但不在清单——若含模块级可变状态，先评估两侧安全性，` +
        `入清单（mutable: true + 头注 ${DUAL_INSTANCE_STATEFUL_MARKER} 标记），否则标 mutable: false`
    );
  }
  for (const source of missing) {
    details.push(`${source} 在清单里但构建产物中已不双实例——从清单移除`);
  }
  details.push(...markerMismatches);
  console.error(
    "Self-check failed: 双实例纪律对账未过：\n  " + details.join("\n  ")
  );
  process.exitCode = 1;
  return false;
}

const SLOT_KEY_DECLARATION = /\b[A-Z_]*SLOT_KEY\s*=\s*"(__BILISCRIPT_[A-Z_]+__)"/g;
const RESIDENT_ONLY_SLOT_KEYS = new Set(["__BILISCRIPT_CONTENT_SCRIPT_DISPATCHER__"]);

function assertSharedSlotsInBothRegions() {
  const dualSources = new Set(collectDualInstanceSources());
  const keys = new Map();
  for (const relSource of dualSources) {
    const text = fs.readFileSync(moduleIdToAbsPath(relSource, extensionRoot), "utf8");
    for (const match of text.matchAll(SLOT_KEY_DECLARATION)) {
      keys.set(match[1], relSource);
    }
  }
  if (keys.size === 0) {
    console.error(
      'Self-check failed: 双实例模块集合未发现任何共享槽声明（*_SLOT_KEY = "__BILISCRIPT_...__"）'
    );
    process.exitCode = 1;
    return false;
  }
  const residentText = fs.readFileSync(residentOutfile, "utf8");
  const chunkFiles = fs.existsSync(chunksDir)
    ? fs.readdirSync(chunksDir).filter((file) => file.endsWith(".iife.js"))
    : [];
  const chunkTexts = chunkFiles.map((file) => fs.readFileSync(path.join(chunksDir, file), "utf8"));
  const missing = [];
  for (const [key, source] of keys) {
    if (!residentText.includes(key)) {
      missing.push(`${key}（${source}）不在常驻包 content-resident.iife.js`);
    } else if (!RESIDENT_ONLY_SLOT_KEYS.has(key) && !chunkTexts.some((text) => text.includes(key))) {
      missing.push(`${key}（${source}）不在任何业务分组 chunk`);
    }
  }
  if (missing.length > 0) {
    console.error(
      "Self-check failed: 跨实例共享槽未两侧落位：\n  " + missing.join("\n  ")
    );
    process.exitCode = 1;
    return false;
  }
  return true;
}

function assertChunkDependencies() {
  for (const file of fs.readdirSync(chunksDir)) {
    if (!file.endsWith(".iife.js.map")) continue;
    const { sources } = JSON.parse(fs.readFileSync(path.join(chunksDir, file), "utf8"));
    if (file !== "g-mermaid.iife.js.map" && sources.some((source) => source.includes("/@mermaid-js/"))) {
      throw new Error(`分块 ${file} 引入了 Mermaid，图表依赖只能进入 g-mermaid。`);
    }
    if (sources.some((source) => /[\\/]lodash-es[\\/]/.test(source))) {
      console.error(`分块 ${file} 引入了 lodash-es，请检查该分块的依赖图。`);
      process.exitCode = 1;
      return false;
    }
  }
  return true;
}

const FIREFOX_FORBIDDEN_LIVE_SOURCES = new Set([
  "live/live-room-entry.ts",
  "live/live-room-settings.ts",
  "live/fullscreen-live-overlay.ts",
  "live/liquid-glass-lens.ts",
  "live/live-companion-session.ts",
]);

function assertFirefoxLivePruned() {
  if (targetPlatform !== "firefox") {
    return true;
  }
  for (const excludedFile of ["g-live-room.iife.js", "pcm-capture-worklet.mjs"]) {
    if (fs.existsSync(path.join(chunksDir, excludedFile))) {
      console.error(`Self-check failed: Firefox 构建产物不应包含 ${excludedFile}`);
      process.exitCode = 1;
      return false;
    }
  }
  const residentText = fs.readFileSync(residentOutfile, "utf8");
  if (residentText.includes('"g-live-room"')) {
    console.error("Self-check failed: Firefox content-resident.iife.js 仍引用 g-live-room");
    process.exitCode = 1;
    return false;
  }
  const chunkMaps = fs.existsSync(chunksDir)
    ? fs.readdirSync(chunksDir).filter((file) => file.endsWith(".iife.js.map")).sort()
    : [];
  for (const mapFile of chunkMaps) {
    const sources = readMapExtensionSources(path.join(chunksDir, mapFile));
    const leaked = sources.filter((source) => FIREFOX_FORBIDDEN_LIVE_SOURCES.has(source));
    if (leaked.length > 0) {
      console.error(
        `Self-check failed: Firefox chunk ${mapFile} 仍包含已门控的 live 模块：${leaked.join(", ")}`
      );
      process.exitCode = 1;
      return false;
    }
  }
  return true;
}

const SCRIPT_BUTTON_FORBIDDEN_INPUTS = [
  "reader/shell.ts",
  READER_PACKAGE_PREFIX + "views/quote-share-export.ts",
  READER_PACKAGE_PREFIX + "views/quote-share-modal.ts",
];

const PLAYER_AI_FORBIDDEN_INPUTS = [
  "live/player-interpret.ts",
  "subtitle/cache.ts",
  "ai/l0-bm25.ts",
  "@biliscript/core/ai/l0-bm25.ts",
];

async function assertStaticSeedGuards(groupResults) {
  const probePlugins = [
    localImportGuard,
    ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
  ];
  const [readerInputs, scriptBtnInputs, playerAiInputs] = await Promise.all([
    collectStaticInputs({
      entries: ["reader/lifecycle.ts"],
      extensionRoot,
      targetPlatform,
      esbuildTarget,
      targetDefine,
      plugins: probePlugins,
    }),
    collectStaticInputs({
      entries: ["ui/script-button.ts"],
      extensionRoot,
      targetPlatform,
      esbuildTarget,
      targetDefine,
      plugins: probePlugins,
    }),
    collectStaticInputs({
      entries: ["ai/player-ai.ts"],
      extensionRoot,
      targetPlatform,
      esbuildTarget,
      targetDefine,
      plugins: probePlugins,
    }),
  ]);

  if (
    readerInputs.has("ai/analysis.ts") ||
    readerInputs.has("@biliscript/core/ai/analysis.ts") ||
    readerInputs.has("@biliscript/core/ai/analysis-orchestrate.ts")
  ) {
    console.error(
      "build-content.js: reader/lifecycle.ts 静态图含 ai/analysis.ts 或 @biliscript/core/ai/analysis*——概览管线必须经 startOverviewRun 动态 import 按需装载"
    );
    process.exit(1);
  }

  const buttonsSources = new Set(readMapExtensionSources(`${groupResults["g-buttons"].outfile}.map`));
  const scriptBtnHits = SCRIPT_BUTTON_FORBIDDEN_INPUTS.filter(
    (item) => scriptBtnInputs.has(item) || buttonsSources.has(item)
  );
  if (scriptBtnHits.length > 0) {
    console.error(
      `build-content.js: script-button 装载图静态包含禁区模块 ${scriptBtnHits.join(", ")}——完好性判定必须走 reader/shell-intact.ts 叶子模块`
    );
    process.exit(1);
  }

  const playerAiHits = PLAYER_AI_FORBIDDEN_INPUTS.filter(
    (item) => playerAiInputs.has(item) || buttonsSources.has(item)
  );
  if (playerAiHits.length > 0) {
    console.error(
      `build-content.js: player-ai 装载图静态包含禁区模块 ${playerAiHits.join(", ")}——同传菜单与控制器必须经动态 import("../live/player-interpret.js") 按需装载`
    );
    process.exit(1);
  }
}

async function assertResidentRtExportsComplete() {
  const { metafile } = await build({
    entryPoints: [...residentRtMap.keys()],
    outdir: outDir,
    bundle: false,
    write: false,
    format: "esm",
    metafile: true,
  });
  const exportsById = new Map();
  for (const output of Object.values(metafile.outputs)) {
    const id = residentRtMap.get(toCanonicalAbsPath(output.entryPoint));
    exportsById.set(id, output.exports);
  }
  for (const item of RESIDENT_RT_EXPORTS) {
    const actualExports = exportsById.get(item.id);
    if (!actualExports) {
      throw new Error(`Self-check failed: 缺少常驻导出校验入口 ${item.id}`);
    }
    const declared = new Set(item.names);
    const missing = actualExports.filter((name) => !declared.has(name));
    if (missing.length > 0) {
      throw new Error(
        `Self-check failed: RESIDENT_RT_EXPORTS["${item.id}"] 漏列导出：${missing.join(", ")}`
      );
    }
  }
}

function findContentReadableStreamViolations(entries) {
  const violations = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry.text !== "string") continue;
    if (/\bnew\s+ReadableStream\s*\(/.test(entry.text)) {
      violations.push(entry.file);
    }
  }
  return violations;
}

function assertNoContentReadableStream(groupResults) {
  const entries = [
    { file: residentOutfile, text: fs.readFileSync(residentOutfile, "utf8") },
    ...Object.values(groupResults).map((gInfo) => ({
      file: gInfo.outfile,
      text: fs.readFileSync(gInfo.outfile, "utf8"),
    })),
  ];
  const violations = findContentReadableStreamViolations(entries);
  if (violations.length > 0) {
    console.error(
      "Self-check failed: Content Script 产物包含 new ReadableStream(...)（Firefox XrayWrapper 跨 compartment 权限错误，Content Script 中构造 ReadableStream 会触发跨区访问异常），请改用同 realm 纯 JS 队列：\n" +
        violations.map((file) => `  - ${file}`).join("\n")
    );
    process.exitCode = 1;
    return false;
  }
  return true;
}

function selfCheck(groupResults) {
  assertMermaidInputs(groupResults["g-mermaid"].metafile);
  const residentText = fs.readFileSync(residentOutfile, "utf8");
  new Script(residentText, { filename: residentOutfile });
  if (!residentText.includes("globalThis.__BILISCRIPT_RT__") && !residentText.includes("__BILISCRIPT_RT__")) {
    console.error(`Self-check failed: ${residentOutfile} 未写入 __BILISCRIPT_RT__`);
    process.exitCode = 1;
    return false;
  }
  if (!residentText.includes("__BILISCRIPT_LOAD_CHUNK__")) {
    console.error(`Self-check failed: ${residentOutfile} 未挂载 __BILISCRIPT_LOAD_CHUNK__`);
    process.exitCode = 1;
    return false;
  }
  if (residentText.includes("import(")) {
    console.error(`Self-check failed: ${residentOutfile} 仍残留 ESM import(，经典 IIFE 运行时将报错`);
    process.exitCode = 1;
    return false;
  }
  for (const [gName, gInfo] of Object.entries(groupResults)) {
    const text = fs.readFileSync(gInfo.outfile, "utf8");
    new Script(text, { filename: gInfo.outfile });
    if (text.includes("\uFFFF")) {
      console.error(`Chromium 无法注入含 U+FFFF 的分块 ${gInfo.outfile}，请将该分块的 esbuild charset 设为 ascii。`);
      process.exitCode = 1;
      return false;
    }
    if (text.includes("import(")) {
      console.error(`Self-check failed: ${gInfo.outfile} 仍残留 ESM import(`);
      process.exitCode = 1;
      return false;
    }
    if (gName === "g-core") {
      if (!text.includes("__BILISCRIPT_CORE_READY__") || !text.includes("__BILISCRIPT_CORE__")) {
        console.error(`Self-check failed: ${gInfo.outfile} 未写入 __BILISCRIPT_CORE__ / __BILISCRIPT_CORE_READY__`);
        process.exitCode = 1;
        return false;
      }
      if (
        text.includes("__BILISCRIPT_SHARED__") ||
        text.includes('"g-shared"') ||
        text.includes("__BILISCRIPT_SUBTITLE__") ||
        text.includes('"g-live-room"')
      ) {
        console.error(`Self-check failed: ${gInfo.outfile} 不得反向引用 g-shared / g-subtitle / g-live-room`);
        process.exitCode = 1;
        return false;
      }
    }
    if ((gName === "g-shared" || gName === "g-subtitle") && text.includes('"g-live-room"')) {
      console.error(`Self-check failed: ${gInfo.outfile} 不应包含 g-live-room 远端加载`);
      process.exitCode = 1;
      return false;
    }
    if (gName === "g-subtitle" && !text.includes("__BILISCRIPT_SUBTITLE_READY__")) {
      console.error(`Self-check failed: ${gInfo.outfile} 未写入 __BILISCRIPT_SUBTITLE_READY__`);
      process.exitCode = 1;
      return false;
    }
    if (gName === "g-subtitle" && (text.includes("__BILISCRIPT_SHARED__") || text.includes('"g-shared"'))) {
      console.error(`Self-check failed: ${gInfo.outfile} 不得静态/前置引用 g-shared`);
      process.exitCode = 1;
      return false;
    }
    if (gName === "g-buttons" && text.includes("__BILISCRIPT_SHARED__")) {
      console.error(`Self-check failed: ${gInfo.outfile} 不得静态引用 __BILISCRIPT_SHARED__`);
      process.exitCode = 1;
      return false;
    }
  }
  if (
    !assertNoContentReadableStream(groupResults) ||
    !assertChunkDependencies() ||
    !assertFirefoxLivePruned() ||
    !assertCoreGuard(groupResults) ||
    !assertCrossGroupDuplicateGuard(groupResults)
  ) {
    return false;
  }
  return (
    assertSharedSlotsInBothRegions() &&
    assertDualInstanceAllowlist()
  );
}

const MAX_CORE_BYTES = targetPlatform === "firefox" ? 134000 : 167000;
const MAX_CROSS_GROUP_DUPLICATE_BYTES = targetPlatform === "firefox" ? 14000 : 24000;

function assertCoreGuard(groupResults) {
  const coreInfo = groupResults["g-core"];
  if (!coreInfo) {
    console.error("Self-check failed: 缺少 g-core 分组产物");
    process.exitCode = 1;
    return false;
  }
  const mapSources = readMapExtensionSources(`${coreInfo.outfile}.map`);
  const metaInputs = [];
  if (coreInfo.metafile?.outputs) {
    for (const [outFile, outMeta] of Object.entries(coreInfo.metafile.outputs)) {
      if (!outFile.endsWith(".js") || !outMeta?.inputs) continue;
      for (const inp of Object.keys(outMeta.inputs)) {
        const moduleId = metaInputToModuleId(inp);
        if (moduleId) {
          metaInputs.push(moduleId);
        }
      }
    }
  }
  const forbiddenHits = findCoreForbiddenSources([...mapSources, ...metaInputs]);
  if (forbiddenHits.length > 0) {
    console.error(
      `Self-check failed: g-core 实际产物包含禁区模块（严禁例外）：\n  ${forbiddenHits.join("\n  ")}`
    );
    process.exitCode = 1;
    return false;
  }
  if (coreInfo.bytes > MAX_CORE_BYTES) {
    const msg = `Self-check failed: g-core 体积超限！当前 ${coreInfo.bytes} B > 预算上限 ${MAX_CORE_BYTES} B`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exitCode = 1;
      return false;
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
  return true;
}

function assertCrossGroupDuplicateGuard(groupResults) {
  const groupMetafiles = {};
  for (const [gName, gInfo] of Object.entries(groupResults)) {
    if (gInfo.metafile) {
      groupMetafiles[gName] = gInfo.metafile;
    }
  }
  const { totalDuplicateBytes, duplicates } = computeCrossGroupDuplicateBytes(groupMetafiles);
  console.log(
    `Cross-group duplicate business bytes: ${totalDuplicateBytes} B across ${duplicates.length} module(s) (limit ${MAX_CROSS_GROUP_DUPLICATE_BYTES} B)`
  );
  if (totalDuplicateBytes > MAX_CROSS_GROUP_DUPLICATE_BYTES) {
    const report = formatCrossGroupDuplicateReport({
      totalDuplicateBytes,
      duplicates,
      maxBytes: MAX_CROSS_GROUP_DUPLICATE_BYTES,
      groupMetafiles,
    });
    if (enforceSizeBudget) {
      console.error(report);
      process.exitCode = 1;
      return false;
    }
    console.warn(`${report}\n（仅提示；发版前 --check-budget 强校验）`);
  }
  return true;
}

const SHARED_PAGE_ENTRIES = ["entry/onboarding-entry.ts", "entry/table-viewer-entry.ts"];

async function computeCurrentCoreAndShared() {
  const excludeSet = new Set(RESIDENT_RT_EXPORTS.map((item) => item.id));
  const common = {
    extensionRoot, targetPlatform, esbuildTarget, targetDefine,
    plugins: [localImportGuard, ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : [])],
  };
  const [closure, consumers] = await Promise.all([computeCoreAndSharedModules({
    buttonsEntries: ACTIVE_GROUPS["g-buttons"].entries,
    subtitleEntries: ACTIVE_GROUPS["g-subtitle"].entries,
    appEntries: [...ACTIVE_GROUPS["g-app"].entries, ...ACTIVE_GROUPS["g-settings"].entries],
    liveEntries: ALL_GROUPS["g-live-room"].entries,
    pageEntries: SHARED_PAGE_ENTRIES,
    excludeModules: excludeSet,
    ...common,
  }), collectConsumers({
    ...common,
    entries: ["entry/side-panel-entry.ts", ...SHARED_PAGE_ENTRIES, ...Object.values(ACTIVE_GROUPS).flatMap(group => group.entries)]
  })]);
  return { ...closure, consumers, transformed: new Map() };
}

function computeCoreExportsMap({ coreModules, consumers, transformed }) {
  const coreSet = new Set(coreModules);
  const consumerFiles = [...consumers].filter((m) => !coreSet.has(m));
  const exportsMap = collectNamedImportsForTargets({
    transformed,
    consumerFiles,
    targetSet: coreSet,
    extensionRoot,
  });
  for (const cfg of Object.values(ACTIVE_GROUPS)) {
    for (const rel of cfg.entries) {
      if (coreSet.has(rel)) {
        exportsMap.set(rel, new Set(["*"]));
      }
    }
  }
  for (const rel of coreModules) {
    if (!exportsMap.has(rel)) {
      exportsMap.set(rel, new Set(["*"]));
    }
  }
  return exportsMap;
}

function computeSubtitleOverlapExports({ coreModules, sharedModules, subtitleSet, appSet, consumers, transformed }) {
  const excludeSet = new Set([
    ...RESIDENT_RT_EXPORTS.map((item) => item.id),
    ...DUAL_INSTANCE_ALLOWLIST.map((item) => item.source),
    ...coreModules,
    ...sharedModules,
  ]);
  const candidateTargets = new Set([...subtitleSet].filter((m) => appSet.has(m) && !excludeSet.has(m)));
  const boundary = collectNamedImportsForTargets({
    transformed,
    consumerFiles: [...consumers].filter(m => !subtitleSet.has(m)),
    targetSet: candidateTargets,
    extensionRoot,
  });
  return collectNamedImportsForTargets({
    transformed,
    consumerFiles: consumers,
    targetSet: new Set(boundary.keys()),
    internal: new Set(boundary.keys()),
    extensionRoot,
  });
}

function getResidentOptions(coreGroupActive, sharedGroupActive, subtitleGroupActive) {
  const rtImports = RESIDENT_RT_EXPORTS.map((item) => {
    const importSpec = workspaceOwner(item.id)
      ? `__b2_module__/${item.id}`
      : `./${item.id}`;
    return `import { ${item.names.join(", ")} } from ${JSON.stringify(importSpec)};`;
  }).join("\n");
  const rtAssignments =
    "const rt = (globalThis.__BILISCRIPT_RT__ = globalThis.__BILISCRIPT_RT__ || {});\n" +
    RESIDENT_RT_EXPORTS.map(
      (item) => `rt[${JSON.stringify(item.id)}] = { ${item.names.join(", ")} };`
    ).join("\n");
  const preludeCode = `
${rtImports}
${rtAssignments}
${buildLoadChunkRuntimeSnippet()}
`;
  const preludePlugin = {
    name: "b2-resident-prelude",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^b2-resident-prelude$/ }, () => ({
        path: "b2-resident-prelude",
        namespace: "b2-resident-prelude",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-resident-prelude" }, () => ({
        contents: preludeCode,
        resolveDir: extensionRoot,
        loader: "ts",
      }));
      buildApi.onResolve({ filter: /^\.\/presentation-fields\.js$/ }, ({ importer }) => {
        if (!/[\\/]reader[\\/](?:page-guard|init-essentials)\.ts$/.test(importer)) return;
        return { path: path.join(extensionRoot, "reader/presentation-fields.ts"), namespace: "b2-page-guard" };
      });
      buildApi.onLoad({ filter: /.*/, namespace: "b2-page-guard" }, async ({ path: filename }) => {
        const source = await fs.promises.readFile(filename, "utf8");
        const { code } = await transform(source, { loader: "ts", format: "cjs" });
        const mod = { exports: {} };
        new Script(code, { filename }).runInNewContext({ module: mod });
        const keys = ["READER_GUARD_CLEAR_ATTRS", "READER_GUARD_FILTER", "READER_SETTINGS_WATCH_KEYS"];
        return {
          contents: keys.map(key => {
            if (!(key in mod.exports)) throw new Error(`阅读器启动字段缺失 ${key}`);
            return `export const ${key} = ${JSON.stringify(mod.exports[key])};`;
          }).join("\n"),
          watchFiles: [filename],
          loader: "js"
        };
      });
    },
  };
  const mergedCode = `
import "b2-resident-prelude";
import "./entry/content.ts";
`;
  return {
    stdin: { contents: mergedCode, resolveDir: extensionRoot, loader: "ts", sourcefile: "content-resident-entry.ts" },
    outfile: residentOutfile,
    bundle: true,
    format: "iife",
    platform: "browser",
    minify: true,
    sourcemap,
    metafile: true,
    target: esbuildTarget,
    define: targetDefine,
    plugins: [
      localImportGuard,
      preludePlugin,
      createDynamicGroupBridgePlugin("__resident__", {
        shimResidentRt: false,
        coreGroupActive,
        sharedGroupActive,
        subtitleGroupActive,
      }),
    ],
  };
}

function buildRegistryExportsSnippet(exportsMap, readyFlag, slotName, varPrefix) {
  if (!exportsMap || exportsMap.size === 0) {
    return "";
  }
  const importLines = [];
  const assignLines = [];
  let idx = 0;
  for (const [rel, syms] of [...exportsMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const importSpec = workspaceOwner(rel) ? `__b2_module__/${rel}` : `./${rel}`;
    if (syms.has("*")) {
      importLines.push(`import * as _${varPrefix}Mod${idx} from ${JSON.stringify(importSpec)};`);
      assignLines.push(`reg[${registryKey(rel)}] = _${varPrefix}Mod${idx};`);
    } else {
      const list = [...syms].sort();
      const aliases = list.map((s, j) => `${s} as _${varPrefix}Sym${idx}_${j}`).join(", ");
      const props = list.map((s, j) => `${JSON.stringify(s)}: _${varPrefix}Sym${idx}_${j}`).join(", ");
      importLines.push(`import { ${aliases} } from ${JSON.stringify(importSpec)};`);
      assignLines.push(`reg[${registryKey(rel)}] = { ${props} };`);
    }
    idx += 1;
  }
  return `
${importLines.join("\n")}
if (!globalThis.${readyFlag}) {
  globalThis.${readyFlag} = true;
  const reg = (globalThis.${slotName} = globalThis.${slotName} || {});
  ${assignLines.join("\n  ")}
}
`;
}

function getCoreGroupOptions(coreExportsMap, coreModuleMap) {
  const outfile = path.join(chunksDir, "g-core.iife.js");
  const entryCode = buildRegistryExportsSnippet(
    coreExportsMap,
    "__BILISCRIPT_CORE_READY__",
    "__BILISCRIPT_CORE__",
    "core"
  );
  return {
    outfile,
    options: {
      stdin: { contents: entryCode, resolveDir: extensionRoot, loader: "ts", sourcefile: "g-core-entry.ts" },
      outfile,
      bundle: true,
      format: "iife",
      platform: "browser",
      minify: true,
      charset: "utf8",
      sourcemap,
      metafile: true,
      target: esbuildTarget,
      define: targetDefine,
      plugins: [
        localImportGuard,
        ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
        createDynamicGroupBridgePlugin("g-core", {
          shimResidentRt: false,
          coreModuleMap,
          shimCoreSync: false,
          shimCoreDyn: true,
          coreGroupActive: true,
          sharedGroupActive: false,
          subtitleGroupActive: false,
        }),
      ],
    },
  };
}

function sharedExportsFor({ consumers, transformed }, sharedModules) {
  const targets = new Set(sharedModules);
  const symbols = collectNamedImportsForTargets({
    consumerFiles: consumers, targetSet: targets, internal: targets, extensionRoot, transformed,
  });
  for (const { entries } of Object.values(ACTIVE_GROUPS)) {
    for (const id of entries) if (targets.has(id)) symbols.set(id, new Set(["*"]));
  }
  return symbols;
}

function getSharedGroupOptions(sharedExports, sharedModuleMap, coreModuleMap, execution) {
  const outfile = path.join(chunksDir, "g-shared.iife.js");
  const entryCode = buildRegistryExportsSnippet(
    new Map([...sharedExports].filter(([id]) => !execution?.has(id))),
    "__BILISCRIPT_SHARED_READY__", "__BILISCRIPT_SHARED__", "shared"
  );
  return {
    outfile,
    options: {
      stdin: { contents: entryCode, resolveDir: extensionRoot, loader: "ts", sourcefile: "g-shared-entry.ts" },
      outfile,
      bundle: true,
      format: "iife",
      platform: "browser",
      minify: true,
      charset: "utf8",
      sourcemap,
      metafile: true,
      target: esbuildTarget,
      define: targetDefine,
      plugins: [
        localImportGuard,
        ...(execution ? [executionPlugin(execution, false)] : []),
        ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
        createDynamicGroupBridgePlugin("g-shared", {
          shimResidentRt: false,
          coreModuleMap,
          shimCoreSync: Boolean(coreModuleMap),
          shimCoreDyn: Boolean(coreModuleMap),
          coreGroupActive: Boolean(coreModuleMap),
          sharedModuleMap,
          shimSharedSync: false,
          shimSharedDyn: true,
          sharedGroupActive: true,
          subtitleGroupActive: false,
        }),
      ],
    },
  };
}

function getGroupBuildEntries(coreModuleMap, sharedModuleMap, subtitleExportsMap, subtitleModuleMap, bindings, bridge) {
  const coreGroupActive = Boolean(coreModuleMap);
  const sharedGroupActive = Boolean(sharedModuleMap);
  const subtitleGroupActive = Boolean(subtitleModuleMap);
  const specs = [];
  for (const [groupName, cfg] of Object.entries(ACTIVE_GROUPS)) {
    const outfile = path.join(chunksDir, `${groupName}.iife.js`);
    const appGroup = groupName === "g-app" || groupName === "g-settings";
    const appExports = groupName === "g-app" ? bridge?.symbols : undefined;
    const entries = appExports ? [...cfg.entries, ...appExports.keys()] : cfg.entries;
    const subtitleExportsSnippet =
      groupName === "g-subtitle"
        ? buildRegistryExportsSnippet(
            subtitleExportsMap,
            "__BILISCRIPT_SUBTITLE_READY__",
            "__BILISCRIPT_SUBTITLE__",
            "sub"
          )
        : "";
    const entryCode = `
const fac = (globalThis.__BILISCRIPT_CHUNK_FACTORIES__ = globalThis.__BILISCRIPT_CHUNK_FACTORIES__ || {});
${entries
  .map((rel) => {
    const names = appExports?.get(rel);
    const reqSpec = names && !names.has("*")
      ? `__app_exports__/${rel}`
      : workspaceOwner(rel) ? rel.replace(/\.ts$/, "") : `./${rel}`;
    return `if (!fac[${JSON.stringify(rel)}]) fac[${JSON.stringify(rel)}] = () => require(${JSON.stringify(reqSpec)});`;
  })
  .join("\n")}
${subtitleExportsSnippet}`;
    const useCore = coreGroupActive;
    const useShared = Boolean(sharedModuleMap && (appGroup || groupName === "g-live-room"));
    const useSubtitle = Boolean(subtitleModuleMap && appGroup);
    specs.push({
      groupName,
      outfile,
      options: {
        stdin: { contents: entryCode, resolveDir: extensionRoot, loader: "ts", sourcefile: `${groupName}-entry.ts` },
        outfile,
        bundle: true,
        format: "iife",
        platform: "browser",
        minify: true,
        charset: groupName === "g-math" ? "ascii" : "utf8",
        sourcemap,
        metafile: true,
        target: esbuildTarget,
        define: targetDefine,
        plugins: [
          localImportGuard,
          settingsSearchIndexPlugin,
          ...(groupName === "g-mermaid" ? [mermaidThemePlugin] : []),
          ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
          createDynamicGroupBridgePlugin(groupName, {
            bindings: appGroup ? bindings : undefined,
            appImports: groupName === "g-settings" ? bridge?.imports : undefined,
            appExports,
            shimResidentRt: true,
            coreModuleMap: useCore ? coreModuleMap : null,
            shimCoreSync: useCore,
            shimCoreDyn: useCore,
            coreGroupActive,
            sharedModuleMap: useShared ? sharedModuleMap : null,
            shimSharedSync: useShared,
            shimSharedDyn: useShared,
            sharedGroupActive,
            subtitleModuleMap: useSubtitle ? subtitleModuleMap : null,
            shimSubtitleSync: useSubtitle,
            shimSubtitleDyn: useSubtitle,
            subtitleGroupActive,
          }),
        ],
      },
    });
  }
  return specs;
}

const workletOptions = {
  entryPoints: [workletEntry],
  outfile: workletOutfile,
  bundle: true,
  splitting: false,
  format: "esm",
  platform: "browser",
  minify: true,
  sourcemap,
  target: esbuildTarget,
  define: targetDefine,
  plugins: [localImportGuard],
};

function printReport(groupResults) {
  const residentBytes = sizeInBytes(residentOutfile);
  const groupsTotalBytes = Object.values(groupResults).reduce((sum, g) => sum + g.bytes, 0);
  const workletBytes =
    targetPlatform !== "firefox" && fs.existsSync(workletOutfile) ? sizeInBytes(workletOutfile) : 0;

  console.log(`Wrote ${residentOutfile} (classic IIFE resident, minified: true, ${residentBytes} bytes)`);
  for (const gInfo of Object.values(groupResults)) {
    console.log(`Wrote ${gInfo.outfile} (classic IIFE group, on-demand, ${gInfo.bytes} bytes)`);
  }
  if (workletBytes > 0) {
    console.log(`Wrote ${workletOutfile} (AudioWorklet ESM, ${workletBytes} bytes)`);
  }
  console.log(`Group chunks total: ${groupsTotalBytes} bytes across ${Object.keys(groupResults).length} file(s)`);
  console.log(`Resident total: ${residentBytes} bytes`);

  const MAX_RESIDENT_BYTES = RESIDENT_BYTE_LIMIT[targetPlatform];
  if (residentBytes > MAX_RESIDENT_BYTES) {
    const msg = `build-content.js: Content 常驻体积超限！当前 ${residentBytes} B > 预算上限 ${MAX_RESIDENT_BYTES} B`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
}

const executionFile = "g-shared-ai.iife.js";

function executionPlugin(execution, extensionPage) {
  const modules = new Map();
  for (const id of execution.keys()) {
    if (extensionPage && !id.startsWith("@biliscript/core/ai/")) continue;
    modules.set(moduleIdToAbsPath(id, extensionRoot), id);
  }
  return {
    name: "shared-ai",
    setup(api) {
      api.onResolve({ filter: /^(?:\.\.?\/|@biliscript\/core\/)/ }, (args) => {
        const candidates = args.path.startsWith("@biliscript/core/")
          ? resolveCandidates(extensionRoot, moduleIdToAbsPath(args.path, extensionRoot))
          : resolveCandidates(args.resolveDir, args.path);
        for (const file of candidates) {
          const id = modules.get(file);
          if (id) return { path: id, namespace: "shared-ai", sideEffects: false };
        }
      });
      api.onResolve({ filter: /^\/entry\/chunks\// }, ({ path }) =>
        path === `/entry/chunks/${executionFile}` ? { path, external: true } : undefined
      );
      api.onLoad({ filter: /.*/, namespace: "shared-ai" }, ({ path: id }) => {
        const prelude = extensionPage ? `import "/entry/chunks/${executionFile}";` : "";
        return registryModule("__BILISCRIPT_SHARED__", id, execution, prelude);
      });
    },
  };
}

async function executionExports(closure, coreModules, sharedExports) {
  const opts = { extensionRoot, esbuildTarget, targetDefine, plugins: [localImportGuard] };
  const [inputs, offscreen] = await Promise.all([
    collectStaticInputs({ ...opts, entries: ["@biliscript/core/ai/completion.ts"] }),
    collectConsumers({ ...opts, entries: ["entry/offscreen.ts"] }),
  ]);
  const targets = new Set([...inputs].filter(id => !coreModules.includes(id)));
  targets.delete("@biliscript/core/ai/native-web-search.ts");
  targets.delete("@biliscript/core/ai/youtube-native-video.ts");
  const exports = collectNamedImportsForTargets({
    transformed: closure.transformed,
    consumerFiles: new Set([...closure.consumers, ...offscreen]),
    targetSet: targets, internal: targets, extensionRoot,
  });
  for (const [id, names] of sharedExports) {
    if (targets.has(id)) exports.set(id, new Set([...names, ...(exports.get(id) ?? [])]));
  }
  return exports;
}

function executionGroupOptions(execution) {
  const outfile = path.join(chunksDir, executionFile);
  const contents = buildRegistryExportsSnippet(execution, "__BILISCRIPT_AI_READY__", "__BILISCRIPT_SHARED__", "ai");
  return {
    outfile,
    options: {
      stdin: { contents, resolveDir: extensionRoot, loader: "ts", sourcefile: "g-shared-ai-entry.ts" },
      outfile, bundle: true, format: "iife", platform: "browser", minify: true, charset: "utf8",
      sourcemap, metafile: true, target: esbuildTarget, define: targetDefine,
      plugins: [localImportGuard, createDynamicGroupBridgePlugin("g-shared-ai")],
    },
  };
}

async function settingsAppBridge(specs) {
  const probe = async name => {
    const { options } = specs.find(spec => spec.groupName === name);
    const result = await build({ ...options, write: false, sourcemap: false });
    return result.metafile.inputs;
  };
  const [app, settings] = await Promise.all([probe("g-app"), probe("g-settings")]);
  const imports = new Map();
  const consumerFiles = [];
  for (const [file, input] of Object.entries(settings)) {
    if (Object.hasOwn(app, file)) continue;
    const consumer = metaInputToModuleId(file);
    if (consumer) consumerFiles.push(consumer);
    for (const edge of input.imports) {
      if (edge.external || !Object.hasOwn(app, edge.path)) continue;
      const id = metaInputToModuleId(edge.path);
      if (id) imports.set(toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id);
    }
  }
  const targets = new Set(imports.values());
  for (const entry of ACTIVE_GROUPS["g-app"].entries) targets.delete(entry);
  const symbols = collectNamedImportsForTargets({ consumerFiles, targetSet: targets, extensionRoot });
  for (const id of targets) {
    if (!symbols.has(id)) symbols.set(id, new Set(["*"]));
  }
  return { imports, symbols };
}

async function buildBundles(coreModules, coreExportsMap, sharedExports, subtitleExportsMap, execution) {
  const sharedModules = [...sharedExports.keys()];
  const coreModuleMap =
    coreModules.length > 0
      ? new Map(coreModules.map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id]))
      : null;
  const sharedModuleMap =
    sharedModules.length > 0
      ? new Map(sharedModules.map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id]))
      : null;
  const subtitleModuleMap =
    subtitleExportsMap.size > 0
      ? new Map([...subtitleExportsMap.keys()].map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id]))
      : null;

  const bindings = new Map([...coreExportsMap, ...sharedExports, ...subtitleExportsMap]);
  const groups = bridge => getGroupBuildEntries(coreModuleMap, sharedModuleMap, subtitleExportsMap, subtitleModuleMap, bindings, bridge);
  const bridge = await settingsAppBridge(groups());
  const specs = [
    { options: getResidentOptions(Boolean(coreModuleMap), Boolean(sharedModuleMap), Boolean(subtitleModuleMap)) },
    ...(coreModuleMap ? [{ groupName: "g-core", ...getCoreGroupOptions(coreExportsMap, coreModuleMap) }] : []),
    ...groups(bridge),
    { groupName: "g-shared-ai", ...executionGroupOptions(execution) },
    ...(sharedModuleMap
      ? [{ groupName: "g-shared", ...getSharedGroupOptions(sharedExports, sharedModuleMap, coreModuleMap, execution) }]
      : []),
    ...(targetPlatform !== "firefox" ? [{ options: workletOptions }] : []),
  ];
  const jobs = specs.map(({ options }) => options.format === "iife" ? withDynamicRewrite(options) : options);
  const contexts = watchMode ? await Promise.all(jobs.map((job) => context(job))) : [];
  const results = await Promise.all(
    jobs.map((job, index) => watchMode ? contexts[index].rebuild() : build(job))
  );
  const groupResults = {};
  for (const [index, { groupName, outfile }] of specs.entries()) {
    if (!groupName) continue;
    groupResults[groupName] = { outfile, bytes: sizeInBytes(outfile), metafile: results[index].metafile };
  }
  await Promise.all([assertStaticSeedGuards(groupResults), assertResidentRtExportsComplete()]);
  if (!selfCheck(groupResults)) {
    process.exit(1);
  }
  printReport(groupResults);
  return contexts;
}

function collectActualBundleInputs(metafile) {
  const result = new Set();
  for (const [outFile, outMeta] of Object.entries(metafile?.outputs || {})) {
    if (!outFile.endsWith(".js") || !outMeta?.inputs) continue;
    for (const [inp, info] of Object.entries(outMeta.inputs)) {
      if (!info || Number(info.bytesInOutput || 0) <= 0) continue;
      const moduleId = metaInputToModuleId(inp);
      if (moduleId) {
        result.add(moduleId);
      }
    }
  }
  return result;
}

async function expandCoreAndSharedByActualBundles(closure, initialCoreExportsMap) {
  const excludeSet = new Set([
    ...RESIDENT_RT_EXPORTS.map((item) => item.id),
    ...DUAL_INSTANCE_ALLOWLIST.map((item) => item.source),
  ]);
  const coreSet = new Set(closure.coreModules);
  const sharedSet = new Set(closure.sharedModules);
  let coreExportsMap = initialCoreExportsMap;

  if (coreSet.size > 0) {
    const initCoreMap = new Map(
      [...coreSet].map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id])
    );
    const coreProbe = await build({
      ...getCoreGroupOptions(coreExportsMap, initCoreMap).options,
      write: false,
    });
    const actualCoreInputs = collectActualBundleInputs(coreProbe.metafile);
    let addedCore = false;
    for (const id of actualCoreInputs) {
      if (
        !workspaceOwner(id) ||
        coreSet.has(id) ||
        sharedSet.has(id) ||
        excludeSet.has(id) ||
        isCoreForbiddenModule(id)
      ) {
        continue;
      }
      if (
        closure.appSet.has(id) ||
        closure.buttonsSet.has(id) ||
        closure.subtitleSet.has(id) ||
        closure.pageSet.has(id) ||
        closure.liveSet.has(id)
      ) {
        coreSet.add(id);
        addedCore = true;
      }
    }
    if (addedCore) {
      coreExportsMap = computeCoreExportsMap({
        ...closure,
        coreModules: [...coreSet].sort(),
      });
    }
  }

  const coreModules = [...coreSet].sort();

  let previousSize = 0;
  while (sharedSet.size > previousSize) {
    previousSize = sharedSet.size;
    const nextCoreMap =
      coreModules.length > 0
        ? new Map(coreModules.map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id]))
        : null;
    const initSharedMap = new Map(
      [...sharedSet].map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id])
    );
    const sharedProbe = await build({
      ...getSharedGroupOptions(sharedExportsFor(closure, sharedSet), initSharedMap, nextCoreMap).options,
      write: false,
    });
    const actualSharedInputs = collectActualBundleInputs(sharedProbe.metafile);
    for (const id of actualSharedInputs) {
      if (
        !workspaceOwner(id) ||
        coreSet.has(id) ||
        sharedSet.has(id) ||
        excludeSet.has(id)
      ) {
        continue;
      }
      if (closure.appSet.has(id) || closure.pageSet.has(id) || closure.liveSet.has(id)) {
        sharedSet.add(id);
      }
    }
  }

  return {
    coreModules,
    sharedModules: [...sharedSet].sort(),
    coreExportsMap,
  };
}

async function buildContent({ cleanDist } = {}) {
  await assertBuildVersions();
  if (cleanDist) cleanDist();
  else if (!watchMode) cleanPreviousOutput();
  cleanLegacyOutput();
  fs.mkdirSync(chunksDir, { recursive: true });

  const closure = await computeCurrentCoreAndShared();
  const initialCoreExportsMap = computeCoreExportsMap(closure);
  const { coreModules, sharedModules, coreExportsMap } =
    await expandCoreAndSharedByActualBundles(closure, initialCoreExportsMap);
  const sharedExports = sharedExportsFor(closure, sharedModules);
  const subtitleExportsMap = computeSubtitleOverlapExports({
    ...closure,
    coreModules,
    sharedModules,
  });

  const coreCacheFile = path.join(__dirname, "..", "node_modules", ".b2-core-modules.json");
  const sharedCacheFile = path.join(__dirname, "..", "node_modules", ".b2-shared-modules.json");
  const subtitleCacheFile = path.join(__dirname, "..", "node_modules", ".b2-subtitle-modules.json");
  fs.mkdirSync(path.dirname(sharedCacheFile), { recursive: true });
  fs.writeFileSync(coreCacheFile, JSON.stringify(coreModules), "utf8");
  fs.writeFileSync(sharedCacheFile, JSON.stringify([...sharedExports.keys()].sort()), "utf8");
  fs.writeFileSync(subtitleCacheFile, JSON.stringify([...subtitleExportsMap.keys()].sort()), "utf8");

  const execution = await executionExports(closure, coreModules, sharedExports);
  const contexts = await buildBundles(coreModules, coreExportsMap, sharedExports, subtitleExportsMap, execution);
  return { contexts, pagePlugin: executionPlugin(execution, true) };
}

async function main() {
  const { contexts } = await buildContent();
  await Promise.all(contexts.map((ctx) => ctx.watch()));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  watchMode,
  sourcemap,
  buildContent,
  createDynamicGroupBridgePlugin,
  findContentReadableStreamViolations,
  RESIDENT_RT_EXPORTS,
  SHARED_PAGE_ENTRIES,
  ALL_GROUPS,
  registryKey,
  rewriteDynamicImportsInJs,
};
