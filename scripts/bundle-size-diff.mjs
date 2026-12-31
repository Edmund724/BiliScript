import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getDistDirName, RESIDENT_BYTE_LIMIT } from "./build-guards.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const HOOK_PATH = path.join(__dirname, "bundle-meta-hook.cjs");

export const CORE_BUNDLES = [
  "content-resident.iife.js",
  "background.js",
  "chunks/g-core.iife.js",
];

const BUNDLE_ALIASES = {
  resident: "content-resident.iife.js",
  "content-resident": "content-resident.iife.js",
  background: "background.js",
  bg: "background.js",
  sw: "background.js",
  "g-core": "chunks/g-core.iife.js",
  core: "chunks/g-core.iife.js",
  "g-buttons": "chunks/g-buttons.iife.js",
  "g-subtitle": "chunks/g-subtitle.iife.js",
  "g-app": "chunks/g-app.iife.js",
  "g-shared": "chunks/g-shared.iife.js",
  "g-mermaid": "chunks/g-mermaid.iife.js",
  "g-math": "chunks/g-math.iife.js",
  "g-live-room": "chunks/g-live-room.iife.js",
  offscreen: "offscreen.js",
  onboarding: "onboarding-entry.js",
  permission: "permission-grant.js",
};

export function getBundleLimits(target = "chromium") {
  return {
    "content-resident.iife.js": RESIDENT_BYTE_LIMIT[target],
    "background.js": 512 * 1024,
    "chunks/g-core.iife.js": target === "firefox" ? 133000 : 167000,
  };
}

export function normalizeOutputName(rawOutKey, cwd, workDir, distDirName) {
  const abs = path.isAbsolute(rawOutKey) ? rawOutKey : path.resolve(cwd, rawOutKey);
  const rel = path.relative(workDir, abs).split(path.sep).join("/");
  if (rel === "extension/entry/content-resident.iife.js") {
    return { name: "content-resident.iife.js", absPath: abs, aggregate: false };
  }
  if (rel.startsWith("extension/entry/chunks/") && (rel.endsWith(".js") || rel.endsWith(".mjs"))) {
    return { name: rel.slice("extension/entry/".length), absPath: abs, aggregate: false };
  }
  const distEntryPrefix = `${distDirName}/entry/`;
  if (rel.startsWith(distEntryPrefix)) {
    const sub = rel.slice(distEntryPrefix.length);
    if (sub.startsWith("chunks/") && (sub.endsWith(".js") || sub.endsWith(".mjs"))) {
      return { name: sub, absPath: abs, aggregate: false };
    }
    if (sub.endsWith(".js")) {
      if (sub.startsWith("offscreen-chunks/")) {
        return { name: "offscreen-chunks/*", absPath: abs, aggregate: true };
      }
      return { name: sub, absPath: abs, aggregate: false };
    }
  }
  return null;
}

export function normalizeInputPath(rawInputKey, cwd, workDir) {
  const posixRaw = rawInputKey.split("\\").join("/");
  const colonIdx = posixRaw.indexOf(":");
  if (colonIdx > 1 && !/^[a-zA-Z]:\//.test(posixRaw)) {
    const prefix = posixRaw.slice(0, colonIdx);
    const rest = posixRaw.slice(colonIdx + 1);
    return `[${prefix}] ${rest}`;
  }
  const nmMarker = "/node_modules/";
  const nmIdx = posixRaw.lastIndexOf(nmMarker);
  if (nmIdx !== -1) {
    return posixRaw.slice(nmIdx + 1);
  }
  if (posixRaw.startsWith("node_modules/")) {
    const innerIdx = posixRaw.lastIndexOf(nmMarker);
    return innerIdx !== -1 ? posixRaw.slice(innerIdx + 1) : posixRaw;
  }
  const abs = path.isAbsolute(rawInputKey) ? rawInputKey : path.resolve(cwd, rawInputKey);
  const rel = path.relative(workDir, abs).split(path.sep).join("/");
  if (!rel.startsWith("..")) {
    return rel;
  }
  const absPosix = abs.split(path.sep).join("/");
  const absNmIdx = absPosix.lastIndexOf(nmMarker);
  if (absNmIdx !== -1) {
    return absPosix.slice(absNmIdx + 1);
  }
  return posixRaw;
}

