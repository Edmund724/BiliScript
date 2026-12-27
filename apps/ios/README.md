# BiliScript iOS 字幕阅读器

工程使用 [共享移动界面](../../packages/mobile-ui/) 和 QuickJS，提供中英文字幕切换、搜索、上下文摘录、流式对话、停止和重试。明暗模式跟随系统。手机顶栏切换对话、字幕和语言，宽屏可拖动分栏。搜索在原列表中定位匹配项，切页保留选中字幕、草稿和正在接收的回答。

当前运行离线样本。程序从应用资源加载与 Android 同源的 `biliscript-core.js`，调用 `prepareOpen`、`loadSubtitles`、`generate` 和 `abortGeneration`。宿主在内存提供合成字幕、存储和分块的 OpenAI 格式 SSE 应答。回答是关键词匹配和原文摘录。应用不连接 B 站或模型服务，无需 Cookie、模型密钥和 Apple 签名材料。

## 从 Git 检出后构建

检出完整仓库。准备 JDK 21，并按根目录 `package.json` 的 `devEngines` 配置 Node 和 pnpm 12.x。以下命令均从仓库根目录开始。首次构建需要联网下载依赖。

## 在 Apple Silicon Mac 上验收

使用完整 Xcode 的命令行工具，安装 iOS 18.5 或更高版本的 iPhone 模拟器运行时。

```bash
pnpm install --frozen-lockfile
bash apps/ios/verify-ios.sh
```

脚本从仓库源码生成样本资源并链接 `iosArm64` 调试框架，再新建专用模拟器，使用共享 scheme `BiliScript` 构建并运行 `ReaderTests`。结束时只清理本次创建的设备。结果位于 `apps/ios/build/reports/ios.*/`，包括 Xcode 日志、`Reader.xcresult` 和截图。正常结果应同时满足下列条件。

- 中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

手动调试时先运行 `node apps/ios/prepare.mjs`，再打开 `apps/ios/iosApp/BiliScript.xcodeproj`，选择 BiliScript 和 iPhone 模拟器。Xcode 构建阶段调用 `embedAndSignAppleFrameworkForXcode` 生成静态框架。部署版本由 `iosApp/Deployment.xcconfig` 统一提供，按 quickjs-kt 1.0.5 的预编译库设为 18.5。Bundle ID 仅用于样本。

## 在 Windows 上构建和复测

```powershell
pnpm install --frozen-lockfile
Set-Location apps/ios
.\gradlew.bat compileCommonMainKotlinMetadata compileKotlinIosArm64 compileKotlinIosSimulatorArm64 desktopTest "-Pkotlin.native.enableKlibsCrossCompilation=true"
```

- `compileKotlinIosArm64` 和 `compileKotlinIosSimulatorArm64` 生成 Kotlin/Native KLIB。链接、Swift 编译、系统分词、键盘和真机表现仍需在 Apple 环境验证。
- `desktopTest` 在 JVM 上执行 QuickJS 和 Compose 界面测试。报告写入 `build/reports/tests/desktopTest/index.html`。七张配色、字号与分栏截图写入 `build/reports/reader-screenshots/`，与 Android 的同名场景对照。另有手机检索和流式对话截图 `build/phone-reader.png`、`build/phone-chat.png`、`build/reader.png` 和 `build/partial.png`。执行 `.\gradlew.bat previewReader` 可打开交互窗口。

## 目录

- `src/commonMain` 负责将共享阅读器连接到离线样本，管理分轨对话、QuickJS 串行求值、流式事件、UTF-8 分块解码和内存存储。
- `src/iosMain` 提供 UIKit 入口、应用包资源读取、Foundation URL 解析和 Apple 分词器。
- `iosApp` 负责 SwiftUI 入口、Xcode 工程和界面验收。
- `src/desktopMain` 与 `src/desktopTest` 用于 Windows 预览和回归。
- `prepare.mjs` 只读打包 `apps/android/src/core-worker/index.ts` 及其依赖，并复制 `tests/fixtures/bilibili/bilingual-walkthrough` 下的合成样本和仓库图标。生成的 `sample/` 不提交。
