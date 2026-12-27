# HarmonyOS NEXT 离线阅读器

ArkUI 承载 [共享阅读器](../../packages/mobile-ui/)。应用展示双语字幕、全文检索、选段和摘录，支持明暗模式、系统字号和可拖动双栏。窗口、页面可见性和系统返回由 ArkUI 处理。样本使用独立包名 `com.biliscript.harmony.sample`，不申请系统权限，也不包含 QuickJS、模型服务和录音功能。

## 编译和链接

使用 JDK 17、Node.js 26 和 PATH 中的 pnpm 12。Gradle Wrapper 锁定 [Gradle 9.8.2 及其校验值](https://gradle.org/release-checksums/)。首次构建需访问 [CPF Maven](https://maven.eazytec-cloud.com/nexus/repository/maven-public/) 和 Kotlin/Native 工具链下载源。如需隔离工具链，只在当前终端设置 `JAVA_HOME`、`GRADLE_USER_HOME` 和 `KONAN_DATA_DIR`。

在仓库根执行下列命令。macOS 和 Linux 将 `.\apps\harmony\gradlew.bat` 换成 `sh apps/harmony/gradlew`。

```powershell
pnpm install --frozen-lockfile
.\apps\harmony\gradlew.bat -p apps/harmony compileKotlinOhosArm64 compileKotlinOhosX64
.\apps\harmony\gradlew.bat -p apps/harmony prepareHarmonyDebug
```

`prepareBilingualSample` 用 [已有测试数据](../../tests/fixtures/bilibili/bilingual-walkthrough/) 和 `@biliscript/core` 的分段算法生成静态 Kotlin 输入，并检查中文 69 段、英文 51 段、AI 命中 20 段和英文第二段的时间与内容。两个编译任务只生成 KLIB。`prepareHarmonyDebug` 还会链接原生库、同步头文件和启动图标。

| 目标 | 原生库 | C 头文件 |
| --- | --- | --- |
| 真机 `ohosArm64` | `arkui/entry/libs/arm64-v8a/libkn.so` | `arkui/entry/src/main/cpp/include/arm64-v8a/libkn_api.h` |
| 模拟器 `ohosX64` | `arkui/entry/libs/x86_64/libkn.so` | `arkui/entry/src/main/cpp/include/x86_64/libkn_api.h` |

两份库应分别为 AArch64 和 x86-64 ELF，均导出 `MainArkUIViewController` 和 `androidx_compose_ui_arkui_init`。每次修改 Kotlin 代码后重新运行 `prepareHarmonyDebug`，保持头文件与库来自同一次构建。生成的图标来自 `assets/store/logo-300.png`。

## 构建与运行 HAP

在 DevEco Studio 打开 `apps/harmony/arkui`，安装项目所需的 HarmonyOS SDK 和构建工具，完成 OHPM 同步。工程的兼容级别是 API 17。选用 debug 构建，按本机环境配置签名，再用 Hvigor 构建 HAP。CMake 将 N-API 入口、同架构的 `libkn.so` 与 OHPM 提供的 `compose::skikobridge` 链接。签名材料留在本机。

在 x86-64 模拟器和 ARM64 真机分别检查以下场景。

- 冷启动后中文显示 69 段。搜索 AI 有 20 个匹配，前进到第二处后调整窗口，核对当前位置和高亮。
- 在 599、600 和 601 dp 可用宽度下检查单栏和双栏切换，在 840 dp 下拖动分隔条。切到英文后选中第二段，摘录显示 0:09 且含 EN-5。
- 检查系统深浅色、字体缩放、横竖屏、软键盘、文本选择、前后台切换和系统返回。对照 Android 同一份样本截图，检查控件位置、字号和行距。

## 兼容性检查

[版本目录](gradle/libs.versions.toml) 锁定 CPF 的 Kotlin、Compose、导出库和协程。[渲染配置](gradle.properties) 选用 Skia。升级时核对 [CPF Maven](https://maven.eazytec-cloud.com/nexus/repository/maven-public/org/jetbrains/compose/ui/ui-ohosarm64/maven-metadata.xml) 中 UI 变体的 Skiko 依赖和 [OHPM 的 Compose 包](https://ohpm.openharmony.cn/ohpm/@cpf-kmp-cmp/compose)。[应用](arkui/oh-package.json5) 与 [入口模块](arkui/entry/oh-package.json5) 应使用相同的 HAR 版本。

将当前 CPF 对应 LLVM 的 `bin` 加入 `PATH`，确认 `llvm-readobj` 可用。将 `libs` 指向解包后的动态库根目录，`ohos` 与 `hms` 分别指向 Kotlin/Native 下载的两个 sysroot 根目录（包含 `usr/lib`）。在仓库根目录按实际打包的 ABI 运行。

```powershell
node apps/harmony/verify-native.mjs "$libs/arm64-v8a" $ohos $hms
node apps/harmony/verify-native.mjs "$libs/x86_64" $ohos $hms
```

[原生库检查](verify-native.mjs) 读取 `libentry.so`、`libkn.so`、`libskikobridge.so` 和 `libc++_shared.so` 的架构、SONAME 和动态符号。入口的 `NEEDED` 应保留 Kotlin 库和桥接库。脚本按区分大小写的符号名核对强导入，提供方来自上述四个库和它们直接依赖的系统库，不校验符号版本。通过后仍需编译 ArkTS、加载 HAP 并验证实际页面。出现加载错误时保留设备系统版本、ABI、HiLog 和同批次原生库。