export function parseMetaLog(jsonlText, workDir, target = "chromium", statSizeFn = null) {
  const distDirName = getDistDirName(target);
  const bundles = {};
  const lines = jsonlText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const cwd = record.cwd || workDir;
    const aggregatedInRecord = new Set();
    for (const [outKey, outMeta] of Object.entries(record.outputs || {})) {
      const matched = normalizeOutputName(outKey, cwd, workDir, distDirName);
      if (!matched) continue;
      let diskBytes = null;
      if (statSizeFn) {
        diskBytes = statSizeFn(matched.absPath);
      } else if (fs.existsSync(matched.absPath)) {
        diskBytes = fs.statSync(matched.absPath).size;
      }
      const totalBytes = typeof diskBytes === "number" ? diskBytes : (outMeta.bytes || 0);

      if (matched.aggregate) {
        if (!aggregatedInRecord.has(matched.name)) {
          bundles[matched.name] = {
            bytes: 0,
            attributedBytes: 0,
            overheadBytes: 0,
            modules: {},
          };
          aggregatedInRecord.add(matched.name);
        }
        const agg = bundles[matched.name];
        let attributedBytes = 0;
        for (const [inKey, bytesInOutput] of Object.entries(outMeta.inputs || {})) {
          const normIn = normalizeInputPath(inKey, cwd, workDir);
          const val = typeof bytesInOutput === "number" ? bytesInOutput : 0;
          agg.modules[normIn] = (agg.modules[normIn] || 0) + val;
          attributedBytes += val;
        }
        agg.bytes += totalBytes;
        agg.attributedBytes += attributedBytes;
        agg.overheadBytes = agg.bytes - agg.attributedBytes;
        continue;
      }

      const modules = {};
      let attributedBytes = 0;
      for (const [inKey, bytesInOutput] of Object.entries(outMeta.inputs || {})) {
        const normIn = normalizeInputPath(inKey, cwd, workDir);
        const val = typeof bytesInOutput === "number" ? bytesInOutput : 0;
        modules[normIn] = (modules[normIn] || 0) + val;
        attributedBytes += val;
      }
      bundles[matched.name] = {
        bytes: totalBytes,
        attributedBytes,
        overheadBytes: totalBytes - attributedBytes,
        modules,
      };
    }
  }
  return {
    target,
    bundles,
  };
}

export function computeBundleDiff(baseBundle, currentBundle, options = {}) {
  const limit = typeof options.limit === "number" ? options.limit : null;
  const minDelta = typeof options.minDelta === "number" ? options.minDelta : 1;

  const baseBytes = baseBundle ? baseBundle.bytes : 0;
  const currentBytes = currentBundle ? currentBundle.bytes : 0;
  const deltaBytes = currentBytes - baseBytes;

  const baseMods = (baseBundle && baseBundle.modules) || {};
  const currentMods = (currentBundle && currentBundle.modules) || {};
  const allModuleNames = new Set([...Object.keys(baseMods), ...Object.keys(currentMods)]);

  const moduleDiffs = [];
  for (const mod of allModuleNames) {
    const b = baseMods[mod] || 0;
    const c = currentMods[mod] || 0;
    const d = c - b;
    if (Math.abs(d) < minDelta) continue;
    const status = b === 0 && c > 0 ? "added" : c === 0 && b > 0 ? "removed" : "changed";
    moduleDiffs.push({
      module: mod,
      baseBytes: b,
      currentBytes: c,
      deltaBytes: d,
      status,
    });
  }

  moduleDiffs.sort((a, b) => {
    const absDiff = Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes);
    if (absDiff !== 0) return absDiff;
    if (b.deltaBytes !== a.deltaBytes) return b.deltaBytes - a.deltaBytes;
    return a.module.localeCompare(b.module);
  });

  const topModules = Object.entries(currentMods)
    .map(([mod, bytes]) => ({ module: mod, bytes }))
    .sort((a, b) => (b.bytes - a.bytes) || a.module.localeCompare(b.module));

  const baseOverhead = baseBundle ? (baseBundle.overheadBytes || 0) : 0;
  const currentOverhead = currentBundle ? (currentBundle.overheadBytes || 0) : 0;
  const overheadDelta = currentOverhead - baseOverhead;

  return {
    baseBytes,
    currentBytes,
    deltaBytes,
    limit,
    headroom: limit !== null ? limit - currentBytes : null,
    overLimit: limit !== null ? currentBytes > limit : false,
    overheadBase: baseOverhead,
    overheadCurrent: currentOverhead,
    overheadDelta,
    moduleDiffs,
    topModules,
  };
}

