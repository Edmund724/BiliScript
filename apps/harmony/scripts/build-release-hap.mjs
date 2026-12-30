import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersionSync } from "../../../scripts/check-version-sync.mjs";

const HARMONY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(HARMONY_DIR, "..", "..");
const RELEASE_DIR = path.join(REPO_ROOT, "release");
const LOCAL_PROPERTIES_PATH = path.join(HARMONY_DIR, "local.properties");
const REPORT_PATH = path.join(HARMONY_DIR, "build", "reports", "unsigned-hap.json");
const EXPECTED_BUNDLE_NAME = "com.biliscript.app";
const EXPECTED_ABIS = ["arm64-v8a", "x86_64"];

function parseLocalProperties(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const map = {};
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    map[key] = value;
  }
  return map;
}

function resolveHarmonyEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const props = parseLocalProperties(LOCAL_PROPERTIES_PATH);
  const pickPath = (propKey, envKey) => {
    const raw = (env[envKey] || props[propKey] || "").trim();
    if (!raw) return "";
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Configured path for ${propKey}/${envKey} does not exist: ${resolved}`);
    }
    return resolved;
  };

  const harmonyHome = pickPath("harmony.home", "HARMONY_HOME");
  const javaHome = pickPath("java.home", "JAVA_HOME");
  const gradleHome = pickPath("gradle.user.home", "GRADLE_USER_HOME");
  const konanDir = pickPath("konan.data.dir", "KONAN_DATA_DIR");
  const sdkDir = pickPath("sdk.dir", "DEVECO_SDK_HOME");
  if (!sdkDir) {
    throw new Error(
      "Missing HarmonyOS SDK path. Configure sdk.dir in apps/harmony/local.properties or set DEVECO_SDK_HOME."
    );
  }

  const kitDir = path.dirname(sdkDir);
  const toolchainsDir = path.join(sdkDir, "default", "openharmony", "toolchains");
  const pathEntries = [];
  if (javaHome) {
    env.JAVA_HOME = javaHome;
    pathEntries.push(path.join(javaHome, "bin"));
  }
  if (gradleHome) env.GRADLE_USER_HOME = gradleHome;
  if (konanDir) env.KONAN_DATA_DIR = konanDir;
  env.DEVECO_SDK_HOME = sdkDir;
  env.DEVECO_NODE_HOME = path.dirname(process.execPath);
  if (fs.existsSync(path.join(kitDir, "bin"))) pathEntries.push(path.join(kitDir, "bin"));
  if (fs.existsSync(toolchainsDir)) pathEntries.push(toolchainsDir);
  if (harmonyHome) {
    env.HVIGOR_USER_HOME = env.HVIGOR_USER_HOME || path.join(harmonyHome, "cache", "hvigor");
    env.NODE_COMPILE_CACHE = env.NODE_COMPILE_CACHE || path.join(harmonyHome, "cache", "node");
    env.NPM_CONFIG_CACHE = env.NPM_CONFIG_CACHE || path.join(harmonyHome, "cache", "package-cache");
  }
  const existingPath = env.PATH || env.Path || "";
  const mergedPath = [...pathEntries, existingPath].filter(Boolean).join(path.delimiter);
  env.PATH = mergedPath;
  if (process.platform === "win32") env.Path = mergedPath;
  return env;
}

function runGradle(env) {
  const args = ["-p", HARMONY_DIR, "assembleUnsignedHap", "--no-daemon", "--console=plain"];
  if (process.platform === "win32") {
    execFileSync("cmd.exe", ["/d", "/c", path.join(HARMONY_DIR, "gradlew.bat"), ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: "inherit"
    });
    return;
  }
  execFileSync("sh", [path.join(HARMONY_DIR, "gradlew"), ...args], {
    cwd: REPO_ROOT,
    env,
    stdio: "inherit"
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function verifyUnsignedHapReport(report, actualSha, expectedVersion, expectedVersionCode) {
  if (report.bundleName !== EXPECTED_BUNDLE_NAME) {
    throw new Error(`HAP bundleName mismatch: expected ${EXPECTED_BUNDLE_NAME}, got ${report.bundleName}`);
  }
  if (report.versionName !== expectedVersion) {
    throw new Error(`HAP versionName mismatch: expected ${expectedVersion}, got ${report.versionName}`);
  }
  if (report.versionCode !== expectedVersionCode) {
    throw new Error(`HAP versionCode mismatch: expected ${expectedVersionCode}, got ${report.versionCode}`);
  }
  const abis = Array.isArray(report.abis) ? [...report.abis].sort() : [];
  if (abis.join(",") !== EXPECTED_ABIS.join(",")) {
    throw new Error(`HAP ABIs mismatch: expected ${EXPECTED_ABIS.join(",")}, got ${abis.join(",")}`);
  }
  if (!report.sha256 || String(report.sha256).toLowerCase() !== actualSha.toLowerCase()) {
    throw new Error(`HAP SHA-256 mismatch: report=${report.sha256}, actual=${actualSha}`);
  }
}

function buildReleaseHap() {
  const versionCheck = checkVersionSync({ rootDir: REPO_ROOT, allowMissingAndroid: false });
  if (!versionCheck.ok) {
    for (const message of versionCheck.errors) {
      console.error(`[build:harmony] ${message}`);
    }
    process.exit(1);
  }

  const env = resolveHarmonyEnv();
  console.log(
    `[build:harmony] Version v${versionCheck.version} (versionCode=${versionCheck.expectedVersionCode}), building unsigned dual-ABI HAP ...`
  );
  runGradle(env);

  if (!fs.existsSync(REPORT_PATH)) {
    throw new Error(`Expected build report not found: ${REPORT_PATH}`);
  }
  const report = JSON.parse(fs.readFileSync(REPORT_PATH, "utf8"));
  if (!report.hap || !fs.existsSync(report.hap)) {
    throw new Error(`Expected unsigned HAP not found: ${report.hap}`);
  }

  const actualSha = sha256File(report.hap);
  verifyUnsignedHapReport(report, actualSha, versionCheck.version, versionCheck.expectedVersionCode);

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const outputName = `BiliScript-v${versionCheck.version}-HarmonyOS-unsigned.hap`;
  const outputPath = path.join(RELEASE_DIR, outputName);
  const checksumPath = `${outputPath}.sha256`;
  fs.copyFileSync(report.hap, outputPath);
  fs.writeFileSync(checksumPath, `${actualSha}  ${outputName}\n`, "utf8");
  const bytes = fs.statSync(outputPath).size;

  console.log(
    `[build:harmony] Unsigned HAP ready: ${outputPath} (${bytes} bytes, ABIs=${EXPECTED_ABIS.join(",")}, versionCode=${versionCheck.expectedVersionCode}, sha256=${actualSha})`
  );
  console.log(`[build:harmony] Checksum file: ${checksumPath}`);
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  try {
    buildReleaseHap();
  } catch (error) {
    console.error(`[build:harmony] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
