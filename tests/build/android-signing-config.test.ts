import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SIGNING_ENV_KEYS,
  formatKeystoreProperties,
  parseSimpleProperties,
  resolveAndroidSigningConfig
} from "../../apps/android/scripts/signing-config.mjs";
import {
  inspectApkEntries,
  parseAapt2BadgingPackage
} from "../../apps/android/scripts/build-release-apk.mjs";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.resolve(os.tmpdir(), "biliscript-android-signing-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Android 正式签名配置解析与 Release APK 守卫", () => {
  it("按 环境变量 > 项目 keystore.properties > 用户级 keystore.properties 顺序解析签名配置", () => {
    const dir = createTempDir();
    const projectDir = path.resolve(dir, "android");
    const userDir = path.resolve(dir, "user-keys");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(userDir, { recursive: true });

    const envKeystore = path.resolve(dir, "env.jks");
    const projectKeystore = path.resolve(projectDir, "project.jks");
    const userKeystore = path.resolve(userDir, "release.jks");
    fs.writeFileSync(envKeystore, "fake-jks");
    fs.writeFileSync(projectKeystore, "fake-jks");
    fs.writeFileSync(userKeystore, "fake-jks");

    const userProps = path.resolve(userDir, "keystore.properties");
    fs.writeFileSync(
      userProps,
      formatKeystoreProperties({
        storeFile: userKeystore,
        storePassword: "secret-user",
        keyAlias: "user-alias",
        keyPassword: "secret-user"
      }),
      "utf8"
    );

    const fromUser = resolveAndroidSigningConfig({
      env: {},
      androidProjectDir: projectDir,
      userPropsPath: userProps
    });
    expect(fromUser.ok).toBe(true);
    expect(fromUser.source).toBe("user-properties");
    expect(fromUser.storeFile).toBe(path.resolve(userKeystore));
    expect(fromUser.keyAlias).toBe("user-alias");

    const projectProps = path.resolve(projectDir, "keystore.properties");
    fs.writeFileSync(
      projectProps,
      formatKeystoreProperties({
        storeFile: "project.jks",
        storePassword: "secret-project",
        keyAlias: "project-alias",
        keyPassword: "secret-project"
      }),
      "utf8"
    );

    const fromProject = resolveAndroidSigningConfig({
      env: {},
      androidProjectDir: projectDir,
      userPropsPath: userProps
    });
    expect(fromProject.ok).toBe(true);
    expect(fromProject.source).toBe("project-properties");
    expect(fromProject.storeFile).toBe(path.resolve(projectKeystore));

    const fromEnv = resolveAndroidSigningConfig({
      env: {
        [SIGNING_ENV_KEYS.storeFile]: envKeystore,
        [SIGNING_ENV_KEYS.storePassword]: "secret-env",
        [SIGNING_ENV_KEYS.keyAlias]: "env-alias"
      },
      androidProjectDir: projectDir,
      userPropsPath: userProps
    });
    expect(fromEnv.ok).toBe(true);
    expect(fromEnv.source).toBe("env");
    expect(fromEnv.storeFile).toBe(path.resolve(envKeystore));
    expect(fromEnv.keyAlias).toBe("env-alias");
  });

  it("签名配置缺失或不完整时返回失败并指明原因", () => {
    const dir = createTempDir();
    const missing = resolveAndroidSigningConfig({
      env: {},
      androidProjectDir: dir,
      userPropsPath: path.resolve(dir, "absent.properties")
    });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("init-signing.mjs");

    const incompleteEnv = resolveAndroidSigningConfig({
      env: { [SIGNING_ENV_KEYS.storeFile]: path.resolve(dir, "missing.jks") },
      androidProjectDir: dir,
      userPropsPath: path.resolve(dir, "absent.properties")
    });
    expect(incompleteEnv.ok).toBe(false);
    expect(incompleteEnv.error).toContain(SIGNING_ENV_KEYS.storePassword);
  });

  it("Windows 路径写入 keystore.properties 时统一规范为正斜杠并可无损回读", () => {
    const content = formatKeystoreProperties({
      storeFile: "C:\\Users\\alice\\.biliscript-keys\\release.jks",
      storePassword: "p@ss\\word",
      keyAlias: "biliscript",
      keyPassword: "p@ss\\word"
    });
    expect(content).toContain("storeFile=C:/Users/alice/.biliscript-keys/release.jks");
    const parsed = parseSimpleProperties(content);
    expect(parsed.storeFile).toBe("C:/Users/alice/.biliscript-keys/release.jks");
    expect(parsed.storePassword).toBe("p@ss\\word");
    expect(parsed.keyAlias).toBe("biliscript");
  });

  it("Release APK 产检校验仅含 arm64-v8a、必需资产齐全且无 Capacitor 残留", () => {
    const valid = inspectApkEntries([
      "AndroidManifest.xml",
      "lib/arm64-v8a/libquickjs.so",
      "assets/biliscript-core.js",
      "assets/rich-media/index.html",
      "assets/rich-media/main.js",
      "assets/rich-media/styles.css"
    ]);
    expect(valid.ok).toBe(true);
    expect(valid.abis).toEqual(["arm64-v8a"]);

    const extraAbi = inspectApkEntries([
      "lib/arm64-v8a/libquickjs.so",
      "lib/x86_64/libquickjs.so",
      "assets/biliscript-core.js",
      "assets/rich-media/index.html",
      "assets/rich-media/main.js",
      "assets/rich-media/styles.css"
    ]);
    expect(extraAbi.ok).toBe(false);
    expect(extraAbi.errors.join("\n")).toContain("arm64-v8a");

    const capacitorLeak = inspectApkEntries([
      "lib/arm64-v8a/libquickjs.so",
      "assets/biliscript-core.js",
      "assets/rich-media/index.html",
      "assets/rich-media/main.js",
      "assets/rich-media/styles.css",
      "assets/capacitor.config.json"
    ]);
    expect(capacitorLeak.ok).toBe(false);
    expect(capacitorLeak.errors.join("\n")).toContain("Capacitor");
  });

  it("正确解析 aapt2 dump badging 的包名与版本字段", () => {
    const parsed = parseAapt2BadgingPackage(
      "package: name='com.biliscript.android' versionCode='2009000' versionName='2.9.0' platformBuildVersionName='17'"
    );
    expect(parsed).toEqual({
      name: "com.biliscript.android",
      versionCode: 2009000,
      versionName: "2.9.0"
    });
  });
});