export function resolveBundleFilter(filterTokens, allBundleNames) {
  if (!filterTokens || filterTokens.length === 0) return null;
  if (filterTokens.includes("all")) return new Set(allBundleNames);
  const selected = new Set();
  for (const raw of filterTokens) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    const mapped = BUNDLE_ALIASES[token];
    if (mapped && allBundleNames.includes(mapped)) {
      selected.add(mapped);
      continue;
    }
    for (const name of allBundleNames) {
      if (name.toLowerCase() === token || name.toLowerCase().includes(token)) {
        selected.add(name);
      }
    }
  }
  return selected;
}

export function computeSnapshotDiff(baseSnapshot, currentSnapshot, options = {}) {
  const target = currentSnapshot.target || baseSnapshot.target || "chromium";
  const limits = getBundleLimits(target);
  const minDelta = typeof options.minDelta === "number" ? options.minDelta : 1;
  const allNamesSet = new Set([
    ...Object.keys(baseSnapshot.bundles || {}),
    ...Object.keys(currentSnapshot.bundles || {}),
  ]);
  const orderedNames = [
    ...CORE_BUNDLES.filter((n) => allNamesSet.has(n)),
    ...[...allNamesSet].filter((n) => !CORE_BUNDLES.includes(n)).sort(),
  ];

  const bundles = {};
  for (const name of orderedNames) {
    bundles[name] = computeBundleDiff(
      baseSnapshot.bundles?.[name] || null,
      currentSnapshot.bundles?.[name] || null,
      { limit: limits[name] ?? null, minDelta }
    );
  }

  return {
    target,
    baseLabel: options.baseLabel || "base",
    currentLabel: options.currentLabel || "working tree",
    sameAsCurrent: Boolean(options.sameAsCurrent),
    orderedNames,
    bundles,
  };
}

function fmtNum(n) {
  return Math.trunc(n).toLocaleString("en-US");
}

function fmtSigned(n) {
  if (n > 0) return `+${fmtNum(n)} B`;
  if (n < 0) return `-${fmtNum(Math.abs(n))} B`;
  return "0 B";
}

function fmtBytes(n) {
  return `${fmtNum(n)} B`;
}

