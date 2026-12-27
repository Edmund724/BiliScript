# BiliScript iOS 字幕阅读器

从系统分享面板选择 BiliScript 保存链接，切回主应用即可打开最近收到的视频。也可以在收件箱粘贴 B 站链接、分享文字或 BV / av 号。列表按接收时间倒序排列，左滑删除。每次分享在 App Group 中单独保存视频地址、接收时间和条目 ID。

阅读器通过 QuickJS 运行与 Android 同源的 `biliscript-core.js`。公开链接由 `prepareOpen` 和 `loadSubtitles` 通过临时 URLSession 匿名读取，支持分 P、切换字幕轨和搜索。「发给 AI」通过系统分享面板发送或拷贝整条所选字幕及提示词。视频与字幕缓存仅在当前阅读会话内有效。

收件箱右上角的「离线样本」保留了合成字幕和对话回放。只有样本支持应用内对话、停止和重试，回答来自本地关键词匹配和原文摘录。

## 从 Git 检出后构建

检出完整仓库。准备 JDK 21，并按根目录 `package.json` 的 `devEngines` 配置 Node 和 pnpm 12.x。以下命令均从仓库根目录开始。首次构建需要联网下载依赖。

## 在 Apple Silicon Mac 上验收

使用完整 Xcode 的命令行工具，安装 iOS 18.5 或更高版本的 iPhone 模拟器运行时。

```bash
pnpm install --frozen-lockfile
bash apps/ios/verify-ios.sh
```

脚本从仓库源码生成样本资源并链接 `iosArm64` 调试框架，再新建专用模拟器，使用共享 scheme `BiliScript` 构建并运行 `ReaderTests`。结束时只清理本次创建的设备。结果位于 `apps/ios/build/reports/ios.*/`，包括 Xcode 日志、`Reader.xcresult` 和截图。正常结果应同时满足下列条件。

- 收件箱能从分享文本提取视频地址、保留分 P，重启后可再次打开和删除。此项只检查导入和持久化，字幕结果依赖网络。
- 离线样本中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

手动调试时先运行 `node apps/ios/prepare.mjs`，再打开 `apps/ios/iosApp/BiliScript.xcodeproj`，选择 BiliScript 和 iPhone 模拟器。Xcode 构建阶段调用 `embedAndSignAppleFrameworkForXcode` 生成静态框架。部署版本由 `iosApp/Deployment.xcconfig` 统一提供，按 quickjs-kt 1.0.5 的预编译库设为 18.5。Bundle ID 仅用于样本。

真机调试需在同一开发团队下为主应用和 BiliScriptShare 配置签名及同一个 App Group，将 `INBOX_GROUP` 设为团队注册的组 ID，并让扩展 Bundle ID 以主应用 Bundle ID 加点号开头。

## 在 Windows 上构建和复测

```powershell
pnpm install --frozen-lockfile
Set-Location apps/ios
.\gradlew.bat compileCommonMainKotlinMetadata compileKotlinIosArm64 compileKotlinIosSimulatorArm64 desktopTest "-Pkotlin.native.enableKlibsCrossCompilation=true"
```

- `compileKotlinIosArm64` 和 `compileKotlinIosSimulatorArm64` 生成 Kotlin/Native KLIB。链接、Swift 编译、系统分词、键盘和真机表现仍需在 Apple 环境验证。
- `desktopTest` 在 JVM 上执行 QuickJS 和 Compose 界面测试。报告写入 `build/reports/tests/desktopTest/index.html`。手机宽度的离屏截图为 `build/phone-reader.png` 和 `build/phone-chat.png`。执行 `.\gradlew.bat previewReader` 可打开交互窗口。

## 目录

- `src/commonMain` 包含界面、QuickJS 串行求值、流式事件处理、UTF-8 分块解码、内存存储及样本应答。
- `src/iosMain` 提供 UIKit 入口、应用包资源读取、Foundation URL 解析和 Apple 分词器。
- `iosApp` 负责 SwiftUI 入口、Xcode 工程和界面验收。
- `src/desktopMain` 与 `src/desktopTest` 用于 Windows 预览和回归。
- `prepare.mjs` 只读打包 `apps/android/src/core-worker/index.ts` 及其依赖，并复制 `tests/fixtures/bilibili/bilingual-walkthrough` 下的合成样本和仓库图标。生成的 `sample/` 不提交。
