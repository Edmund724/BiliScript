# Android 阅读器

正式应用和仪器包由 `native/` 中的 Android Gradle 工程构建。主题、通用控件和阅读器布局直接编译 [共享移动界面](../../packages/mobile-ui/) 的 Kotlin 源码。Android 保留系统字体、AGSL、阴影、折痕检测、输入法和生命周期适配，字幕任务与对话仍由现有宿主驱动。

需要 Node.js 26 LTS、PATH 上的 pnpm 12、JDK 21、Android SDK Platform 37.1 和 Build Tools 36.0.0。配置 `JAVA_HOME` 和 `ANDROID_HOME`。已安装 Android CLI 时，可用 `android sdk install platforms/android-37.1` 补装编译平台。在仓库根目录运行以下 PowerShell 命令。

```powershell
pnpm install --frozen-lockfile
pnpm build:android
```

首次在本机打正式签名包前，运行一次交互式签名初始化脚本（在仓库外的 `~/.biliscript-keys/` 生成 PKCS12 密钥库与 `keystore.properties` 并收紧文件权限；请及时离线备份该目录）：

```powershell
node apps/android/scripts/init-signing.mjs
```

也可通过环境变量 `BILISCRIPT_ANDROID_KEYSTORE_PATH`、`BILISCRIPT_ANDROID_KEYSTORE_STORE_PASSWORD`、`BILISCRIPT_ANDROID_KEYSTORE_KEY_ALIAS`（及可选 `BILISCRIPT_ANDROID_KEYSTORE_KEY_PASSWORD`）或未跟踪文件 `apps/android/native/keystore.properties` 注入签名凭据，严禁将任何密钥库或口令提交进版本库。日常构建调试包与仪器测试包：

```powershell
pnpm --dir apps/android build:instrument
```

Gradle Wrapper 9.8.2 使用 AGP 9.4.1 的内置 Kotlin 支持，Kotlin、Compose 编译器和序列化插件统一为 2.5.0。Java 和 Kotlin 均以 JVM 21 为目标。界面采用 Jetpack Compose（Compose BOM `2026.12.00`、Material 3、Activity Compose 1.13.1、Navigation 3 1.2.2、Lifecycle 2.11.1）。Compose UI 要求 `compileSdk` 为 37.1，应用的 `targetSdk` 为 37，`minSdk` 为 29。

`preBuild` 自动执行 `bundleAndroidAssets` 任务并运行 `pnpm build`。版本由根 `package.json` 单源派生（`pnpm version:check` 强校验五源一致），构建产物分工如下：

- `release/BiliScript-v<version>-Android.apk`：由 `pnpm build:android` 产出，启用 R8 压缩混淆与资源裁剪、仅打包 `arm64-v8a` 原生库，强制 V2/V3 正式签名并通过 `aapt2` / `apksigner` / 资产完整性产检。
- `apps/android/native/app/build/outputs/apk/debug/app-debug.apk`：保留 `arm64-v8a` 与 `x86_64` 原生库，供桌面/CI 安卓模拟器调试与测试。
- `apps/android/native/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk` 为原版仪器包。若曾临时加入其他测试源，移除后用 `pnpm --dir apps/android build:instrument` 重建并核对测试类。

## 宿主与资源

用 Android Studio 打开 `apps/android/native/`。回归记录见 [Android 16 和 17 集成测试](../../docs/regressions/android/2026-12-13-integration.md) 与 [目标 API 37 迁移](../../docs/regressions/android/2026-12-13-api-37.md)。

