const fs = require("fs");
const path = require("path");
const { Script } = require("node:vm");
const { build, context, transform } = require("esbuild");
const {
  createLocalImportGuard,
  sourcesFromMap,
  findForbiddenInputs,
  resolveTargetPlatform,
  getEsbuildTarget,
  getTargetDefine,
  getDistDirName,
  shouldEnforceSizeBudget,
} = require("./build-guards.js");
const { moduleIdToAbsPath, workspaceOwner, workspaceSourceRoots } = require("./b2-shared-closure.js");
const {
  buildContent,
  watchMode,
  sourcemap,
  createDynamicGroupBridgePlugin,
  RESIDENT_RT_EXPORTS,
  SHARED_PAGE_ENTRIES,
  ALL_GROUPS,
  registryKey,
  rewriteDynamicImportsInJs,
} = require("./build-content.js");
const { deriveFirefoxManifest, loadExtensionPresets } = require("./firefox-manifest.js");

const targetPlatform = resolveTargetPlatform(process.argv);
const esbuildTarget = getEsbuildTarget(targetPlatform);
const targetDefine = getTargetDefine(targetPlatform);
const distDirName = getDistDirName(targetPlatform);

const enforceSizeBudget = shouldEnforceSizeBudget(process.argv, process.env);

const root = path.join(__dirname, "..");

const extensionDir = path.join(root, "apps", "extension");
const extensionRoot = path.join(extensionDir, "src");
const extensionPublicRoot = path.join(extensionDir, "public");
const coreSrcRoot = path.join(root, "packages", "core", "src");
const distDir = path.join(root, distDirName);

const cssEntries = [path.join(extensionRoot, "entry/styles"), path.join(root, "packages/reader/src/styles")]
  .flatMap((dir) => fs.readdirSync(dir)
    .filter((name) => name.endsWith(".css"))
    .sort()
    .map((name) => ({ in: path.join(dir, name), out: `entry/styles/${path.basename(name, ".css")}` })));

const copyFiles = [
  "manifest.json",
  "onboarding.html",
  "entry/offscreen.html",
  "entry/permission-grant.html",
  "entry/credential-transfer.html",
  "entry/feedback.html",
  "side-panel.html",
  "workbench.html",
  "table-viewer.html",
  ...(targetPlatform === "firefox" ? [] : ["entry/widget-sandbox.html"]),
  "entry/theme-init.js",
];

const copyDirs = ["icons", "assets", "_locales"];

const BACKGROUND_JS_MAX_KB = 512;
const ORT_DIST_DIR = path.join(extensionDir, "node_modules", "onnxruntime-web", "dist");
const ORT_ASSETS = new Map([
  ["ort.wasm.bundle.min.mjs", ORT_DIST_DIR],
  ["ort-wasm-simd-threaded.wasm", ORT_DIST_DIR],
  ["ort-wasm-simd-threaded.mjs", ORT_DIST_DIR],
  ["silero_vad.onnx", path.join(root, "vendor")],
  ["silero_vad.LICENSE.md", path.join(root, "vendor")],
  ["onnxruntime-web.THIRD_PARTY_NOTICES.txt", path.join(root, "vendor")],
]);
const ORT_WASM_MAX_BYTES = 18000000;

const localImportGuard = createLocalImportGuard(extensionRoot, workspaceSourceRoots);

function cleanDist() {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
}

const watchRebuildLog = {
  name: "watch-rebuild-log",
  setup(buildApi) {
    let first = true;
    buildApi.onEnd((result) => {
      if (first) {
        first = false;
        return;
      }
      if (result.errors.length > 0) return;
      console.log(`[watch] dist rebuilt at ${new Date().toLocaleTimeString()}`);
    });
  },
};

function writeTargetManifest() {
  const src = path.join(extensionPublicRoot, "manifest.json");
  if (!fs.existsSync(src)) {
    console.error("build.js: missing expected file: apps/extension/public/manifest.json");
    process.exit(1);
  }
  const dest = path.join(distDir, "manifest.json");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (targetPlatform === "firefox") {
    const chromiumManifest = JSON.parse(fs.readFileSync(src, "utf8"));
    const presetsData = loadExtensionPresets(path.join(coreSrcRoot, "settings", "presets.ts"));
    const firefoxManifest = deriveFirefoxManifest(chromiumManifest, presetsData);
    fs.writeFileSync(dest, JSON.stringify(firefoxManifest, null, 2) + "\n", "utf8");
  } else {
    fs.copyFileSync(src, dest);
  }
}

function copyOrtWasmAssets() {
  const destDir = path.join(distDir, "entry", "ort");
  fs.mkdirSync(destDir, { recursive: true });
  for (const [filename, sourceDir] of ORT_ASSETS) {
    const src = path.join(sourceDir, filename);
    if (!fs.existsSync(src)) {
      console.error(`build.js: missing offline speech asset: ${src}`);
      process.exit(1);
    }
    fs.copyFileSync(src, path.join(destDir, filename));
  }
}

