import { parseArgs as parseNodeArgs } from "node:util";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const DEFAULT_PACKAGE = "com.biliscript.android";
const DEFAULT_RUNNER = `${DEFAULT_PACKAGE}.test/androidx.test.runner.AndroidJUnitRunner`;
const DEFAULT_IDLE_TIMEOUT_SEC = 90;
const DEFAULT_LOAD_LIMIT = 12;
const TEST_AVD = "test_phone_37";
const BOOT_TIMEOUT_MS = 180_000;
const SQLITE_BUSY = 5;

export function parseArgs(input) {
  const argv = input[0] === "--" ? input.slice(1) : input;
  const options = {
    help: { type: "boolean", short: "h" },
    install: { type: "boolean" },
    "allow-degraded": { type: "boolean" },
    "skip-health": { type: "boolean" },
    serial: { type: "string" },
    classes: { type: "string", multiple: true },
    arg: { type: "string", multiple: true },
    "idle-timeout": { type: "string" },
    "load-limit": { type: "string" }
  };
  const { tokens, values } = parseNodeArgs({ args: argv, options, tokens: true, strict: false, allowPositionals: true });
  const classes = [];
  const args = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const { name, value, inlineValue } = token;
    if (token.kind !== "option" || !Object.hasOwn(options, name) ||
        (options[name].type === "boolean" && inlineValue) ||
        (token.rawName === "-h" && argv[token.index] !== "-h")) {
      throw new Error(`未知参数: ${argv[token.index]}`);
    }
    if (name === "classes") {
      if (!inlineValue && value?.startsWith("-")) throw new Error("--classes 需要传入至少一个测试类名");
      const parts = [value ?? ""];
      while (tokens[i + 1]?.kind === "positional" && !tokens[i + 1].value.startsWith("-")) {
        parts.push(tokens[++i].value);
      }
      const parsed = parts.flatMap((entry) => entry.split(",")).map((part) => part.trim()).filter(Boolean);
      if (!parsed.length) throw new Error("--classes 需要传入至少一个测试类名");
      classes.push(...parsed);
    } else if (name === "serial" && (!value || (!inlineValue && value.startsWith("--")))) {
      throw new Error("--serial 需要传入设备序列号");
    } else if (name === "arg") {
      const eq = value?.indexOf("=");
      if (!value || eq <= 0) throw new Error("--arg 格式须为 key=value");
      args.push([value.slice(0, eq), value.slice(eq + 1)]);
    } else if (name === "idle-timeout" || name === "load-limit") {
      if (!Number.isFinite(Number(value)) || Number(value) <= 0) {
        const unit = name === "idle-timeout" ? "秒值" : "";
        throw new Error(`--${name} 必须为正数${unit}，收到: ${value ?? ""}`);
      }
    }
  }
  return {
    serial: values.serial ?? null,
    classes,
    args,
    install: values.install ?? false,
    idleTimeoutSec: Number(values["idle-timeout"] ?? DEFAULT_IDLE_TIMEOUT_SEC),
    loadLimit: Number(values["load-limit"] ?? DEFAULT_LOAD_LIMIT),
    allowDegraded: values["allow-degraded"] ?? false,
    skipHealth: values["skip-health"] ?? false,
    help: values.help ?? false
  };
}

function resolveSdkTool(directory, name, env, platform, existsFn) {
  const exe = platform === "win32" ? `${name}.exe` : name;
  for (const key of ["ANDROID_HOME", "ANDROID_SDK_ROOT"]) {
    const root = env[key];
    if (!root) continue;
    const candidate = join(root, directory, exe);
    if (existsFn(candidate)) return candidate;
  }
  return exe;
}

export function resolveAdbBinary(env = process.env, platform = process.platform, existsFn = existsSync) {
  return resolveSdkTool("platform-tools", "adb", env, platform, existsFn);
}

export function parseAdbDevices(stdout) {
  const online = [];
  const offline = [];
  const unauthorized = [];
  const transports = new Map();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [serial, state] = parts;
    const transport = /\btransport_id:(\d+)\b/.exec(line);
    if (transport) transports.set(serial, transport[1]);
    if (state === "device") online.push(serial);
    else if (state === "offline") offline.push(serial);
    else if (state === "unauthorized") unauthorized.push(serial);
  }
  return { online, offline, unauthorized, transports };
}

