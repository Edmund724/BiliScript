const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { build, buildSync, context } = require("esbuild");
const {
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
const enforceSizeBudget = shouldEnforceSizeBudget(process.argv, process.env);

const extensionDir = path.join(__dirname, "..", "apps", "extension");
const extensionRoot = path.join(extensionDir, "src");
const extensionPublicRoot = path.join(extensionDir, "public");
const coreSrcRoot = path.join(__dirname, "..", "packages", "core", "src");
const vendorMermaidSlimScript = path.join(__dirname, "vendor-mermaid-slim.mjs");
const slimMermaidEntry = path.join(
  __dirname,
  "..",
  "node_modules",
  "mermaid",
  "dist",
  "mermaid.biliscript.mjs"
);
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
    id: "@biliscript/reader/core/state.ts",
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
      ...(targetPlatform !== "firefox" ? ["reader/side-panel-tab-bridge.ts"] : []),
      "reader/presentation.ts",
      "reader/index.ts",
      "reader/overview-coordinator.ts",
      "@biliscript/reader/ui/confirm-dialog.ts",
      "bilibili/gateway.ts",
      "asr/active-fallback.ts",
      "asr/asr-trigger.ts",
      "asr/pipeline.ts",
      "asr/fallback.ts",
      "ai/subtitle-translate.ts",
      "reader/chat-tab.ts",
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
      "ui/settings-panel.ts",
      "ui/provider-editor.ts",
      "@biliscript/core/ai/model-catalog.ts",
    ],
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

const manifestPath = path.join(extensionPublicRoot, "manifest.json");
const versionTsPath = path.join(coreSrcRoot, "settings", "version.ts");

const manifestVersion = JSON.parse(fs.readFileSync(manifestPath, "utf8")).version;
const versionTsText = fs.readFileSync(versionTsPath, "utf8");
const versionTsMatch = /export const BILISCRIPT_VERSION = "([^"]+)"/.exec(versionTsText);
const versionTsVersion = versionTsMatch ? versionTsMatch[1] : null;

if (!versionTsVersion || versionTsVersion !== manifestVersion) {
  console.error(
    `Version mismatch: ${manifestPath} has "version": ${manifestVersion}, ` +
      `but ${versionTsPath} declares BILISCRIPT_VERSION = ${versionTsVersion ?? "(unparseable)"}`
  );
  process.exit(1);
}

if (targetPlatform === "chromium") {
  const manifestMinimumChromeVersion = JSON.parse(fs.readFileSync(manifestPath, "utf8")).minimum_chrome_version;
  const buildTargetChromeVersion = esbuildTarget.replace(/^chrome/, "");
  if (manifestMinimumChromeVersion !== buildTargetChromeVersion) {
    console.error(
      `Minimum-Chrome mismatch: ${manifestPath} has "minimum_chrome_version": ${manifestMinimumChromeVersion}, ` +
        `but BUILD_TARGET (${esbuildTarget}) implies ${buildTargetChromeVersion}`
    );
    process.exit(1);
  }
}

const localImportGuard = createLocalImportGuard(extensionRoot, workspaceSourceRoots);

const mermaidPackageFile = /(?:[\\/]node_modules[\\/]mermaid[\\/]|[\\/]mermaid@[^\\/]+[\\/]node_modules[\\/]mermaid[\\/])/;
const lodashEsPackageFile = /(?:[\\/]node_modules[\\/]lodash-es[\\/]|[\\/]lodash-es@[^\\/]+[\\/]node_modules[\\/]lodash-es[\\/])/;
const mermaidSlimAlias = {
  name: "mermaid-slim-round-b-only",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^marked$/ }, (args) => {
      if (!mermaidPackageFile.test(args.importer)) return undefined;
      return { path: path.join(__dirname, "..", "scripts", "vendor-marked-stub.mjs") };
    });
    buildApi.onResolve({ filter: /^d3$/ }, (args) => {
      if (!mermaidPackageFile.test(args.importer)) return undefined;
      return { path: path.join(__dirname, "..", "scripts", "vendor-d3-slim.mjs") };
    });
    buildApi.onResolve({ filter: /^mermaid$/ }, (args) => {
      const importer = path.resolve(args.importer);
      const mermaidRenderSource = moduleIdToAbsPath("@biliscript/reader/ui/mermaid-render.ts", extensionRoot);
      if (args.path !== "mermaid" || importer !== mermaidRenderSource) return undefined;
      return { path: fs.realpathSync(slimMermaidEntry) };
    });
    buildApi.onResolve({ filter: /^@iconify\/utils$/ }, () => ({
      path: path.join(__dirname, "..", "scripts", "vendor-iconify-stub.mjs"),
    }));
    buildApi.onResolve({ filter: /^\.\/_root\.js$/ }, (args) => {
      if (!lodashEsPackageFile.test(args.importer)) return undefined;
      return { path: path.join(__dirname, "..", "scripts", "vendor-lodash-root-stub.mjs") };
    });
  },
};

