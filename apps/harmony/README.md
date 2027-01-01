# HarmonyOS NEXT 阅读器

普通启动进入伴读首页。粘贴 B 站 HTTPS 视频链接、短链或 BV 号，打开后可检索字幕、切换语言和分 P、选段高亮和引用。配置模型后可翻译字幕、生成章节概览，在视频内提问或从首页进入普通对话。最近和收藏支持检索、移除最近和删除视频。重新打开时按分 P 和字幕轨恢复阅读位置与高亮。匿名阅读已缓存的公开投稿时，若视频元数据请求因网络故障失败，可离线阅读已保存的字幕轨。界面会提示正在使用本地字幕。

ArkUI 承载[共享界面](../../packages/mobile-ui/)并转交窗口、页面可见性和系统返回。JSVM 调用移动端 worker，RCP 分别校验站点、模型和语音服务的请求。短链重定向交回核心重新校验。打开视频、切换分 P 和自动生成概览都不会启动转写。正式书架使用 `library.db`。首页的离线双语样本直接读取包内字幕，不访问站点，不写入书架。

## 未签名 HAP 自签安装与限制

随正式发布按需提供实验版未签名安装包（`BiliScript-v<version>-HarmonyOS-unsigned.hap`），包含 `arm64-v8a` 与 `x86_64` 两种架构，支持 HarmonyOS 5.0.5(17) 及以上。未签名 HAP 不能直接安装，需使用华为 AGC 调试证书与绑定设备 UDID 的调试 Profile 在本机签名后再旁加载。

