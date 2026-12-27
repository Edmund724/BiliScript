# BiliScript iOS 字幕阅读器

工程使用 Compose Multiplatform 和 QuickJS，提供中英文字幕切换、搜索、上下文摘录、流式对话、停止和重试。手机宽度下切换字幕与对话时保留当前选择和进行中的请求。

当前运行离线样本。程序从应用资源加载与 Android 同源的 `biliscript-core.js`，调用 `prepareOpen`、`loadSubtitles`、`generate` 和 `abortGeneration`。宿主在内存提供合成字幕、存储和分块的 OpenAI 格式 SSE 应答。回答是关键词匹配和原文摘录。应用不连接 B 站或模型服务，无需 Cookie、模型密钥和 Apple 签名材料。

## 在 Apple Silicon Mac 上验收

解压 `BiliScript-iOS.zip` 后进入 `BiliScript-iOS`，或在完整仓库进入 `apps/ios`。准备 JDK 21、完整 Xcode 和一个 iOS 18.5 或更高版本的 iPhone 模拟器运行时。使用 Xcode 的命令行工具，首次构建需要联网下载 Gradle、Kotlin/Native 和依赖。完整仓库还需要项目规定的 Node 和 pnpm 12.x 依赖。独立包已附样本，不需要 Node、Android SDK 或 Android 源码。

```bash
bash verify-ios.sh
```

脚本先链接 `iosArm64` 调试框架，再新建本次专用模拟器，使用共享 scheme `BiliScript` 构建并运行 `ReaderTests`。结束时只清理本次创建的设备。结果位于 `build/reports/ios.*/`，包括 Xcode 日志、`Reader.xcresult` 和截图。正常结果应同时满足下列条件。

- 中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

在 Mac 上交互调试时打开 `iosApp/BiliScript.xcodeproj`，选择 BiliScript 和 iPhone 模拟器。完整仓库首次打开工程前先在本目录运行 `node prepare.mjs`。Xcode 构建阶段调用 `embedAndSignAppleFrameworkForXcode` 生成静态框架。部署版本由 `iosApp/Deployment.xcconfig` 统一提供，按 quickjs-kt 1.0.5 的预编译库设为 18.5。Bundle ID 仅用于样本。

## 在 Windows 上构建和复测

从已安装仓库依赖的根目录执行以下 PowerShell 命令。Gradle Wrapper 使用 JDK 21。脚本只在本工程生成样本与构建输出。

```powershell
Set-Location apps/ios
.\gradlew.bat compileCommonMainKotlinMetadata compileKotlinIosArm64 compileKotlinIosSimulatorArm64 desktopTest packageForMac "-Pkotlin.native.enableKlibsCrossCompilation=true"
```

- `compileKotlinIosArm64` 和 `compileKotlinIosSimulatorArm64` 生成 Kotlin/Native KLIB。链接、Swift 编译、系统分词、键盘和真机表现仍需在 Apple 环境验证。
- `desktopTest` 在 JVM 上执行 QuickJS 和 Compose 界面测试。报告写入 `build/reports/tests/desktopTest/index.html`。手机宽度的离屏截图为 `build/phone-reader.png` 和 `build/phone-chat.png`。执行 `.\gradlew.bat previewReader` 可打开交互窗口。
- `packageForMac` 输出 `build/distributions/BiliScript-iOS.zip`。交接包只带源码、测试、包装器、工程配置、构建说明和明确列出的样本文件，不带仓库历史、凭据或依赖缓存。业务代码或样本有变化时重新打包。

## 目录

- `src/commonMain` 包含界面、QuickJS 串行求值、流式事件处理、UTF-8 分块解码、内存存储及样本应答。
- `src/iosMain` 提供 UIKit 入口、应用包资源读取、Foundation URL 解析和 Apple 分词器。
- `iosApp` 负责 SwiftUI 入口、Xcode 工程和界面验收。
- `src/desktopMain` 与 `src/desktopTest` 用于 Windows 预览和回归。
- `prepare.mjs` 只读打包 `apps/android/src/core-worker/index.ts` 及其依赖，并复制 `tests/fixtures/bilibili/bilingual-walkthrough` 下的合成样本和仓库图标。生成的 `sample/` 不提交。
