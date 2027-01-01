# BiliScript iOS

Kotlin Multiplatform 2.5.0、Compose Multiplatform 1.13.0，最低 iOS 18.5，支持 iPhone 与 iPad（`TARGETED_DEVICE_FAMILY = "1,2"`）。无 CocoaPods 或 Swift Package Manager 外部依赖；主应用（`BiliScript`）和分享扩展（`BiliScriptShare`）使用[共享移动界面](../../packages/mobile-ui/)，通过静态框架 `BiliScriptKit` 与 QuickJS 运行同源 TypeScript worker。

本项目不计划上架 Apple App Store，也不提供官方签名或 TestFlight 包。随正式发布按需提供实验版未签名安装包（`BiliScript-v<version>-iOS-unsigned.ipa`），下载后需自行签名安装；也可以按下方说明在 macOS 上通过 Xcode 自行编译并签名安装。

## 未签名 IPA 自签安装与限制

- **获取与校验**：附带 iOS 产物的版本可在 GitHub Releases 或 CNB Releases 下载 `BiliScript-v<version>-iOS-unsigned.ipa`，并核对发行说明中的 SHA-256。
- **自签安装**：未签名 IPA 不能直接安装，需通过 AltStore、SideStore、Sideloadly、轻松签、爱思助手或 Xcode 等工具使用自己的 Apple ID 重签后安装到 iOS 18.5+ 设备。免费个人 Apple ID 通常有 7 天有效期与设备数量限制，到期后需重新签名；付费开发者账号有效期更长。
- **AltStore 安装步骤**：在电脑安装 AltServer 与配套的 iTunes / iCloud（Windows）或运行 AltServer（macOS），用数据线连接设备并通过 AltServer 将 AltStore 安装到设备；在设备「设置 → 通用 → VPN 与设备管理」信任开发者证书并开启开发者模式。打开 AltStore，进入 My Apps，点左上角 `+` 选择下载的 `BiliScript-v<version>-iOS-unsigned.ipa`，按提示输入 Apple ID 与密码，由 AltStore 重签主应用与分享扩展并安装。免费账号需在 7 天内通过同一局域网或 USB 连接的 AltServer 刷新；付费开发者账号可延长有效期。
- **SideStore 安装步骤**：SideStore 在设备本机完成签名与刷新，不需要电脑常驻；首次安装仍需按 SideStore 官方文档在电脑准备配对文件，并通过 AltServer 将 SideStore 安装到设备，再在设备配置 WireGuard 本地 VPN 后登录 Apple ID。打开 SideStore 的 My Apps，点 `+` 选择未签名 IPA，等待本机重签与安装完成；7 天到期前在 SideStore 内手动或自动刷新。配对文件、VPN 配置与刷新入口以 SideStore 官方文档为准。
- **已知限制**：无应用内更新；主应用与 `BiliScriptShare.appex` 通过共享钥匙串访问组（`Model.entitlements` 的 `keychain-access-groups`）共享模型凭据。AltStore、SideStore 等自签工具会按当前 Apple ID 的 Team ID 重写 Bundle ID 与 entitlements，免费 Personal Team 往往无法注册自定义共享钥匙串组，可能导致分享扩展无法安装或无法读取主应用模型配置。遇到分享扩展异常时，可仅在主应用内使用，或按下方说明用 Xcode 自行编译签名安装；使用付费开发者账号并按下方「在 Mac 上编译」的签名与共享钥匙串组说明配置团队可减少该问题。

## 在 Mac 上编译