export function selectDeviceSerial(devices, requestedSerial, readAvdName) {
  if (requestedSerial) {
    if (devices.online.includes(requestedSerial)) return requestedSerial;
    if (devices.offline.includes(requestedSerial)) {
      throw new Error(`目标设备 ${requestedSerial} 当前处于 offline 状态，请重启宿主机模拟器进程后重试。`);
    }
    if (devices.unauthorized.includes(requestedSerial)) {
      throw new Error(`目标设备 ${requestedSerial} 未授权（unauthorized），请先确认设备调试授权。`);
    }
    throw new Error(`未检测到目标设备 ${requestedSerial}（当前在线: ${devices.online.join(", ") || "无"}）。`);
  }
  const matches = devices.online.filter(serial => /^emulator-\d+$/.test(serial) && readAvdName(serial) === TEST_AVD);
  if (matches.length > 1) throw new Error(`发现多个 ${TEST_AVD}（${matches.join(", ")}），请用 --serial 指定设备。`);
  return matches[0] ?? null;
}

export function normalizeTestClasses(rawClasses, defaultPackage = DEFAULT_PACKAGE) {
  const seen = new Set();
  const normalized = [];
  for (const item of rawClasses) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const hashIdx = trimmed.indexOf("#");
    const classPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const methodPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
    const fullClass = classPart.includes(".") ? classPart : `${defaultPackage}.${classPart}`;
    const fullSpec = `${fullClass}${methodPart}`;
    if (!seen.has(fullSpec)) {
      seen.add(fullSpec);
      normalized.push(fullSpec);
    }
  }
  return normalized;
}

export function parseDeviceHealth(shellOutput, options = {}) {
  const loadLimit = options.loadLimit ?? DEFAULT_LOAD_LIMIT;
  const bootMatch = /BOOT_COMPLETED=(\S*)/.exec(shellOutput);
  const bootCompleted = bootMatch ? bootMatch[1] === "1" : false;
  const loadMatch = /load average:\s*([0-9.]+),\s*([0-9.]+),\s*([0-9.]+)/.exec(shellOutput);
  const load1m = loadMatch ? Number(loadMatch[1]) : null;
  const load5m = loadMatch ? Number(loadMatch[2]) : null;
  const load15m = loadMatch ? Number(loadMatch[3]) : null;
  const memMatch = /Mem:\s+(\d+)\s+(\d+)\s+(\d+)/.exec(shellOutput);
  const memTotalMb = memMatch ? Number(memMatch[1]) : null;
  const memFreeMb = memMatch ? Number(memMatch[3]) : null;
  const swapMatch = /Swap:\s+(\d+)\s+(\d+)\s+(\d+)/.exec(shellOutput);
  const swapUsedMb = swapMatch ? Number(swapMatch[2]) : null;

  const warnings = [];
  const errors = [];

  if (!bootCompleted) {
    errors.push("设备尚未完成启动（sys.boot_completed != 1）。");
  }
  if (load1m !== null) {
    if (load1m >= loadLimit) {
      errors.push(
        `设备 1 分钟负载过高（load=${load1m.toFixed(2)} >= ${loadLimit}），模拟器已明显劣化；请终止并冷重启宿主机 emulator/qemu 进程，不要仅执行 adb reboot。`
      );
    } else if (load1m >= loadLimit * 0.65) {
      warnings.push(`设备当前负载偏高（load=${load1m.toFixed(2)}）。`);
    }
  }
  if (swapUsedMb !== null && swapUsedMb >= 512) {
    warnings.push(`设备 Swap 占用偏高（${swapUsedMb} MB），可能拖慢冷启动与字节码校验。`);
  }

  return {
    ok: errors.length === 0,
    warnings,
    errors,
    metrics: {
      bootCompleted,
      load1m,
      load5m,
      load15m,
      memTotalMb,
      memFreeMb,
      swapUsedMb
    }
  };
}

