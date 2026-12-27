# BiliScript iOS 字幕阅读器

从系统分享面板选择 BiliScript，扩展会立即读取当前分 P 的公开字幕。主应用也支持粘贴 B 站链接、分享文字或 BV / av 号。两个入口提供相同的操作。

- **分享给其他 App** 直接打开系统分享面板，可选目标应用或拷贝。正文包含标题、UP 主、视频链接、默认轨道的完整时间戳字幕和总结提示词。无需配置模型。
- **在 BiliScript 对话** 打开阅读器，可以提问、停止、重试，或切到字幕页搜索、切换语言、分享当前完整轨道。分享扩展里的对话仅在当前会话内使用。直接转发跳过阅读记录。

主应用进入阅读器后，书架会记录最近阅读的视频和分 P。点星标收藏视频，点字幕右侧的星标标记该句。再次打开时需要联网读取字幕，随后恢复该轨道上次选中的时间点、标记和对话。「对话」按视频展示最近提问，点开回到对应语言。清除模型配置后仍可查看历史回答。

书架使用应用沙盒里的 SQLite，排除在系统备份之外。左滑「移出最近」会保留收藏、标记和对话。「删除」经确认后会清除该分 P 的全部本机记录。

首次提问前点「模型」，填写 OpenAI 兼容服务的 HTTPS 基础地址（例如 `https://api.openai.com/v1`）、模型名称和 API Key。配置保存在设备钥匙串。发送问题时，阅读器把当前语言的字幕、问题和对话上下文发送至该地址下的 `/chat/completions`。

两个入口都通过 QuickJS 运行与 Android 同源的 `biliscript-core.js`，复用 `prepareOpen`、`loadSubtitles` 和 `generate`。临时 URLSession 匿名请求 B 站资源，模型请求在原生层添加凭据并按块返回响应。

## 从 Git 检出后构建

检出完整仓库。准备 JDK 21，并按根目录 `package.json` 的 `devEngines` 配置 Node 和 pnpm 12.x。以下命令均从仓库根目录开始。首次构建需要联网下载依赖。

## 在 Apple Silicon Mac 上验收

使用完整 Xcode 的命令行工具，安装 iOS 18.5 或更高版本的 iPhone 模拟器运行时。

```bash
pnpm install --frozen-lockfile
bash apps/ios/verify-ios.sh
```

脚本从仓库源码生成样本资源并链接 `iosArm64` 调试框架，再新建专用模拟器，使用共享 scheme `BiliScript` 构建并运行 `ReaderTests`。结束时只清理本次创建的设备。结果位于 `apps/ios/build/reports/ios.*/`，包括 Xcode 日志、`Reader.xcresult` 和截图。正常结果应同时满足下列条件。

- 视频地址和分享文字都能提取所选分 P，短链和带凭据的伪装地址分别被识别和拒绝。
- 首页两种操作都能拒绝无效链接，重启后清空输入。
- 离线样本中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

手动调试时先运行 `node apps/ios/prepare.mjs`，再打开 `apps/ios/iosApp/BiliScript.xcodeproj`，选择 BiliScript 和 iPhone 模拟器。Xcode 构建阶段调用 `embedAndSignAppleFrameworkForXcode` 生成静态框架。部署版本由 `iosApp/Deployment.xcconfig` 统一提供，按 quickjs-kt 1.0.5 的预编译库设为 18.5。Bundle ID 仅用于样本。

真机调试需在同一开发团队下为主应用和 BiliScriptShare 配置签名，开启 Keychain Sharing，两个目标都使用 `$(AppIdentifierPrefix)$(MODEL_GROUP)`。扩展 Bundle ID 以主应用 Bundle ID 加点号开头。

联网验收时从其他应用分别分享 URL 和带链接的文字，检查直接转发后的首末句、时间戳和分 P。再从扩展和主应用进入对话，配置测试服务后核对流式回答、停止重试和切换字幕后的上下文。Debug 启动参数 `-OfflineSample` 可单独进入合成字幕与本地对话回放。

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
