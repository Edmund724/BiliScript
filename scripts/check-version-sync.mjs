import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STRICT_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const MAX_VERSION_CODE_MAJOR = 2146;
const MAX_VERSION_CODE_PART = 999;

export function parseStrictSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = STRICT_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch) ||
    major > MAX_VERSION_CODE_MAJOR ||
    minor > MAX_VERSION_CODE_PART ||
    patch > MAX_VERSION_CODE_PART
  ) {
    return null;
  }
  return { major, minor, patch, normalized: `${major}.${minor}.${patch}` };
}

export function deriveAndroidVersionCode(version) {
  const parsed = parseStrictSemver(version);
  if (!parsed) {
    throw new Error(`Invalid strict semver for Android versionCode derivation: ${String(version)}`);
  }
  return parsed.major * 1_000_000 + parsed.minor * 1_000 + parsed.patch;
}

function readJsonVersion(filePath, label, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing ${label}: ${filePath}`);
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return typeof parsed?.version === "string" ? parsed.version.trim() : "";
  } catch (error) {
    errors.push(`Failed to parse ${label} (${filePath}): ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function validateAndroidGradleDerivation(gradlePath, errors) {
  if (!fs.existsSync(gradlePath)) {
    errors.push(`Missing Android Gradle config: ${gradlePath}`);
    return false;
  }
  const gradleText = fs.readFileSync(gradlePath, "utf8");
  const readsRootPackageJson =
    /workspace\.resolve\(\s*"package\.json"\s*\)/.test(gradleText) &&
    /\["version"\]/.test(gradleText);
  if (!readsRootPackageJson) {
    errors.push(
      `Android Gradle (${gradlePath}) must derive appVersion directly from root package.json`
    );
  }
  if (/\bversionName\s*=\s*"/.test(gradleText)) {
    errors.push(`Android Gradle (${gradlePath}) must not hardcode versionName`);
  } else if (!/\bversionName\s*=\s*appVersion\b/.test(gradleText)) {
    errors.push(`Android Gradle (${gradlePath}) must assign versionName = appVersion`);
  }
  if (/\bversionCode\s*=\s*\d/.test(gradleText)) {
    errors.push(`Android Gradle (${gradlePath}) must not hardcode versionCode`);
  } else if (
    !/\bversionCode\s*=\s*major\s*\*\s*1_000_000\s*\+\s*minor\s*\*\s*1_000\s*\+\s*patch\b/.test(
      gradleText
    )
  ) {
    errors.push(
      `Android Gradle (${gradlePath}) must derive versionCode via major * 1_000_000 + minor * 1_000 + patch`
    );
  }
  return true;
}

export function checkVersionSync({ rootDir = REPO_ROOT, allowMissingAndroid = false } = {}) {
  const errors = [];
  const rootPkgPath = path.join(rootDir, "package.json");
  const manifestPath = path.join(rootDir, "apps", "extension", "public", "manifest.json");
  const versionTsPath = path.join(rootDir, "packages", "core", "src", "settings", "version.ts");
  const androidDir = path.join(rootDir, "apps", "android");
  const androidPkgPath = path.join(androidDir, "package.json");
  const androidGradlePath = path.join(androidDir, "android", "app", "build.gradle.kts");

  const rootVersion = readJsonVersion(rootPkgPath, "root package.json", errors);
  const parsedRoot = rootVersion ? parseStrictSemver(rootVersion) : null;
  if (rootVersion !== null && !parsedRoot) {
    errors.push(
      `Root package.json version "${rootVersion}" must be strict X.Y.Z with minor/patch <= ${MAX_VERSION_CODE_PART}`
    );
  }

  const manifestVersion = readJsonVersion(manifestPath, "extension manifest.json", errors);
  if (parsedRoot && manifestVersion !== null && manifestVersion !== parsedRoot.normalized) {
    errors.push(
      `Version mismatch: root package.json has "${parsedRoot.normalized}", ` +
        `but apps/extension/public/manifest.json has "${manifestVersion}"`
    );
  }

  if (!fs.existsSync(versionTsPath)) {
    errors.push(`Missing core version constant: ${versionTsPath}`);
  } else {
    const versionTsText = fs.readFileSync(versionTsPath, "utf8");
    const match = /export const BILISCRIPT_VERSION = "([^"]+)";?/.exec(versionTsText);
    const coreVersion = match ? match[1].trim() : null;
    if (!coreVersion) {
      errors.push(`Unparseable BILISCRIPT_VERSION in ${versionTsPath}`);
    } else if (parsedRoot && coreVersion !== parsedRoot.normalized) {
      errors.push(
        `Version mismatch: root package.json has "${parsedRoot.normalized}", ` +
          `but packages/core/src/settings/version.ts declares "${coreVersion}"`
      );
    }
  }

  let androidChecked = false;
  const hasAndroidHost = fs.existsSync(androidPkgPath) || fs.existsSync(androidGradlePath);
  if (hasAndroidHost) {
    androidChecked = true;
    const androidPkgVersion = readJsonVersion(androidPkgPath, "apps/android/package.json", errors);
    if (
      parsedRoot &&
      androidPkgVersion !== null &&
      androidPkgVersion !== "0.0.0" &&
      androidPkgVersion !== parsedRoot.normalized
    ) {
      errors.push(
        `Version drift: apps/android/package.json must stay "0.0.0" (private workspace) or match "${parsedRoot.normalized}", found "${androidPkgVersion}"`
      );
    }
    validateAndroidGradleDerivation(androidGradlePath, errors);
  } else if (!allowMissingAndroid) {
    errors.push(`Missing Android host project required for four-source version sync: ${androidDir}`);
  }

  const expectedVersionCode = parsedRoot ? deriveAndroidVersionCode(parsedRoot.normalized) : null;
  return {
    ok: errors.length === 0,
    version: parsedRoot?.normalized ?? null,
    expectedVersionCode,
    checkedSources: androidChecked ? 4 : 3,
    androidChecked,
    errors
  };
}

function runCli(argv = process.argv.slice(2)) {
  const allowMissingAndroid = argv.includes("--allow-missing-android");
  const quiet = argv.includes("--quiet");
  const result = checkVersionSync({ allowMissingAndroid });
  if (!result.ok) {
    for (const message of result.errors) {
      console.error(`[version-sync] ${message}`);
    }
    process.exit(1);
  }
  if (!quiet) {
    console.log(
      `Version sync passed (${result.checkedSources} sources): v${result.version} (Android versionCode=${result.expectedVersionCode})`
    );
  }
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  runCli();
}