export function createInstrumentParser(onEvent = () => {}) {
  const suiteStats = new Map();
  const failures = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let okReported = false;
  let okCount = null;
  let crashReason = null;
  let lastStarted = null;
  let block = {};
  let activeKey = null;

  function ensureSuite(className) {
    const key = className || "<unknown>";
    if (!suiteStats.has(key)) {
      suiteStats.set(key, { passed: 0, failed: 0, skipped: 0 });
    }
    return suiteStats.get(key);
  }

  function flushStatusCode(code) {
    const className = block.class || "";
    const testName = block.test || "";
    const current = block.current ? Number(block.current) : null;
    const numtests = block.numtests ? Number(block.numtests) : null;
    const fullName = className && testName ? `${className}#${testName}` : className || testName || "<unknown>";

    if (code === 1) {
      lastStarted = { className, testName, current, numtests };
      onEvent({ type: "test-start", className, testName, current, numtests });
    } else if (code === 0) {
      passed += 1;
      ensureSuite(className).passed += 1;
      onEvent({ type: "test-end", outcome: "pass", className, testName, current, numtests });
    } else if (code === -1 || code === -2) {
      failed += 1;
      ensureSuite(className).failed += 1;
      const stack = (block.stack || "").trim();
      failures.push({ className, testName, fullName, stack });
      onEvent({ type: "test-end", outcome: "fail", className, testName, current, numtests, stack });
    } else if (code === -3 || code === -4) {
      skipped += 1;
      ensureSuite(className).skipped += 1;
      onEvent({ type: "test-end", outcome: "skip", className, testName, current, numtests });
    }
    block = {};
    activeKey = null;
  }

  function feedLine(rawLine) {
    const line = rawLine.replace(/\r$/, "");

    if (line.startsWith("INSTRUMENTATION_STATUS_CODE:")) {
      const code = Number(line.slice("INSTRUMENTATION_STATUS_CODE:".length).trim());
      if (Number.isFinite(code)) flushStatusCode(code);
      return;
    }

    if (line.startsWith("INSTRUMENTATION_STATUS:")) {
      const rest = line.slice("INSTRUMENTATION_STATUS:".length).trimStart();
      const eq = rest.indexOf("=");
      if (eq > 0) {
        const key = rest.slice(0, eq).trim();
        const val = rest.slice(eq + 1);
        block[key] = val;
        activeKey = key;
      }
      return;
    }

    if (line.startsWith("INSTRUMENTATION_ABORTED:")) {
      crashReason = line.slice("INSTRUMENTATION_ABORTED:".length).trim() || "Instrumentation aborted";
      activeKey = null;
      onEvent({ type: "aborted", reason: crashReason });
      return;
    }

    if (line.startsWith("INSTRUMENTATION_RESULT:")) {
      const rest = line.slice("INSTRUMENTATION_RESULT:".length).trimStart();
      const eq = rest.indexOf("=");
      if (eq > 0) {
        const key = rest.slice(0, eq).trim();
        const val = rest.slice(eq + 1).trim();
        if (key === "shortMsg" || key === "longMsg") {
          crashReason = crashReason ? `${crashReason}; ${key}=${val}` : `${key}=${val}`;
        }
        onEvent({ type: "result", key, value: val });
      }
      activeKey = null;
      return;
    }

    if (line.startsWith("INSTRUMENTATION_CODE:")) {
      activeKey = null;
      return;
    }

    const okMatch = /^OK \((\d+) tests?\)$/.exec(line.trim());
    if (okMatch) {
      okReported = true;
      okCount = Number(okMatch[1]);
      activeKey = null;
      return;
    }

    if (activeKey === "stack") {
      block.stack = block.stack ? `${block.stack}\n${line}` : line;
    }
  }

  function getSummary() {
    const suites = {};
    for (const [k, v] of suiteStats.entries()) {
      suites[k] = { ...v };
    }
    return {
      passed,
      failed,
      skipped,
      okReported,
      okCount,
      crashReason,
      lastStarted,
      failures: [...failures],
      suites
    };
  }

  function feedOutput(text) {
    for (const rawLine of text.split("\n")) {
      feedLine(rawLine);
    }
  }

  return { feedLine, feedOutput, getSummary };
}