export function formatDiffReport(report, options = {}) {
  const top = typeof options.top === "number" && options.top > 0 ? options.top : 15;
  const showAll = Boolean(options.showAll);
  const filterSet = resolveBundleFilter(options.bundleFilters, report.orderedNames);
  const lines = [];

  lines.push(
    `Bundle Size Diff (${report.target})  base: ${report.baseLabel}  vs  ${report.currentLabel}`
  );
  if (report.sameAsCurrent) {
    lines.push("Note: working tree matches HEAD; showing current budget headroom and top modules.");
  }
  lines.push("");

  const summaryNames = report.orderedNames.filter((name) => {
    if (filterSet) return filterSet.has(name);
    if (showAll) return true;
    if (CORE_BUNDLES.includes(name)) return true;
    const d = report.bundles[name];
    return !report.sameAsCurrent && d && (d.deltaBytes !== 0 || d.moduleDiffs.length > 0);
  });

  lines.push("== Summary ==");
  const header =
    "Bundle".padEnd(28) +
    "Base".padStart(12) +
    "Current".padStart(12) +
    "Delta".padStart(12) +
    "Limit".padStart(12) +
    "Headroom".padStart(12) +
    "  Status";
  lines.push(header);

  for (const name of summaryNames) {
    const d = report.bundles[name];
    const limitStr = d.limit !== null ? fmtBytes(d.limit) : "-";
    const headroomStr = d.headroom !== null ? fmtSigned(d.headroom) : "-";
    const statusStr = d.limit === null ? "-" : d.overLimit ? "OVER" : "OK";
    lines.push(
      name.padEnd(28) +
        fmtBytes(d.baseBytes).padStart(12) +
        fmtBytes(d.currentBytes).padStart(12) +
        fmtSigned(d.deltaBytes).padStart(12) +
        limitStr.padStart(12) +
        headroomStr.padStart(12) +
        `  [${statusStr}]`
    );
  }

  const showTopModules = Boolean(options.showTopModules) || report.sameAsCurrent;
  const anyDiffShown = summaryNames.some((name) => {
    const d = report.bundles[name];
    return d && (d.deltaBytes !== 0 || d.moduleDiffs.length > 0);
  });

  if (!showTopModules && !anyDiffShown) {
    lines.push("");
    lines.push("No byte changes in selected bundles. Pass --top-modules to inspect current module sizes.");
  }

  for (const name of summaryNames) {
    const d = report.bundles[name];
    if (showTopModules) {
      if (!filterSet && !showAll && !CORE_BUNDLES.includes(name)) continue;
      lines.push("");
      const limitHint =
        d.limit !== null ? ` / limit ${fmtBytes(d.limit)}, headroom ${fmtSigned(d.headroom)}` : "";
      lines.push(`== ${name} (${fmtBytes(d.currentBytes)}${limitHint}) Top ${top} modules ==`);
      const slice = d.topModules.slice(0, top);
      for (const item of slice) {
        const pct = d.currentBytes > 0 ? ((item.bytes / d.currentBytes) * 100).toFixed(1) : "0.0";
        lines.push(
          `  ${fmtBytes(item.bytes).padStart(10)} (${pct.padStart(5)}%)  ${item.module}`
        );
      }
      if (d.topModules.length > top) {
        lines.push(`  ... (${d.topModules.length - top} more modules)`);
      }
      if (d.overheadCurrent !== 0) {
        lines.push(`  ${fmtBytes(d.overheadCurrent).padStart(10)}          [wrapper/rewrite overhead]`);
      }
      continue;
    }

    if (d.deltaBytes === 0 && d.moduleDiffs.length === 0) {
      continue;
    }

    lines.push("");
    lines.push(`== ${name} (${fmtSigned(d.deltaBytes)}, ${fmtBytes(d.baseBytes)} -> ${fmtBytes(d.currentBytes)}) ==`);
    const shown = d.moduleDiffs.slice(0, top);
    for (const item of shown) {
      const tag = item.status === "added" ? "[NEW] " : item.status === "removed" ? "[DEL] " : "      ";
      lines.push(
        `  ${tag}${fmtSigned(item.deltaBytes).padStart(10)}  ${item.module}  (${fmtBytes(item.baseBytes)} -> ${fmtBytes(item.currentBytes)})`
      );
    }
    if (d.moduleDiffs.length > top) {
      const restDelta = d.moduleDiffs.slice(top).reduce((acc, m) => acc + m.deltaBytes, 0);
      lines.push(
        `  ... (${d.moduleDiffs.length - top} more changed modules, net ${fmtSigned(restDelta)})`
      );
    }
    if (d.overheadDelta !== 0) {
      lines.push(
        `        ${fmtSigned(d.overheadDelta).padStart(10)}  [wrapper/rewrite overhead]  (${fmtBytes(d.overheadBase)} -> ${fmtBytes(d.overheadCurrent)})`
      );
    }
  }

  return lines.join("\n");
}

