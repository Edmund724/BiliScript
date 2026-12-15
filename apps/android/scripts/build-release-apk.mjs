import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersionSync } from "../../../scripts/check-version-sync.mjs";
import { resolveAndroidSigningConfig } from "./signing-config.mjs";

const ANDROID_WORKSPACE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(ANDROID_WORKSPACE_DIR, "..", "..");
const ANDROID_PROJECT_DIR = path.join(ANDROID_WORKSPACE_DIR, "android");
const RELEASE_DIR = path.join(REPO_ROOT, "release");
const EXPECTED_APPLICATION_ID = "com.biliscript.android";
const EXPECTED_RELEASE_ABI = "arm64-v8a";
const REQUIRED_APK_ENTRIES = [
  `lib/${EXPECTED_RELEASE_ABI}/libquickjs.so`,
  "assets/biliscript-core.js",
  "assets/rich-media/index.html",
  "assets/rich-media/main.js",
  "assets/rich-media/styles.css"
];
const FORBIDDEN_APK_PREFIXES = ["assets/public/", "assets/capacitor.config.json"];

export function listZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const minEocdSize = 22;
  const maxCommentSize = 65535;
  const searchStart = Math.max(0, buf.length - minEocdSize - maxCommentSize);
  let eocdOffset = -1;
  for (let i = buf.length - minEocdSize; i >= searchStart; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error(`Invalid ZIP/APK archive (EOCD signature not found): ${zipPath}`);
  }
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdEnd = cdOffset + cdSize;
  const entries = [];
  let cursor = cdOffset;
  while (cursor < cdEnd) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Corrupt central directory entry in APK: ${zipPath}`);
    }
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const nameStart = cursor + 46;
    entries.push(buf.toString("utf8", nameStart, nameStart + nameLen));
    cursor = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function inspectApkEntries(entries) {
  const entrySet = new Set(entries);
  const errors = [];
  for (const required of REQUIRED_APK_ENTRIES) {
    if (!entrySet.has(required)) {
      errors.push(`APK missing required entry: ${required}`);
    }
  }
  const abiSet = new Set();
  for (const entry of entries) {
    const libMatch = /^lib\/([^/]+)\//.exec(entry);
    if (libMatch) abiSet.add(libMatch[1]);
    for (const forbidden of FORBIDDEN_APK_PREFIXES) {
      if (entry === forbidden || entry.startsWith(forbidden)) {
        errors.push(`APK contains forbidden legacy Capacitor/WebView entry: ${entry}`);
      }
    }
  }
  const abis = [...abiSet].sort();
  if (abis.length !== 1 || abis[0] !== EXPECTED_RELEASE_ABI) {
    errors.push(
      `Release APK must bundle only "${EXPECTED_RELEASE_ABI}" native libraries, found: ${abis.join(", ") || "(none)"}`
    );
  }
  return { ok: errors.length === 0, abis, errors };
}

export function parseAapt2BadgingPackage(output) {
  const line = String(output ?? "")
    .split(/\r?\n/)
    .find((item) => item.startsWith("package:"));
  if (!line) return null;
  const name = /name='([^']+)'/.exec(line)?.[1] ?? "";
  const versionCode = Number(/versionCode='(\d+)'/.exec(line)?.[1] ?? NaN);
  const versionName = /versionName='([^']+)'/.exec(line)?.[1] ?? "";
  return { name, versionCode, versionName };
}

function resolveAndroidBuildToolsDir(env = process.env) {
  const sdkDir = (env.ANDROID_HOME || env.ANDROID_SDK_ROOT || "").trim();
  if (!sdkDir) {
    throw new Error("ANDROID_HOME (or ANDROID_SDK_ROOT) is required to locate Android Build Tools.");
  }
  const preferred = path.join(sdkDir, "build-tools", "36.0.0");
  if (fs.existsSync(preferred)) return preferred;
  const buildToolsRoot = path.join(sdkDir, "build-tools");
  if (!fs.existsSync(buildToolsRoot)) {
    throw new Error(`Android build-tools directory not found under ${sdkDir}`);
  }
  const versions = fs
    .readdirSync(buildToolsRoot)
    .filter((name) => fs.statSync(path.join(buildToolsRoot, name)).isDirectory())
    .sort()
    .reverse();
  if (versions.length === 0) {
    throw new Error(`No Android build-tools versions installed under ${buildToolsRoot}`);
  }
  return path.join(buildToolsRoot, versions[0]);
}

function runProcess(command, args, options = {}) {
  if (process.platform === "win32" && /\.(?:bat|cmd)$/i.test(command)) {
    return execFileSync("cmd.exe", ["/d", "/c", command, ...args], options);
  }
  return execFileSync(command, args, options);
}

function verifyApkMetadataAndSignature(apkPath, expectedVersion, expectedVersionCode) {
  const buildToolsDir = resolveAndroidBuildToolsDir();
  const aapt2 = path.join(buildToolsDir, process.platform === "win32" ? "aapt2.exe" : "aapt2");
  const apksigner = path.join(
    buildToolsDir,
    process.platform === "win32" ? "apksigner.bat" : "apksigner"
  );

  const badging = runProcess(aapt2, ["dump", "badging", apkPath], {
    encoding: "utf8"
  });
  const pkg = parseAapt2BadgingPackage(badging);
  if (!pkg) {
    throw new Error(`Unable to parse package metadata from aapt2 dump badging: ${apkPath}`);
  }
  if (pkg.name !== EXPECTED_APPLICATION_ID) {
    throw new Error(`APK applicationId mismatch: expected ${EXPECTED_APPLICATION_ID}, got ${pkg.name}`);
  }
  if (pkg.versionName !== expectedVersion) {
    throw new Error(`APK versionName mismatch: expected ${expectedVersion}, got ${pkg.versionName}`);
  }
  if (pkg.versionCode !== expectedVersionCode) {
    throw new Error(
      `APK versionCode mismatch: expected ${expectedVersionCode}, got ${pkg.versionCode}`
    );
  }

  runProcess(apksigner, ["verify", "--print-certs", apkPath], {
    stdio: "pipe",
    encoding: "utf8"
  });
}

function buildReleaseApk() {
  const versionCheck = checkVersionSync({ rootDir: REPO_ROOT, allowMissingAndroid: false });
  if (!versionCheck.ok) {
    for (const message of versionCheck.errors) {
      console.error(`[build:android] ${message}`);
    }
    process.exit(1);
  }

  const signing = resolveAndroidSigningConfig({ androidProjectDir: ANDROID_PROJECT_DIR });
  if (!signing.ok) {
    console.error(`[build:android] ${signing.error}`);
    process.exit(1);
  }
  console.log(
    `[build:android] Version v${versionCheck.version} (versionCode=${versionCheck.expectedVersionCode}), signing source=${signing.source}, alias=${signing.keyAlias}`
  );

  console.log("[build:android] Building QuickJS core worker & rich-media static assets ...");
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  runProcess(pnpmCmd, ["--dir", ANDROID_WORKSPACE_DIR, "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit"
  });

  console.log("[build:android] Running Gradle :app:assembleRelease (R8 + arm64-v8a) ...");
  const gradlew = path.join(
    ANDROID_PROJECT_DIR,
    process.platform === "win32" ? "gradlew.bat" : "gradlew"
  );
  runProcess(gradlew, [":app:assembleRelease"], {
    cwd: ANDROID_PROJECT_DIR,
    stdio: "inherit"
  });

  const builtApkPath = path.join(
    ANDROID_PROJECT_DIR,
    "app",
    "build",
    "outputs",
    "apk",
    "release",
    "app-release.apk"
  );
  if (!fs.existsSync(builtApkPath)) {
    throw new Error(
      `Expected signed release APK not found at ${builtApkPath}. Verify signing config was accepted by Gradle.`
    );
  }

  const mappingPath = path.join(
    ANDROID_PROJECT_DIR,
    "app",
    "build",
    "outputs",
    "mapping",
    "release",
    "mapping.txt"
  );
  if (!fs.existsSync(mappingPath) || fs.statSync(mappingPath).size === 0) {
    throw new Error(`Expected non-empty R8 mapping file at ${mappingPath}`);
  }

  const entries = listZipEntries(builtApkPath);
  const entryCheck = inspectApkEntries(entries);
  if (!entryCheck.ok) {
    for (const message of entryCheck.errors) {
      console.error(`[build:android] ${message}`);
    }
    process.exit(1);
  }

  verifyApkMetadataAndSignature(
    builtApkPath,
    versionCheck.version,
    versionCheck.expectedVersionCode
  );

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const outputApkName = `BiliScript-v${versionCheck.version}-Android.apk`;
  const outputApkPath = path.join(RELEASE_DIR, outputApkName);
  fs.copyFileSync(builtApkPath, outputApkPath);
  const apkBytes = fs.statSync(outputApkPath).size;

  console.log(
    `[build:android] Signed Release APK ready: ${outputApkPath} (${apkBytes} bytes, ABIs=${entryCheck.abis.join(",")}, versionCode=${versionCheck.expectedVersionCode})`
  );
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  try {
    buildReleaseApk();
  } catch (error) {
    console.error(`[build:android] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
