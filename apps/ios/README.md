# BiliScript iOS 字幕阅读器

工程使用 [共享移动界面](../../packages/mobile-ui/) 和 QuickJS，提供中英文字幕切换、搜索、上下文摘录、流式对话、停止和重试。在“设置 → 外观与阅读”可切换蓝雾玻璃、数字刊物和明暗模式，默认跟随系统。字幕页“字幕选项”和对话页的“字号”调整共享阅读字号，主应用与分享扩展分别保存在各自的用户偏好中。手机顶栏切换对话、字幕和语言，宽屏可拖动分栏。搜索在原列表中定位匹配项，主应用切换页面、返回首页和重开同一视频时保留当前字幕轨、滚动位置、草稿和正在接收的回答。打开其他视频或关闭分享扩展时结束当前会话。

“外观与阅读”里的“阅读字体”提供两档预览和许可原文。点“下载并使用”才会请求小米官方字体包中的指定分段。检查分段、解压大小和 SHA-256 后再启用。已下载的字体保存在当前宿主的本机目录，可以停用或删除。显式指定字体的代码、公式与数字保留原有排版。

主应用和分享扩展的设置按各自可用能力提供搜索。关于页展示当前目标版本、项目链接、许可和致谢。主应用里的系统朗读可选择音色、调整语速和音量，回到阅读器后对字幕、概览和回答生效。

在主应用粘贴视频链接或编号，或在系统分享菜单选择 BiliScript。阅读公开字幕时，宿主通过临时 URLSession 提供网络并调用同源 QuickJS worker。进入主应用的正式阅读页后，SQLite 书架按视频分 P 和轨道记录最近阅读、位置、标记和对话。点击正文选择一段，长按后点击另一段可连选范围。选段后可高亮、引用、复制和分享，支持系统朗读字幕、概览与完整回答。从最近移除保留书架内容。确认删除时会清除该视频的本机记录。直接转发和扩展内阅读不建立书架历史。

主应用在“伴读”中按最近或收藏浏览本机书架，从“对话”搜索和重开最近的会话。分享扩展只展示传入的视频及相关操作。主应用正在生成回答、概览或译文时，可以在伴读首页点“返回阅读”继续查看。

在“模型”添加 OpenAI 兼容服务的 HTTPS 地址、模型名与密钥。切换或删除模型时，主应用和分享扩展使用同一组本机钥匙串记录。编辑已保存的地址需重填密钥。获取模型与测试连接使用独立的 QuickJS 会话，测试会向指定服务发出请求。开启高费用确认后，当前任务达到核心估算阈值时须先确认，每次确认仅用于该任务。

字幕页点“翻译”可按原轨逐句翻译，点“字幕选项”选择目标语言。费用确认开启时先确认整轨翻译。译文仅在当前视频、轨道和模型会话内缓存。切换原文、译文后，搜索、复制、引用和导出使用屏幕上的轨道。

在字幕页点“字幕选项”可分享带时间戳的总结提示词，或选定 SRT、VTT、TXT 格式后点“系统分享”导出。导出使用当前轨道的全部字幕，搜索范围不影响文件内容。系统分享面板完成或取消后清理临时目录。对话中的互动卡片由同一个 worker 解析，可分享 Anki 卡片或保存到文件。

对话区可以生成概览、定位章节并继续追问，使用的是当前轨道的字幕。会将请求所需内容发送给当前配置的模型。书架按视频、轨道和字幕版本保存概览，刷新中断时仍可查看原有完整结果。

主应用的设置页共用 Android 的分栏布局。可在“字幕识别”里单独保存语音模型。保存只更新本机钥匙串。当前分 P 没有公开字幕且核心允许转写时，主页显示“语音转写”。填写 OpenAI 兼容的 HTTPS 语音服务、模型名和密钥后，点“确认上传并转写”才会下载音轨、分段解码并上传。语音凭据和对话凭据使用独立钥匙串记录。停止后可再次确认，核心按配置和音频内容复用已有分片。未写入书架的分片在下次启动时清理超过七天的记录。转写后进入阅读页会连同视频保存完整字幕，直接系统分享不会创建阅读记录。

使用“打开离线双语样本”或启动参数 `-OfflineSample` 运行测试素材。样本在内存中提供合成字幕、存储和分块 SSE 应答，不连接 B 站或模型服务。切换字幕轨会保留各轨的对话。同时传入 `-OfflineSample -RichMediaReply` 时，样本的对话应答包含公式和 Mermaid 流程图。

## 从 Git 检出后构建

检出完整仓库。准备 JDK 21，并按根目录 `package.json` 的 `devEngines` 配置 Node 和 pnpm 12.x。以下命令均从仓库根目录开始。首次构建需要联网下载依赖。

## 在 Apple Silicon Mac 上验收

使用完整 Xcode 的命令行工具，安装 iOS 18.5 或更高版本的 iPhone 模拟器运行时。