通用图标使用 [Material Symbols Outlined](https://github.com/google/material-design-icons) 的本地 24dp 矢量资源，由 Compose 统一着色。新增图标时在 Kotlin 中引用 `R.drawable.ms_<图标名>`，在仓库根目录运行 `pnpm icons:sync` 拉取缺失的 XML 并一同提交。`pnpm icons:check` 离线检查引用、资源版本标记和未使用的图标。品牌与站点图标独立维护。见 [Apache 2.0 许可](../../vendor/material-symbols.LICENSE.txt)。

- **原生界面**：应用主体由 Kotlin + Jetpack Compose 驱动。`MainActivity` 承载首次引导、首页与片单、全屏阅读器、设置中心与 B 站账号登录；`ShareActivity` 作为半透明可拖拽浮层承接系统分享与划词（`ACTION_SEND` / `ACTION_PROCESS_TEXT`）；`BiliLibraryActivity` 运行在独立进程 `:bili_auth`，隔离可选的 B 站登录与网页片单数据。普通手机上请求竖屏，大屏（最小宽度至少 600 dp）自动解锁方向；系统栏与安全区由 `WindowCompat.enableEdgeToEdge(window)` 和 `SyncSystemBars` 统一管理。
- **主导航**由 `MainNavigator` 管理单一返回栈，`AppNavHost` 通过 `NavDisplay` 显示页面。完成引导后默认打开「对话」。「我的资料」包含近期书架、「全部资料」和「任务」，「我」管理账号与设置。在收藏夹选择应用内阅读时，视频在「对话」中打开，再次进入收藏夹可恢复目录与搜索条件。分享浮层使用独立的 `InSheetNavigator`。
- **QuickJS 核心 Worker**：通过 `packages/mobile-core/tsconfig.worker.json` 编译并打包 `packages/mobile-core/src/core-worker/` 与 `@biliscript/core`，输出 `native/app/src/main/assets/biliscript-core.js`。任务、事件与服务商契约定义在 `packages/mobile-core/src/core-worker/host-contracts.ts` 和 `packages/mobile-core/src/settings-contract.ts`。
- **数学公式**由 Compose LaTeX 原生排版。行内公式随正文缩放，独立公式按可用宽度换行，超宽矩阵可横向滚动。解析失败时显示源码。
- 共享 [Compose 图表](../../packages/mobile-ui/README.md#markdown-与图表)使用 Maradona 和 AndroidSVG 绘制 Mermaid 与白名单 SVG。卡片和全屏预览都在本地绘制，失败时可复制源码。

凭据由本机 Android Keystore 密钥加密。SQLite 数据库不参与系统云备份或设备间迁移，同库的字幕高亮和会话历史也仅保留在本机。

## B 站实时字幕

在「设置 → 字幕识别」添加并启用腾讯云实时语音识别、阿里云百炼或自定义公网 WSS 端点，再在「实时字幕」选择平台并确认音频上传和可能产生的费用。腾讯云需要 AppID、SecretId 和 SecretKey。自定义端点支持 OpenAI Realtime 与 PCM-JSON，仅用于实时字幕。「测试连接」只检查握手和会话就绪，不发送音频。

在 B 站客户端播放视频或直播，从系统快捷设置「实时字幕」、伴读面板的字幕图标或上述设置页启动。首次使用需授予悬浮窗和录音权限。每次启动按系统提示授权采集，若系统让你选择共享应用，请选择正在播放的 B 站客户端。不需要通知使用权。

字幕可拖动，支持三档字号与半透明或实色背景。点正文回看最近 30 秒，再点「返回实时字幕」跟上播放。点「暂停」停止采集和上传，点「继续」恢复。可从悬浮窗、前台服务通知或快捷设置停止。锁屏或系统撤销采集授权后需重新开启。

### 音频与隐私

只读取所选且签名匹配的 B 站客户端的播放音频，不读取麦克风、屏幕画面或其他应用的声音。切换视频、分 P、直播间或后台播放时会话继续。系统媒体音量为零时仍可能上传音频，暂时不需要识别时请点「暂停」。

检测到声音后才连接所选平台。连续 5 秒数字静音时断开云端连接，保留本地检测，恢复时使用短时内存缓冲减少首字丢失。背景音乐也可能产生费用。网络瞬断最多重连两次，不补录断线期间的音频，不自动更换平台。音频和回看内容不落盘。导入配置后需在本机重新确认上传和计费。

## 媒体读取

音轨使用 OkHttp 和系统 MediaDataSource。连续 Range 边下载边写入临时文件，解封装器优先读取缓存，前向缺口超过 512 KiB 时从目标位置重新请求。每次跳转都重新核对 CDN。只返回 HTTP 200 的音轨按顺序下载，尾部索引可能需要等到下载结束。

## 与桌面扩展的能力边界

- 字幕来自原轨或语音转写结果；不提供字幕编辑或本地校对，也不保留扩展的任意字幕轨编辑与「本地校对」轨。
- 不提供本地 SRT 导入；仍支持字幕导出。
- 不提供扩展的「内容宽度」标准 / 铺满设置；阅读区固定按栏宽铺满。

## 目标 API 37 与网络约束

Android 17 可能限制局域网访问。当前应用未申请 `ACCESS_LOCAL_NETWORK`。自定义 AI、搜索、语音转写或模型列表服务使用局域网地址时，若建连超时或 `.local` 解析失败，请核对服务地址和网络，或在平台设置中改用可信的公网 HTTPS 地址。超时本身无法判定系统是否拦截了请求。

未登录时可在应用内重开已匿名缓存的公开视频。如果站点元数据请求因断网失败，阅读器会尝试恢复对应分 P 的本地字幕、匹配的译文和概览。离线重开不会自动生成概览或启动语音转写。清理派生缓存会移除历史、字幕、译文和概览，重新打开同一视频及分 P 可取回字幕高亮和会话。

在字幕搜索框输入关键词，点「搜全 P」或「搜合集」。结果按目录和时间排序，点原句切到对应分 P 并选中字幕。切回「当前」或修改关键词会停止跨集请求。无原生字幕、受限或读取失败的条目会单独列出。视频对话也可调用 `search_part_subtitles` 按标题缩小范围并引用原句。检索不启动语音转写。

## 设备验证

**Android 17（API 37）用于日常开发和完整验收。** 已合入的功能用当前集成版本统一回归，后续功能在同一环境验收。完整验收包括以下三部分。

- 运行全套仪器测试，覆盖原生运行时、存储、网络、音频解码、转写、流式对话、Compose 页面、原生图表与导出。
- 单独运行前台服务与通知专项，验证拒绝通知权限、Activity 销毁后保存、并发取消、通知回跳和 `dataSync` 超时停服。
- 在普通手机上检查首次引导、字幕阅读、分享浮层与划词返回、分 P 跳播、旋转设备后保持竖屏、软键盘与草稿恢复。涉及 B 站客户端、登录态或系统分享目标的功能，使用具备对应条件的设备验收。

最小宽度至少 600 dp 的大屏上，系统可能忽略应用的方向请求。竖屏验收限普通手机，详见 [Android 17 目标行为变化](https://developer.android.com/about/versions/17/behavior-changes-17)。

**Android 16（API 36）用于兼容性验证。** 日常用同一 APK 抽查启动、原生阅读与富媒体块渲染、分享浮层返回和后台任务。更早版本不纳入常规验收，遇到具体问题再评估。

Android 17 复用同一份系统镜像，`medium_phone_37` 用于需要测试账号的联调，`test_phone_37` 用于无账号自动化，Android 16 兼容性验证使用 `test_phone_36`，启动后核对 AVD 名称并通过 `--serial` 显式指定。用 `android emulator list`、`emulator -list-avds` 和 `android sdk list` 核对现有资源。联调与自动化可在不同设备并行，同一设备串行使用。保持用户数据和快照独立，自动化设备不导入联调账号。

### 跨进程离线恢复

第一阶段以固定响应保存公开视频字幕、译文、概览、高亮、对话和设置。第二阶段使用同一设备与独立数据库，在所有请求均无法解析域名时从书架打开同一分 P。测试核对进程编号变化、恢复内容和另一分 P 的隔离，结束时清理数据库和测试密钥。

```powershell
pnpm --dir apps/android build:instrument
$probe = [Guid]::NewGuid().ToString()
pnpm --dir apps/android test:instrument -- --install --classes 'ReaderHostTest#offlineReaderProcessProbe' --arg 'readerProcess=save' --arg "probeId=$probe"
pnpm --dir apps/android test:instrument -- --install --classes 'ReaderHostTest#offlineReaderProcessProbe' --arg 'readerProcess=restore' --arg "probeId=$probe"
```

### 视频打开方式

在「设置 → 总结与对话 → 视频打开方式」选择「发给 AI」「复制字幕」或「应用内」。默认转发并每次询问目标应用。升级时，已配置可用 AI 服务的用户沿用应用内打开。更改打开方式不影响已保存的服务和对话。长按视频列表项可临时在应用内打开，字幕页的「字幕选项」也提供复制和分享。

转发和复制使用当前分 P 的原文字幕，包含时间戳、视频标题、UP 主、链接和末尾的摘要提示词。已有字幕时无需 API Key。确认无字幕且已配置可用的转写平台时，转写后继续复制或分享，不调用应用内总结。超长内容可确认后改为分享完整 TXT 文件。目标应用是否接受文本、如何呈现输入框由该应用决定。若无法预填，可选择「复制并打开」后手动粘贴。摘要留在目标应用中。

选择固定目标后，来自其他应用的视频分享和划词也可直接触发转发。选择时请核对应用图标和名称。要逐次确认接收方，请将目标应用改回「每次询问」。

在应用内打开时，「对话」页可直接浏览原生分段或简介时间轴。自动总结只在已有字幕时启动。视频提问和手动请求总结需要字幕，确认无字幕时按需转写。转写会将当前分 P 的音频上传到所选平台，可能产生费用。未配置平台时可从字幕页进入设置。

在普通对话或视频对话中发送 B 站视频链接、短链或 BV/av 号，应用会按分 P 优先读取已有转写，再查原生字幕。确认没有字幕且可完整播放时，会按需把音频上传到「设置 → 字幕识别」中选定的默认语音转写平台，可能产生费用。转写后会继续回答原问题。模型自行查询的其他视频只读取已有字幕或转写。停止生成会取消本轮发起的转写，已经上传的音频无法撤回。

手机上使用顶栏的「对话」「字幕」切换内容。点右侧「去 B 站」打开原视频，点字幕时间跳到对应片段。新建普通对话可从左侧历史抽屉进入。字幕页点「翻译」生成译文，已有译文时可切换「原文」「译文」。点搜索框右侧的「⋯」可导出、复制或分享字幕，也可以更换字幕轨和翻译语言。

概览生成跟随对话中最近选择的平台和模型；点「深入总结一次」后，重新生成概览会保持深入档位。

### 语音合成与朗读

在概览点击扬声器朗读全文或单章。在字幕页切换原文或译文，选择一句或多句后点击扬声器。对话支持朗读回答或选中文字。再次点击可停止朗读，开始语音输入时会停止当前朗读。

手机视频对话中，点回答下方的「⋯」可朗读、重新生成或开启「自动朗读新回复」。输入框的「＋」菜单也能切换自动朗读。普通对话、双栏阅读和分享伴读使用顶栏的扬声器。各入口共用开关，应用冷启动时关闭。当前对话的新回复生成完成时，开关开启才会朗读。新回复会替换正在自动朗读的上一条，手动朗读期间则跳过新回复。点击回复下方的停止按钮只停当前这条。关闭开关、离开对话、切到后台或开始语音输入会停止自动朗读，返回后不补读。

「设置 → 外观与阅读 → 语音合成」默认使用系统语音。设备的语音引擎可能需要联网。可添加小米 MiMo、阿里云百炼 Sambert、Google Gemini、Azure Speech 或自定义 OpenAI 兼容 HTTPS 接口。保存后在「朗读平台」中选择并试听。云端朗读会将文本分段发给所选平台，免费条件依平台和账号而异。失败后可以选择改用系统语音从头朗读。

平台配置与密钥仅在本机加密保存，不随配置备份导出。Sambert、Gemini 留空密钥且无独立保存的密钥时，可复用已启用的对应官方接口凭据；MiMo 需单独填写普通 API Key，不可复用 AI 平台 Token Plan 凭据。自定义接口需单独配置凭据，变更接口地址后需重新填写。

### 对话语音输入

普通对话、视频提问和分享伴读共用[语音输入](../../docs/guide.md#对话语音输入)。空框显示「可按住 转文字」时，长按录音，松手转写，上滑松手取消。单击空框打开键盘，点框内麦克风开始录音，再点停止并转写。首次确认识别服务、费用及录音权限后，需再次操作才会录音。有文字时可编辑并手动发送。使用外部播放器时请按需手动暂停视频。

录音仅留在内存，转写使用已确认的 HTTPS 服务。取消录音、离开对话或退到后台会释放麦克风，未确认的录音不会上传。转写期间取消无法撤回已发出的音频。拒绝麦克风权限不影响文字输入。

### 快捷伴读

在「设置 → 外观与阅读 → 快捷伴读」开启「伴读悬浮球」。首次开启只申请悬浮窗权限，Android 11 及以上需在系统列表中选择 BiliScript。开关默认关闭。

- **分享伴读**。从 B 站分享视频到 BiliScript，收起面板或切回播放器后显示悬浮球。点按时按视频打开方式处理上次分享的视频和分 P。使用应用内打开时可恢复对话。再次分享会替换原目标。目标仅在当前应用进程内保留。
- **自动识别播放**。开启悬浮球后可选，默认关闭。开启时才申请通知使用权。系统授权范围包含其他应用的通知，BiliScript 过滤全部通知类型，只通过媒体会话识别 B 站播放的视频。播放期间优先打开当前视频，停止播放后可返回分享的伴读。拒绝或撤销通知使用权不影响分享伴读。

两种模式共用一个球。锁屏或打开 BiliScript 时隐藏。长按或拖到底部的 × 关闭当前球，保留设置。下次分享或开始新的播放时可再次显示。也可单独添加系统快捷设置按钮，按需识别当前视频。

用官网客户端播放普通视频、多分 P 视频并切换分集。检查吸边、拖至关闭区、锁屏、暂停和半屏返回。签名、编号、时长通过核验后，再匹配原始标题、分集标题或封面标识。唯一结果直接打开，多个匹配项手动选集，无可靠结果时从观看历史选择，也可直接从 B 站分享。媒体编号格式来自实测，客户端升级后需复核。

一键登录会校验扫码 URL 和客户端签名。登录成功后，BiliScript 请求关闭本次打开的确认页，返回发起登录的页面。如果 B 站客户端另开页面导致未自动返回，可手动切回 BiliScript，或在已授权通知时点按登录成功通知。

### B 站账号与网络

- 日常回归使用模拟器和固定 HTTP 响应。真机先在未登录状态下验证公开链接、分享、选片入口和应用生命周期。
- 仅在验收确实依赖登录态时，手动使用符合平台规则的独立测试账号。不要使用日常主账号。片单网页的登录态仅在 `:bili_auth` 进程内生效，测试后点「退出并清除」清理本机网页数据。
- 遇到 HTTP 412、站点风控提示或二次验证时，停止当前在线测试。不要切换网络重试、自动反复登录或续期，也不要批量拉取数据。重复验证使用固定响应。

### 仪器测试

在仓库根目录构建调试包并运行全套仪器测试。默认使用固定 HTTP 响应。

```powershell
pnpm --dir apps/android build:instrument
pnpm --dir apps/android test:instrument -- --install
```

脚本从 `adb devices -l` 枚举模拟器，用 `emu avd name` 精确匹配 `test_phone_37`。未在线时在后台无窗口启动，等待系统启动完成和包管理器可用，再检查负载、内存与 Swap。缺少 AVD 时先用 `emulator -list-avds` 核对配置。启动失败或超时会退出，即使仅有登录联调设备 `medium_phone_37` 在线也不会回退。不要固定端口。

`build:instrument` 使用单次 Gradle 进程，在进程内编译 Kotlin。构建结束后进程退出，重复构建需重新启动 JVM。发布构建沿用原有配置。

同一用户的所有会话和 worktree 共用启动锁和按设备序列号区分的测试锁。脚本等待已有仪器测试结束，在锁内预检、安装两个 APK、运行测试和收集诊断。各步绑定原 ADB 连接的 `transport_id`，避免端口复用导致误装。不同设备可并行。

脚本在排队前登记对自动启动实例的使用。正常结束、失败、超时或收到可处理的中断信号时，最后一个任务核对原连接和 AVD 名称，关闭该实例并等待离线。手动启动的设备和 ADB 服务保持运行。强制结束测试脚本可能跳过清理，需核对设备占用和名称后手动关闭残留实例。

锁由 Node 内置 SQLite 在 `~/.biliscript/android-test-locks/` 持有，进程退出时释放，无需删除文件。请统一使用 `test:instrument`，不要直接调用 `adb install`、`am instrument` 或 Gradle 连接测试。

仅重跑指定类时可省略 `--install` 复用已安装的包。脚本实时输出进度，默认连续 90 秒无测试进度时抓取 `logcat` 并退出。排队时间不计入此超时。

```powershell
pnpm --dir apps/android test:instrument -- --classes 'SubtitleAndQuoteExportTest,RichMediaTest'
```

用与 iOS 相同的离线双语样本检查字幕分段、检索、字体缩放和分栏。以下命令会在测试通过后，将七张阅读器截图写到 `apps/android/native/app/build/reports/reader-screenshots/`。四套配色使用相同的 390dp 窗口，另有 320dp 大字、600dp 双栏检索和 840dp 英文轨。对照时使用相同的 AVD 和系统字体设置，注意输入光标和滚动条的显示时机。

```powershell
pnpm --dir apps/android test:instrument -- --install --classes BilingualReaderTest --arg readerScreenshots=1
```

指定真机或兼容性模拟器时，用 `adb devices -l` 核对当前在线序列号并赋给 `$serial`。模拟器再用 `adb -s $serial emu avd name` 核对名称。显式指定的设备也会排队，离线时直接报错。

```powershell
pnpm --dir apps/android test:instrument -- --serial $serial --install
```

#### 播放音频采集诊断

调试包的 `PlaybackCaptureTest` 只在显式传入 `playbackProbe` 时运行。探针使用系统播放音频采集，按 UID 筛选。只输出样本数、均方根音量（RMS）和峰值，不读取麦克风或屏幕画面，不写音频文件，不连接识别服务。

在默认模拟器验证受控音源。测试在系统授权界面确认本次采集，只采集测试目标应用自己的合成音，对照禁止捕获、正常播放、暂停和恢复。

```powershell
pnpm --dir apps/android build:instrument
pnpm --dir apps/android test:instrument -- --install --classes 'PlaybackCaptureTest#controlledPlayback' --arg 'playbackProbe=tone'
```

官方客户端验证需要可操作系统授权界面的设备。先在已安装官方客户端的设备打开公开内容，核对设备序列号并设置 `$serial`。在系统提示中允许录音和本次播放音频采集，返回 B 站播放。客户端签名必须与应用内的可信客户端清单匹配。

```powershell
pnpm --dir apps/android test:instrument -- --serial $serial --install --classes 'PlaybackCaptureTest#trustedClient' --arg 'playbackProbe=tv.danmaku.bili'
```

默认采集 16 kHz 单声道 PCM16。追加 `--arg 'probeRate=48000'` 可对照 48 kHz。客户端用例观察 30 秒，每秒输出一行 `playbackProbe`，全程静音时失败。分别记录直播与点播，核对暂停、恢复、切换内容、播放器静音及系统音量为零时的读数。读到全零采样不能单独证明客户端禁止捕获。应先确认播放确实推进，再用合成音对照。

#### Windows 无头模拟器稳定性与恢复

- 脚本以 `-no-window -gpu host` 启动模拟器。长时间运行出现启动 ANR 时，检查图形后端是否回退到 CPU 软渲染（`swiftshader` / `lavapipe`）。
- 若健康预检报高负载或日志反复出现 `failed to complete startup`、`System has crashed`，核对端口与 AVD 名称后只冷重启异常实例，不要在已劣化实例内仅执行 `adb reboot` 或反复运行 `cmd package compile -m verify`。

以下命令仅验证音频解码和云端转写。测试在 OkHttp 层拦截请求并返回固定响应，无需密钥，不产生转写费用。

```powershell
pnpm --dir apps/android test:instrument -- --install --classes 'NativeAudioTest,AsrTaskTest'
```

`NativeAudioTest` 通过系统解码器读取 44.1 和 48 kHz 双声道 AAC，核对混音、抗混叠和 16 kHz 单声道 PCM 帧数。`AsrTaskTest` 使用 601.6 秒音轨验证腾讯云极速版的服务端时间戳和 OpenRouter 的客户端 VAD 时间轴，另用短音轨验证 Groq 的 multipart 上传。测试还检查 WAV 格式和请求体大小、字幕预览和重读、取消后重试与存储失败。

系统中断或手动取消后，「最近伴读」会标记未完成的转写。打开对应分 P 的「字幕」页，可以查看已保存的片段数、继续转写或删除进度。继续前需要确认费用。应用会重新获取和解码音轨，复用与音频和当前平台配置相符的片段。若配置变化，请先恢复原配置。音轨变化或需要更换平台时，可删除进度后重新转写。结果未知的请求可能再次计费。

未完成的进度从最后一次写入起保留 30 天。保存成稿、手动删除进度、删除该分 P 的历史或清理派生缓存都会移除恢复进度。缓存空间不足时，片段也可能被提前淘汰。跨进程和锁屏专项需显式启用，见[复测步骤与厂商真机验收表](../../docs/regressions/android/2026-12-26-asr-recovery.md)。

显式传入 `publicVideo` 可用真实 B 站短链检查稿件元信息和字幕列表。仅传入公开链接或 BV 号。

```powershell
pnpm --dir apps/android test:instrument -- --install --classes 'ReaderHostTest#publicShortLink' --arg 'publicVideo=https://b23.tv/BV1mAam6tEL8'
```

短链解析只跟随 `b23.tv` 和 `bili2233.cn` 之间的 HTTPS 跳转。收到官方视频地址后，核心直接读取公开元信息接口，无需下载网页。普通 HTTP 请求仍按网络端口规则处理重定向。

普通投稿未登录且播放器未返回可用字幕时，核心使用当前分 P 的 `aid` 和 `cid` 向 `/x/v2/dm/view` 补查一次。补查和对应的字幕正文请求不带 Cookie，保留播放器章节。补查明确返回空字幕列表时，可以登录后重新获取字幕，也可以按需转写。补查失败时可以重试，响应缺少字幕列表时只提示登录。充电受限、试看、番剧和课堂内容跳过补查。

### 前台服务与通知

默认仪器测试未传入 `readerService`，会跳过以下三种场景。先按上节安装并运行调试包，在仓库根目录用已核对的 `$serial` 指定专用测试模拟器。每次脚本退出即释放设备锁，以下命令还会在锁外更改系统设置。请协调独占时段，记下通知权限原状态，全部完成后恢复。

`ReaderTaskServiceTest` 注入独立数据库与固定 HTTP 响应的 `ReaderHost`。未授权时验证 Activity 销毁后对话仍能保存。授权后并行执行两个视频的任务，通过通知的 `PendingIntent` 取消音轨下载，核对文件清理、对话续写和停服。打开完成通知后，验证 `MainActivity` 恢复的视频标题和当前对话页的完整回答。

默认由测试结束 Activity。要验证系统自动销毁，在开发者选项中打开“不保留活动”，确认 `adb -s $serial shell dumpsys activity processes | Select-String mAlwaysFinishActivities` 显示 `true`。此时测试将应用移至后台，等系统销毁 Activity 后再发送后续回答。仅用 `adb -s $serial shell settings put global always_finish_activities 1` 写入设置时，需重启模拟器并确认开关生效。验证后恢复原设置。

```powershell
$app = "com.biliscript.android"
adb -s $serial shell pm revoke $app android.permission.POST_NOTIFICATIONS
pnpm --dir apps/android test:instrument -- --serial $serial --classes ReaderTaskServiceTest --arg 'readerService=denied'
adb -s $serial shell pm grant $app android.permission.POST_NOTIFICATIONS
pnpm --dir apps/android test:instrument -- --serial $serial --classes ReaderTaskServiceTest --arg 'readerService=granted'
```

保持通知已授权，临时缩短系统的 `dataSync` 超时，验证 `Service.onTimeout()` 中断请求并停服。此设置对整台模拟器生效。

```powershell
$key = "data_sync_fgs_timeout_duration"
$previous = (adb -s $serial shell device_config get activity_manager $key).Trim()
try {
    adb -s $serial shell device_config put activity_manager $key 5000
    pnpm --dir apps/android test:instrument -- --serial $serial --classes ReaderTaskServiceTest --arg 'readerService=timeout'
} finally {
    if ($previous -eq "null") { adb -s $serial shell device_config delete activity_manager $key }
    else { adb -s $serial shell device_config put activity_manager $key $previous }
}
```

## ReaderHost

`ReaderApplication` 持有 `ReaderHost` 与 `ReaderStore`。调用 `open(input)` 打开视频，使用返回事件的 `clipKey` 订阅 `subscribe(clipKey)`。切换视图时取消前台订阅，释放宿主时调用 `close()`。转写、概览和对话仅在界面可见时启动，最后一项任务结束即停止前台服务。

- `state` 保存当前视频快照，`events` 分发事件。`subscribe` 先提供匹配的已有快照，再按 `clipKey` 接收更新。`ReaderEvent.json` 对齐[核心任务与事件契约](src/core-worker/host-contracts.ts)。
- `dispatch("loadSubtitles", args)` 接收 JSON 数组 `[clipKey, trackId?]`，返回序列化的 `ReaderSubtitles`。轨道下载地址留在 worker 内。原生模块通过 `register` 注册命令，通过 `publish` 发布增量事件。只有 `open` 可以设置当前视频快照。
- `snapshot.clip.subtitleFetchState` 为 `ready` 时可读取 `subtitleBody`。空轨为 `empty`，需要登录时 `noSubtitleReason` 为 `bili-login-required`。请求失败为 `error`，保留已有元信息和可解析的简介章节。
- `snapshot.asrEligible` 表示允许转写，匿名补查明确返回空列表时可与 `bili-login-required` 同时出现。未配置平台或缺少密钥时，字幕页提供设置入口。手动转写或按需转写均调用 `dispatch("startTask", args)` 获取音轨并转写，拒绝试看音轨。参数形如 `[{"kind":"asr","clipKey":"…","requestId":"…","providerId":"…","language":"zh"}]`。`providerId` 和 `language` 可省略，默认读取当前配置。
- `snapshot.activeTasks` 列出进行中的任务。`progress` 事件的 `preview.islands` 提供已生成的字幕片段。`asr-ready` 表示成稿已保存，调用 `loadSubtitles(clipKey, subtitles.trackId)` 重读对应轨道。调用 `dispatch("cancelTask", args)` 时传入 `[{"clipKey":"…","requestId":"…"}]`，两个标识都匹配才能取消。取消和失败分别发送 `cancelled` 和 `failed`。
- 同一阅读页重试语音转写时，仅清除上一次转写错误。其他任务当前显示的错误会保留，即使提示文字相同。旧请求迟到的失败事件按 `requestId` 过滤。