const liveCompanionSessionSource = path.join(extensionRoot, "live", "live-companion-session.ts");
const liveCompanionFirefoxStubSource = path.join(extensionRoot, "live", "live-companion-firefox-stub.ts");
const videoPipSubtitleTrackSource = path.join(extensionRoot, "live", "video-pip-subtitle-track.ts");
const videoPipSubtitleTrackFirefoxStubSource = path.join(
  extensionRoot,
  "live",
  "video-pip-subtitle-track-firefox-stub.ts"
);
const firefoxOfflineAsrStubSources = new Set([
  path.join(extensionRoot, "reader", "offline-asr-banner.ts"),
  path.join(extensionRoot, "ui", "offline-asr-model-panel.ts"),
  path.join(extensionRoot, "asr", "offline-model-registry.ts"),
  path.join(extensionRoot, "asr", "offline-model-protocol.ts"),
]);
const firefoxLiveCompanionStubPlugin = {
  name: "firefox-live-companion-stub",
  setup(buildApi) {
    buildApi.onResolve(
      { filter: /live-companion-session|video-pip-subtitle-track|offline-asr-banner|offline-asr-model-panel|offline-model-registry|offline-model-protocol/ },
      (args) => {
        const resolved = path.resolve(args.resolveDir, args.path);
        const candidates = [resolved];
        if (resolved.endsWith(".js")) candidates.push(resolved.slice(0, -3) + ".ts");
        else if (!resolved.endsWith(".ts")) candidates.push(resolved + ".ts");
        if (candidates.includes(liveCompanionSessionSource)) {
          return { path: liveCompanionFirefoxStubSource };
        }
        if (candidates.includes(videoPipSubtitleTrackSource)) {
          return { path: videoPipSubtitleTrackFirefoxStubSource };
        }
        const matchedOffline = candidates.find((candidate) =>
          firefoxOfflineAsrStubSources.has(candidate)
        );
        if (matchedOffline) {
          return { path: matchedOffline, namespace: "firefox-offline-asr-noop", sideEffects: false };
        }
        return undefined;
      }
    );
    buildApi.onLoad({ filter: /.*/, namespace: "firefox-offline-asr-noop" }, () => ({
      contents: "module.exports = {};",
      loader: "js",
    }));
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
    return undefined;
  }
  return {
    name: `b2-bridge-${currentGroupName}`,
    setup(buildApi) {
      buildApi.onResolve({ filter: /^__b2_module__\// }, (args) => ({
        path: moduleIdToAbsPath(args.path.slice("__b2_module__/".length), extensionRoot),
      }));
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
      buildApi.onLoad({ filter: /.*/, namespace: "b2-core-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_CORE__[${JSON.stringify(args.path)}];`,
        loader: "js",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-shared-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_SHARED__[${JSON.stringify(args.path)}];`,
        loader: "js",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-subtitle-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_SUBTITLE__[${JSON.stringify(args.path)}];`,
        loader: "js",
      }));
    },
  };
}