function parseCliArgs(argv) {
  const args = {
    base: null,
    target: "chromium",
    bundleFilters: [],
    showAll: false,
    showTopModules: false,
    top: 15,
    minDelta: 1,
    save: null,
    baseline: null,
    noCache: false,
    json: false,
    failOnOver: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--all") {
      args.showAll = true;
    } else if (arg === "--top-modules") {
      args.showTopModules = true;
    } else if (arg === "--no-cache") {
      args.noCache = true;
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--fail-on-over") {
      args.failOnOver = true;
    } else if (arg.startsWith("--base=")) {
      args.base = arg.slice("--base=".length);
    } else if (arg === "--base" && argv[i + 1]) {
      args.base = argv[++i];
    } else if (arg.startsWith("--target=")) {
      args.target = arg.slice("--target=".length);
    } else if (arg === "--target" && argv[i + 1]) {
      args.target = argv[++i];
    } else if (arg.startsWith("--bundle=")) {
      args.bundleFilters.push(...arg.slice("--bundle=".length).split(/[\s,]+/));
    } else if (arg === "--bundle" && argv[i + 1]) {
      args.bundleFilters.push(...argv[++i].split(/[\s,]+/));
    } else if (arg.startsWith("--top=")) {
      args.top = Number(arg.slice("--top=".length));
    } else if (arg === "--top" && argv[i + 1]) {
      args.top = Number(argv[++i]);
    } else if (arg.startsWith("--min-delta=")) {
      args.minDelta = Number(arg.slice("--min-delta=".length));
    } else if (arg === "--min-delta" && argv[i + 1]) {
      args.minDelta = Number(argv[++i]);
    } else if (arg.startsWith("--baseline=")) {
      args.baseline = arg.slice("--baseline=".length);
    } else if (arg === "--baseline" && argv[i + 1]) {
      args.baseline = argv[++i];
    } else if (arg.startsWith("--save=")) {
      args.save = arg.slice("--save=".length);
    } else if (arg === "--save") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        args.save = argv[++i];
      } else {
        args.save = "__DEFAULT__";
      }
    }
  }

  if (args.target !== "chromium" && args.target !== "firefox") {
    throw new Error(`Unsupported --target="${args.target}". Expected "chromium" or "firefox".`);
  }
  return args;
}

function printHelp() {
  console.log(`Usage: pnpm size:diff [options]

Options:
  --base <ref>          Compare against git ref (default: HEAD)
  --target <platform>   chromium (default) or firefox
  --bundle <list>       Filter bundles (e.g. resident,background,g-core,all)
  --all                 Show all bundles in summary
  --top-modules         Show current largest modules per bundle instead of diff
  --top <n>             Max modules shown per bundle (default: 15)
  --min-delta <bytes>   Hide module deltas smaller than N bytes (default: 1)
  --save [file]         Save current snapshot JSON for fast repeated diffs
  --baseline <file>     Compare against a saved snapshot JSON file
  --no-cache            Rebuild git base instead of reusing cached snapshot
  --fail-on-over        Exit with code 1 if any budgeted bundle exceeds its limit
  --json                Output structured JSON report
  -h, --help            Show this help`);
}