function copyStaticAssets(sandboxTokensMod) {
  for (const rel of copyFiles) {
    if (rel === "manifest.json") {
      writeTargetManifest();
      continue;
    }
    const src = path.join(extensionPublicRoot, rel);
    if (!fs.existsSync(src)) {
      console.error(`build.js: missing expected file: apps/extension/public/${rel}`);
      process.exit(1);
    }
    const dest = path.join(distDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (rel === "entry/widget-sandbox.html") {
      const templateHtml = fs.readFileSync(src, "utf8");
      fs.writeFileSync(dest, sandboxTokensMod.injectWidgetSandboxTokens(templateHtml, root), "utf8");
      continue;
    }
    if (rel.endsWith(".html")) {
      const html = fs.readFileSync(src, "utf8");
      fs.writeFileSync(dest, html.replace(/^[ \t]+/gm, ""), "utf8");
      continue;
    }
    fs.copyFileSync(src, dest);
  }
  for (const dir of copyDirs) {
    const src = path.join(extensionPublicRoot, dir);
    if (!fs.existsSync(src)) {
      console.error(`build.js: missing expected directory: apps/extension/public/${dir}`);
      process.exit(1);
    }
    fs.cpSync(src, path.join(distDir, dir), { recursive: true });
  }
  fs.cpSync(path.join(root, "packages/reader/assets/reading-font"), path.join(distDir, "assets/reading-font"), { recursive: true });
  copyOrtWasmAssets();
}

function classicContentScriptsOptions() {
  const options = {
    outdir: distDir,
    bundle: true,
    splitting: false,
    format: "iife",
    charset: "utf8",
    platform: "browser",
    minify: true,
    sourcemap,
    target: esbuildTarget,
    define: targetDefine,
    metafile: true,
    logLevel: "warning",
    plugins: [localImportGuard],
  };
  return [
    ...["extract", "crop"].map((task) => {
      const name = "BiliScriptPage" + task[0].toUpperCase() + task.slice(1);
      const entry = "general/page-" + task;
      return {
        ...options,
        entryPoints: { [entry]: path.join(extensionRoot, entry + ".ts") },
        globalName: name,
        banner: { js: "(() => {" },
        footer: { js: "return " + name + ".default;})();" },
      };
    }),
    {
      ...options,
      entryPoints: {
        "browser/page": path.join(extensionRoot, "browser/page.ts"),
        "general/page-table-viewer": path.join(extensionRoot, "general/page-table-viewer.ts"),
        "entry/youtube-sabr-sniffer.main": path.join(extensionRoot, "youtube/sabr-sniffer.main.ts"),
        "entry/youtube-sabr-worker.main": path.join(extensionRoot, "youtube/sabr-worker.main.ts"),
        "entry/live-volume-boost.iife": path.join(extensionRoot, "entry/live-volume-boost.ts"),
        "entry/space-favorites.iife": path.join(extensionRoot, "entry/space-favorites.ts"),
      },
    },
    {
      ...options,
      entryPoints: { "entry/live-caption.iife": path.join(extensionRoot, "entry/live-caption.ts") },
      plugins: [...options.plugins, createDynamicGroupBridgePlugin("live-caption", { shimResidentRt: true })],
    },
  ];
}

const FIREFOX_BACKGROUND_LIVE_STUBS = new Map([
  [
    path.join(extensionRoot, "live", "live-session-tracker.ts"),
    path.join(extensionRoot, "live", "live-session-tracker-firefox-stub.ts"),
  ],
  [
    path.join(extensionRoot, "live", "live-provider-store.ts"),
    path.join(extensionRoot, "live", "live-provider-store-firefox-stub.ts"),
  ],
]);

const firefoxLiveBackgroundStubPlugin = {
  name: "firefox-live-background-stub",
  setup(buildApi) {
    buildApi.onResolve({ filter: /(?:live-session-tracker|live-provider-store)/ }, (args) => {
      const resolved = path.resolve(args.resolveDir, args.path);
      const candidates = [resolved];
      if (resolved.endsWith(".js")) candidates.push(resolved.slice(0, -3) + ".ts");
      else if (!resolved.endsWith(".ts")) candidates.push(resolved + ".ts");
      for (const candidate of candidates) {
        const stub = FIREFOX_BACKGROUND_LIVE_STUBS.get(candidate);
        if (stub) {
          return { path: stub };
        }
      }
      return undefined;
    });
  },
};

function backgroundOptions() {
  return {
    entryPoints: [path.join(extensionRoot, "entry/background.ts")],
    outbase: extensionRoot,
    outdir: distDir,
    bundle: true,
    splitting: false,
    format: "esm",
    charset: "utf8",
    platform: "browser",
    minify: true,
    sourcemap,
    target: esbuildTarget,
    define: targetDefine,
    metafile: true,
    logLevel: "warning",
    plugins: [
      localImportGuard,
      ...(targetPlatform === "firefox" ? [firefoxLiveBackgroundStubPlugin] : []),
    ],
  };
}

function toCanonicalAbsPath(rawPath) {
  const abs = path.resolve(rawPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function createSharedPagePlugin(coreModuleMap, sharedModuleMap) {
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
  function matchSharedCandidates(candidates, kind) {
    if (kind === "dynamic-import") {
      for (const c of candidates) {
        if (coreModuleMap.has(c)) {
          return { path: `__B2_CORE__/${coreModuleMap.get(c)}`, external: true };
        }
        if (sharedModuleMap.has(c)) {
          return { path: `__B2_SHARED__/${sharedModuleMap.get(c)}`, external: true };
        }
      }
      return undefined;
    }
    for (const c of candidates) {
      if (coreModuleMap.has(c)) {
        return { path: coreModuleMap.get(c), namespace: "b2-core-sync", sideEffects: false };
      }
      if (sharedModuleMap.has(c)) {
        return { path: sharedModuleMap.get(c), namespace: "b2-shared-sync", sideEffects: false };
      }
    }
    return undefined;
  }
  return {
    name: "b2-page-shared-sync",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^\.\.?\// }, (args) =>
        matchSharedCandidates(resolveCandidates(args.resolveDir, args.path), args.kind)
      );
      buildApi.onResolve({ filter: /^@biliscript\/(?:core|reader)(?:\/|$)/ }, async (args) => {
        if (args.pluginData?.b2PageResolved) return undefined;
        const resolved = await buildApi.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          importer: args.importer,
          pluginData: { b2PageResolved: true },
        });
        if (!resolved.path) return undefined;
        return matchSharedCandidates([toCanonicalAbsPath(resolved.path)], args.kind);
      });
      buildApi.onLoad({ filter: /.*/, namespace: "b2-core-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_CORE__[${registryKey(args.path)}];`,
        loader: "js",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-shared-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_SHARED__[${registryKey(args.path)}];`,
        loader: "js",
      }));
      buildApi.onEnd((result) => {
        for (const outfile of Object.keys(result.metafile?.outputs || {})) {
          if (!outfile.endsWith(".js")) continue;
          const full = path.resolve(root, outfile);
          if (!fs.existsSync(full)) continue;
          let text = fs.readFileSync(full, "utf8");
          let changed = false;
          if (text.includes("__B2_CORE__/")) {
            text = text.replace(/import\("__B2_CORE__\/([^"]+)"\)/g, (_, id) =>
              `Promise.resolve(globalThis.__BILISCRIPT_CORE__[${registryKey(id)}])`
            );
            changed = true;
          }
          if (text.includes("__B2_SHARED__/")) {
            text = text.replace(/import\("__B2_SHARED__\/([^"]+)"\)/g, (_, id) =>
              `Promise.resolve(globalThis.__BILISCRIPT_SHARED__[${registryKey(id)}])`
            );
            changed = true;
          }
          if (changed) {
            fs.writeFileSync(full, text, "utf8");
          }
        }
      });
    },
  };
}

function readModuleCacheMap(cacheFileName) {
  const cacheFile = path.join(root, "node_modules", cacheFileName);
  const ids = fs.existsSync(cacheFile)
    ? JSON.parse(fs.readFileSync(cacheFile, "utf8"))
    : [];
  return new Map(
    ids.map((id) => [toCanonicalAbsPath(moduleIdToAbsPath(id, extensionRoot)), id])
  );
}

function sharedPageOptions() {
  const coreModuleMap = readModuleCacheMap(".b2-core-modules.json");
  const sharedModuleMap = readModuleCacheMap(".b2-shared-modules.json");
  return {
    entryPoints: SHARED_PAGE_ENTRIES.map(entry => path.join(extensionRoot, entry)),
    outbase: extensionRoot,
    outdir: distDir,
    bundle: true,
    splitting: false,
    format: "iife",
    charset: "utf8",
    platform: "browser",
    minify: true,
    sourcemap,
    target: esbuildTarget,
    define: targetDefine,
    metafile: true,
    logLevel: "warning",
    plugins: [localImportGuard, createSharedPagePlugin(coreModuleMap, sharedModuleMap)],
  };
}

function createSidePanelSharedPlugin({
  coreModuleMap,
  sharedModuleMap,
  targetToGroup,
  subtitleGroupActive,
}) {
  const coreGroupActive = coreModuleMap.size > 0;
  const sharedGroupActive = sharedModuleMap.size > 0;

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

  function matchSidePanelCandidates(candidates, kind) {
    if (kind === "dynamic-import") {
      for (const c of candidates) {
        if (coreModuleMap.has(c)) {
          return { path: `__B2_CORE__/${coreModuleMap.get(c)}`, external: true };
        }
        if (sharedModuleMap.has(c)) {
          return { path: `__B2_SHARED__/${sharedModuleMap.get(c)}`, external: true };
        }
        if (targetToGroup.has(c)) {
          const info = targetToGroup.get(c);
          if (info.group === "g-settings") throw new Error("侧栏请通过阅读器打开设置面板");
          const needsCore = coreGroupActive;
          const needsShared = sharedGroupActive && (info.group === "g-app" || info.group === "g-live-room");
          const needsSubtitle = subtitleGroupActive && info.group === "g-app";
          return {
            path: `__B2_REMOTE__/${info.group}/${needsCore ? "1" : "0"}/${needsShared ? "1" : "0"}/${needsSubtitle ? "1" : "0"}/${info.id}`,
            external: true,
          };
        }
      }
      return undefined;
    }
    for (const c of candidates) {
      if (coreModuleMap.has(c)) {
        return { path: coreModuleMap.get(c), namespace: "b2-core-sync", sideEffects: false };
      }
      if (sharedModuleMap.has(c)) {
        return { path: sharedModuleMap.get(c), namespace: "b2-shared-sync", sideEffects: false };
      }
    }
    return undefined;
  }

  return {
    name: "b2-side-panel-shared-bridge",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^__b2_module__\// }, (args) => ({
        path: moduleIdToAbsPath(args.path.slice("__b2_module__/".length), extensionRoot),
      }));
      buildApi.onResolve({ filter: /^\.\.?\// }, (args) =>
        matchSidePanelCandidates(resolveCandidates(args.resolveDir, args.path), args.kind)
      );
      buildApi.onResolve({ filter: /^@biliscript\/(?:core|reader)(?:\/|$)/ }, async (args) => {
        if (args.pluginData?.b2SidePanelResolved) return undefined;
        const resolved = await buildApi.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          importer: args.importer,
          pluginData: { b2SidePanelResolved: true },
        });
        if (!resolved.path) return undefined;
        return matchSidePanelCandidates([toCanonicalAbsPath(resolved.path)], args.kind);
      });
      buildApi.onLoad({ filter: /.*/, namespace: "b2-core-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_CORE__[${registryKey(args.path)}];`,
        loader: "js",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-shared-sync" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_SHARED__[${registryKey(args.path)}];`,
        loader: "js",
      }));
      buildApi.onEnd((result) => {
        for (const outfile of Object.keys(result.metafile?.outputs || {})) {
          if (!outfile.endsWith(".js")) continue;
          const full = path.resolve(root, outfile);
          if (!fs.existsSync(full)) continue;
          const text = fs.readFileSync(full, "utf8");
          if (text.includes("__B2_")) {
            fs.writeFileSync(full, rewriteDynamicImportsInJs(text), "utf8");
          }
        }
      });
    },
  };
}