- **获取与校验**：在 GitHub Releases 或 CNB Releases 下载以 `-HarmonyOS-unsigned.hap` 结尾的文件，并核对发行说明中的 SHA-256。
- **准备签名材料**：在华为 AGC 为包名 `com.biliscript.app` 创建应用，申请调试证书与绑定目标设备 UDID 的调试 Profile。证书和 Profile 仅保留在本机，不提交到仓库。
- **真机签名安装**：在手机「设置 → 关于本机」连续点按版本号开启开发者模式，打开 USB 调试并连接电脑。用 Command Line Tools 自带的 `hap-sign-tool.jar` 对未签名 HAP 签名，再通过 `hdc install -r` 安装。完整命令与有效期核对见[签名材料、备案口径与发布挂载](#签名材料备案口径与发布挂载)。
- **已知限制**：实验版不提供应用内更新，也不上架华为应用市场。调试证书有效期通常为 1 年（未实名账号通常 14 天），调试 Profile 有效期以导出文件为准；单份 Profile 最多绑定 100 台设备，过期或更换设备后需重新申请并重签。

## 使用方式

普通启动进入伴读首页，粘贴 B 站视频链接、短链或 BV 号即可打开。也可以在系统分享菜单选择 BiliScript，打开动态、Opus、专栏、视频或对应短链。首页提供离线双语样本，直接读取包内字幕，不访问站点，也不写入书架。

- **阅读字幕**：打开视频后可检索字幕、切换语言和分 P、选段高亮与引用。重新打开时按分 P 和字幕轨恢复阅读位置与高亮。横屏或宽窗口自动分栏，可拖动分隔条调整宽度。匿名阅读已缓存的公开视频时，若视频元数据请求因网络故障失败，仍可离线阅读已保存的字幕轨并看到本地字幕提示。
- **模型、翻译与概览**：在设置中添加 OpenAI 兼容服务的 HTTPS 地址、模型名与密钥。字幕栏可切换原文和译文，或在字幕菜单选择目标语言与「视频概览」。未配置自定义概览时，可查看简介时间轴与 B 站官方 AI 总结，点击章节定位字幕。在「视频概览与问答」中可开启「参考评论」，让模型生成概览或回答时参考置顶、热评、楼中楼和最新勘误。
- **对话与图文伴读**：视频和普通对话随阅读控制器保留，切页、返回首页和调整窗口时保留在途请求和草稿；重启后恢复已保存的消息，草稿仅保存在内存中。在首页粘贴 B 站动态、Opus、专栏或短链，或从系统分享打开，可查看正文、配图和评论，选择总结或提问会新建普通对话草稿并把正文与勘误作为可移除的文本附件。对话中可从「对话工具」添加图片或文本附件，也可以切换模型。输入栏支持按住或点击录音听写，识别结果只回填草稿，不自动发送。
- **无字幕视频转写**：在设置中配置语音识别平台后，用户主动提问、手动请求总结、在对话中主动发送视频链接、复制或分享字幕时，若当前分 P 无可用字幕、具备完整播放权限且语音识别服务已就绪，会按需启动转写，不弹逐次上传确认，完成后仅续接原操作一次。仅打开阅读页、切换分 P、自动概览、模型查找视频、试听或已有字幕/可复用成稿时不会发起新转写。转写可停止，返回后按配置和音频内容复用已有分片；付费平台需先确认计费。
- **朗读**：在「外观」中选择系统音色，或添加 OpenAI 兼容的语音合成接口并调整语速和音量。选中字幕后可朗读选段，概览支持朗读全文或单章，对话支持朗读回答。系统朗读使用本地引擎，云端朗读和试听在确认后才发送文字。
- **分享、导出与金句卡**：从系统分享打开时按打开方式进入应用内阅读（零上传）、复制或系统分享，有字幕时无需配置聊天模型。字幕导出使用当前轨道的完整字幕，支持 SRT、VTT、TXT、文件名日期开关和纯文本时间戳开关，并可生成 PNG 金句卡；系统分享或保存完成、取消后自动清理沙箱临时文件。
- **B 站登录与个人库**：在「我的」使用 B 站扫码登录，浏览收藏夹、稍后再看和历史记录。登录态与模型、语音凭据相互隔离，过期、风控、退出或换号时清除旧登录态；匿名阅读保持独立。
- **外观、字体与迁移**：从「我的」打开设置，可搜索阅读外观、语音识别、导出或迁移。阅读字体 MiSans 按需下载指定分段并校验长度与摘要，可停用或删除。备份导出排除密钥、Cookie 和凭据引用；跨平台迁移使用系统扫码，确认目标平台与地址后保存。

## 编译和链接

使用 JDK 17、Node.js 26 和 PATH 中的 pnpm 12。Gradle Wrapper 锁定 [Gradle 9.8.2 及其校验值](https://gradle.org/release-checksums/)。首次构建需访问 [CPF Maven](https://maven.eazytec-cloud.com/nexus/repository/maven-public/) 和 Kotlin/Native 工具链下载源。如需隔离工具链，只在当前终端设置 `JAVA_HOME`、`GRADLE_USER_HOME` 和 `KONAN_DATA_DIR`。

在仓库根执行下列命令。macOS 和 Linux 将 `.\apps\harmony\gradlew.bat` 换成 `sh apps/harmony/gradlew`。

```powershell
pnpm install --frozen-lockfile
.\apps\harmony\gradlew.bat -p apps/harmony compileKotlinOhosArm64 compileKotlinOhosX64
.\apps\harmony\gradlew.bat -p apps/harmony prepareHarmonyDebug
```

Windows 配好[本机路径](#首次配置)后，修改 Kotlin 时可在仓库根运行 `pnpm check:harmony`。它只执行 `compileKotlinOhosX64` 及其前置任务，跳过原生链接、HAP 打包和设备验收。检查不占用模拟器，若有鸿蒙构建在运行则排队等待构建结束。日志和计时保存在 `apps/harmony/build/reports/check/` 下。需要验证链接、安装或实际交互时，再运行 `pnpm test:harmony --only <场景>`。

`prepareBilingualSample` 用[双语样本](../../tests/fixtures/bilibili/bilingual-walkthrough/)和 `@biliscript/core` 生成静态 Kotlin 输入，检查中文 69 段、英文 51 段、AI 命中 20 段和英文第二段的时间与内容。两个编译任务先运行[排版检查](../../packages/mobile-ui/check-typography.gradle)，再用 CPF 的协程和序列化库编译共享协议与界面。`prepareHarmonyDebug` 链接原生库、同步头文件和启动图标，并运行 `prepareReplay` 与 `prepareAssets`。

`prepareAssets` 汇总本次构建目标解析的编译依赖，向 `rawfile` 写入离线关于页、设置索引、阅读字体清单与许可声明。[索引生成器](prepare-assets.mjs)仅选择鸿蒙已接入的共享设置项，核对分区和定位锚点。打包时逐字节核对这些文件、worker、离线和网络回放脚本及公式字体。

单独运行 `node apps/harmony/prepare-replay.mjs` 可生成资产并检查语法。`rawfile/biliscript-core.js` 与[桌面回放](../mobile-preview/README.md)使用相同的 worker 入口。API 26 模拟器的 JSVM 编译 `\p{L}` 等 Unicode 属性转义时会返回 `CompileScript status=9`，鸿蒙打包时[按构建机 Node 的 Unicode 数据展开字符范围](replay/unicode-regex.mjs)。`rawfile/replay.js` 包含[共用的离线场景](../../packages/mobile-core/replay/scenario.mjs)，首行记录 worker 与场景正文拼接后的 SHA-256 前 16 位。

[JSVM 适配器](src/ohosMain/kotlin/com/biliscript/harmony/JsvmRuntime.kt)通过 CPF 系统绑定实现 `JsRuntimePort`。N-API 在后台线程创建虚拟机，提供 ICU 分词和内存采样。Kotlin 在同一线程为每个会话建立独立环境，跨堆复制字节视图，异步回调恢复后重新打开句柄作用域并完成 Promise。

| 目标 | 原生库 | C 头文件 |
| --- | --- | --- |
| 真机 `ohosArm64` | `arkui/entry/libs/arm64-v8a/libkn.so` | `arkui/entry/src/main/cpp/include/arm64-v8a/libkn_api.h` |
| 模拟器 `ohosX64` | `arkui/entry/libs/x86_64/libkn.so` | `arkui/entry/src/main/cpp/include/x86_64/libkn_api.h` |

两份库应分别为 AArch64 和 x86-64 ELF。[原生库检查](verify-native.mjs)核对入口、`ReplayReader` 等回放函数、宿主桥接符号与系统依赖。每次修改 Kotlin 代码后重新运行 `prepareHarmonyDebug`，保持头文件与库来自同一次构建。生成的图标来自 `assets/store/logo-300.png`。

## 构建与运行 HAP

使用[官方 Command Line Tools](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-commandline-get) 中的 HarmonyOS SDK。将解压目录的 `bin` 与 JDK 17 的 `bin` 加入当前终端的 `PATH`，将 `DEVECO_SDK_HOME` 指向工具包的 `sdk` 目录。Windows 已验证工具包 26.0.1.450、SDK 26.0.1.130、Hvigor 6.26.22 与 OHPM 26.0.1.220。最低兼容版本为 5.0.5(17)，对应 SDK 26 在包内写入的 `minAPIVersion` 值 50005017。

```powershell
.\apps\harmony\gradlew.bat -p apps/harmony assembleUnsignedHap
```

该任务先执行 `prepareHarmonyDebug`，再通过 OHPM 和 Hvigor 构建 debug 样本。[包检查](build-hap.mjs)用 JDK 的 `jar` 解包 `arkui/entry/build/default/outputs/default/entry-default-unsigned.hap`，核对清单、ArkTS 字节码、回放脚本和包内两种架构的原生库，输出包的 SHA-256。任何一步失败都返回非零退出码。未签名产物保留原样。

## 本地模拟器

在 Windows x64 上完成下方首次配置后，在仓库根目录选择一条命令。无参数执行全量验收。`--only` 接受一个或多个逗号分隔的场景名，按全量顺序去重执行。空项或未知场景在排队前报错。

```powershell
pnpm test:harmony
pnpm test:harmony --only reading
pnpm test:harmony --only chat,analysis
```

可选场景按执行顺序为 `transcription`、`continue`、`dictation`、`chat`、`analysis`、`settings`、`speech`、`media`、`share`、`auth`、`asr`、`replay`、`reading`、`archive`、`network`、`model`、`formula`。`replay` 包含 JSVM 三组轮次和双语样本页面检查，`reading` 独立验证阅读与恢复。选中场景会执行该场景的全部冷启动和断言。

全量保留所有截图。局部运行只保存可见文本断言失败时的截图和需要目视核对的画面，包括分栏边界、软键盘、系统面板、公式、图表和金句卡。未截图的检查不写 `screenshot` 字段。

[验收脚本](test-emulator.ps1)使用 PowerShell 7.2 及以上版本，按 `BiliScript_API26` 排队。无参数执行 `assembleUnsignedHap`，构建并检查 ARM64 和 x86_64。`--only` 传入 `-PharmonyEmulatorOnly=true`，只编译和链接 `ohosX64`，由 Hvigor 的 `entry@emulator` 目标打包。局部包写入 `arkui/entry/build/default/outputs/emulator/entry-emulator-unsigned.hap`，只允许 x86_64 原生库。两种模式分别写入 `build/reports/unsigned-hap.json` 和 `build/reports/emulator-hap.json`，本轮 `summary.json` 的 `build.abis` 记录已检查的架构。

脚本取得设备锁后并行构建 HAP 和准备模拟器。已有实例可复用时直接连接，否则无窗口冷启动。只有构建通过且模拟器进程、实例路径、HDC 端口、镜像版本、API 和架构核对成功后，才覆盖安装样本。端口被其他程序占用时停止。默认只关闭本轮启动的实例和空闲 HDC 服务。

连续调试时，第一次运行加 `--keep-emulator`。脚本启动模拟器后，后续的 `--only` 验收和 `pnpm check:harmony` 共用开发会话的 Gradle Daemon。局部验收仍会构建、安装并按场景冷启动应用。无参数全量验收和开发会话外的构建使用 `--no-daemon`。结束开发时单独运行 `--stop-emulator`。

```powershell
pnpm test:harmony --only settings --keep-emulator
pnpm check:harmony
pnpm test:harmony --only chat,analysis
pnpm test:harmony --stop-emulator
```

`--keep-emulator` 在安装成功后保留本轮启动的实例，回放失败也可复用。构建或安装失败时仍清理本轮资源。`--stop-emulator` 与验收共用设备锁，按 `harmony.home` 下的 `emulator/BiliScript_API26.session.json` 核对进程号、启动时间和程序路径，关闭脚本保留的实例及其启动的空闲 HDC 服务，并等待编译检查结束后停止开发会话独立注册目录中的 Gradle Daemon。手动启动的实例仍由使用者关闭。

每组回放前停止应用，分别冷启动 2 轮、10 轮、50 轮。每次冷启动在后台线程先执行[共享 Kotlin 协议样本](../../packages/mobile-core/src/protocolTest/kotlin/com/biliscript/mobile/core/ProtocolReplay.kt)，再进入 JSVM 轮次。按设备时间、新进程号和日志标签提取本次记录，调用 [verify-replay.mjs](verify-replay.mjs) 检查协议结果、HAP 指纹、会话与资源计数。报告的 `protocols` 字段可与 JVM 的 `MobileProtocolTest` 对照。最后核对应用窗口中可见的「69 段」「字幕」「摘录」「英文」并截图。验收失败返回非零退出码。

`formula` 分别冷启动浅色和深色公式页，检查字体、基线、换行、源码回退及原生 Mermaid、SVG 图表。每次运行在 `apps/harmony/build/reports/emulator/` 下新建独立目录，保留构建记录、各组 HiLog、JSON 和截图。对外同步仅摘录脱敏数据。本地 x86_64 与 ARM64 真机分开记录。

`timings.json` 按毫秒记录各阶段耗时。`startup` 是并行准备到安装前的实际耗时，包含构建 `build` 和设备准备 `emulator`，汇总时只计 `startup`。`total` 从排队算到清理结束。构建或回放提前报错时，仍记录已执行的阶段。执行到汇总步骤时，`summary.json` 中的 `full` 标明是否全量，`scenarios` 列出本轮场景，`emulator.pid` 和 `emulator.reused` 分别记录模拟器进程号和是否复用，`timingsMs` 保存同一份计时。请同时检查 `failures` 和退出码。

编译检查和模拟器验收都在 `gradle-tasks.jsonl` 逐项记录 Kotlin 编译与原生链接的任务名、耗时、执行状态和 Gradle 进程号。`timings.json` 中的 `compile` 和 `link` 分别累计本轮各架构的任务耗时，已包含在构建时间内。未运行的阶段不写入。比较耗时前先区分实际执行、`UP-TO-DATE` 和 `FROM-CACHE`。

在同一份源码上执行以下命令，把 `$summary` 设为本次模拟器输出的 `summary.json` 路径。对照脚本保留会话类型，按轮次调整编号和各端打包指纹，逐轮核对字幕、事件顺序、错误、迟到回调和资源计数。第二轮仅视频会话使用替换应答。

```powershell
.\apps\ios\gradlew.bat -p apps/mobile-preview desktopTest --tests '*WorkerReplayTest'
node apps/harmony/compare-replay.mjs apps/mobile-preview/build/reports/engine-replay.txt $summary
```

### 阅读与恢复

1. `--ps reader fixture` 使用独立的 `reader-replay.db`，清空该样本库的阅读记录，预填双语样本的 BV 号与检索词 AI。阅读与正式入口共用 JSVM、请求路径校验、`ReadingFlow` 和 ArkData。固定响应替代网络，第一集按登录提示回落匿名字幕接口，第二集直接返回字幕，第三集无字幕，第四集请求失败。输入 `https://www.bilibili.com/bangumi/play/ep1` 可检查试看提示。
2. 在同一进程通过 `aa start` 传 `--ps orientation landscape` 或 `--ps orientation portrait` 切换方向。横屏时验收脚本从布局树测量 Compose 容器与内容的宽度差，传入 `--pi readerInset <像素差>` 和 `--pi readerWidth <目标宽度>`，分别检查 599、600、601 vp 的栏数、检索位置和草稿。传 `--pi readerWidth 0` 恢复窗口宽度。容器尺寸写入 `reader-vp.log`，内容像素宽度及换算结果见 `summary.json` 的 `reading.widths`。正式入口不响应这些参数。
3. 冷启动 `--ps reader restore`，点击书架中的第一集。回放对已归档链接禁用全部网络响应，核对离线提示、英文第二段与高亮；其他分 P 仍用固定响应。输入框预填试看链接。设备报告保留字幕检索、摘录和书架截图。容器边界与模拟器旋转单独记录，远程真机仍需按实际形态验证。

### 离线书架

[ArkVideoArchive](src/ohosMain/kotlin/com/biliscript/harmony/ArkVideoArchive.kt) 通过 [ArkData RDB](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/capi-relational-store-h/) 实现共享 `VideoArchive`。每个会话在串行后台线程使用自己的归档实例。`visit` 和 `prepareChatTranscription` 记录本次分 P 的存档标识。写入时在事务内核对该标识，删除后重新打开同一分 P 仍会拒绝旧会话的写入。

共享 Kotlin 管理可淘汰的字幕和分析缓存。匿名阅读会话先读取旧缓存，进入阅读页建档后才向 `derived_cache` 写入。登录会话不读取或写入匿名字幕，收到明确拒绝访问的响应会撤销原有离线目录。移除最近记录保留缓存，删除视频会在同一事务内清理关联缓存。历史位置、对话、高亮和转写成稿独立存放，不参与缓存淘汰。

`pnpm test:harmony` 用独立的 `archive-replay.db` 连续执行三次冷启动。普通阅读、公式及网络回放不打开该库。三个进程号和开始时间记录在 `summary.json` 的 `archive` 字段，各步保留 `archive-<阶段>.log`。

1. `--ps archive seed` 保存两集的分轨位置、收藏、高亮、视频对话、概览、译文、转写成稿与临时分片。第一集从最近移除。普通对话与视频对话共用消息表和话题目录。
2. `--ps archive delete` 核对恢复的内容、最近使用的字幕轨、概览修订值、分析索引的访问时间和另一集的独立进度。彻底删除第一集，投递删除前的进度、视频对话、概览、译文、成稿、分片和索引写入。拒收迟到索引时核对同一批次未淘汰第二集缓存。
3. `--ps archive verify` 核对第一集和关联内容未恢复，第二集与普通对话仍存在。重新访问第一集，复核没有旧进度，再独立验证删除并重建后旧会话不能写入，最后清理样本记录。

### 网络与凭据

`pnpm test:harmony` 在本机回环地址启动[两个隔离端点](replay/server.mjs)。HDC 将设备的 19271、19272 端口反向转发到本次分配的两个端口。测试结束后移除本次转发并停止端点。网络样本使用 [RCP](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/remote-communication-overview/) 的二进制数据回调，流式读取需要 API 21 起提供的状态码回调。普通阅读不使用这些回调。

1. `--ps network seed` 在 [Asset](src/ohosMain/kotlin/com/biliscript/harmony/ServiceAsset.kt) 存入随机测试凭据和服务地址。结束应用进程，再用 `--ps network verify` 冷启动。宿主按地址恢复引用，worker 只收到引用。
2. [宿主](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyHttp.kt)按方法和完整地址校验样本请求，只允许模型列表和对话请求用匹配的引用换取认证头。禁用自动跳转，跨端口跳转只允许固定的 GET 目标，使用全新匿名请求。检查 `network.json` 中各请求的 Authorization 和 Cookie 有无，日志不保存头值。
3. [业务 worker](replay/network.mjs)解析[同一份 SSE](../../tests/fixtures/mobile-replay/stream.json)。端点在四字节字符和汉字内部切块，等 worker 确认读取后继续发送。首个事件后取消，重试核对完整事件序列。超时场景在首块后停止发送。改地址、删除并重建后检查旧引用失效。
4. [网络回放](src/ohosMain/kotlin/com/biliscript/harmony/NetworkReplay.kt)分别在取消后和会话销毁后把下一块主动投递给原请求的数据接收函数，核对两次均拒收。核对 `network-seed.log` 和 `network-verify.log` 的结束标记及 `summary.json` 中的两个不同进程号。

### 模型配置、测试与切换

[HarmonyModelStore](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyModelStore.kt) 使用 ArkData 保存多平台元数据与当前选择，密钥按平台隔离存入 AssetStoreKit。修改服务地址后禁止复用旧凭据，禁用配置不参与选择。设置页中的模型列表获取与连接测试通过 [HarmonyModelProbe](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyModelProbe.kt) 在独立 JSVM 实例运行，不打断当前阅读会话；输入栏使用共享 `ChatModelMenu` 切换模型或在无模型时直达设置。

`pnpm test:harmony` 使用独立的 `model-replay.db` 与 [双受控端点](replay/model-server.mjs) 连续执行两次冷启动（`--ps model seed` 与 `--ps model verify`），验证添加、拉取模型列表、测试连接、重启恢复、进行中 SSE 对话期间并发探测隔离、切换平台与模型、改地址后旧凭据不得发往新目标、禁用与删除清理。

### 图文伴读、章节概览和对话

在首页粘贴 B 站动态、Opus、专栏或对应短链，也可以从系统分享打开。图文页展示正文、配图和评论。选择总结或提问会新建普通对话草稿，正文和勘误作为可移除的文本附件。确认发送后才请求所选模型，之后可继续追问。图文不进入视频转写流程。

打开「视频概览」时，如果尚无自定义概览，可查看简介时间轴和 B 站官方 AI 总结，点击章节定位字幕。读取这两项不调用自配模型。要让模型生成视频概览或回答时参考置顶、热评、楼中楼和最新勘误，在「视频概览与问答」中打开「参考评论」。

在字幕栏切换原文和译文，在字幕菜单选择目标语言或「视频概览」。[译文与概览](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyAnalysis.kt)按分 P、字幕轨和字幕内容核对缓存，译文还核对目标语言、模型和服务地址。刷新中断时保留旧概览。点击章节定位字幕，点击推荐问题填入当前对话草稿。自动概览默认关闭，从系统分享打开、离线恢复或没有字幕时跳过。

多 P 投稿和合集可从字幕搜索栏检索原句，点结果切到目标集并滚动到对应时间。搜索可中止，无字幕、受限或请求失败的分 P 单独标明。视频对话调用 `search_part_subtitles` 时匿名请求目录和字幕。

[视频和普通对话](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyChat.kt)随阅读控制器保留。切页、返回首页和调整窗口时保留在途请求和草稿。重启时从 ArkData 恢复保存的消息，草稿仅保存在内存中。

- `--ps analysis verify` 通过 [19281 回环端点](replay/analysis-server.mjs)验证费用确认、翻译缓存、停止和重试、章节定位、切轨及字幕修订。回放核对评论开关对模型输入的影响，检查评论请求不带模型或账号凭据，拦截无字幕、离线与分享打开期间的自动外发请求。
- `--ps chat seed` 和 `--ps chat verify` 通过 [19282 回环端点](replay/chat-server.mjs)核对请求标识、完成次数、删除和重启恢复。视频追问按标题筛选第二集，核对匿名请求、原句、时间链接和不可信内容标记。`--ps reader chat` 在独立书架预填问题和草稿，[窗口回放](replay/chat-ui.ps1)从首块开始检查切页、旋转、599 与 601 vp 窗口、前后台、停止和重试。

### 图表和互动卡片

概览和对话使用共享 Compose 的 LaTeX、Mermaid 和白名单 SVG 渲染器。点图表进入全屏，双击缩放。概览摘要和对话中的 Clips、Quiz、Cards 使用独立的本地 JSVM 解析，和正在生成回答的会话分开。

`--ps reader media` 使用固定的概览和对话样本。[图表回放](replay/rich-media.ps1)核对窗口与主题切换、全屏、源码复制、流式续写和卡片操作。脚本将外链样本的 19287 端口转发到临时监听器，连接和导航分别计数。

### 对话与软键盘

首次回放前，在 `BiliScript_API26` 中完成系统输入法设置，确认点输入框能调出软键盘。小艺输入法基本模式和默认 26 键布局即可。脚本不代为接受输入法协议。

[对话回放](replay/chat-ui.ps1)在普通对话中点按草稿，检查窗口可用高度缩小、输入框获得焦点并上移、发送按钮未被遮挡。按系统返回键后检查窗口和草稿位置恢复，再发送原问题。报告的 `chat.window.keyboard` 记录键盘弹出前、弹出后、收起后的像素坐标和截图。

### 图片与文本附件

在视频或普通对话中打开「对话工具」，每次选择一张图片或一个文本文件。图片由系统解码、缩放并编码为 JPEG，文本通过共享 worker 校验。发送前可以预览或移除。图片会随问题交给所选模型，服务可能收到请求后才拒绝图片。失败后可修改草稿或重试原消息。

`--ps chat verify` 用合成 JPEG 和固定文本核对超限、解码失败、会话隔离、服务拒绝、重试和历史恢复。[系统选择器回放](replay/attachment-ui.ps1)从普通对话进入图片和文件选择器，检查取消后草稿和请求次数。文件内容回放与系统选择器交互分别记录。

### 朗读

在「外观」中选择系统音色或添加 OpenAI 兼容的语音合成接口，调整语速和音量。选中字幕后可朗读选段，概览支持朗读全文或单章，对话支持朗读回答。系统朗读使用本地引擎，音色和暂停能力取决于系统版本与已安装资源。云端朗读和试听在确认后才发送文字，凭据由宿主按服务地址读取。合成端已处理语速时播放器保持 1 倍。

`--ps speech seed` 和 `--ps speech verify` 用独立配置库和 [19285 回环端点](replay/speech-server.mjs)检查设置恢复、拒绝上传、合成参数和播放控制。端点忽略合成语速，固定返回 5 秒 WAV。回放分别检查合成端标记已控速和未控速时的播放器回调。兼容服务忽略参数时，客户端不能据此推断音频的实际语速。

### 系统分享、字幕导出与金句卡

`module.json5` 声明 `ohos.want.action.sendData`，[HostBridge](arkui/entry/src/main/ets/entryability/HostBridge.ets) 接入 `ShareKit`、`pasteboard` 与 `DocumentViewPicker`。 [HarmonyShareLink](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyShareLink.kt) 提取 B 站链接并保留分 P 参数，拒绝伪造域名与非法分 P；按打开方式进入应用内阅读（零上传）、复制或系统分享，有字幕时无需配置聊天模型。字幕导出始终使用当前轨道完整字幕，支持 SRT、VTT、TXT、文件名日期开关、纯文本时间戳开关及 Skia 渲染的 PNG 金句卡，系统分享/保存完成或取消后自动清理沙箱临时文件。

`--ps share verify` 用固定响应核对专栏转 Opus 后的正文、配图和评论，再打开第二集并切轨，核对官方总结、章节、完整字幕及导出文件。在系统分享面板按返回键，检查取消与临时目录清理。[分享入口回放](replay/share-ui.ps1)用 `sendData` Want 打开独立书架，在竖屏和横屏分别预览同一条英文字幕的金句卡。取消系统分享后核对分 P、轨道、原字幕和应用进程，再检查非法分 P。外部应用实际发送与接收单独在真机验收。

### B 站扫码登录与个人库

[HarmonyBiliPolicy](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyBiliPolicy.kt)、[HarmonyBiliQr](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyBiliQr.kt) 与 [HarmonyBiliAccount](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyBiliAccount.kt) 接入 B 站官方二维码生成与轮询、纯 Kotlin/Skia 二维码渲染、独立 AssetStoreKit 凭据存储，以及收藏夹、稍后再看和历史记录浏览。登录态与模型/语音凭据完全隔离，携带 Cookie 的请求仅限官方白名单 GET 路径并禁止重定向；过期或风控时立即撤销当前会话并提示重新操作，退出或更换账号时同步清除旧登录态并丢弃迟到响应，匿名请求保持独立。

`pnpm test:harmony` 使用独立的 `auth-replay.db` 与 [受控 B 站端点](replay/bili-auth-server.mjs) 执行两次冷启动（`--ps auth seed` 与 `--ps auth verify`），验证二维码渲染与轮询状态机、冷启动恢复、个人库浏览、登录后打开目标视频与分 P、过期/风控中止、换号与退出后的迟到请求丢弃及匿名请求隔离。真实 B 站扫码登录与真机退出清理归专用测试账号的 L3 验收。

### 语音识别服务配置

[HarmonyAsrStore](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyAsrStore.kt) 在 `harmony-settings.db` 中使用独立 `asr_providers` 表与独立 AssetStoreKit 命名空间保存语音识别平台、默认平台选择、识别语种与特定平台计费确认状态。设置页保留单句按需上传说明，仅在选中硅基流动 XingChenAGI 付费模型且未确认时展示计费确认卡片；语音转写与听写共用同一份服务配置。默认平台的自动选择与视频转写触发时机分开处理，不新增逐次上传确认。

`pnpm test:harmony` 使用独立的 `asr-replay.db` 与 [零上传守卫端点](replay/asr-guard-server.mjs) 执行两次冷启动（`--ps asr seed` 与 `--ps asr verify`），在配置、编辑、切换、禁用、删除和重启全过程中核验音轨请求与识别请求均为零，并校验计费限制、自动回落、无有效服务引导与费用说明。

### 音轨解码、按需转写续接与对话听写

用户主动提问、手动请求总结、在普通或视频对话中主动发送视频链接、复制或分享字幕时，若当前分 P 无可用字幕、具备完整播放权限且语音识别服务已就绪，直接按需启动转写，不弹逐次上传确认；完成后仅续接原操作一次。仅打开阅读页、切分 P、自动概览、模型自行查找视频、字幕获取失败、试看或已有字幕/可复用成稿时，均不发起新转写。停止、切换上下文或凭据失效时中止续接。音轨由 [AVSource](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyAudioSource.kt) 边下载边解码，连续 Range 写入临时文件。优先回读缓存，前向缺口超过 512 KiB 时重新请求目标区间。系统解码器通过异步回调交付音频。[Kotlin](src/ohosMain/kotlin/com/biliscript/harmony/HarmonyAudioPcm.kt) 生成滤波系数并保存跨帧状态，[C++](arkui/entry/src/main/cpp/audio_pcm.cpp) 混音并重采样到 16 kHz 单声道 Float32。每秒音频交给 worker 一块，末块按实际长度交付。启动时清理超过七天的临时分片，成稿单独保留。

普通对话和视频对话输入栏支持申请麦克风权限并按住或点击录音，首次使用及识别服务变更后按现有听写流程确认接收服务；拒绝权限、取消、切后台或退出时立即释放录音器并丢弃未提交录音，识别结果仅回填草稿，不自动发送给对话模型，无需等待视频解码和朗读完成。

- `--ps transcription seed` 和 `--ps transcription verify` 通过 [19284 回环端点](replay/transcription-server.mjs)提供合成 AAC 和固定应答。在 `transcription-seed.log` 对照 8 秒与 240 秒的采样数、块数、在途数及逐块采样的进程 RSS 最大值（KiB）。`transcription.json` 分开统计播放地址、音轨分段和识别上传。停止后重启，核对切换服务、更换音轨、复用原分片和重开成稿。
- `--ps continue verify` 通过 [19286 回环端点](replay/continue-server.mjs)分开统计音轨读取、识别上传、命中复用和原操作完成次数，覆盖主动提问、同分 P 去重、手动总结、普通与视频对话主动发链接、复制与分享字幕，以及停止、切上下文、凭据失效和反向零上传守卫。
- `--ps dictation verify` 通过 [19288 回环端点](replay/dictation-server.mjs)用合成 16 kHz PCM 验证首次确认与切换服务重确认、拒绝权限、取消、切后台、退出释放未提交录音、录音期间改服务拦截、并发独立性及结果仅回填草稿。

### 设置、阅读字体和迁移

从「我的」打开设置，搜索阅读外观、语音识别、导出或迁移。MiSans 按清单下载压缩包中的指定分段，核对响应范围、解压长度和摘要后启用。可在设置中停用或删除字体。备份通过共享导出协议生成，排除密钥、Cookie 和凭据引用。迁移时使用系统扫码，确认目标平台与地址后保存。

`--ps settings seed` 和 `--ps settings verify` 使用独立配置库，覆盖搜索、配色与字号、字体分段和摘要错误、脱敏导出、测试二维码损坏、取消、确认和冷启动恢复。相机实扫与真实字体源下载另行记录。

### 首次配置

按上文准备 JDK、SDK 和项目依赖。在 `apps/harmony/local.properties` 中填写本机已有的目录，路径使用正斜杠。此文件不提交。示例将模拟器、镜像和工具缓存保留在 D 盘。

```properties
harmony.home=D:/HarmonyOS
sdk.dir=D:/HarmonyOS/26.0.1.450/command-line-tools/sdk
java.home=D:/Android/jdk
gradle.user.home=D:/HarmonyOS/cache/gradle
konan.data.dir=D:/HarmonyOS/cache/konan
```

使用工具包内的[命令行模拟器](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-emulator-command-line/)。首次使用先查手机镜像列表，下载使用 `SoftWareVersion`，创建使用同一行的 `osVersion`。以下示例使用 API 26.0.1，首次下载和启动按提示确认许可。

```powershell
$emulator = 'D:\HarmonyOS\26.0.1.450\command-line-tools\emulator\Emulator.exe'
$images = 'D:\HarmonyOS\emulator\images'
$instances = 'D:\HarmonyOS\emulator\instances'
& $emulator -imageList -deviceType phone
& $emulator -install -deviceType phone -osVersion 7.0.0.130 -imageRoot $images
& $emulator -create BiliScript_API26 -deviceType phone -osVersion 'HarmonyOS 7.0.0(26.0.1)' -imageRoot $images -instancePath $instances -hotBoot false
```

### 手动调试

需要观察界面时先在一个终端启动带窗口的实例，再在另一个终端运行一键验收。手动启动的实例由使用者关闭。

```powershell
& $emulator -start BiliScript_API26 -instancePath $instances -imageRoot $images -hdcPort 15626
```

需要单独排查安装和启动时，先核对实例和端口归属，再用同一工具包的 HDC 操作。

```powershell
$target = '127.0.0.1:15626'
$hap = 'apps/harmony/arkui/entry/build/default/outputs/default/entry-default-unsigned.hap'
hdc tconn $target
hdc -t $target shell param get const.ohos.apiversion
hdc -t $target install -r $hap
hdc -t $target shell aa start -b com.biliscript.app -a EntryAbility --pi rounds 2
```

每次冷启动后用 `hdc -t $target shell pidof com.biliscript.app` 获取新进程号，看到 `JSVM end` 或 `JSVM failed` 后用 `hdc -t $target shell hilog -x -P <进程号> -T BiliScript` 单独导出该次日志，传给 `verify-replay.mjs` 的包为 `$hap`。确认实例由本轮独占后，使用 `& $emulator -stop BiliScript_API26 -instancePath $instances` 关机。

## 签名材料、备案口径与发布挂载

签名私钥、证书（`.cer`）、调试 Profile（`.p7b`）与密码仅保留在本机，绝不提交到仓库或上传到 CI。同一候选提交应分别保留未签名分发包和本机独立签名副本的构建记录、版本与 SHA-256。

| 材料 | 作用 | 有效期与核对口径 |
| --- | --- | --- |
| 调试证书（`.cer`） | 绑定开发者身份与公钥，用于签署调试 HAP | 已实名账号通常 1 年、未实名账号通常 14 天，实际以 AGC 导出文件为准 |
| 调试 Profile（`.p7b`） | 绑定 `com.biliscript.app`、调试证书与设备 UDID（单份最多 100 台） | 到期时间可能与证书不同，必须按导出文件单独核对 |

1. 在华为 AGC 为 `com.biliscript.app` 申请调试证书与绑定目标设备 UDID 的调试 Profile。在命令行核对实际到期时间（不套用默认期限）：

```powershell
# 查看证书 NotBefore / NotAfter
keytool -printcert -file <debug.cer>
# 查看 Profile 签名与 JSON 载荷（含 validity.not-before / not-after 与 UDID 列表）
java -jar <command-line-tools>/sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar verify-profile `
  -inFile <debug.p7b> -outFile <profile.json>
```

2. 在本机使用 Command Line Tools 自带的 `hap-sign-tool.jar` 对未签名 HAP（`entry-default-unsigned.hap` 或下载的 `BiliScript-v<version>-HarmonyOS-unsigned.hap`）执行调试签名，产出独立测试副本：

```powershell
java -jar <command-line-tools>/sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar sign-app `
  -mode localSign -signAlg SHA256withECDSA `
  -keyAlias <alias> -keystoreFile <debug.p12> -keystorePwd <storePwd> -keyPwd <keyPwd> `
  -appCertFile <debug.cer> -profileFile <debug.p7b> `
  -compatibleVersion 17 `
  -inFile <unsigned.hap> -outFile <signed-debug.hap>
```

3. **备案适用性说明**（仅陈述平台技术门禁，不做法律结论）：在华为 AGC 申请调试证书与调试 Profile、以及对未签名 HAP 执行本机自签安装调试，不触发 AppGallery 上架备案校验；仅在上架华为应用市场提交正式 Release 包时，平台要求完成工信部 App 备案。
4. **Release 挂载与缺失补挂**：`.github/workflows/harmony-release.yml` 在 `push` `v*` 标签或 `workflow_dispatch` 下校验六源版本、双架构原生库与 `unsigned-hap.json`，输出 `BiliScript-v<version>-HarmonyOS-unsigned.hap` 及其 `.sha256`，artifact 保留 30 天。GitHub-hosted runner 默认未预装华为 HarmonyOS Command Line Tools；未通过仓库变量 `HARMONY_RUNNER_LABELS`（及 `HARMONY_CLI_HOME` / `DEVECO_SDK_HOME`）配置可用工具链时，`push` 标签事件仅输出 warning 跳过，不阻断桌面热修。目标 GitHub Release 尚未创建时等待重试后仅输出 warning，不会导致 workflow 失败；Release 创建后可从 artifact 手动补挂，或在 `workflow_dispatch` 传入 `attach_tag` 重新挂载。CNB 镜像使用 `node scripts/publish-cnb.mjs --hap <path>`，自动核对文件名、SHA-256 与 GitHub Release digest 一致性。

## 云端验收

在开发者中心为[正式包名](arkui/AppScope/app.json5) `com.biliscript.app` 创建 HarmonyOS APP ID，并为该应用申请调试 Profile。包名须遵守[华为包名规范](https://developer.huawei.com/consumer/cn/doc/App/agc-help-create-app-0000002247955506/)，全局唯一性以后台校验为准。

1. 通过[云调试](https://developer.huawei.com/consumer/cn/doc/app/agc-help-clouddebug-debugapp-0000002289629821/)使用远程真机时，准备同一源码的独立签名调试包，记录设备来源、型号和系统版本。只上传签名后的安装包，证书私钥、Profile 配置和密码留在本地。也可通过已授权的 HDC 连接安装到云端设备。先核对目标，再执行命令。
2. 冷启动时传 `--pi rounds 2` 跑两轮。每轮在一个 JSVM 中建立独立的视频与普通对话环境，验证 Promise、计时器、二进制往返和系统分词。[流式样本](../../tests/fixtures/mobile-replay/stream.json)在四字节字符中间切块。首个完整事件后取消，等 HTTP 收到取消才返回下一块。核对迟到块无输出、重试只完成一次、销毁后回调被丢弃。第二轮只改变视频重试的一条应答，普通对话保持原样。
3. 在同一设备预热后，使用[云调试的 Shell 脚本](https://developer.huawei.com/consumer/cn/agconnect/cloud-adjust/)或本地 HDC 对应用冷启动 10 轮，再改为 50 轮。每次单独导出含 `BiliScript` 的 UTF-8 HiLog 文本。网页 Shell 只支持部分命令，无法执行时保留默认两轮结果并注明缺测项。

```sh
hdc shell aa force-stop com.biliscript.app
hdc shell aa start -b com.biliscript.app -a EntryAbility --pi rounds 10
```

4. 在本机用实际安装的包核对最近一次启动的日志。校验器比对脚本指纹、轮次、会话标识、字幕数量、变更应答和资源计数，输出安装包哈希、API、ABI、每轮耗时和 RSS。对照预热后的趋势，进程 RSS 包含界面和系统缓存。保存脱敏结果，单独记录界面截图。

```powershell
node apps/harmony/verify-replay.mjs $signedHap $hiLog "远程真机 型号" > replay-result.json
```

## 界面验收

记录本次实际运行的设备和架构。未提供的机型单独列为缺测。云端设备可完成以下检查。

- 在首页打开离线双语样本，中文显示 69 段。搜索 AI 有 20 个匹配，前进到第二处后调整窗口，核对当前位置和高亮。
- 在 599、600 和 601 dp 可用宽度下检查单栏和双栏切换，在 840 dp 下拖动分隔条。切到英文后选中第二段，摘录显示 0:09 且含 EN-5。
- 检查系统深浅色、字体缩放、横竖屏、软键盘、文本选择、前后台切换和系统返回。对照 Android 同一份样本截图，检查控件位置、字号和行距。

## 兼容性检查

[版本目录](gradle/libs.versions.toml) 锁定 CPF 的 Kotlin、Compose、导出库和协程。[渲染配置](gradle.properties) 选用 Skia。升级时核对 [CPF Maven](https://maven.eazytec-cloud.com/nexus/repository/maven-public/org/jetbrains/compose/ui/ui-ohosarm64/maven-metadata.xml) 中 UI 变体的 Skiko 依赖和 [OHPM 的 Compose 包](https://ohpm.openharmony.cn/ohpm/@cpf-kmp-cmp/compose)。[应用](arkui/oh-package.json5) 与 [入口模块](arkui/entry/oh-package.json5) 应使用相同的 HAR 版本。

将当前 CPF 对应 LLVM 的 `bin` 加入 `PATH`，确认 `llvm-readobj` 可用。将 `libs` 指向解包后的动态库根目录，`ohos` 与 `hms` 分别指向 Kotlin/Native 下载的两个 sysroot 根目录（包含 `usr/lib`）。在仓库根目录按实际打包的 ABI 运行。

```powershell
node apps/harmony/verify-native.mjs "$libs/arm64-v8a" $ohos $hms
node apps/harmony/verify-native.mjs "$libs/x86_64" $ohos $hms
```

[原生库检查](verify-native.mjs)读取 `libentry.so`、`libkn.so`、`libskikobridge.so` 和 `libc++_shared.so` 的架构、SONAME 和动态符号。入口应直接依赖 Kotlin 库、桥接库和 `libjsvm.so`。脚本按区分大小写的符号名核对强导入，提供方来自上述四个库和它们直接依赖的系统库，不校验符号版本。出现加载错误时保留设备系统版本、ABI、HiLog 和同批次原生库。
