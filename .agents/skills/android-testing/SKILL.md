---
name: android-testing
description: BiliScript Android 模拟器启动、APK 分阶段构建、流式仪器测试执行与劣化故障恢复操作指南。在启动/重启 Android 模拟器、排查仪器测试启动 ANR 或卡死、或在 Android 17/16 设备上运行 `apps/android` 仪器测试与回归验收时使用。
---

# BiliScript Android 模拟器与仪器测试

用于可靠执行 `apps/android` 的设备验证与回归测试。设备矩阵、前台服务专项与真机验收口径以 [apps/android/README.md](../../../apps/android/README.md) 与 [docs/rules/verification.md](../../../docs/rules/verification.md) 为准。

## 1. 模拟器保活与图形加速

- **优先复用已有在线设备**：用 `adb devices` 和 `adb -s <serial> emu avd name` 核对目标。Android 17 的 `test_phone_37` 专用于自动化，`medium_phone_37` 用于测试账号联调。两台设备共用系统镜像，数据与快照独立。同一设备串行使用，不同设备可以并行。用 `$serial` 保存本次核对的测试序列号，所有设备命令显式指定目标。
- **持久守护启动**：在非守护命令退出后会清理子进程的环境中，以持久守护模式（`IsDaemon: true`）启动 `emulator.exe`，不要依赖普通前景命令退出后维持 VM 存活；新开命令中用 `adb devices` 与 `getprop sys.boot_completed` 确认就绪。
- **避免静默回退纯 CPU 软渲染**：Windows 下纯 `-no-window` 可能自动回退至 `swiftshader` / `lavapipe` 软渲染，长时间连续跑测易导致 guest 内核态 CPU 持续打满。优先启用宿主机硬件 GPU 加速（如 `-gpu host`），并在启动日志中核对所选图形后端。

## 2. 分阶段构建与流式仪器测试

- **迭代期仅编调试产物**：修复验证循环中只构建受影响目标（`cd apps/android/android; .\gradlew.bat :app:assembleDebug :app:assembleDebugAndroidTest`），待仪器测试全部通过后再统一执行 `:app:assembleRelease`。
- **优先使用仓库包装脚本单次合并执行**：
  ```powershell
  pnpm --dir apps/android test:instrument -- --serial $serial --install --classes 'SubtitleAndQuoteExportTest,RichMediaSandboxTest'
  ```
  - 短类名自动补全 `com.biliscript.android.` 前缀；省略 `--classes` 时执行全量仪器套件；额外 runner 参数通过 `--arg key=value` 传入（如 `--arg readerService=denied`）。
  - 在 PowerShell 中向 `--classes`、`adb -s $serial shell am instrument -e class` 或 `.\gradlew.bat -P...` 传递逗号分隔列表或含 `=`/`#` 的参数时，始终用单引号包裹参数值，防止 PowerShell 将逗号拆分为多个独立参数。
  - 脚本会在运行前检查 `sys.boot_completed`、1 分钟负载与内存/Swap，合并单次调用 `adb -s $serial shell am instrument -r -w` 实时流式输出每条用例进度，并在无新进度超时（默认 `--idle-timeout 90`）时自动中止进程、`force-stop`、抓取过滤 `logcat` 并给出诊断结论。
- **禁止逐套件循环缓冲**：不要手写 `foreach` 为每个测试类单独冷启一次 `am instrument`，也不要用 `$var = & adb ...` 把整段 stdout 缓存在变量里掩盖实时进度。

## 3. 劣化恢复与故障熔断

- **进程级冷重启恢复劣化模拟器**：出现以下任一信号时，核对 AVD 名称和端口后只终止并冷重启故障实例的宿主进程，**不要在劣化实例内仅执行 `adb -s $serial reboot` 或反复触发 `cmd package compile -m verify`**：
  - 健康预检报 1 分钟负载持续过高（默认 `>= 12`）；
  - 日志反复出现进程启动 ANR（`failed to complete startup` / `shortMsg=Process crashed.`）或 guest 内核态 CPU 持续高企；
  - 出现 `INSTRUMENTATION_ABORTED: System has crashed.`、`DeadObjectException` 等 `system_server` 崩溃循环。
- **区分产品卡死与环境劣化**：若在健康的新建模拟器上单个用例稳定卡在 `IdlingPolicy: These resources are not idle: [Compose-Espresso link]`，直接排查该用例涉及的动画、WebView 生命周期或主线程协程，不要靠拉长超时绕过。
- **二次基础设施故障即熔断**：若同一基础设施故障在重启后仍连续出现两次，立即停止盲目重试，保留已编译通过的源码检查点并向主控或维护者回报日志与根因。
