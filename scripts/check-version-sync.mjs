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

function validateIosVersionConfig(xcconfigPath, pbxprojPath, parsedRoot, expectedVersionCode, errors) {
  if (!fs.existsSync(xcconfigPath)) {
    errors.push(`Missing iOS Deployment.xcconfig: ${xcconfigPath}`);
  } else {
    const xcconfigText = fs.readFileSync(xcconfigPath, "utf8");
    const marketingMatch = /^\s*MARKETING_VERSION\s*=\s*([^\r\n]+?)\s*$/m.exec(xcconfigText);
    const marketingVersion = marketingMatch ? marketingMatch[1].trim() : null;
    if (!marketingVersion) {
      errors.push(`Missing MARKETING_VERSION in ${xcconfigPath}`);
    } else if (parsedRoot && marketingVersion !== parsedRoot.normalized) {
      errors.push(
        `Version mismatch: root package.json has "${parsedRoot.normalized}", ` +
          `but ${xcconfigPath} declares MARKETING_VERSION = "${marketingVersion}"`
      );
    }

    const projectVersionMatch = /^\s*CURRENT_PROJECT_VERSION\s*=\s*([^\r\n]+?)\s*$/m.exec(xcconfigText);
    const projectVersion = projectVersionMatch ? projectVersionMatch[1].trim() : null;
    if (!projectVersion) {
      errors.push(`Missing CURRENT_PROJECT_VERSION in ${xcconfigPath}`);
    } else if (expectedVersionCode !== null && projectVersion !== String(expectedVersionCode)) {
      errors.push(
        `Version mismatch: expected CURRENT_PROJECT_VERSION = "${expectedVersionCode}", ` +
          `but ${xcconfigPath} declares "${projectVersion}"`
      );
    }
  }

  if (!fs.existsSync(pbxprojPath)) {
    errors.push(`Missing iOS Xcode project: ${pbxprojPath}`);
  } else {
    const pbxprojText = fs.readFileSync(pbxprojPath, "utf8");
    if (/\bMARKETING_VERSION\s*=/.test(pbxprojText)) {
      errors.push(
        `iOS Xcode project (${pbxprojPath}) must not hardcode MARKETING_VERSION; inherit from Deployment.xcconfig`
      );
    }
    if (/\bCURRENT_PROJECT_VERSION\s*=/.test(pbxprojText)) {
      errors.push(
        `iOS Xcode project (${pbxprojPath}) must not hardcode CURRENT_PROJECT_VERSION; inherit from Deployment.xcconfig`
      );
    }
  }
}

function validateHarmonyVersionConfig(appJson5Path, parsedRoot, expectedVersionCode, errors) {
  if (!fs.existsSync(appJson5Path)) {
    errors.push(`Missing Harmony AppScope/app.json5: ${appJson5Path}`);
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(appJson5Path, "utf8"));
  } catch (error) {
    errors.push(
      `Failed to parse Harmony AppScope/app.json5 (${appJson5Path}): ${error instanceof Error ? error.message : String(error)}`
    );
    return;
  }
  const app = parsed?.app;
  const versionName = typeof app?.versionName === "string" ? app.versionName.trim() : null;
  if (!versionName) {
    errors.push(`Missing app.versionName in ${appJson5Path}`);
  } else if (parsedRoot && versionName !== parsedRoot.normalized) {
    errors.push(
      `Version mismatch: root package.json has "${parsedRoot.normalized}", ` +
        `but ${appJson5Path} declares app.versionName = "${versionName}"`
    );
  }
  const versionCode = app?.versionCode;
  if (typeof versionCode !== "number" || !Number.isInteger(versionCode)) {
    errors.push(`Missing or non-integer app.versionCode in ${appJson5Path}`);
  } else if (expectedVersionCode !== null && versionCode !== expectedVersionCode) {
    errors.push(
      `Version mismatch: expected Harmony app.versionCode = ${expectedVersionCode}, ` +
        `but ${appJson5Path} declares ${versionCode}`
    );
  }
}

export function checkVersionSync({
  rootDir = REPO_ROOT,
  allowMissingAndroid = false,
  allowMissingIos = allowMissingAndroid,
  allowMissingHarmony = allowMissingAndroid
} = {}) {
  const errors = [];
  const rootPkgPath = path.join(rootDir, "package.json");
  const manifestPath = path.join(rootDir, "apps", "extension", "public", "manifest.json");
  const versionTsPath = path.join(rootDir, "packages", "core", "src", "settings", "version.ts");
  const androidDir = path.join(rootDir, "apps", "android");
  const androidPkgPath = path.join(androidDir, "package.json");
  const androidGradlePath = path.join(androidDir, "native", "app", "build.gradle.kts");
  const iosDir = path.join(rootDir, "apps", "ios");
  const iosXcconfigPath = path.join(iosDir, "iosApp", "Deployment.xcconfig");
  const iosPbxprojPath = path.join(iosDir, "iosApp", "BiliScript.xcodeproj", "project.pbxproj");
  const harmonyDir = path.join(rootDir, "apps", "harmony");
  const harmonyAppJson5Path = path.join(harmonyDir, "arkui", "AppScope", "app.json5");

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

  const expectedVersionCode = parsedRoot ? deriveAndroidVersionCode(parsedRoot.normalized) : null;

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
    errors.push(`Missing Android host project required for version sync: ${androidDir}`);
  }

  let iosChecked = false;
  const hasIosHost = fs.existsSync(iosXcconfigPath) || fs.existsSync(iosPbxprojPath);
  if (hasIosHost) {
    iosChecked = true;
    validateIosVersionConfig(iosXcconfigPath, iosPbxprojPath, parsedRoot, expectedVersionCode, errors);
  } else if (!allowMissingIos) {
    errors.push(`Missing iOS host project required for version sync: ${iosDir}`);
  }

  let harmonyChecked = false;
  const hasHarmonyHost = fs.existsSync(harmonyAppJson5Path);
  if (hasHarmonyHost) {
    harmonyChecked = true;
    validateHarmonyVersionConfig(harmonyAppJson5Path, parsedRoot, expectedVersionCode, errors);
  } else if (!allowMissingHarmony) {
    errors.push(`Missing Harmony host project required for version sync: ${harmonyDir}`);
  }

  const checkedSources = 3 + (androidChecked ? 1 : 0) + (iosChecked ? 1 : 0) + (harmonyChecked ? 1 : 0);
  return {
    ok: errors.length === 0,
    version: parsedRoot?.normalized ?? null,
    expectedVersionCode,
    checkedSources,
    androidChecked,
    iosChecked,
    harmonyChecked,
    errors
  };
}

function runCli(argv = process.argv.slice(2)) {
  const allowMissingAndroid = argv.includes("--allow-missing-android");
  const allowMissingIos = argv.includes("--allow-missing-ios") || allowMissingAndroid;
  const allowMissingHarmony = argv.includes("--allow-missing-harmony") || allowMissingAndroid;
  const quiet = argv.includes("--quiet");
  const result = checkVersionSync({ allowMissingAndroid, allowMissingIos, allowMissingHarmony });
  if (!result.ok) {
    for (const message of result.errors) {
      console.error(`[version-sync] ${message}`);
    }
    process.exit(1);
  }
  if (!quiet) {
    console.log(
      `Version sync passed (${result.checkedSources} sources): v${result.version} (mobile build=${result.expectedVersionCode})`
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