```bash
pnpm install --frozen-lockfile
bash apps/ios/verify-ios.sh
```

脚本从仓库源码生成样本资源并链接 `iosArm64` 调试框架，再新建专用模拟器，使用共享 scheme `BiliScript` 构建并运行 `ReaderTests`。在同一台模拟器执行 `iosSimulatorArm64Test`，保存 Kotlin/Native 日志和 JUnit XML。结束时只清理本次创建的设备。结果位于 `apps/ios/build/reports/ios.*/`，包括 Xcode 日志、`Reader.xcresult` 和截图。脚本还会核对主应用和分享扩展中的 KaTeX 字体、图表脚本、设置索引、阅读字体预览和许可声明与本次生成物是否一致。正常结果应同时满足下列条件。

- 用合成数据在 Kotlin/Native 验证 MiSans 分段边界、重定向拒绝、取消、解压和摘要校验，无需实际下载字体。
- 在测试进程本地生成双声道 AAC，用应用的 AVFoundation 解码器读取 16 kHz 单声道 PCM。无需麦克风或网络。
- 用独立临时 SQLite 书架验证重启后保留分片、清除过期分片、按分 P 隔离、完整转写入库和删除。验证重访会恢复最近记录，收藏与概览标记仍在，删除后迟到的写入不能恢复旧记录。
- 系统分享链接解析保留分 P，非法链接在发给 AI 和阅读入口都被拒绝。
- 用隔离的模拟器钥匙串记录验证模型添加、切换、修改和删除，并检查语音凭据和对话凭据分开保存。离线概览支持从第二章跳回字幕，再用推荐问题追问。
- 连选两条字幕并朗读、引用。切换原文和逐句译文，确认导出入口与系统分享面板可用。阅读字号和系统语速在重启后保持，验收结束时恢复默认值。
- 离线回答中的分式和 Mermaid 流程图完成渲染，流程图可以全屏预览。
- 中文 69 个阅读段，检索 AI 命中 20 段。对话返回相应字幕，再次请求上下文能收到完整回答。
- 英文 51 个阅读段，选中第二段显示 0:09。停止后可重试，回答包含所选轨道的 `EN-5`。

手动调试时先运行 `node apps/ios/prepare.mjs`，再打开 `apps/ios/iosApp/BiliScript.xcodeproj`，选择 BiliScript 和 iPhone 模拟器。Xcode 构建阶段调用 `embedAndSignAppleFrameworkForXcode` 生成静态框架。部署版本由 `iosApp/Deployment.xcconfig` 统一提供，按 quickjs-kt 1.0.5 的预编译库设为 18.5。Bundle ID 仅用于样本。真机联调需同时设置主应用和分享扩展的签名，使用同一开发团队与钥匙串访问组。模拟器以独立记录测试，不验证两目标间的真机钥匙串授权。

## 在 Windows 上构建和复测

```powershell
pnpm install --frozen-lockfile
Set-Location apps/ios
.\gradlew.bat compileCommonMainKotlinMetadata compileKotlinIosArm64 compileKotlinIosSimulatorArm64 desktopTest "-Pkotlin.native.enableKlibsCrossCompilation=true"
```

- `compileKotlinIosArm64` 和 `compileKotlinIosSimulatorArm64` 生成 Kotlin/Native KLIB。链接、Swift 编译、系统分词、键盘和真机表现仍需在 Apple 环境验证。
- `desktopTest` 在 JVM 上执行 QuickJS 和 Compose 界面测试。报告写入 `build/reports/tests/desktopTest/index.html`。七张配色、字号与分栏截图以及字幕导出面板截图写入 `build/reports/reader-screenshots/`，与 Android 的同名场景对照。另有手机检索和流式对话截图 `build/phone-reader.png`、`build/phone-chat.png`、`build/reader.png` 和 `build/partial.png`。执行 `.\gradlew.bat previewReader` 可打开交互窗口。

## 目录

- `src/commonMain` 负责将共享阅读器连接到公开视频和离线样本，管理分轨对话、QuickJS 串行求值、流式事件、UTF-8 分块解码和内存存储。
- `src/iosMain` 提供 UIKit 入口、URLSession 端口、应用包资源读取、Foundation URL 解析和 Apple 分词器。
- `iosApp` 负责系统入口、分享扩展、链接提取、SQLite 书架、Xcode 工程和界面验收。
- `src/desktopMain` 与 `src/desktopTest` 用于 Windows 预览和回归。
- `prepare.mjs` 打包 `apps/android/src/core-worker/index.ts` 和 `@biliscript/core` 的 WAV 编码器，打包离线图表脚本和页面，保留图标和公式渲染授权声明，并复制 `tests/fixtures/bilibili/bilingual-walkthrough` 下的合成样本和仓库图标。生成的 `sample/` 不提交。