export function diagnoseCrash(summary, logcatText = "") {
  const combined = `${summary.crashReason || ""}\n${logcatText}`;
  const isStartupAnr =
    /failed to complete startup/i.test(combined) ||
    /failed to attach/i.test(combined) ||
    (/Process crashed/i.test(combined) && summary.passed === 0 && summary.failed === 0);
  const isSystemCrash =
    /System has crashed/i.test(combined) ||
    /DeadObjectException/i.test(combined) ||
    /UsageStatsManagerInternal/i.test(combined);
  const highKernelCpu = /\b([6-9]\d|100)% kernel\b/i.test(combined);

  if (isSystemCrash) {
    return {
      category: "system_server_crash",
      message:
        "检测到模拟器 system_server 崩溃。请终止并冷重启宿主机 emulator/qemu 进程，不要在劣化实例内仅执行 adb reboot。"
    };
  }
  if (isStartupAnr) {
    const extra = highKernelCpu ? "（logcat 显示 guest 内核态 CPU 持续过高，疑似软渲染或长期运行劣化）" : "";
    return {
      category: "startup_anr",
      message:
        `检测到测试进程启动 ANR${extra}。请终止并冷重启宿主机 emulator/qemu 进程（优先使用硬件 GPU 加速），避免反复执行 adb reboot 或 cmd package compile -m verify。`
    };
  }
  if (/These resources are not idle: \[Compose-Espresso link\]/i.test(combined)) {
    const target = summary.lastStarted
      ? `${summary.lastStarted.className}#${summary.lastStarted.testName}`
      : "未知用例";
    return {
      category: "compose_idling_stall",
      message:
        `用例 ${target} 卡在 Compose-Espresso IdlingResource 未空闲状态；请优先检查该用例涉及的动画、WebView 生命周期或主线程协程，而不是盲目加长超时。`
    };
  }
  return {
    category: "unknown_failure",
    message: summary.crashReason
      ? `仪器测试异常中断（${summary.crashReason}）。请查看上方 logcat 摘录定位根因。`
      : "仪器测试未通过，请查看失败用例堆栈。"
  };
}

function runSdkTool(binary, args, timeoutMs = 30_000) {
  return spawnSync(binary, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true
  });
}

function openLock(directory, key) {
  return new DatabaseSync(join(directory, createHash("sha256").update(key).digest("hex") + ".sqlite"));
}

export async function withAndroidTestLock(directory, key, run, signal) {
  const lock = openLock(directory, key);
  try {
    let waiting = false;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (error.errcode !== SQLITE_BUSY) throw error;
        if (!waiting) process.stdout.write(`[android-test] ${key} 正由其他会话使用，排队等待。\n`);
        waiting = true;
        await delay(1000, undefined, { signal });
      }
    }
    signal?.throwIfAborted();
    return await run();
  } finally {
    lock.close();
  }
}

function checkedOutput(result, action) {
  if (result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || result.stdout?.trim() || `exit=${result.status}`;
    throw new Error(`${action}失败，${detail}`);
  }
  return result.stdout.trim();
}

function readAvdName(adb, serial) {
  const result = runSdkTool(adb, ["-s", serial, "emu", "avd", "name"], 5000);
  return result.status === 0 ? result.stdout.split("\n")[0].trim() : null;
}

function findTarget(adb, requestedSerial) {
  const devices = parseAdbDevices(checkedOutput(runSdkTool(adb, ["devices", "-l"]), "查询 adb 设备"));
  const serial = selectDeviceSerial(devices, requestedSerial, id => readAvdName(adb, id));
  if (!serial) return null;
  const transport = devices.transports.get(serial);
  if (!transport) throw new Error(`无法获取 ${serial} 的 transport_id，请更新 Android SDK Platform-Tools。`);
  return { serial, transport };
}