需要完整 Xcode（工程创建于 16.4）、JDK 21、Node.js（见根目录 [package.json](../../package.json) `devEngines`：`^26.15.1`）和 pnpm 12.x。首次构建需要联网下载 Gradle 与 npm 依赖。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
cd apps/ios && sh gradlew :prepareSample
open iosApp/BiliScript.xcodeproj
```

`prepareSample` 会先解压 KaTeX 字体到 `apps/ios/build/compose-resources`，再调用 `node prepare.mjs` 生成 `apps/ios/sample/`（不提交）。Xcode 构建 `BiliScriptShare` 目标时，`Build BiliScriptKit` 脚本阶段会调用 `/bin/sh gradlew :embedAndSignAppleFrameworkForXcode` 生成并嵌入静态框架；若 Xcode 提示找不到 `node` 或 Java，请确保 `node` 位于 `PATH`（脚本默认追加 `node_modules/.pnpm-tools/node/bin`）并安装 JDK 21。

- **签名与共享钥匙串组**：在 Xcode 中打开 `BiliScript.xcodeproj`，为 `BiliScript` 和 `BiliScriptShare` 两个目标选择同一个 Development Team。两目标通过 `iosApp/Model.entitlements` 的 `keychain-access-groups` 共享模型配置，`BiliAccountGroup` 仅用于主应用且与 `ModelGroup` 分开。免费 Personal Team 通常有 7 天有效期与设备数量限制，过期后需重签安装；若免费账号下共享钥匙串组无法注册，请以 Xcode Signing & Capabilities 报错为准（`Build BiliScriptKit` 脚本阶段挂在 `BiliScriptShare` 上，不要直接移除该目标）。
- **修改 Bundle ID**：默认 ID 为 `com.biliscript.ios`、`com.biliscript.ios.share` 与 `com.biliscript.ios.uitests`，默认共享钥匙串组为 `com.biliscript.ios.model`。真机签名若提示已被占用，需同步修改两处文件：
  1. `apps/ios/iosApp/BiliScript.xcodeproj/project.pbxproj`：修改 `BiliScript`、`BiliScriptShare`、`BiliScriptUITests` 的 `PRODUCT_BUNDLE_IDENTIFIER`（Debug 与 Release 两份配置均需同步，分享扩展 ID 建议以主应用 ID 开头，如 `<你的前缀>.share`）。
  2. `apps/ios/iosApp/Deployment.xcconfig`：修改 `MODEL_GROUP`（如 `<你的前缀>.model`）。`Model.entitlements`、`Info.plist` 与 `ShareInfo.plist` 会自动通过 `$(AppIdentifierPrefix)$(MODEL_GROUP)` 引用它，`Info.plist` 的 `BiliAccountGroup` 也会自动跟随 `$(PRODUCT_BUNDLE_IDENTIFIER)`。
- **真机安装**：在 Xcode 选择共享 scheme `BiliScript` 和已连接的设备后运行，并在手机「设置 → 通用 → VPN 与设备管理」中信任开发者证书。
- **命令行构建**：

```sh
# 仅链接真机静态框架（无需开发团队或签名证书）
cd apps/ios && sh gradlew :prepareSample :linkDebugFrameworkIosArm64

# 模拟器 Debug 构建（将 <模拟器名称> 替换为本机已有设备）
xcodebuild -project apps/ios/iosApp/BiliScript.xcodeproj -scheme BiliScript \
  -configuration Debug -destination 'platform=iOS Simulator,name=<模拟器名称>' build

# 真机无签名 Release 构建（安装到真机前须完整重签主应用与 BiliScriptShare.appex）
xcodebuild -project apps/ios/iosApp/BiliScript.xcodeproj -scheme BiliScript \
  -configuration Release -sdk iphoneos CODE_SIGNING_ALLOWED=NO build
```

## 当前平台限制与边界

- **分发与签名**：不上架 App Store，无 TestFlight 或应用内更新。模拟器使用独立钥匙串记录测试，不验证 `BiliScript` 与 `BiliScriptShare` 间的真机钥匙串共享授权。
- **本地存储**：模型与语音凭据保存在本机钥匙串（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`，不随备份迁移），书架与会话保存在本机 SQLite。
- **版本与环境**：`iosApp/Deployment.xcconfig` 统一提供 `MARKETING_VERSION` 与 `CURRENT_PROJECT_VERSION`（由 `pnpm version:check` 与根 `package.json` 强校验同步）。Swift 编译、框架链接、Kotlin/Native 测试、系统分词、AVFoundation 解码和键盘交互均需 Apple 环境。

## 阅读和对话

手机顶栏切换字幕与视频对话。宽屏并排显示两栏，可拖动分隔线。在“字幕选项”切换字幕轨。多分 P 视频在窄屏从菜单选集，宽屏可点标题旁的分 P 按钮。检索词按分 P 保留。当前阅读页按字幕轨保留滚动位置和检索游标，更换检索词后重新定位。选择其他分 P 失败或取消，可继续原来的阅读。遇到允许转写的无字幕分 P 时，在主页显示转写进度。

在字幕栏输入关键词，点“搜全 P”或“搜合集”。点命中原句可切到对应分 P 并定位，切回“当前”或修改关键词可中止搜索。结果列出无原生字幕、受限和读取失败的条目。视频对话可调用 `search_part_subtitles` 按标题筛选并引用原句。检索不启动语音转写。

