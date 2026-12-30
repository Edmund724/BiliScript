import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";

const [directory, ...sysroots] = process.argv.slice(2);
if (!directory || !sysroots.length) {
  throw new Error("请传入 ABI 目录和系统库路径。\nnode apps/harmony/verify-native.mjs <ABI 目录> <OHOS sysroot> [HMS sysroot]");
}

const abi = basename(resolve(directory));
const arch = new Map([["arm64-v8a", "aarch64"], ["x86_64", "x86_64"]]).get(abi);
if (!arch) throw new Error(`未知 ABI 目录 ${abi}，请使用 arm64-v8a 或 x86_64。`);

function inspect(files) {
  const objects = JSON.parse(execFileSync("llvm-readobj", [
    "--elf-output-style=JSON", "--file-header", "--needed-libs", "--dyn-symbols", ...files
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  if (objects.length !== files.length) throw new Error("LLVM 未返回全部 ELF 信息。");
  for (const { FileSummary: file } of objects) {
    if (file.Arch !== arch) throw new Error(`${file.File} 的架构为 ${file.Arch}，预期为 ${arch}。`);
  }
  return objects;
}

function systemLibrary(name) {
  if (basename(name) !== name) throw new Error(`动态依赖包含路径 ${name}，请检查链接参数。`);
  for (const root of sysroots) {
    const file = resolve(root, "usr", "lib", `${arch}-linux-ohos`, name);
    if (existsSync(file)) return file;
  }
  throw new Error(`找不到 ${abi} 的 ${name}，请核实 sysroot 和打包依赖。`);
}

function exported(file) {
  return file.DynamicSymbols.map(({ Symbol: symbol }) => symbol)
    .filter(symbol => symbol.Section.Value !== 0 && symbol.Binding.Name !== "Local" &&
      !symbol.Other.Flags.some(flag => ["STV_HIDDEN", "STV_INTERNAL"].includes(flag.Name)))
    .map(symbol => symbol.Name.Name.split("@")[0]);
}

const modules = ["libentry.so", "libkn.so", "libskikobridge.so", "libc++_shared.so"];
const packaged = inspect(modules.map(name => resolve(directory, name)));
for (const [index, file] of packaged.entries()) {
  if (file.FileSummary.LoadName !== modules[index]) {
    throw new Error(`${modules[index]} 的 SONAME 是 ${file.FileSummary.LoadName}，请核对同批次打包文件。`);
  }
}
const [entry, kotlin] = packaged;
for (const name of ["libkn.so", "libskikobridge.so", "libjsvm.so"]) {
  if (!entry.NeededLibraries.includes(name)) {
    throw new Error(`libentry.so 缺少 ${name}，请检查 CMake 的 --as-needed 和链接顺序。`);
  }
}
const api = new Set(exported(kotlin));
if (!kotlin.NeededLibraries.includes("libjsvm.so")) throw new Error("libkn.so 未链接 JSVM，请检查 CPF 适配器。");
if (!kotlin.NeededLibraries.includes("libnative_rdb_ndk.z.so")) throw new Error("libkn.so 未链接 ArkData，请检查书架实现。");
for (const name of ["MainArkUIViewController", "ReplayMobileProtocols", "ReplayReadingFlow", "ReplayWorkerRound", "ReplayNetwork", "ReplayArchive", "ReplayModel", "ReplayShare", "ReplayAuth", "ReplayAsr", "ReplayReader", "HarmonyRegisterSegments", "HarmonyRegisterAudioPcm", "HarmonyInitHost", "HarmonyCompleteHostAction", "HarmonyDeliverSharedPayload", "HarmonyUpdateForeground", "androidx_compose_ui_arkui_init"]) {
  if (!api.has(name)) throw new Error(`libkn.so 未导出 ${name}，请重新生成库与头文件。`);
}

const needed = new Set(packaged.flatMap(file => file.NeededLibraries));
const system = inspect([...needed].filter(name => !modules.includes(name)).map(systemLibrary));
const jsvm = system.find(file => file.FileSummary.LoadName === "libjsvm.so");
const jsvmExports = new Set(jsvm && exported(jsvm));
function jsvmCalls(file) {
  return file.DynamicSymbols.map(({ Symbol }) => Symbol)
    .filter(symbol => symbol.Section.Value === 0 && ["Global", "Weak"].includes(symbol.Binding.Name))
    .map(symbol => symbol.Name.Name.split("@")[0]).filter(name => name.startsWith("OH_JSVM_"));
}
const adapter = jsvmCalls(kotlin);
const absent = ["RunScript", "CreateFunction", "CreatePromise", "ResolveDeferred", "RejectDeferred", "DestroyEnv"]
  .map(name => "OH_JSVM_" + name).filter(name => !adapter.includes(name));
if (absent.length) throw new Error(`${abi} 的 libkn.so 未调用 ${absent.join("、")}，请核对适配器。`);
const jsvmImports = new Set([...jsvmCalls(entry), ...adapter]);
const unavailable = [...jsvmImports].filter(name => !jsvmExports.has(name));
if (unavailable.length) throw new Error(`${abi} 的 libjsvm.so 缺少导出 ${unavailable.join("、")}，请核对系统库。`);
const providers = new Set([...packaged, ...system].flatMap(exported));
const imports = new Set(packaged.flatMap(file => file.DynamicSymbols)
  .map(({ Symbol: symbol }) => symbol)
  .filter(symbol => symbol.Section.Value === 0 && symbol.Binding.Name === "Global")
  .map(symbol => symbol.Name.Name.split("@")[0]));
const missing = [...imports].filter(name => !providers.has(name));
if (missing.length) {
  throw new Error(`${abi} 有 ${missing.length} 个强导入缺少提供方，请核实 CPF、Skiko、HAR 和系统库版本。\n${missing.join("\n")}`);
}
console.log(`${abi} 的 ${imports.size} 个强导入均有同名导出。JSVM 的 ${jsvmImports.size} 个强弱导入均由系统库导出。`);
