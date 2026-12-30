import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { checkVersionSync } from "../../scripts/check-version-sync.mjs";

const versionSync = checkVersionSync({ allowMissingAndroid: true, allowMissingIos: true, allowMissingHarmony: false });
if (!versionSync.ok) {
  throw new Error(versionSync.errors.map(message => `[version-sync] ${message}`).join("\n"));
}

const arkui = resolve(import.meta.dirname, "arkui");
const entry = join(arkui, "entry");
const { bundleName } = JSON.parse(readFileSync(join(arkui, "AppScope/app.json5"), "utf8")).app;
const reserved = new Set(["oh", "ohos", "harmony", "harmonyos", "openharmony", "system"]);
const invalid = bundleName.split(".").find(part => reserved.has(part.toLowerCase()));
if (invalid) throw new Error(`包名 ${bundleName} 包含华为保留段 ${invalid}，请修改 AppScope/app.json5 后重新申请 APP ID。`);
const windows = process.platform === "win32";
const platform = { win32: "mingw", darwin: "macos", linux: "linux" }[process.platform];
const konan = process.env.KONAN_DATA_DIR || join(homedir(), ".konan");
const version = process.argv[2];
const emulatorOnly = process.argv[3] === "--emulator";
const inputHap = process.argv[emulatorOnly ? 4 : 3];
const target = emulatorOnly ? "emulator" : "default";
const [distribution] = readdirSync(konan).filter(name => name.startsWith("kotlin-native-prebuilt-") && name.endsWith("-" + version));
if (!distribution) throw new Error("请先在当前 KONAN_DATA_DIR 编译 CPF 目标。");
const properties = readFileSync(join(konan, distribution, "konan/konan.properties"), "utf8");

function dependency(key) {
  const name = properties.split(/\r?\n/).find(line => line.split("=")[0].trim() === key)?.split("=")[1].trim();
  if (!name) throw new Error("CPF 工具链未声明 " + key);
  return join(konan, "dependencies", name);
}

const llvm = dependency("llvmOhos." + platform + "_" + process.arch);
const env = { ...process.env, PATH: join(llvm, "bin") + delimiter + process.env.PATH };
const hms = dependency("additionalTargetSysRoot.ohos");

function cli(name, ...args) {
  const command = windows ? ["cmd.exe", "/d", "/c", name + ".bat"] : [name];
  execFileSync(command[0], [...command.slice(1), ...args], { cwd: arkui, stdio: "inherit" });
}

function assemble() {
  cli("ohpm", "--version");
  cli("ohpm", "install", "--all");
  cli("hvigorw", "--version");
  cli("hvigorw", "--mode", "module", "-p", "module=entry@" + target, "-p", "product=default",
    "-p", "buildMode=debug", "assembleHap", "--no-daemon");
  return join(entry, "build/default/outputs", target, "entry-" + target + "-unsigned.hap");
}

function check(hap) {
  const raw = ["biliscript-core.js", "replay.js", "network.js", "about.json", "settings-search-index.json",
    "reading-font.json", "MiSans-LICENSE.pdf", "sample-15.webp", "sample-20.webp", "logo.png", "third-party-notices.txt"]
    .map(name => "resources/rawfile/" + name);
  const fontDir = "resources/rawfile/composeResources/com.hrm.latex.fonts.katex.resources/font/";
  const fonts = readdirSync(join(entry, "src/main", fontDir)).filter(name => name.endsWith(".ttf"));
  if (fonts.length !== 20) throw new Error("请运行 prepareLatexFonts，检查 20 款离线 KaTeX 字体。");
  raw.push(...fonts.map(name => fontDir + name));
  const abis = emulatorOnly ? { x86_64: "ohos_x64" } : { "arm64-v8a": "ohos_arm64", x86_64: "ohos_x64" };
  const names = ["libentry.so", "libkn.so", "libskikobridge.so", "libc++_shared.so"];
  const entries = execFileSync("jar", ["tf", hap], { encoding: "utf8" }).split(/\r?\n/);
  for (const path of entries) {
    const abi = /^libs\/([^/]+)\//.exec(path)?.[1];
    if (abi && !Object.hasOwn(abis, abi)) throw new Error("HAP 包含非目标架构：" + abi);
  }
  const files = ["module.json", "ets/modules.abc", ...raw, ...Object.keys(abis).flatMap(abi => names.map(name => "libs/" + abi + "/" + name))];
  for (const file of files) {
    if (entries.filter(path => path === file).length !== 1) throw new Error("包内文件缺失或重复，检查 " + file);
  }
  using temp = mkdtempDisposableSync(join(tmpdir(), "biliscript-hap-"));
  execFileSync("jar", ["xf", hap, ...files], { cwd: temp.path });
  const { app } = JSON.parse(readFileSync(join(temp.path, "module.json"), "utf8"));
  if (app.bundleName !== bundleName || app.compileSdkType !== "HarmonyOS" ||
      !app.debug || app.minAPIVersion !== 50005017) {
    throw new Error("请核对离线样本的包名、HarmonyOS debug 模式和最低兼容版本 5.0.5(17)。");
  }
  if (app.versionName !== versionSync.version || app.versionCode !== versionSync.expectedVersionCode) {
    throw new Error(`HAP 版本 (${app.versionName}/${app.versionCode}) 与根 package.json (${versionSync.version}/${versionSync.expectedVersionCode}) 不一致。`);
  }
  for (const path of raw) {
    const packed = readFileSync(join(temp.path, path));
    if (!packed.length || !packed.equals(readFileSync(join(entry, "src/main", path)))) {
      throw new Error(`HAP 中的 ${path} 为空或与本次构建不一致，请重新打包。`);
    }
  }
  for (const [abi, target] of Object.entries(abis)) {
    execFileSync(process.execPath, [
      join(import.meta.dirname, "verify-native.mjs"), join(temp.path, "libs", abi), dependency("targetSysRoot." + target), hms
    ], { env, stdio: "inherit" });
  }
  const sha256 = createHash("sha256").update(readFileSync(hap)).digest("hex");
  return { hap, bundleName, versionName: app.versionName, versionCode: app.versionCode, sha256, abis: Object.keys(abis), minAPIVersion: app.minAPIVersion, targetAPIVersion: app.targetAPIVersion,
    compileSdk: app.compileSdkVersion, cpf: version };
}

const report = JSON.stringify(check(inputHap ? resolve(inputHap) : assemble()));
if (!inputHap) {
  const reports = join(import.meta.dirname, "build/reports");
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, emulatorOnly ? "emulator-hap.json" : "unsigned-hap.json"), report + "\n");
}
console.log(report);