function startTestAvdProcess(emulator, reportPort) {
  const windows = process.platform === "win32";
  const child = spawn(emulator, ["-avd", TEST_AVD, "-no-window", "-gpu", "host",
    "-report-console", `tcp:${reportPort}`], {
    detached: !windows, stdio: "ignore", windowsHide: true
  });
  let launchError;
  child.once("error", error => { launchError = error; });
  child.unref();
  const running = () => child.exitCode === null && !child.signalCode;
  return {
    assertRunning() {
      if (launchError || !running()) {
        throw new Error(`启动 ${TEST_AVD} 失败（${launchError?.message ?? child.signalCode ?? child.exitCode}），请检查模拟器日志。`);
      }
    },
    stop() {
      if (!child.pid || !running()) return;
      if (!windows) {
        child.kill();
        return;
      }
      const stopped = runSdkTool("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]);
      if (stopped.status !== 0) process.stderr.write(`[android-test] 请检查启动进程 ${child.pid} 是否已退出。\n`);
    }
  };
}

async function launchTestAvd(adb, signal) {
  const emulator = resolveSdkTool("emulator", "emulator", process.env, process.platform, existsSync);
  const list = checkedOutput(runSdkTool(emulator, ["-list-avds"]), "查询本机 AVD");
  if (!list.split(/\s+/).includes(TEST_AVD)) throw new Error(`未找到 ${TEST_AVD}，请先创建该 AVD 或用 --serial 指定测试设备。`);
  process.stdout.write(`[android-test] 正在后台启动 ${TEST_AVD}。\n`);
  let serial;
  const server = createServer(socket => {
    let port = "";
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", chunk => { port += chunk; });
    socket.on("end", () => {
      if (/^\d+$/.test(port.trim())) serial ??= `emulator-${port.trim()}`;
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let avd;
  try {
    avd = startTestAvdProcess(emulator, server.address().port);
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await delay(1500, undefined, { signal });
      avd.assertRunning();
      if (!serial) continue;
      const target = findTarget(adb, null);
      if (target?.serial === serial) return target;
    }
    throw new Error(`等待 ${TEST_AVD} 上线超时，请检查模拟器和 adb 连接。`);
  } catch (error) {
    avd?.stop();
    throw error;
  } finally {
    server.close();
  }
}

async function waitUntilReady(adb, { serial, transport }, requestedSerial, signal) {
  const shell = command => runSdkTool(adb, ["-t", transport, "shell", command], 15_000);
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let booting = false;
  for (;;) {
    const boot = shell("getprop sys.boot_completed; pm path android");
    if (boot.status === 0 && /^1\s+package:/.test(boot.stdout.trim())) break;
    if (boot.status !== 0 && findTarget(adb, serial).transport !== transport) {
      throw new Error(`设备 ${serial} 的 ADB 连接已变化，请核对设备后重试。`);
    }
    if (Date.now() >= deadline) throw new Error(`设备 ${serial} 启动超时，请检查系统和包管理器状态。`);
    if (!booting) process.stdout.write(`[android-test] 等待 ${serial} 系统和包管理器就绪。\n`);
    booting = true;
    await delay(1500, undefined, { signal });
  }

  let waiting = false;
  for (;;) {
    const activity = checkedOutput(shell(
      "dumpsys activity processes | grep -E 'ACTIVITY MANAGER RUNNING PROCESSES|ActiveInstrumentation'"
    ), `查询 ${serial} 的仪器测试状态`);
    if (!activity.includes("ACTIVITY MANAGER RUNNING PROCESSES")) {
      throw new Error(`无法确认 ${serial} 的仪器测试状态，请检查 dumpsys activity processes。`);
    }
    if (!activity.includes("ActiveInstrumentation")) break;
    if (!waiting) process.stdout.write(`[android-test] ${serial} 上已有仪器测试，等待执行结束。\n`);
    waiting = true;
    await delay(2000, undefined, { signal });
  }
  const current = findTarget(adb, requestedSerial);
  if (current?.serial !== serial || current.transport !== transport) {
    throw new Error(`等待期间 ${requestedSerial ?? TEST_AVD} 的 ADB 连接已变化，请核对设备后重试。`);
  }
}

function captureDiagnosticLogcat(adb, transport) {
  const res = runSdkTool(
    adb,
    [
      "-t",
      transport,
      "logcat",
      "-d",
      "-t",
      "120",
      "TestRunner:I",
      "AndroidRuntime:E",
      "ActivityManager:W",
      "IdlingPolicy:W",
      "DEBUG:F",
      "*:S"
    ],
    20_000
  );
  return `${res.stdout || ""}${res.stderr || ""}`.trim();
}

function printHelp() {
  process.stdout.write(
    [
      "Usage: node apps/android/scripts/run-android-tests.mjs [options]",
      "",
      "Options:",
      `  --serial <id>           手动指定在线设备。默认按名称复用或后台启动 ${TEST_AVD}，同设备排队执行`,
      "  --classes <A,B,...>     指定一个或多个测试类/方法，支持逗号或空格分隔（短类名自动补全前缀；PowerShell 逗号请加单引号）",
      "  --arg <key=value>       追加 am instrument -e 参数（可重复，如 --arg readerService=denied）",
      "  --install               运行前安装 app-debug.apk 与 app-debug-androidTest.apk",
      `  --idle-timeout <sec>    无新测试进度时的看门狗超时秒数（默认 ${DEFAULT_IDLE_TIMEOUT_SEC}）`,
      `  --load-limit <num>      健康预检 1 分钟负载熔断阈值（默认 ${DEFAULT_LOAD_LIMIT}）`,
      "  --allow-degraded        健康预检超阈值时仅告警而不中止",
      "  --skip-health           跳过启动前设备负载与内存预检",
      "  -h, --help              显示帮助"
    ].join("\n") + "\n"
  );
}

function hasReaders(db) {
  try {
    db.exec("BEGIN EXCLUSIVE; ROLLBACK");
    return false;
  } catch (error) {
    if (error.errcode === SQLITE_BUSY) return true;
    throw error;
  }
}

async function acquireTarget(adb, directory, serial, signal) {
  const existing = findTarget(adb, serial);
  if (existing && !existing.serial.startsWith("emulator-")) return { target: existing };
  const target = existing ?? await launchTestAvd(adb, signal);
  const lease = openLock(directory, `avd:${target.serial}:${target.transport}`);
  if (existing && !hasReaders(lease)) {
    lease.close();
    return { target };
  }
  lease.exec("BEGIN; SELECT * FROM sqlite_schema");
  return { target, lease };
}

async function releaseTarget(adb, { serial, transport }, lease) {
  try {
    lease.exec("ROLLBACK");
    if (hasReaders(lease)) {
      process.stdout.write(`[android-test] ${serial} 仍有其他任务，交由最后一个任务关闭。\n`);
      return;
    }
    if (findTarget(adb, serial).transport !== transport || readAvdName(adb, serial) !== TEST_AVD) {
      throw new Error(`${serial} 的连接或 AVD 已变化，已跳过关机，请核对设备。`);
    }
    checkedOutput(runSdkTool(adb, ["-s", serial, "emu", "kill"]), `关闭 ${serial}`);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const devices = parseAdbDevices(checkedOutput(runSdkTool(adb, ["devices", "-l"]), "查询 adb 设备"));
      if (!devices.online.includes(serial) && !devices.offline.includes(serial)) {
        process.stdout.write(`[android-test] 已关闭 ${TEST_AVD} (${serial})。\n`);
        return;
      }
      await delay(500);
    }
    throw new Error(`等待 ${serial} 离线超时，请检查模拟器进程。`);
  } finally {
    lease.close();
  }
}

async function runCli(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }

  const adb = resolveAdbBinary();
  const lockDir = join(homedir(), ".biliscript", "android-test-locks");
  mkdirSync(lockDir, { recursive: true });
  const controller = new AbortController();
  const { signal } = controller;
  const interrupt = name => controller.abort(new Error(`收到 ${name}，测试已中断。`));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const { target, lease } = await withAndroidTestLock(lockDir, TEST_AVD,
      () => acquireTarget(adb, lockDir, options.serial, signal), signal);
    try {
      process.stdout.write(`[android-test] target=${target.serial} adb=${adb}\n`);
      return await withAndroidTestLock(lockDir, `device:${target.serial}`, async () => {
        await waitUntilReady(adb, target, options.serial, signal);
        return runTests(adb, target.transport, options, signal);
      }, signal);
    } finally {
      if (lease) await withAndroidTestLock(lockDir, TEST_AVD, () => releaseTarget(adb, target, lease));
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

async function runTests(adb, transport, options, signal) {
  if (!options.skipHealth) {
    const healthRes = runSdkTool(
      adb,
      [
        "-t",
        transport,
        "shell",
        "echo BOOT_COMPLETED=$(getprop sys.boot_completed); uptime; free -m"
      ],
      15_000
    );
    const healthOut = checkedOutput(healthRes, "设备健康预检");
    const health = parseDeviceHealth(healthOut, { loadLimit: options.loadLimit });
    const m = health.metrics;
    process.stdout.write(
      `[android-test] health: boot=${m.bootCompleted ? "1" : "0"} load1m=${m.load1m ?? "?"} memFree=${m.memFreeMb ?? "?"}MB swapUsed=${m.swapUsedMb ?? "?"}MB\n`
    );
    for (const warning of health.warnings) {
      process.stderr.write(`[android-test] WARN: ${warning}\n`);
    }
    if (!health.ok) {
      for (const err of health.errors) {
        process.stderr.write(`[android-test] ERROR: ${err}\n`);
      }
      if (!options.allowDegraded) return 2;
    }
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const apkRoot = resolve(scriptDir, "..", "native", "app", "build", "outputs", "apk");
  if (options.install) {
    const apks = [
      join(apkRoot, "debug", "app-debug.apk"),
      join(apkRoot, "androidTest", "debug", "app-debug-androidTest.apk")
    ];
    for (const apkPath of apks) {
      if (!existsSync(apkPath)) {
        throw new Error(`未找到 APK：${apkPath}，请先构建 :app:assembleDebug :app:assembleDebugAndroidTest。`);
      }
      process.stdout.write(`[android-test] installing ${apkPath}\n`);
      const installRes = runSdkTool(adb, ["-t", transport, "install", "-r", "-t", apkPath], 120_000);
      checkedOutput(installRes, `安装 ${apkPath}`);
    }
  }

  const normalizedClasses = normalizeTestClasses(options.classes);
  const instrumentArgs = ["-t", transport, "shell", "am", "instrument", "-r", "-w"];
  if (normalizedClasses.length > 0) {
    instrumentArgs.push("-e", "class", normalizedClasses.join(","));
  }
  for (const [key, value] of options.args) {
    instrumentArgs.push("-e", key, value);
  }
  instrumentArgs.push(DEFAULT_RUNNER);

  const startedAt = Date.now();
  let testStartedAt = startedAt;
  let stalled = false;
  let lineBuffer = "";
  const screenshots = new Set();

  const parser = createInstrumentParser((event) => {
    if (event.type === "test-start") {
      testStartedAt = Date.now();
      const idx = event.current && event.numtests ? `[${event.current}/${event.numtests}]` : "";
      const shortClass = event.className.split(".").at(-1) || event.className;
      process.stdout.write(`[android-test] ${idx} START ${shortClass}#${event.testName}\n`);
      return;
    }
    if (event.type === "test-end") {
      const elapsed = ((Date.now() - testStartedAt) / 1000).toFixed(1);
      const idx = event.current && event.numtests ? `[${event.current}/${event.numtests}]` : "";
      const shortClass = event.className.split(".").at(-1) || event.className;
      const tag = event.outcome === "pass" ? "PASS" : event.outcome === "skip" ? "SKIP" : "FAIL";
      process.stdout.write(`[android-test] ${idx} ${tag} ${shortClass}#${event.testName} (${elapsed}s)\n`);
      if (event.outcome === "fail" && event.stack) {
        process.stderr.write(`${event.stack.split("\n").slice(0, 12).join("\n")}\n`);
      }
      return;
    }
    if (event.type === "aborted") {
      process.stderr.write(`[android-test] ABORTED: ${event.reason}\n`);
    }
  });

  process.stdout.write(
    `[android-test] running ${normalizedClasses.length > 0 ? normalizedClasses.length + " target(s)" : "all suites"} (idle-timeout=${options.idleTimeoutSec}s)\n`
  );

  const child = spawn(adb, instrumentArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });

  const idleTimeoutMs = options.idleTimeoutSec * 1000;
  let watchdog = null;
  const resetWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      stalled = true;
      const cur = parser.getSummary().lastStarted;
      const where = cur ? `${cur.className}#${cur.testName}` : "启动阶段（尚未进入首个用例）";
      process.stderr.write(
        `[android-test] STALL: 已超过 ${options.idleTimeoutSec}s 无新测试进度（停滞位置: ${where}），正在中止并采集 logcat。\n`
      );
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, idleTimeoutMs);
    watchdog.unref();
  };
  resetWatchdog();

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    resetWatchdog();
    lineBuffer += chunk;
    const lines = lineBuffer.split("\n");
    lineBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (/^INSTRUMENTATION_STATUS: (?:playbackProbe|generalIndexProbe)=/.test(line)) process.stdout.write(line + "\n");
      const capture = /^INSTRUMENTATION_STATUS: readerScreenshot=([a-z0-9-]+)\r?$/.exec(line);
      if (capture) screenshots.add(capture[1]);
      parser.feedLine(line);
    }
  });

  let stderrText = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    resetWatchdog();
    stderrText += chunk;
    process.stderr.write(chunk);
  });

  const cancel = () => child.kill();
  signal.addEventListener("abort", cancel);
  let exitCode;
  try {
    [exitCode] = await once(child, "close");
  } finally {
    signal.removeEventListener("abort", cancel);
    if (watchdog) clearTimeout(watchdog);
  }
  if (signal.aborted) {
    runSdkTool(adb, ["-t", transport, "shell", "am", "force-stop", DEFAULT_PACKAGE], 10_000);
    signal.throwIfAborted();
  }
  if (lineBuffer) parser.feedLine(lineBuffer);

  const summary = parser.getSummary();
  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  process.stdout.write(
    `\n[android-test] SUMMARY (${totalSec}s): passed=${summary.passed} failed=${summary.failed} skipped=${summary.skipped}\n`
  );
  for (const [suite, stat] of Object.entries(summary.suites)) {
    const shortSuite = suite.split(".").at(-1) || suite;
    process.stdout.write(
      `  - ${shortSuite}: passed=${stat.passed} failed=${stat.failed} skipped=${stat.skipped}\n`
    );
  }

  const succeeded = !stalled && exitCode === 0 && summary.failed === 0 && !summary.crashReason && (summary.okReported || summary.passed > 0);
  if (succeeded) {
    for (const name of screenshots) {
      const report = resolve(apkRoot, "../../reports/reader-screenshots");
      const png = spawnSync(adb, ["-t", transport, "exec-out", "run-as", DEFAULT_PACKAGE, "cat", `cache/${name}.png`], {
        timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
      });
      if (png.status !== 0 || !png.stdout.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
        throw new Error(`无法读取阅读器截图 ${name}.png，请检查设备连接和调试包。`);
      }
      mkdirSync(report, { recursive: true });
      writeFileSync(join(report, `${name}.png`), png.stdout);
    }
    return 0;
  }

  if (stalled) {
    runSdkTool(adb, ["-t", transport, "shell", "am", "force-stop", DEFAULT_PACKAGE], 10_000);
  }
  const logcatText = captureDiagnosticLogcat(adb, transport);
  const diagnosis = diagnoseCrash(summary, `${stderrText}\n${logcatText}`);
  process.stderr.write(`\n[android-test] DIAGNOSIS (${diagnosis.category}): ${diagnosis.message}\n`);
  if (logcatText) {
    process.stderr.write("[android-test] === LOGCAT TAIL ===\n");
    process.stderr.write(`${logcatText.split(/\r?\n/).slice(-40).join("\n")}\n`);
  }
  return 1;
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`[android-test] ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