在“设置 → 外观与阅读”可切换蓝雾玻璃、数字刊物和明暗模式，默认跟随系统。字幕页“字幕选项”和对话页的“字号”调整阅读字号，主应用与分享扩展分别保存在各自的用户偏好中。

“外观与阅读”里的“阅读字体”提供两档预览和许可原文。点“下载并使用”才会请求小米官方字体包中的指定分段。检查分段、解压大小和 SHA-256 后再启用。已下载的字体保存在当前宿主的本机目录，可以停用或删除。显式指定字体的代码、公式与数字保留原有排版。

主应用和分享扩展的设置按各自可用能力提供搜索。关于页展示当前目标版本、项目链接、许可和致谢。主应用里的系统朗读可选择音色、调整语速和音量，回到阅读器后对字幕、概览和回答生效。

在主应用粘贴视频链接或编号，或在系统分享菜单选择 BiliScript。阅读公开字幕时，宿主通过临时 URLSession 提供网络并调用同源 QuickJS worker。进入主应用的正式阅读页后，SQLite 书架按视频分 P 和轨道记录最近阅读、位置、标记和对话。点击字幕和回答中的时间可打开原视频，链接保留分 P 和秒数。点击章节时间定位到本地字幕。点击正文选择一段，长按后点击另一段可连选范围。选段后可高亮、引用、复制和分享，支持系统朗读字幕、概览与完整回答。从最近移除保留书架内容。确认删除时会清除该视频的本机记录。直接转发和扩展内阅读不建立书架历史。

视频和普通对话各有独立的 QuickJS 会话。切换标签、调整窗口和从首页回到当前视频时，已有会话继续持有草稿和正在接收的回答。正在生成回答、概览或译文时，可点首页的“返回阅读”。打开其他视频会结束原视频会话。检索词、未发草稿和引用只在当前窗口保留，草稿按普通对话或视频分 P 与字幕轨区分。书架位置和已保存内容可在重新启动后恢复。

主应用匿名阅读公开视频时，进入阅读页后才把分 P 目录、已加载的字幕轨和 AI 分析缓存写入书架数据库。再次打开同一视频分 P 时，若无法连接视频服务且缓存仍在，可离线阅读和切换已保存的轨道。离线恢复不会自动调用模型生成概览。登录会话不复用匿名字幕缓存。站点明确拒绝访问时撤销对应离线目录。

清空视频缓存会删除离线目录、字幕、AI 分析缓存及未完成的转写分片。保留书架、标记、已完成的转写、译文、总结和对话。删除整个视频会使该分 P 旧会话失去缓存写入资格，重新添加后也不会复用旧资格。

## 模型和媒体

在“模型”添加 OpenAI 兼容服务的 HTTPS 地址、模型名与密钥。输入栏显示当前模型，点模型名可以切换账户。正式设备上两个目标通过同一钥匙串访问组读取模型设置。编辑已保存的地址需重填密钥。获取模型与测试连接使用独立的 QuickJS 会话，测试会向指定服务发出请求。开启高费用确认后，当前任务达到核心估算阈值时须先确认，每次确认仅用于该任务。

主应用和分享扩展在发送模型请求前都从钥匙串复核当前授权。关闭平台、改地址或撤销密钥后，排队中的任务不能继续使用原授权。重新启用同一平台后需重新发起任务。联网搜索、字幕识别、云端朗读、B 站登录和配置迁移仅在主应用提供。QuickJS 只接收本次请求的凭据引用，模型、搜索、识别和朗读的密钥及授权版本均不写入配置备份。

字幕页点“翻译”可按原轨逐句翻译，点“字幕选项”选择目标语言。费用确认开启时先确认整轨翻译。译文仅在当前视频、轨道和模型会话内缓存。切换原文、译文后，搜索、复制、引用和导出使用屏幕上的轨道。

在字幕页点“字幕选项”可分享带时间戳的总结提示词，或选定 SRT、VTT、TXT 格式后点“系统分享”导出。导出使用当前轨道的全部字幕，搜索范围不影响文件内容。系统分享面板完成或取消后清理临时目录。对话中的互动卡片由同一个 worker 解析，可分享 Anki 卡片或保存到文件。

对话区可以生成概览、定位章节并继续追问，使用的是当前轨道的字幕。会将请求所需内容发送给当前配置的模型。书架按视频、轨道和字幕版本保存概览，刷新中断时仍可查看原有完整结果。