function sidePanelOptions() {
  const coreModuleMap = readModuleCacheMap(".b2-core-modules.json");
  const sharedModuleMap = readModuleCacheMap(".b2-shared-modules.json");
  const subtitleModuleMap = readModuleCacheMap(".b2-subtitle-modules.json");
  const targetToGroup = new Map();
  for (const [groupName, cfg] of Object.entries(ALL_GROUPS)) {
    for (const rel of cfg.entries) {
      const key = toCanonicalAbsPath(moduleIdToAbsPath(rel, extensionRoot));
      if (!targetToGroup.has(key)) {
        targetToGroup.set(key, { group: groupName, id: rel });
      }
    }
  }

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
`;

  const preludePlugin = {
    name: "b2-side-panel-prelude",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^b2-side-panel-prelude$/ }, () => ({
        path: "b2-side-panel-prelude",
        namespace: "b2-side-panel-prelude",
      }));
      buildApi.onLoad({ filter: /.*/, namespace: "b2-side-panel-prelude" }, () => ({
        contents: preludeCode,
        resolveDir: extensionRoot,
        loader: "ts",
      }));
    },
  };

  const mergedCode = `
import "b2-side-panel-prelude";
import "./entry/side-panel-entry.ts";
`;

  return {
    stdin: {
      contents: mergedCode,
      resolveDir: extensionRoot,
      loader: "ts",
      sourcefile: "side-panel-host-entry.ts",
    },
    outfile: path.join(distDir, "entry", "side-panel-entry.js"),
    bundle: true,
    splitting: false,
    format: "iife",
    charset: "utf8",
    platform: "browser",
    minify: true,
    sourcemap,
    target: esbuildTarget,
    define: targetDefine,
    metafile: true,
    logLevel: "warning",
    plugins: [
      localImportGuard,
      preludePlugin,
      createSidePanelSharedPlugin({
        coreModuleMap,
        sharedModuleMap,
        targetToGroup,
        subtitleGroupActive: subtitleModuleMap.size > 0,
      }),
    ],
  };
}
function extensionPageOptions(pagePlugin) {
  return {
    entryPoints: [
      path.join(extensionRoot, "entry/offscreen.ts"),
      path.join(extensionRoot, "entry/ocr-worker.ts"),
      path.join(extensionRoot, "entry/workbench.ts"),
      path.join(extensionRoot, "entry/permission-grant.ts"),
      path.join(extensionRoot, "entry/credential-transfer.ts"),
      path.join(extensionRoot, "entry/feedback.ts"),
    ],
    outbase: extensionRoot,
    outdir: distDir,
    bundle: true,
    splitting: true,
    format: "esm",
    charset: "utf8",
    chunkNames: "entry/offscreen-chunks/[name]-[hash]",
    platform: "browser",
    minify: true,
    sourcemap,
    target: esbuildTarget,
    define: targetDefine,
    metafile: true,
    logLevel: "warning",
    plugins: [localImportGuard, pagePlugin],
  };
}

function cssOptions() {
  return {
    entryPoints: cssEntries,
    outdir: distDir,
    bundle: true,
    minify: true,
    sourcemap,
    metafile: true,
    alias: { "brand-mark.svg": path.join(extensionPublicRoot, "icons/brand-mark.svg") },
    loader: { ".woff2": "copy", ".svg": "dataurl" },
    assetNames: "fonts/[name]",
    logLevel: "warning",
    plugins: [localImportGuard],
  };
}

async function syntaxCheckEsm(file) {
  const moduleSource = fs.readFileSync(file, "utf8") + "\nexport {};";
  await transform(moduleSource, { format: "esm", sourcefile: file });
}

function assertManifestReferences() {
  const manifestPath = path.join(distDir, "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    console.error(`build.js: dist/manifest.json is not valid JSON: ${error.message}`);
    process.exit(1);
  }

  const distFiles = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else distFiles.push(path.relative(distDir, full).split(path.sep).join("/"));
    }
  })(distDir);

  const refs = [];
  if (manifest.background?.service_worker) refs.push(manifest.background.service_worker);
  if (Array.isArray(manifest.background?.scripts)) refs.push(...manifest.background.scripts);

  const wildcardHostPatterns = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"];
  const residentWildcards = (manifest.host_permissions || []).filter((p) => wildcardHostPatterns.includes(p));
  if (residentWildcards.length > 0) {
    console.error(
      `build.js: manifest host_permissions 含通配符 ${residentWildcards.join(", ")}，` +
        `必须移入 optional_host_permissions（按需申请）`
    );
    process.exit(1);
  }

  for (const p of Object.values(manifest.icons ?? {})) refs.push(p);
  if (manifest.action?.default_popup) refs.push(manifest.action.default_popup);
  for (const p of Object.values(manifest.action?.default_icon ?? {})) refs.push(p);
  if (manifest.options_page) refs.push(manifest.options_page);
  for (const cs of manifest.content_scripts ?? []) {
    refs.push(...(cs.js ?? []), ...(cs.css ?? []));
  }
  for (const war of manifest.web_accessible_resources ?? []) {
    refs.push(...(war.resources ?? []));
  }
  for (const page of manifest.sandbox?.pages ?? []) {
    refs.push(page);
  }

  const missing = [];
  for (const ref of refs) {
    if (ref.includes("*")) {
      const re = new RegExp("^" + ref.split("*").map(escapeRegExp).join(".*") + "$");
      if (!distFiles.some((f) => re.test(f))) missing.push(ref);
    } else if (!distFiles.includes(ref)) {
      missing.push(ref);
    }
  }
  if (missing.length > 0) {
    console.error(
      `build.js: dist/manifest.json references missing files:\n` +
        missing.map((m) => `  - ${m}`).join("\n")
    );
    process.exit(1);
  }
  return refs;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertBackgroundBundleSize() {
  const backgroundPath = path.join(distDir, "entry", "background.js");
  const bytes = fs.statSync(backgroundPath).size;
  const maxBytes = BACKGROUND_JS_MAX_KB * 1024;
  if (bytes > maxBytes) {
    const msg =
      `build.js: dist/entry/background.js 体积为 ${bytes} B (${(bytes / 1024).toFixed(1)} KB)，` +
      `超过上限 ${BACKGROUND_JS_MAX_KB} KB（${maxBytes} B）`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
}

const MERMAID_PACKAGE = /(^|\/)node_modules\/(mermaid|@mermaid-js)(\/|$)/;
const BACKGROUND_FORBIDDEN_STATIC_SOURCES = [
  MERMAID_PACKAGE,
  /(^|\/)ai\/adapters\//,
  /(^|\/)ai\/thinking-profiles\.ts$/,
  /(^|\/)ai\/plan-thinking\.ts$/,
  /(^|\/)ai\/sse-parser\.ts$/,
  /(^|\/)ai\/protocol-adapter\.ts$/,
  /(^|\/)ai\/catalog\/models-dev-catalog\.generated\.ts$/,
  /(^|\/)ai\/catalog\/models-dev-thinking\.generated\.ts$/,
  /(^|\/)ai\/catalog\/models-dev-limits\.generated\.ts$/,
  /(^|\/)ai\/model-limits\.ts$/,
  /(^|\/)ai\/model-catalog\.ts$/,
  /(^|\/)ai\/l0-bm25\.ts$/,
  /(^|\/)ai\/l1-directory\.ts$/,
  /(^|\/)subtitle\/store-client\.ts$/,
  /(^|\/)subtitle\/selection\.ts$/,
  /(^|\/)asr\/pipeline\.ts$/,
  /(^|\/)onnxruntime-web(\/|$)/,
  /(^|\/)asr\/onnx-runtime-manager\.ts$/,
  /(^|\/)asr\/offline-asr-engine\.ts$/,
  /(^|\/)asr\/sensevoice-frontend\.ts$/,
  /(^|\/)asr\/sensevoice-decoder\.ts$/,
  /(^|\/)asr\/sensevoice-engine\.ts$/,
  /(^|\/)asr\/offscreen-offline-asr-runtime\.ts$/,
  /(^|\/)asr\/silero-vad\.ts$/,
  /(^|\/)asr\/vad-pipeline\.ts$/,
  /(^|\/)asr\/vad-segmenter\.ts$/,
  /(^|\/)asr\/energy-vad\.ts$/,
  /(^|\/)asr\/offline-model-downloader\.ts$/,
  /(^|\/)asr\/offline-model-store\.ts$/,
  /(^|\/)asr\/sha256-stream\.ts$/,
  /(^|\/)youtube\//,
  /(^|\/)(?:core|settings)\/default-prompts\.ts$/,
  /(^|\/)search\/search-executor\.ts$/,
  /(^|\/)search\/adapters\//,
  /(^|\/)shared\/shortcuts\.ts$/,
  /(^|\/)(?:live|settings)\/interpret-subtitle-preferences\.ts$/,
];
const FIREFOX_BACKGROUND_FORBIDDEN_LIVE_SOURCES = [
  /(^|\/)live\/live-session-tracker\.ts$/,
  /(^|\/)live\/live-provider-store\.ts$/,
  /(^|\/)live\/moss-live-protocol\.ts$/,
];
function assertBackgroundStaticGraphSlim() {
  const mapPath = path.join(distDir, "entry", "background.js.map");
  const sources = entrySources(mapPath);
  const leaked = sources.filter((source) =>
    BACKGROUND_FORBIDDEN_STATIC_SOURCES.some((re) => re.test(source))
  );
  if (leaked.length > 0) {
    console.error(
      "build.js: SW 静态图包含禁止的模块（协议栈须留在词表叶后 / 模型目录只能懒加载 / SW 不得引入客户端代理或全量选轨）：\n" +
        leaked.map((source) => `  - ${source}`).join("\n")
    );
    process.exit(1);
  }
  if (targetPlatform === "firefox") {
    const liveLeaked = sources.filter((source) =>
      FIREFOX_BACKGROUND_FORBIDDEN_LIVE_SOURCES.some((re) => re.test(source))
    );
    if (liveLeaked.length > 0) {
      console.error(
        "build.js: dist-firefox/entry/background.js 仍包含已门控的 live 后台模块：\n" +
          liveLeaked.map((source) => `  - ${source}`).join("\n")
      );
      process.exit(1);
    }
  }
}

function assertFirefoxBackgroundNoOffscreenApi() {
  if (targetPlatform !== "firefox") return;
  const backgroundText = fs.readFileSync(path.join(distDir, "entry", "background.js"), "utf8");
  if (/\.offscreen\b/.test(backgroundText)) {
    console.error("build.js: dist-firefox/entry/background.js 仍包含 chrome.offscreen 引用");
    process.exit(1);
  }
}

function findFirefoxWasmViolations(relativeFiles) {
  const violations = [];
  const prefix = "entry/ort/";
  for (const rawFile of relativeFiles || []) {
    const normalized = String(rawFile || "").replace(/\\/g, "/");
    if (normalized.startsWith(prefix) && ORT_ASSETS.has(normalized.slice(prefix.length))) continue;
    if (/\.(wasm|onnx)$/i.test(normalized) || normalized.startsWith(prefix)) {
      violations.push(normalized);
    }
  }
  return violations;
}

function assertFirefoxWasmAssets(files) {
  if (targetPlatform !== "firefox") return;
  const relativeFiles = files.map((file) => path.relative(distDir, file));
  const violations = findFirefoxWasmViolations(relativeFiles);
  if (violations.length > 0) {
    console.error(
      "build.js: dist-firefox/ 包含离线语音清单以外的 WASM、模型或 entry/ort/ 文件：\n" +
        violations.map((file) => `  - ${file}`).join("\n")
    );
    process.exit(1);
  }
}

const SHARED_ENTRY_FORBIDDEN_HEAVY_SOURCES = [
  MERMAID_PACKAGE,
  /(^|\/)node_modules\/katex(\/|$)/,
  /(^|\/)ui\/mermaid-render\.ts$/,
  /(^|\/)ui\/math-render\.ts$/,
  /(^|\/)reader\/shell\.ts$/,
  /(^|\/)ui\/ui-renderer\.ts$/,
  /(^|\/)ui\/settings-panel\.ts$/,
  /(^|\/)reader\/chat\/tab\.ts$/,
  /(^|\/)subtitle\/fetcher\.ts$/,
  /(^|\/)ai\/model-catalog\.ts$/,
];

function entrySources(mapPath) {
  const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  const workspace = sourcesFromMap(map, path.dirname(mapPath), extensionRoot, workspaceSourceRoots);
  const dependencies = map.sources.filter((source) => source.includes("node_modules/"));
  return [...workspace, ...dependencies];
}

function assertSharedEntrySlim(file, forbidden) {
  const entryPath = path.join(distDir, "entry", file);
  const mapPath = `${entryPath}.map`;
  if (!fs.existsSync(entryPath) || !fs.existsSync(mapPath)) {
    console.error(`build.js: 缺少 entry/${file} 或 sourcemap，请检查入口构建配置`);
    process.exit(1);
  }
  const text = fs.readFileSync(entryPath, "utf8");
  if (text.includes("import(")) {
    console.error(`build.js: entry/${file} 仍包含动态导入，请检查经典脚本分组配置`);
    process.exit(1);
  }
  const sources = entrySources(mapPath);
  const leaked = sources.filter((source) => forbidden.some((re) => re.test(source)));
  if (leaked.length > 0) {
    console.error(
      `build.js: entry/${file} 内联了以下模块，请复用经典脚本分组：\n` +
        leaked.map((source) => `  - ${source}`).join("\n")
    );
    process.exit(1);
  }
}

function findFirefoxSidePanelViolations({ relativeFiles = [], manifest = null, backgroundText = "" } = {}) {
  const violations = [];
  for (const file of ["side-panel.html", "entry/side-panel-entry.js", "entry/styles/side-panel.css"]) {
    if (!relativeFiles.includes(file)) violations.push(`missing:${file}`);
  }
  if (manifest?.sidebar_action?.default_panel !== "side-panel.html" || manifest.sidebar_action.open_at_install !== false) {
    violations.push("manifest:sidebar_action");
  }
  if (manifest && typeof manifest === "object") {
    if (Array.isArray(manifest.permissions) && manifest.permissions.includes("sidePanel")) {
      violations.push("manifest:permissions:sidePanel");
    }
    if (Object.prototype.hasOwnProperty.call(manifest, "side_panel")) {
      violations.push("manifest:side_panel");
    }
  }
  if (typeof backgroundText === "string" && /\.sidePanel\b/.test(backgroundText)) {
    violations.push("background:.sidePanel");
  }
  return violations;
}

function assertFirefoxSidebar() {
  if (targetPlatform !== "firefox") return;
  const relativeFiles = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(distDir, full).split(path.sep).join("/");
      if (entry.isDirectory()) walk(full);
      else relativeFiles.push(rel);
    }
  })(distDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"));
  const backgroundText = fs.readFileSync(path.join(distDir, "entry", "background.js"), "utf8");
  const violations = findFirefoxSidePanelViolations({
    relativeFiles,
    manifest,
    backgroundText,
  });
  if (violations.length > 0) {
    console.error(
      "build.js: dist-firefox/ 侧栏配置异常：\n" +
        violations.map((v) => `  - ${v}`).join("\n")
    );
    process.exit(1);
  }
}

function findBackgroundDynamicImports(meta, backgroundText = "") {
  const violations = [];
  const outputs = (meta && meta.outputs) || {};
  const metaInputs = (meta && meta.inputs) || {};
  for (const [outfile, out] of Object.entries(outputs)) {
    const normalizedOut = outfile.replace(/\\/g, "/");
    if (!/(^|\/)entry\/background\.js$/.test(normalizedOut)) continue;
    for (const imp of (out && out.imports) || []) {
      if (imp && imp.kind === "dynamic-import") {
        violations.push({
          output: normalizedOut,
          source: normalizedOut,
          specifier: imp.path || "",
        });
      }
    }
    for (const inputKey of Object.keys((out && out.inputs) || {})) {
      const inputMeta = metaInputs[inputKey];
      for (const imp of (inputMeta && inputMeta.imports) || []) {
        if (imp && imp.kind === "dynamic-import") {
          violations.push({
            output: normalizedOut,
            source: inputKey.replace(/\\/g, "/"),
            specifier: imp.path || "",
          });
        }
      }
    }
  }
  if (typeof backgroundText === "string" && /\bimport\s*\(/.test(backgroundText)) {
    violations.push({
      output: "entry/background.js",
      source: "output-text",
      specifier: "import(",
    });
  }
  return violations;
}

function assertBackgroundNoDynamicImport(meta) {
  const backgroundText = fs.readFileSync(path.join(distDir, "entry", "background.js"), "utf8");
  const violations = findBackgroundDynamicImports(meta, backgroundText);
  if (violations.length > 0) {
    console.error(
      `build.js: ${distDirName}/entry/background.js 包含动态 import()（Chromium MV3 Service Worker 禁止动态导入，见 crbug/40760920），请改为静态 import 或下沉至 offscreen/page：\n` +
        violations.map((v) => `  - ${v.output} (${v.source}: ${v.specifier})`).join("\n")
    );
    process.exit(1);
  }
}

function assertHtmlReferences() {
  const htmlFiles = copyFiles.filter((f) => f.endsWith(".html"));
  const missing = [];
  for (const rel of htmlFiles) {
    const text = fs.readFileSync(path.join(distDir, rel), "utf8");
    const baseDir = path.dirname(path.join(distDir, rel));
    for (const match of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const ref = match[1];
      if (/^(https?:)?\/\//.test(ref) || ref.startsWith("#") || ref.startsWith("data:")) {
        continue;
      }
      const refPath = ref.replace(/[?#].*$/, "");
      const resolved = path.relative(distDir, path.resolve(baseDir, refPath)).split(path.sep).join("/");
      if (!fs.existsSync(path.join(distDir, resolved))) {
        missing.push(`${rel} -> ${ref}`);
      }
    }
  }
  if (missing.length > 0) {
    console.error(
      `build.js: dist html files reference missing files:\n` +
        missing.map((m) => `  - ${m}`).join("\n")
    );
    process.exit(1);
  }
}

const LADDER_CHUNK_FORBIDDEN_INPUTS = [
  "notes/render.ts",
  "subtitle/selection.ts",
  "core/validators.ts",
  "settings/validators.ts",
  "core/cache-lru.ts",
  "settings/cache-lru.ts",
  "ai/segment-cache.ts",
  "subtitle/cache.ts"
];

function assertLadderChunkSlim(meta) {
  const outputs = (meta && meta.outputs) || {};
  const hasSeedOutput = Object.entries(outputs).some(
    ([file, out]) =>
      file.endsWith(".js") &&
      Object.keys((out && out.inputs) || {}).some((input) => input.includes("ai/ladder.ts"))
  );
  if (!hasSeedOutput) {
    console.error("build.js: ladder chunk 守卫未匹配到任何含 ai/ladder.ts 的输出（守卫空转）");
    process.exit(1);
  }
  const violations = findForbiddenInputs(meta, {
    seed: "ai/ladder.ts",
    forbidden: LADDER_CHUNK_FORBIDDEN_INPUTS,
    outputExtensions: [".js"]
  });
  for (const { output, hits } of violations) {
    console.error(
      `build.js: ladder chunk ${output} 含 ${hits.join(", ")}——` +
        `prompt 组装走 notes/section-lines 与 subtitle/chapters 窄叶子；段缓存经 segment-cache-proxy 消息到 SW，存储层不进 chunk`
    );
  }
  if (violations.length > 0) {
    process.exit(1);
  }
}

function formatBytes(n) {
  return `${String(n).padStart(7)} B`;
}

function sumRawBytes(meta) {
  return Object.keys(meta.inputs).reduce((sum, input) => {
    const full = path.resolve(root, input);
    return sum + (fs.existsSync(full) ? fs.statSync(full).size : 0);
  }, 0);
}

function printEntryReport(result, label) {
  const outputs = Object.entries(result.metafile.outputs)
    .filter(([file]) => !file.endsWith(".map"));
  console.log(`== ${label} ==`);
  let totalRaw = 0;
  let totalMin = 0;
  for (const [outfile, meta] of outputs) {
    const raw = sumRawBytes(meta);
    const min = meta.bytes;
    const ratio = raw > 0 ? `-${((1 - min / raw) * 100).toFixed(1)}%` : "n/a";
    const relOut = path.relative(root, path.resolve(root, outfile));
    console.log(
      `${relOut.padEnd(34)} raw ${formatBytes(raw).padEnd(12)} -> min ${formatBytes(min).padEnd(12)} (${ratio})`
    );
    totalRaw += raw;
    totalMin += min;
  }
  const ratio = totalRaw > 0 ? `-${((1 - totalMin / totalRaw) * 100).toFixed(1)}%` : "n/a";
  console.log(
    `${"subtotal".padEnd(34)} raw ${formatBytes(totalRaw).padEnd(12)} -> min ${formatBytes(totalMin).padEnd(12)} (${ratio})`
  );
  return { totalRaw, totalMin };
}

function printExtensionPageReport(result) {
  const outputs = Object.entries(result.metafile.outputs)
    .filter(([file]) => !file.endsWith(".map"));
  console.log(`== 扩展页和离屏文档（${distDirName}/entry，splitting） ==`);
  let chunkRaw = 0;
  let chunkMin = 0;
  let chunkCount = 0;
  for (const [outfile, meta] of outputs) {
    const raw = sumRawBytes(meta);
    const min = meta.bytes;
    if (path.dirname(path.resolve(outfile)) === path.join(distDir, "entry")) {
      const entry = path.relative(distDir, path.resolve(outfile));
      console.log(`  ${entry.padEnd(36)} raw ${formatBytes(raw).padEnd(12)} -> min ${formatBytes(min)}`);
    } else {
      chunkRaw += raw;
      chunkMin += min;
      chunkCount += 1;
    }
  }
  console.log(
    `${`  entry/offscreen-chunks/*（共 ${chunkCount} 个）`.padEnd(38)} raw ${formatBytes(chunkRaw).padEnd(12)} -> min ${formatBytes(chunkMin).padEnd(12)}`
  );
  return chunkCount;
}

const DIST_RUNTIME_MAX_BYTES = targetPlatform === "firefox" ? 7_800_000 : 8_000_000;

function printDistSummary() {
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  })(distDir);
  assertFirefoxWasmAssets(files);
  const total = files.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  const runtimeFiles = files.filter((f) => !f.endsWith(".map"));
  const ortPrefix = `entry${path.sep}ort${path.sep}`;
  const ortFiles = runtimeFiles.filter((f) => path.relative(distDir, f).startsWith(ortPrefix));
  const coreRuntimeFiles = runtimeFiles.filter((f) => !path.relative(distDir, f).startsWith(ortPrefix));
  const ortTotal = ortFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  const coreRuntimeTotal = coreRuntimeFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  const runtimeTotal = coreRuntimeTotal + ortTotal;
  console.log(`== dist 总量 ==`);
  console.log(`all files: ${files.length}, total bytes: ${total} B (${(total / 1024).toFixed(1)} KB)`);
  console.log(
    `core runtime files (no .map, no entry/ort): ${coreRuntimeFiles.length}, core runtime bytes: ${coreRuntimeTotal} B (${(coreRuntimeTotal / 1024).toFixed(1)} KB)`
  );
  if (ortFiles.length > 0) {
    console.log(
      `entry/ort assets: ${ortFiles.length}, ort bytes: ${ortTotal} B (${(ortTotal / 1024 / 1024).toFixed(2)} MB, limit ${(ORT_WASM_MAX_BYTES / 1024 / 1024).toFixed(2)} MB)`
    );
  }
  console.log(`runtime files (no .map): ${runtimeFiles.length}, runtime bytes: ${runtimeTotal} B (${(runtimeTotal / 1024).toFixed(1)} KB)`);

  if (coreRuntimeTotal > DIST_RUNTIME_MAX_BYTES) {
    const msg = `build.js: ${distDirName} 运行时体积超限！当前 ${coreRuntimeTotal} B > 预算上限 ${DIST_RUNTIME_MAX_BYTES} B`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
  if (ortTotal > ORT_WASM_MAX_BYTES) {
    const msg = `build.js: ${distDirName}/entry/ort 运行时体积超限！当前 ${ortTotal} B > 预算上限 ${ORT_WASM_MAX_BYTES} B`;
    if (enforceSizeBudget) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(`${msg}（仅提示；发版前 --check-budget 强校验）`);
  }
}

async function main() {
  process.chdir(root);
  const sandboxTokensMod = await import("./build-widget-sandbox-tokens.mjs");
  const { contexts: contentContexts, pagePlugin } = await buildContent({ cleanDist });
  copyStaticAssets(sandboxTokensMod);
  const { buildFeedback } = await import("./build-feedback.mjs");
  const { buildNotices } = await import("./build-notices.mjs");
  await buildFeedback("extension", distDir);
  await buildNotices("extension", path.join(distDir, "third-party-notices.txt"));

  const jobOptions = [
    backgroundOptions(),
    extensionPageOptions(pagePlugin),
    cssOptions(),
    sharedPageOptions(),
    ...classicContentScriptsOptions(),
    sidePanelOptions(),
  ];
  const esbuildContexts = watchMode
    ? await Promise.all(jobOptions.map((opts) => context({ ...opts, plugins: [...opts.plugins, watchRebuildLog] })))
    : [];
  const [jsResult, offscreenResult, cssResult, ...classicResults] = await Promise.all(
    watchMode ? esbuildContexts.map((ctx) => ctx.rebuild()) : jobOptions.map((opts) => build(opts))
  );

  const outputs = [jsResult, offscreenResult]
    .flatMap((result) => Object.keys(result.metafile.outputs))
    .filter((f) => f.endsWith(".js") || f.endsWith(".ts"));
  await Promise.all(outputs.map((outfile) => syntaxCheckEsm(path.resolve(root, outfile))));
  for (const { metafile } of classicResults) {
    for (const outfile of Object.keys(metafile.outputs)) {
      if (!outfile.endsWith(".js")) continue;
      const filename = path.resolve(root, outfile);
      new Script(fs.readFileSync(filename, "utf8"), { filename });
    }
    Object.assign(jsResult.metafile.outputs, metafile.outputs);
  }
  assertManifestReferences();
  assertHtmlReferences();
  assertBackgroundBundleSize();
  assertBackgroundStaticGraphSlim();
  assertSharedEntrySlim("side-panel-entry.js", SHARED_ENTRY_FORBIDDEN_HEAVY_SOURCES);
  assertSharedEntrySlim("live-caption.iife.js", [
    ...SHARED_ENTRY_FORBIDDEN_HEAVY_SOURCES,
    /(^|\/)live\/(live-companion-session|fullscreen-live-overlay)\.ts$/,
  ]);
  assertFirefoxBackgroundNoOffscreenApi();
  assertFirefoxSidebar();
  assertBackgroundNoDynamicImport(jsResult.metafile);
  assertLadderChunkSlim(offscreenResult.metafile);
  if (targetPlatform === "firefox") {
    const live = Object.keys(offscreenResult.metafile.inputs).filter(file =>
      /\/live\/offscreen-(?:moss-client|gemini-live-client|live-session-runtime)\.ts$/.test(file)
    );
    if (live.length) throw new Error(`Firefox 离屏文档引入了未启用的实时伴看模块，请检查平台判断：${live.join(", ")}`);
  }
  const eagerModules = findForbiddenInputs(offscreenResult.metafile, {
    seed: "entry/offscreen.ts",
    forbidden: [
      "shared-ai:", "subtitle/idb-store.ts", "asr/audio-source.ts",
      "settings/current-default-prompts.ts", "settings/presets.ts"
    ],
    outputExtensions: [".js"],
  });
  if (eagerModules.length) {
    throw new Error(`离屏入口静态引入了 ${eagerModules.flatMap(item => item.hits).join(", ")}，请检查按需加载和后台存储边界`);
  }

  const offscreenDist = fs.readFileSync(path.join(distDir, "entry", "offscreen.js"), "utf8");
  if (!offscreenDist.includes("import(")) {
    console.error("build.js: dist/entry/offscreen.js 不含动态 import(，offscreen splitting 失效");
    process.exit(1);
  }

  console.log("");
  printEntryReport(jsResult, `多入口 bundle（${distDirName}/，单文件、无 splitting）`);
  console.log("");
  if (printExtensionPageReport(offscreenResult) === 0) {
    console.error("build.js: offscreen splitting 未产出任何动态 chunk");
    process.exit(1);
  }
  console.log("");
  printEntryReport(cssResult, `CSS minify（${distDirName}/）`);
  console.log("");
  printDistSummary();
  console.log("");
  console.log(`${distDirName}/ assembled at ${distDir}`);

  if (watchMode) {
    await startWatch([...contentContexts, ...esbuildContexts], sandboxTokensMod);
  }
}

async function startWatch(esbuildContexts, sandboxTokensMod) {
  let recopyTimer = null;
  const scheduleRecopy = () => {
    if (recopyTimer) clearTimeout(recopyTimer);
    recopyTimer = setTimeout(() => {
      recopyTimer = null;
      const staticAssetsReady =
        copyFiles.every((rel) => fs.existsSync(path.join(extensionPublicRoot, rel))) &&
        copyDirs.every((dir) => fs.existsSync(path.join(extensionPublicRoot, dir)));
      if (!staticAssetsReady) return;
      copyStaticAssets(sandboxTokensMod);
      console.log(`[watch] static assets re-copied at ${new Date().toLocaleTimeString()}`);
    }, 150);
  };

  fs.watch(extensionPublicRoot, (event, filename) => {
    if (filename && copyFiles.includes(filename)) scheduleRecopy();
  });
  for (const dir of copyDirs) {
    fs.watch(path.join(extensionPublicRoot, dir), scheduleRecopy);
  }
  fs.watch(path.join(extensionPublicRoot, "entry"), (event, filename) => {
    if (filename && copyFiles.includes(`entry/${filename}`)) scheduleRecopy();
  });
  const tokenStylesDir = path.join(root, "packages", "reader", "src", "styles");
  const tokenStyleFiles = new Set(["tokens-primitive.css", "reader-gate.css"]);
  fs.watch(tokenStylesDir, (event, filename) => {
    if (filename && tokenStyleFiles.has(filename)) scheduleRecopy();
  });
  fs.watch(path.join(tokenStylesDir, "tokens"), (event, filename) => {
    if (filename === "spacing.css") scheduleRecopy();
  });

  await Promise.all(esbuildContexts.map((ctx) => ctx.watch()));
  console.log("[watch] watching for changes... (load dist/ unpacked; reload the extension after rebuilds)");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  findBackgroundDynamicImports,
  findFirefoxWasmViolations,
  findFirefoxSidePanelViolations,
  ORT_WASM_MAX_BYTES,
};