function captureSnapshot(workDir, target) {
  const tmpLog = path.join(
    os.tmpdir(),
    `biliscript-meta-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`
  );
  const hookPosix = HOOK_PATH.split(path.sep).join("/");
  const requireFlag = `--require="${hookPosix}"`;
  const existingNodeOptions = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : "";
  const buildArgs = [path.join(workDir, "scripts", "build.js")];
  if (target !== "chromium") {
    buildArgs.push(`--target=${target}`);
  }
  try {
    execFileSync(process.execPath, buildArgs, {
      cwd: workDir,
      env: {
        ...process.env,
        NODE_OPTIONS: `${existingNodeOptions}${requireFlag}`,
        BILISCRIPT_META_LOG: tmpLog,
        BILISCRIPT_ALLOW_SIZE_OVERFLOW: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr) : "";
    const stdout = err.stdout ? String(err.stdout) : "";
    const detail = [stderr, stdout].filter(Boolean).join("\n").trim();
    throw new Error(`Build failed in ${workDir}:\n${detail || err.message}`);
  }

  try {
    const jsonl = fs.existsSync(tmpLog) ? fs.readFileSync(tmpLog, "utf8") : "";
    return parseMetaLog(jsonl, workDir, target);
  } finally {
    fs.rmSync(tmpLog, { force: true });
  }
}

function gitOutput(args, cwd = REPO_ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function hasRelevantWorkingTreeChanges() {
  const out = gitOutput([
    "status",
    "--porcelain",
    "--",
    "apps/extension",
    "packages/core",
    "packages/reader",
    "scripts/build.js",
    "scripts/build-content.js",
    "scripts/build-guards.js",
    "scripts/build-mermaid-theme.js",
    "scripts/b2-shared-closure.js",
    "scripts/firefox-manifest.js",
    "package.json",
  ]);
  return out.length > 0;
}

function getCacheDir() {
  return path.join(REPO_ROOT, "node_modules", ".cache", "biliscript-bundle-meta");
}

function buildCommitSnapshot(sha, target) {
  const shortSha = sha.slice(0, 7);
  const tmpWorktree = path.join(
    os.tmpdir(),
    `biliscript-size-wt-${shortSha}-${process.pid}-${Date.now()}`
  );
  const nmLink = path.join(tmpWorktree, "node_modules");
  const rootNm = path.join(REPO_ROOT, "node_modules");

  execFileSync("git", ["worktree", "add", "--detach", tmpWorktree, sha], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(rootNm, nmLink, linkType);
    return captureSnapshot(tmpWorktree, target);
  } finally {
    try {
      if (fs.existsSync(nmLink)) {
        fs.unlinkSync(nmLink);
      }
    } catch {
      try {
        fs.rmdirSync(nmLink);
      } catch {
      }
    }
    try {
      execFileSync("git", ["worktree", "remove", "--force", tmpWorktree], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
    }
    fs.rmSync(tmpWorktree, { recursive: true, force: true });
  }
}

function loadOrBuildGitBase(baseRef, target, noCache) {
  const sha = gitOutput(["rev-parse", "--verify", `${baseRef}^{commit}`]);
  const shortSha = sha.slice(0, 7);
  const cacheFile = path.join(getCacheDir(), `v3-${sha}-${target}.json`);
  if (!noCache && fs.existsSync(cacheFile)) {
    return {
      snapshot: JSON.parse(fs.readFileSync(cacheFile, "utf8")),
      label: `${baseRef} (${shortSha}, cached)`,
    };
  }
  const snapshot = buildCommitSnapshot(sha, target);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  return {
    snapshot,
    label: `${baseRef} (${shortSha})`,
  };
}

function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  const currentSnapshot = captureSnapshot(REPO_ROOT, args.target);

  if (args.save) {
    const savePath =
      args.save === "__DEFAULT__"
        ? path.join(getCacheDir(), `saved-${args.target}.json`)
        : path.resolve(REPO_ROOT, args.save);
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, JSON.stringify(currentSnapshot, null, 2) + "\n", "utf8");
    if (!args.json) {
      console.log(`Saved bundle snapshot to ${path.relative(REPO_ROOT, savePath)}`);
    }
  }

  let baseSnapshot;
  let baseLabel;
  let sameAsCurrent = false;

  if (args.baseline) {
    const baselinePath = path.resolve(REPO_ROOT, args.baseline);
    if (!fs.existsSync(baselinePath)) {
      throw new Error(`Baseline snapshot not found: ${baselinePath}`);
    }
    baseSnapshot = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
    baseLabel = path.relative(REPO_ROOT, baselinePath);
  } else {
    const effectiveBase = args.base || "HEAD";
    if (!args.base && !hasRelevantWorkingTreeChanges()) {
      const headShort = gitOutput(["rev-parse", "--short", "HEAD"]);
      baseSnapshot = currentSnapshot;
      baseLabel = `HEAD (${headShort})`;
      sameAsCurrent = true;
    } else {
      const loaded = loadOrBuildGitBase(effectiveBase, args.target, args.noCache);
      baseSnapshot = loaded.snapshot;
      baseLabel = loaded.label;
    }
  }

  const report = computeSnapshotDiff(baseSnapshot, currentSnapshot, {
    baseLabel,
    currentLabel: "working tree",
    sameAsCurrent,
    minDelta: args.minDelta,
  });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      formatDiffReport(report, {
        top: args.top,
        showAll: args.showAll,
        showTopModules: args.showTopModules,
        bundleFilters: args.bundleFilters,
      })
    );
  }

  if (args.failOnOver) {
    const anyOver = Object.values(report.bundles).some((b) => b.overLimit);
    if (anyOver) return 1;
  }
  return 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const code = runCli();
    if (code !== 0) process.exit(code);
  } catch (err) {
    console.error(`size:diff error: ${err.message}`);
    process.exit(1);
  }
}