主应用的设置页共用 Android 的分栏布局。可在“字幕识别”里单独保存语音模型。语音凭据和对话凭据使用独立钥匙串记录。打开无字幕分 P 时，如果核心允许转写且已配置可用模型，应用自动下载音轨、分段解码并上传到所选语音平台，可能产生费用。仍需授权的付费模型可在主页确认。转写收到首个完成分片后可实时预览和检索已转写字幕，停止后重试会按配置和音频内容复用已有分片。应用启动时清理超过七天的分片。转写后进入阅读页会连同视频保存完整字幕，直接系统分享不会创建阅读记录。

在普通对话和视频对话中发送 B 站视频链接时，应用优先使用同一分 P 的本地转写成稿，再查原生字幕。确认无字幕且允许转写时，应用按需自动转写，完成后继续回答原问题。对话读取的成稿可在伴读中复用，不会增加最近阅读记录。只出现在引用或模型工具参数中的链接不会触发新转写。

常规启动的首页不显示测试样本入口。传入启动参数 `-ShowOfflineSample` 可在伴读首页显示“打开离线双语样本”；传入 `-OfflineSample` 可直接进入离线样本运行测试素材。样本在内存中提供合成字幕、存储和分块 SSE 应答，不连接 B 站或模型服务。切换字幕轨会保留各轨的对话。同时传入 `-OfflineSample -RichMediaReply` 时，样本的对话应答包含公式和 Mermaid 流程图。使用 `-OfflineSample -GeneralChat` 从主页进入普通对话回放。`-PauseFirstReply` 用于复现首次视频回答的停止与重试。

### 转写音轨读取

iOS 通过连续 Range 请求边下载边解码。AVFoundation 优先读取临时文件中的缓存数据。向前跳过的未下载区间超过 512 KiB 时，应用才会为远处的索引另发请求。服务器忽略 Range 并返回 HTTP 200 时，应用顺序缓存音轨。若响应未声明长度，或解码所需的索引在文件末尾且服务器不支持跳读，首片可能要等下载完成。单条音轨上限为 512 MiB。

### 视频拼图抽帧

主应用从视频聊天生成拼图时，AVFoundation 通过媒体加载器读取 MP4。首次读取和跳转取帧都携带 B 站 `Referer`，不发送登录 Cookie，不跟随重定向。每次请求最多指定 512 KiB 的范围，服务器忽略 Range 时改为顺序读取。单个媒体源最多缓存 512 MiB。读取失败会尝试备用地址，所有候选都失败时提示重试。

## 在 Apple Silicon Mac 上验收

安装完整 Xcode，并准备同时支持 iPhone 和 iPad 的 iOS 18.5 或更高版本模拟器运行时。

```sh
pnpm install --frozen-lockfile
bash apps/ios/verify-ios.sh
```

脚本链接 `iosArm64` 调试框架，再依次新建专用 iPhone 和 iPad 模拟器。在 iPhone 上用共享 scheme `BiliScript` 跑 `ReaderTests`，并在同一模拟器执行 `iosSimulatorArm64Test`。iPad 复跑横竖屏、前后台和停止重试用例。脚本只清理本轮创建的设备。

