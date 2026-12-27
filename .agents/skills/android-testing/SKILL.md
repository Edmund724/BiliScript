---
name: android-testing
description: BiliScript Android 模拟器启动、APK 分阶段构建、流式仪器测试执行与劣化故障恢复操作指南。在启动/重启 Android 模拟器、排查仪器测试启动 ANR 或卡死、或在 Android 17/16 设备上运行 `apps/android` 仪器测试与回归验收时使用。
---

# BiliScript Android 模拟器与仪器测试

用于可靠执行 `apps/android` 的设备验证与回归测试。设备矩阵、前台服务专项与真机验收口径以 [apps/android/README.md](../../../apps/android/README.md) 与 [docs/rules/verification.md](../../../docs/rules/verification.md) 为准。

安装、选机和关机遵循[仪器测试与设备释放](references/instrument.md)。重启也须核实设备和独占状态。

## 1. 模拟器保活与图形加速

- **默认自动选机**：直接运行 `test:instrument`，省略 `--serial`。脚本按 AVD 名称精确匹配 `test_phone_37`，未在线时后台启动，等待系统与包管理器就绪并检查负载、内存和 Swap。缺少 AVD 时用 `emulator -list-avds` 核对本机配置。禁止按端口或设备顺序猜测，禁止回退到登录联调设备 `medium_phone_37`。
- **多会话共用设备**：所有 worktree 都通过包装脚本安装并运行。遇到同设备锁或活动仪器测试时等待排队完成，不手动删锁、覆盖安装、强停其他任务或使用 Gradle 连接测试。不同设备可以并行。
- **手动选机**：指定真机或兼容性设备时，用 `adb devices -l` 核对在线序列号，模拟器再用 `adb -s $serial emu avd name` 确认名称。传 `--serial $serial` 仍走同一把设备锁。诊断命令显式指定设备。
- **避免静默回退纯 CPU 软渲染**：Windows 下纯 `-no-window` 可能自动回退至 `swiftshader` / `lavapipe` 软渲染，长时间连续跑测易导致 guest 内核态 CPU 持续打满。优先启用宿主机硬件 GPU 加速（如 `-gpu host`），并在启动日志中核对所选图形后端。

## 2. 分阶段构建与流式仪器测试

- **迭代期仅编调试产物**：在仓库根目录运行 `pnpm --dir apps/android build:instrument`，使用单次 Gradle 进程和进程内 Kotlin 编译。待仪器测试全部通过后再统一执行 `:app:assembleRelease`。
- **在仓库根目录通过包装脚本合并执行**：
  ```powershell
  pnpm --dir apps/android test:instrument -- --install --classes 'SubtitleAndQuoteExportTest,RichMediaSandboxTest'
  ```
  - 短类名自动补全 `com.biliscript.android.` 前缀；省略 `--classes` 时执行全量仪器套件；额外 runner 参数通过 `--arg key=value` 传入（如 `--arg readerService=denied`）。
  - 在 PowerShell 中用单引号包裹含逗号、`=` 或 `#` 的参数值。
  - 脚本绑定所选设备的 ADB 连接，单次调用 `am instrument -r -w` 实时输出每条用例进度。无新进度超时（默认 `--idle-timeout 90`）时自动中止进程、`force-stop`、抓取过滤后的 `logcat` 并给出诊断结论。排队时间不计入测试超时。
- **禁止逐套件循环缓冲**：不要手写 `foreach` 为每个测试类单独冷启一次 `am instrument`，也不要用 `$var = & adb ...` 把整段 stdout 缓存在变量里掩盖实时进度。

## 3. 劣化恢复与故障熔断

- **进程级冷重启恢复劣化模拟器**：出现以下任一信号时，核对 AVD 名称和端口后只终止并冷重启故障实例的宿主进程，**不要在劣化实例内仅执行 `adb -s $serial reboot` 或反复触发 `cmd package compile -m verify`**：
  - 健康预检报 1 分钟负载持续过高（默认 `>= 12`）；
  - 日志反复出现进程启动 ANR（`failed to complete startup` / `shortMsg=Process crashed.`）或 guest 内核态 CPU 持续高企；
  - 出现 `INSTRUMENTATION_ABORTED: System has crashed.`、`DeadObjectException` 等 `system_server` 崩溃循环。
- **区分产品卡死与环境劣化**：若在健康的新建模拟器上单个用例稳定卡在 `IdlingPolicy: These resources are not idle: [Compose-Espresso link]`，直接排查该用例涉及的动画、WebView 生命周期或主线程协程，不要靠拉长超时绕过。
- **二次基础设施故障即熔断**：若同一基础设施故障在重启后仍连续出现两次，立即停止盲目重试，保留已编译通过的源码检查点并向主控或维护者回报日志与根因。