function rewriteDynamicImportsInJs(code) {
  return code.replace(/import\("(__B2_[^"]+)"\)/g, (_, token) => {
    if (token.startsWith("__B2_SUBTITLE__/")) {
      const id = token.slice("__B2_SUBTITLE__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_SUBTITLE__[${JSON.stringify(id)}])`;
    }
    if (token.startsWith("__B2_CORE__/")) {
      const id = token.slice("__B2_CORE__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_CORE__[${JSON.stringify(id)}])`;
    }
    if (token.startsWith("__B2_SHARED__/")) {
      const id = token.slice("__B2_SHARED__/".length);
      return `Promise.resolve(globalThis.__BILISCRIPT_SHARED__[${JSON.stringify(id)}])`;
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

async function buildClassicWithDynamicRewrite(buildOptions) {
  const result = await build({ ...buildOptions, write: false });
  writeRewrittenOutputFiles(result.outputFiles);
  return result;
}

function createWatchDynamicRewriteOptions(buildOptions) {
  return {
    ...buildOptions,
    write: false,
    plugins: [
      ...(buildOptions.plugins || []),
      {
        name: "b2-watch-dynamic-rewrite",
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
  cleanLegacyOutput();
  for (const stale of [residentOutfile, residentOutfile + ".map"]) {
    fs.rmSync(stale, { force: true });
  }
  fs.rmSync(chunksDir, { recursive: true, force: true });
  fs.mkdirSync(chunksDir, { recursive: true });
}

function syntaxCheck(file) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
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
  { source: "@biliscript/reader/core/state.ts", mutable: true },
  { source: "reader/lazy-reader.ts", mutable: true },
  { source: "reader/reader-bus.ts", mutable: true },
  { source: "reader/page-state.ts", mutable: false },
  { source: "@biliscript/reader/shared/active-host.ts", mutable: true },
  { source: "shared/content-event-bus.ts", mutable: true, chromiumOnly: true },
  { source: "@biliscript/reader/shared/lazy-import.ts", mutable: true },
  { source: "@biliscript/core/shared/logging.ts", mutable: true },
  { source: "shared/messaging.ts", mutable: true },
  { source: "shared/style-injector.ts", mutable: true },
  { source: "shared/watch-storage-keys.ts", mutable: true, chromiumOnly: true },
  { source: "shared/runtime-capabilities.ts", mutable: false },
  { source: "bilibili/video-id-shared.ts", mutable: false },
  { source: "@biliscript/core/bilibili/video-id-shared.ts", mutable: false },
  { source: "@biliscript/core/settings/defaults.ts", mutable: false },
  { source: "@biliscript/core/settings/version.ts", mutable: false },
  { source: "core/runtime.ts", mutable: false },
  { source: "reader/presentation-fields.ts", mutable: false },
  { source: "@biliscript/core/shared/brand.ts", mutable: false },
  { source: "@biliscript/core/shared/error-helpers.ts", mutable: false },
  { source: "@biliscript/reader/shared/site.ts", mutable: false },
  { source: "@biliscript/core/shared/site.ts", mutable: false },
  { source: "@biliscript/core/shared/typed-event-bus.ts", mutable: false },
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

const MERMAID_STUB_SOURCES = ["vendor-marked-stub.mjs", "vendor-d3-slim.mjs"];

function assertMermaidStubsApplied() {
  const mapFile = path.join(chunksDir, "g-mermaid.iife.js.map");
  if (!fs.existsSync(mapFile)) {
    console.error("Self-check failed: 缺少 g-mermaid.iife.js.map");
    process.exitCode = 1;
    return false;
  }
  const sources = JSON.parse(fs.readFileSync(mapFile, "utf8")).sources ?? [];
  const basename = (source) => source.split(/[\\/]/).pop() ?? source;
  for (const stub of MERMAID_STUB_SOURCES) {
    if (!sources.some((source) => basename(source) === stub)) {
      console.error(
        `Self-check failed: g-mermaid 闭包未包含体积替身 ${stub}——marked/d3 alias 可能已失效`
      );
      process.exitCode = 1;
      return false;
    }
  }
  for (const source of sources) {
    if (/[\\/]marked[\\/]/.test(source) || /[\\/]node_modules[\\/]d3[\\/]/.test(source)) {
      console.error(
        `Self-check failed: g-mermaid sourcemap 含 umbrella 依赖 ${source}——marked/d3 体积替身被绕过`
      );
      process.exitCode = 1;
      return false;
    }
  }
  return true;
}

function assertLodashRootStubApplied() {
  const chunkMaps = fs.existsSync(chunksDir)
    ? fs.readdirSync(chunksDir).filter((file) => file.endsWith(".iife.js.map")).sort()
    : [];
  const basename = (source) => source.split(/[\\/]/).pop() ?? source;
  let foundStub = false;
  for (const mapFile of chunkMaps) {
    const mapJson = JSON.parse(fs.readFileSync(path.join(chunksDir, mapFile), "utf8"));
    for (const source of mapJson.sources ?? []) {
      if (basename(source) === "vendor-lodash-root-stub.mjs") {
        foundStub = true;
      }
      if (/[\\/]lodash-es[\\/]_root\.js$/.test(source)) {
        console.error(
          `Self-check failed: ${mapFile} sourcemap 含 ${source}——lodash-es _root.js alias 失效`
        );
        process.exitCode = 1;
        return false;
      }
    }
  }
  if (!foundStub) {
    console.error(
      "Self-check failed: chunks/ sourcemap 未包含 vendor-lodash-root-stub.mjs——lodash-es _root.js alias 未生效"
    );
    process.exitCode = 1;
    return false;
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
  "reader/quote-share-export.ts",
  "reader/quote-share-modal.ts",
].flatMap((id) => [id, READER_PACKAGE_PREFIX + id]);

const PLAYER_AI_FORBIDDEN_INPUTS = [
  "live/player-interpret.ts",
  "subtitle/cache.ts",
  "ai/l0-bm25.ts",
  "@biliscript/core/ai/l0-bm25.ts",
];

async function assertStaticSeedGuards(groupResults) {
  const probePlugins = [
    localImportGuard,
    mermaidSlimAlias,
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

function assertResidentRtExportsComplete() {
  for (const item of RESIDENT_RT_EXPORTS) {
    const res = buildSync({
      entryPoints: [moduleIdToAbsPath(item.id, extensionRoot)],
      bundle: false,
      write: false,
      format: "esm",
      metafile: true,
    });
    const out = Object.values(res.metafile.outputs)[0];
    const actualExports = (out && out.exports) || [];
    const declared = new Set(item.names);
    const missing = actualExports.filter((name) => !declared.has(name));
    if (missing.length > 0) {
      console.error(
        `Self-check failed: RESIDENT_RT_EXPORTS["${item.id}"] 漏列导出：${missing.join(", ")}`
      );
      process.exitCode = 1;
      return false;
    }
  }
  return true;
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
  if (!assertResidentRtExportsComplete()) {
    return false;
  }
  syntaxCheck(residentOutfile);
  for (const gInfo of Object.values(groupResults)) {
    syntaxCheck(gInfo.outfile);
  }
  const residentText = fs.readFileSync(residentOutfile, "utf8");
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
    !assertLodashRootStubApplied() ||
    !assertFirefoxLivePruned() ||
    !assertCoreGuard(groupResults) ||
    !assertCrossGroupDuplicateGuard(groupResults)
  ) {
    return false;
  }
  return (
    assertSharedSlotsInBothRegions() &&
    assertMermaidStubsApplied() &&
    assertDualInstanceAllowlist()
  );
}

const MAX_CORE_BYTES = targetPlatform === "firefox" ? 133000 : 167000;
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

async function computeCurrentCoreAndShared() {
  const excludeSet = new Set(RESIDENT_RT_EXPORTS.map((item) => item.id));
  return await computeCoreAndSharedModules({
    buttonsEntries: ACTIVE_GROUPS["g-buttons"].entries,
    subtitleEntries: ACTIVE_GROUPS["g-subtitle"].entries,
    appEntries: ACTIVE_GROUPS["g-app"].entries,
    liveEntries: ALL_GROUPS["g-live-room"].entries,
    onboardingEntries: ["entry/onboarding-entry.ts"],
    excludeModules: excludeSet,
    extensionRoot,
    targetPlatform,
    esbuildTarget,
    targetDefine,
    plugins: [
      localImportGuard,
      ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
    ],
  });
}

function computeCoreExportsMap({ coreModules, buttonsSet, subtitleSet, appSet, onbSet, liveSet }) {
  const coreSet = new Set(coreModules);
  const allConsumerFiles = new Set([
    ...buttonsSet,
    ...subtitleSet,
    ...appSet,
    ...onbSet,
    ...liveSet,
    "entry/onboarding-entry.ts",
    ...(targetPlatform !== "firefox" ? ["entry/side-panel-entry.ts"] : []),
  ]);
  const consumerFiles = [...allConsumerFiles].filter((m) => !coreSet.has(m));
  const exportsMap = collectNamedImportsForTargets({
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

async function computeSubtitleOverlapExports({ coreModules, sharedModules, subtitleSet, appSet }) {
  const excludeSet = new Set([
    ...RESIDENT_RT_EXPORTS.map((item) => item.id),
    ...DUAL_INSTANCE_ALLOWLIST.map((item) => item.source),
    ...coreModules,
    ...sharedModules,
  ]);
  const candidateTargets = new Set([...subtitleSet].filter((m) => appSet.has(m) && !excludeSet.has(m)));
  const appConsumers = [...appSet].filter((m) => !subtitleSet.has(m));
  return collectNamedImportsForTargets({
    consumerFiles: appConsumers,
    targetSet: candidateTargets,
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
    sourcemap: true,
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
      assignLines.push(`reg[${JSON.stringify(rel)}] = _${varPrefix}Mod${idx};`);
    } else {
      const list = [...syms].sort();
      const aliases = list.map((s, j) => `${s} as _${varPrefix}Sym${idx}_${j}`).join(", ");
      const props = list.map((s, j) => `${JSON.stringify(s)}: _${varPrefix}Sym${idx}_${j}`).join(", ");
      importLines.push(`import { ${aliases} } from ${JSON.stringify(importSpec)};`);
      assignLines.push(`reg[${JSON.stringify(rel)}] = { ${props} };`);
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
      sourcemap: true,
      metafile: true,
      target: esbuildTarget,
      define: targetDefine,
      plugins: [
        localImportGuard,
        mermaidSlimAlias,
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

function getSharedGroupOptions(sharedModules, sharedModuleMap, coreModuleMap) {
  const outfile = path.join(chunksDir, "g-shared.iife.js");
  const entryCode = `
if (!globalThis.__BILISCRIPT_SHARED_READY__) {
  globalThis.__BILISCRIPT_SHARED_READY__ = true;
  const sh = (globalThis.__BILISCRIPT_SHARED__ = globalThis.__BILISCRIPT_SHARED__ || {});
  ${sharedModules.map((rel) => {
    const importSpec = workspaceOwner(rel) ? `__b2_module__/${rel}` : `./${rel}`;
    return `sh[${JSON.stringify(rel)}] = require(${JSON.stringify(importSpec)});`;
  }).join("\n  ")}
}
`;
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
      sourcemap: true,
      metafile: true,
      target: esbuildTarget,
      define: targetDefine,
      plugins: [
        localImportGuard,
        mermaidSlimAlias,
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

function getGroupBuildEntries(coreModuleMap, sharedModuleMap, subtitleExportsMap, subtitleModuleMap) {
  const coreGroupActive = Boolean(coreModuleMap);
  const sharedGroupActive = Boolean(sharedModuleMap);
  const subtitleGroupActive = Boolean(subtitleModuleMap);
  const specs = [];
  for (const [groupName, cfg] of Object.entries(ACTIVE_GROUPS)) {
    const outfile = path.join(chunksDir, `${groupName}.iife.js`);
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
${cfg.entries
  .map((rel) => {
    const reqSpec = workspaceOwner(rel) ? rel.replace(/\.ts$/, "") : `./${rel}`;
    return `if (!fac[${JSON.stringify(rel)}]) fac[${JSON.stringify(rel)}] = () => require(${JSON.stringify(reqSpec)});`;
  })
  .join("\n")}
${subtitleExportsSnippet}`;
    const useCore = coreGroupActive;
    const useShared = Boolean(sharedModuleMap && (groupName === "g-app" || groupName === "g-live-room"));
    const useSubtitle = Boolean(subtitleModuleMap && groupName === "g-app");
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
        charset: "utf8",
        sourcemap: true,
        metafile: true,
        target: esbuildTarget,
        define: targetDefine,
        plugins: [
          localImportGuard,
          mermaidSlimAlias,
          ...(targetPlatform === "firefox" ? [firefoxLiveCompanionStubPlugin] : []),
          createDynamicGroupBridgePlugin(groupName, {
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
  sourcemap: true,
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

  const MAX_RESIDENT_BYTES = targetPlatform === "firefox" ? 57344 : 61440;
  if (residentBytes > MAX_RESIDENT_BYTES) {
    const msg = `build-content.js: Content 常驻体积超限！当前 ${residentBytes} B > 预算上限 ${MAX_RESIDENT_BYTES} B`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
}

async function runOnce(coreModules, coreExportsMap, sharedModules, subtitleExportsMap) {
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

  await buildClassicWithDynamicRewrite(
    getResidentOptions(Boolean(coreModuleMap), Boolean(sharedModuleMap), Boolean(subtitleModuleMap))
  );
  const groupSpecs = getGroupBuildEntries(
    coreModuleMap,
    sharedModuleMap,
    subtitleExportsMap,
    subtitleModuleMap
  );
  const groupResults = {};
  if (coreModules.length > 0) {
    const coreSpec = getCoreGroupOptions(coreExportsMap, coreModuleMap);
    const coreBuildRes = await buildClassicWithDynamicRewrite(coreSpec.options);
    groupResults["g-core"] = {
      outfile: coreSpec.outfile,
      bytes: sizeInBytes(coreSpec.outfile),
      metafile: coreBuildRes.metafile,
    };
  }
  for (const spec of groupSpecs) {
    const res = await buildClassicWithDynamicRewrite(spec.options);
    groupResults[spec.groupName] = {
      outfile: spec.outfile,
      bytes: sizeInBytes(spec.outfile),
      metafile: res.metafile,
    };
  }
  if (sharedModules.length > 0) {
    const sharedSpec = getSharedGroupOptions(sharedModules, sharedModuleMap, coreModuleMap);
    const sharedBuildRes = await buildClassicWithDynamicRewrite(sharedSpec.options);
    groupResults["g-shared"] = {
      outfile: sharedSpec.outfile,
      bytes: sizeInBytes(sharedSpec.outfile),
      metafile: sharedBuildRes.metafile,
    };
  }
  if (targetPlatform !== "firefox") {
    await build(workletOptions);
  }
  await assertStaticSeedGuards(groupResults);
  if (!selfCheck(groupResults)) {
    process.exit(1);
  }
  printReport(groupResults);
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
        closure.onbSet.has(id) ||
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

  if (sharedSet.size > 0) {
    const nextCoreMap =
      coreModules.length > 0
        ? new Map(coreModules.map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id]))
        : null;
    const initSharedMap = new Map(
      [...sharedSet].map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id])
    );
    const sharedProbe = await build({
      ...getSharedGroupOptions([...sharedSet].sort(), initSharedMap, nextCoreMap).options,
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
      if (closure.appSet.has(id) || closure.onbSet.has(id) || closure.liveSet.has(id)) {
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

async function main() {
  execFileSync(process.execPath, [vendorMermaidSlimScript], { stdio: "inherit" });
  if (watchMode) {
    cleanLegacyOutput();
    fs.mkdirSync(chunksDir, { recursive: true });
  } else {
    cleanPreviousOutput();
  }

  const closure = await computeCurrentCoreAndShared();
  const initialCoreExportsMap = computeCoreExportsMap(closure);
  const { coreModules, sharedModules, coreExportsMap } =
    await expandCoreAndSharedByActualBundles(closure, initialCoreExportsMap);
  const subtitleExportsMap = await computeSubtitleOverlapExports({
    ...closure,
    coreModules,
    sharedModules,
  });

  const coreCacheFile = path.join(__dirname, "..", "node_modules", ".b2-core-modules.json");
  const sharedCacheFile = path.join(__dirname, "..", "node_modules", ".b2-shared-modules.json");
  const subtitleCacheFile = path.join(__dirname, "..", "node_modules", ".b2-subtitle-modules.json");
  fs.mkdirSync(path.dirname(sharedCacheFile), { recursive: true });
  fs.writeFileSync(coreCacheFile, JSON.stringify(coreModules), "utf8");
  fs.writeFileSync(sharedCacheFile, JSON.stringify(sharedModules), "utf8");
  fs.writeFileSync(subtitleCacheFile, JSON.stringify([...subtitleExportsMap.keys()].sort()), "utf8");

  if (!watchMode) {
    await runOnce(coreModules, coreExportsMap, sharedModules, subtitleExportsMap);
    return;
  }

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
  const watchSpecs = [
    {
      name: "resident",
      options: createWatchDynamicRewriteOptions(
        getResidentOptions(Boolean(coreModuleMap), Boolean(sharedModuleMap), Boolean(subtitleModuleMap))
      ),
    },
    ...(coreModules.length > 0
      ? [{ name: "g-core", options: createWatchDynamicRewriteOptions(getCoreGroupOptions(coreExportsMap, coreModuleMap).options) }]
      : []),
    ...getGroupBuildEntries(coreModuleMap, sharedModuleMap, subtitleExportsMap, subtitleModuleMap).map((s) => ({
      name: s.groupName,
      options: createWatchDynamicRewriteOptions(s.options),
    })),
    ...(sharedModules.length > 0
      ? [{ name: "g-shared", options: createWatchDynamicRewriteOptions(getSharedGroupOptions(sharedModules, sharedModuleMap, coreModuleMap).options) }]
      : []),
    ...(targetPlatform !== "firefox" ? [{ name: "worklet", options: workletOptions }] : []),
  ];
  const ctxs = await Promise.all(watchSpecs.map((item) => context(item.options)));
  await Promise.all(ctxs.map((ctx) => ctx.watch()));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  findContentReadableStreamViolations,
  RESIDENT_RT_EXPORTS,
  ALL_GROUPS,
  rewriteDynamicImportsInJs,
};