对照 [Windows 共享预览](../mobile-preview/README.md#结果与对照)时，在两台构建机上使用同一提交，保留仓库根目录的 `tsconfig.json`。esbuild 会读取其中的严格模式配置。核对预览、主应用与 `PlugIns/BiliScriptShare.appex` 各自的 `sample/biliscript-core.js` 的 SHA-256，再分别检查两个目标的设置入口。用系统分享面板打开扩展，在主应用搜索 `API Key` 应能进入凭据迁移，分享扩展不提供该入口。两端搜索 `MITNC` 都应能打开许可页。

`apps/ios/build/reports/ios.*/` 下的 `Reader.xcresult`、`summary.json`、`xcodebuild.log`、`screenshots/` 分别记录测试结果、摘要、日志和截图。iPad 的同名结果位于 `ipad/`，Kotlin/Native 日志和 JUnit XML 位于报告根目录。脚本检查两个目标的设备族、KaTeX 字体、worker、设置索引、样本、阅读字体预览与许可。验收内容包括以下场景。

- 用合成数据在 Kotlin/Native 验证 MiSans 分段边界、重定向拒绝、取消、解压和摘要校验。用离线图片验证封面请求限制、解码和取消。把四字节字符分到两个传输块，核对 QuickJS 文本桥接和系统字素偏移。
- `AppleWorkerReplayTest` 在模拟器读取 `prepareSample` 生成的 worker 和[固定应答](../../tests/fixtures/mobile-replay/stream.json)。与 JVM 执行[同一套断言](src/commonTest/kotlin/com/biliscript/reader/WorkerReplay.kt)，核对双语段数、字节切片、计时器、异常、首个事件后停止、迟到回调和重试。测试文件从仓库读取，不打入应用或分享扩展。
- 在测试进程本地生成双声道 AAC，用应用的 AVFoundation 解码器读取 16 kHz 单声道 PCM。逐字节核对 HTTP 206、HTTP 200 和本地文件三种输入的解码结果。无需麦克风或外部网络。
- 用独立临时 SQLite 书架验证重启后保留分片、清除过期分片、按分 P 隔离、完整转写入库和删除。验证重访会恢复最近记录，收藏与概览标记仍在，删除后迟到的写入不能恢复旧记录。通过 `testDerivedCacheSurvivesRestartAndRejectsWritesToRecreatedVideo` 检查派生缓存的跨连接恢复、写入失败回滚和同一视频重建后的旧会话隔离。
- 普通对话与视频内容分开保存。切换标签再返回时保留普通对话回答和未发草稿。设备横屏进入双栏，切到后台后再返回，仍能停止并重试原任务。
- 系统分享链接解析保留分 P，非法链接在发给 AI 和阅读入口都被拒绝。
- 用隔离的模拟器钥匙串记录验证模型添加、切换、修改和删除，并检查语音凭据和对话凭据分开保存。核对清除密钥后重新读取的记录不含原值，旧授权版本已失效。离线概览支持从第二章跳回字幕，再用推荐问题追问。
- 连选两条字幕并朗读、引用。切换原文和逐句译文，确认导出入口与系统分享面板可用。阅读字号和系统语速在重启后保持，验收结束时恢复默认值。
- 离线回答中的分式和 Mermaid 流程图完成渲染，流程图可以全屏预览。主应用和分享扩展使用相同的 [Compose 图表](../../packages/mobile-ui/README.md#markdown-与图表)。分别核对 Maradona 和 Skiko SVGDOM 图表的双击缩放、重置和源码复制。
- 中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

Kotlin 和 Xcode 都从 `iosApp/Deployment.xcconfig` 读取最低部署版本 18.5。

## 在 Windows 上构建和复测

```powershell
pnpm install --frozen-lockfile
Set-Location apps/ios
.\gradlew.bat compileCommonMainKotlinMetadata compileKotlinIosArm64 compileKotlinIosSimulatorArm64 compileTestKotlinIosArm64 compileTestKotlinIosSimulatorArm64 desktopTest "-Pkotlin.native.enableKlibsCrossCompilation=true"
```

- 设备和模拟器各自生成主程序与测试 KLIB。Swift 编译、框架链接、执行 Kotlin/Native 测试、系统分词和键盘交互均需 Apple 环境。
- `desktopTest` 在 JVM 上执行 QuickJS 和 Compose 界面测试，覆盖补充平面字符、长回答、停止重试、重开对话和末行选区。结果写入 `build/reports/tests/desktopTest/index.html`。在 `build/reports/reader-screenshots/` 对照 Android 同名的七个场景。`chat-screenshots/`、`home-screenshots/`、`markdown-screenshots/` 和 `settings-screenshots/` 展示对应共享组件，部分用例使用 Android 的能力组合。执行 `.\gradlew.bat previewReader` 可打开交互窗口。

## 目录

- `src/commonMain` 连接阅读器与实际视频、离线回放和普通对话，协调草稿、分轨历史、流式事件、QuickJS 串行求值和 UTF-8 分块解码。
- `src/iosMain` 提供 Compose 控制器、URLSession、系统朗读、封面、字体、图表、系统分享和转写接线。
- `iosApp` 包含 SwiftUI 应用壳、分享扩展、链接提取、SQLite、钥匙串、AVFoundation、启动图标与 XCTest。
- `src/desktopMain` 补齐 JVM 的日期和摘要实现，`src/desktopTest` 验证 iOS 业务。共享的交互窗口、回放和界面测试在 [mobile-preview](../mobile-preview/README.md)。两个工程都提供 `desktopTest` 和 `previewReader`。
- `prepare.mjs` 通过 [packages/mobile-core](../../packages/mobile-core/) 打包共享 QuickJS worker 与 `@biliscript/core` 的 WAV 编码器，保留图标和公式渲染授权声明，并复制 `tests/fixtures/bilibili/bilingual-walkthrough` 下的合成样本和仓库图标。生成的 `sample/` 不提交。
