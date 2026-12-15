import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkVersionSync,
  deriveAndroidVersionCode,
  parseStrictSemver
} from "../../scripts/check-version-sync.mjs";

const tempDirs: string[] = [];

function createTempWorkspace({
  rootVersion = "2.9.0",
  manifestVersion = "2.9.0",
  coreVersion = "2.9.0",
  androidPkgVersion = "0.0.0",
  includeAndroid = true,
  gradleBody
}: {
  rootVersion?: string;
  manifestVersion?: string;
  coreVersion?: string;
  androidPkgVersion?: string;
  includeAndroid?: boolean;
  gradleBody?: string;
} = {}): string {
  const dir = fs.mkdtempSync(path.resolve(os.tmpdir(), "biliscript-version-sync-"));
  tempDirs.push(dir);

  fs.writeFileSync(path.resolve(dir, "package.json"), JSON.stringify({ name: "biliscript", version: rootVersion }), "utf8");
  fs.mkdirSync(path.resolve(dir, "apps", "extension", "public"), { recursive: true });
  fs.writeFileSync(
    path.resolve(dir, "apps", "extension", "public", "manifest.json"),
    JSON.stringify({ manifest_version: 3, version: manifestVersion }),
    "utf8"
  );
  fs.mkdirSync(path.resolve(dir, "packages", "core", "src", "settings"), { recursive: true });
  fs.writeFileSync(
    path.resolve(dir, "packages", "core", "src", "settings", "version.ts"),
    `export const BILISCRIPT_VERSION = "${coreVersion}";\n`,
    "utf8"
  );

  if (includeAndroid) {
    fs.mkdirSync(path.resolve(dir, "apps", "android", "android", "app"), { recursive: true });
    fs.writeFileSync(
      path.resolve(dir, "apps", "android", "package.json"),
      JSON.stringify({ name: "@biliscript/android", version: androidPkgVersion, private: true }),
      "utf8"
    );
    const defaultGradle = [
      'val workspace = rootDir.resolve("../../..")',
      'val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String',
      'val (major, minor, patch) = appVersion.split(\'.\').map(String::toInt)',
      "android {",
      "    defaultConfig {",
      "        versionName = appVersion",
      "        versionCode = major * 1_000_000 + minor * 1_000 + patch",
      "    }",
      "}"
    ].join("\n");
    fs.writeFileSync(
      path.resolve(dir, "apps", "android", "android", "app", "build.gradle.kts"),
      gradleBody ?? defaultGradle,
      "utf8"
    );
  }

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("四源单源版本一致性守卫", () => {
  it("当前仓库四源版本校验通过并确定性派生 Android versionCode", () => {
    const result = checkVersionSync();
    expect(result.ok).toBe(true);
    expect(result.checkedSources).toBe(4);
    expect(result.androidChecked).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(result.expectedVersionCode).toBe(deriveAndroidVersionCode(result.version!));
  });

  it("解析严格三段版本号并拦截超出 versionCode 进位范围的版本", () => {
    expect(parseStrictSemver("2.9.0")).toEqual({ major: 2, minor: 9, patch: 0, normalized: "2.9.0" });
    expect(deriveAndroidVersionCode("2.9.0")).toBe(2_009_000);
    expect(deriveAndroidVersionCode("3.12.45")).toBe(3_012_045);
    expect(parseStrictSemver("2.1000.0")).toBeNull();
    expect(parseStrictSemver("2.9.0-beta.1")).toBeNull();
    expect(parseStrictSemver("v2.9.0")).toBeNull();
  });

  it("扩展清单、核心常量或安卓子包版本不一致时阻断", () => {
    const manifestDrift = checkVersionSync({
      rootDir: createTempWorkspace({ rootVersion: "2.9.1", manifestVersion: "2.9.0", coreVersion: "2.9.1" })
    });
    expect(manifestDrift.ok).toBe(false);
    expect(manifestDrift.errors.join("\n")).toContain("manifest.json");

    const coreDrift = checkVersionSync({
      rootDir: createTempWorkspace({ rootVersion: "2.9.1", manifestVersion: "2.9.1", coreVersion: "2.9.0" })
    });
    expect(coreDrift.ok).toBe(false);
    expect(coreDrift.errors.join("\n")).toContain("version.ts");

    const androidPkgDrift = checkVersionSync({
      rootDir: createTempWorkspace({ rootVersion: "2.9.1", manifestVersion: "2.9.1", coreVersion: "2.9.1", androidPkgVersion: "2.8.0" })
    });
    expect(androidPkgDrift.ok).toBe(false);
    expect(androidPkgDrift.errors.join("\n")).toContain("apps/android/package.json");
  });

  it("Gradle 硬编码 versionName 或篡改 versionCode 派生公式时阻断", () => {
    const hardcodedName = checkVersionSync({
      rootDir: createTempWorkspace({
        gradleBody: [
          'val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String',
          'versionName = "2.9.0"',
          "versionCode = major * 1_000_000 + minor * 1_000 + patch"
        ].join("\n")
      })
    });
    expect(hardcodedName.ok).toBe(false);
    expect(hardcodedName.errors.join("\n")).toContain("hardcode versionName");

    const hardcodedCode = checkVersionSync({
      rootDir: createTempWorkspace({
        gradleBody: [
          'val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String',
          "versionName = appVersion",
          "versionCode = 2009000"
        ].join("\n")
      })
    });
    expect(hardcodedCode.ok).toBe(false);
    expect(hardcodedCode.errors.join("\n")).toContain("hardcode versionCode");
  });

  it("AMO 源码包缺少 apps/android 源码（含 pnpm install 产生的空壳 node_modules）时，仅显式 allowMissingAndroid 允许退化为三源校验", () => {
    const amoDir = createTempWorkspace({ includeAndroid: false });
    fs.mkdirSync(path.resolve(amoDir, "apps", "android", "node_modules"), { recursive: true });

    const strictRes = checkVersionSync({ rootDir: amoDir, allowMissingAndroid: false });
    expect(strictRes.ok).toBe(false);
    expect(strictRes.errors.join("\n")).toContain("Missing Android host project");

    const amoRes = checkVersionSync({ rootDir: amoDir, allowMissingAndroid: true });
    expect(amoRes.ok).toBe(true);
    expect(amoRes.checkedSources).toBe(3);
    expect(amoRes.androidChecked).toBe(false);
  });
});
