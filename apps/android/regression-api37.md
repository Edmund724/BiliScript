# Android 目标 API 37 迁移回归

2026-12-13，[#210](https://github.com/Edmund724/BiliScript/issues/210) 从 `main` 的 `5d4c9086` 迁移至 `633ef504`。普通手机竖屏场景下，Android 17 可作为主力开发和验收环境，Android 16 通过兼容性验证。两版模拟器各通过 63 个原版仪器方法，同签名升级保留阅读记录、笔记、会话和服务配置。Android 17 访问受控局域网端点时连接超时，应用已提示处理方法。

## 包与设备

| 产物 | 提交 | SHA-256 |
|---|---|---|
| 旧 Debug | `5d4c9086` | `b43935d08e4d1a65b543baff03be5a166cc05512ef4ad1381a13846b639c3798` |
| 最终 Debug | `633ef504` | `d98f5c95e0cb9cb397fb9807b5057146f0618e4280b03f12568c332c8e11104d` |
| 最终原版仪器包 | `633ef504` | `65134a800d72a3b80139b4adaceae3e315e9bd5f3af0b0289412c028f2a4a3e1` |
| 未签名 Release | `633ef504` | `2cf5a4571d82a35a7a0c850e5c0b79547d3fdd9076986f6920feba19de6693da` |

应用 ID `com.biliscript.android`、版本 2.9.0（2009000）和 minSdk 29 不变。compileSdk / targetSdk 从 36 / 35 升至 37 / 37。仅用同一 Android Debug 证书覆盖，SHA-256 为 `fbefd41989a7bfe1c2e43ef7f7c76de8e7d633d715601d5e224817593d594143`。

| 环境与安装 | Android 17（API 37） | Android 16（API 36） |
|---|---|---|
| Google Play x86_64 AVD | medium_phone_37 | medium_phone |
| 系统构建 | CE2A.260420.051.A2 / 16418371 | BE2A.250530.026.D1 / 13818094 |
| WebView | 145.0.7632.218 | 133.0.6943.137 |
| 覆盖前后设备包哈希 | 均匹配 | 均匹配 |
| 全新安装设备包哈希 | 均匹配 | 均匹配 |
| 原版默认套件 | 60 通过，3 条件跳过 | 60 通过，3 条件跳过 |
| denied / granted / timeout | 各 1 通过，2 条件跳过 | 各 1 通过，2 条件跳过 |
| 原版通过方法去重 | 63/63 | 63/63 |

每版复用一份镜像和一台 AVD，串行、只读、无快照。API 36 启动时传 `-feature -Vulkan`，API 37 使用默认图形设置。均为 1080 × 2400、420 dpi、4 KiB 页、手势导航、自由旋转。初始通知未授权，硬键盘显示输入法为 0，不保留活动和服务超时为 null。两版均已恢复设置，无任务服务或任务唤醒锁残留。两台 AVD 均正常关停并保留，见 `portrait/avd/` 下的 `stopped.txt`。

本机离线索引为 `.scratch/issue-210/index.html`。下文工件路径相对此目录。旧包见 `baseline/`，终包见 `complete/`，覆盖见 `complete/upgrade/`，首装见 `portrait/`，窗口见 `portrait/window/`。分系统记录按 `36/`、`37/` 区分。

## 构建与迁移

构建机为 Windows 11，Node.js 25.8.0、PATH pnpm 12.5.1、JDK 21.0.13.1、SDK Platform 37、Build Tools 36.0.0、Gradle 9.8.2。见 `complete/tools.txt`。AGP 9.4.1 使用内置 Kotlin，Java 与 Kotlin 字节码 major 均为 65。Capacitor Core / Android 9.2.0、AppCompat 1.8.0、Runner 1.7.0、ext.junit 1.3.0。QuickJS 1.0.5 的 Kotlin 元数据为 2.3.0，解析到 stdlib 2.3.20。

- `f829b611` 升至 compileSdk 37，先保留 targetSdk 35。逐版核对 Capacitor 7–9 的 JDK、`density` 和 SDK 要求，保留 Gradle 直接加载、根版本派生与 `preBuild`。两版各通过 20 个运行时及宿主方法，见 `211/build-verification.md`、`core.log`。
- `f3483f6f` 以 targetSdk 36 验证由原生层统一处理系统栏、挖孔和键盘边距。`8f43abd1` 显式目标 37，区分局域网服务失败。`7e74a2b3` 恢复深色系统栏的浅色图标。API 37 / 36 首页时钟区域亮像素为 317 / 460，各自与旧版一致，见 `complete/upgrade/` 的 `status-bars.csv`。
- `5aa5268e` 修复模型列表和搜索界面丢失局域网提示、并发转写分片中止覆盖失败原因的问题。`aba0e5f8` 让长提示的“关闭”保持单行。
- `ecd089f4` 在主界面、分享与划词、官方片单三个 Activity 声明 `portrait`，保留短屏软键盘布局，见 Debug 和 Release 的 `*-orientation.txt`。[Android 17 目标行为变化](https://developer.android.com/about/versions/17/behavior-changes-17)说明最小宽度至少 600 dp 的大屏可能忽略方向请求。
- `633ef504` 修复共享阅读器同片重试转写时残留的错误提示，按任务来源清除，保留其他任务的当前错误。

锁文件安装及三包构建通过。WebView 检查 2,278 个模块、113 个产物。两主包权限与旧包一致，仅含 arm64-v8a、x86_64。QuickJS ELF 加载段及 APK 均通过 16 KiB 对齐检查。Release 仅静态核查，使用 D8，未启用 R8 压缩或混淆。ZIP 中 318 项 Deflate（含 JS）、216 项直接存储（含 DEX 和原生库）。见 `complete/` 的 `build.log`、`contents.log`、`compression.txt`、`release-analysis.json` 和权限、对齐记录。

## 故事与验收矩阵

序号对应 #210 用户故事。设备验收使用最终 Debug，另标中间包的补充验证。除官方片单网页及下文单列的网络测试外，外部服务使用固定 HTTP 响应。原生插件、ReaderHost、QuickJS、WebView、系统编解码器和存储运行在模拟器上。补充界面测试只替换仪器包，使用独立数据库。覆盖安装使用应用默认库。

| 故事 | 验收范围 | Android 17 | Android 16 | 证据 |
|---|---|---|---|---|
| 1、2 | 首启跳过与重开、三步引导、首页粘贴、无密钥阅读及模型提示 | 通过 | 通过 | `first-trace.txt`、`intro-trace.txt`、`captions/nokey.png` |
| 2、3 | 手输 av42、双语阅读，重启应用进程后从历史重开原文和译文 | 通过 | 通过 | `typed-frame/restored.txt` |
| 3、4 | 按分 P 还原历史和阅读数据，删单条历史、清缓存后找回笔记及多轮对话 | 通过 | 通过 | `differences.csv`、`after-delete.json`、`after-clear.json` |
| 5、6 | 旧凭据可用，模型、深色主题及阅读偏好保留 | 通过 | 通过 | `before.json`、`after.json`、`new-home.png` |
| 7 | 四主题、挖孔、旋转后保持竖屏、键盘、可见热区与实际发送 | 通过 | 通过 | `controls.tsv`、`ime.tsv`、`visible-targets.tsv` |
| 8、9 | 桌面逐级返回，取消侧滑保留草稿，注入连续分享和划词 Intent 后返回来源应用 | 通过 | 通过 | `cancelled`、`sendBack.top`、`selectedBack.top`、`rebuild.log` |
| 10 | 普通视频、分 P 页码与毫秒进度、番剧及课堂深链、无客户端提示 | 通过 | 通过 | BiliActionsTest、`p2Fallback`、`seasonFallback`、`courseFallback` |
| 11 | 匿名打开稍后再看和收藏与订阅，关闭与清除后主界面保留，仪器验证只返回公开编号 | 通过 | 通过 | BiliLibraryTest、`library.log`、`retained` |
| 12 | 短链、BV、av、分 P、番剧、课堂、检索、章节、切轨、双语与四种空状态 | 通过 | 通过 | ReaderHostTest、`captions/summary.txt`、`captions/counters.log` |
| 13 | 流式概览、追问上下文、思考、公式、图表、追加笔记、切应用保留草稿 | 通过 | 通过 | ReaderGenerationsTest、`answer`、`draftBack`、`savedNote` |
| 14 | 停止对话、取消底层请求并保存部分回答 | 通过 | 通过 | `stopped.requests`、`savedChat` |
| 14 | 停止概览，收到取消事件、请求中止且未保存未完成概览 | 通过 | 通过 | `8f43abd1` 的 `213/` 宿主命令 Probes#stopOverview，见 `probe.log` |
| 14、15 | 601 秒音轨后台转写，取消后重试，预览、成稿重读与文件清理 | 通过 | 通过 | NativeAudioTest、AsrTaskTest、`audio-checks.tsv`、`audio/transcript.txt` |
| 15 | 首次上传返回 401，同片手动重试，清除旧转写错误并保存成稿 | 通过 | 通过 | `216-extra/complete/granted/` 的 `retry.log`、`compare.txt` |
| 15、16 | 拒绝通知、系统销毁 Activity 后完成保存，dataSync 超时中止并停服 | 通过 | 通过 | `denied.events`、`timeout.system` 和 `*.power` |
| 14、17 | 转写 A 与对话 B 并行，取消 A 后 B 完成并恢复对应会话 | 通过 | 通过 | `granted.log`，仪器触发通知 PendingIntent |
| 13、15、17 | 对话 A 在途时打开 B，点击 A 完成通知，进程重开核对结果 | 通过 | 通过 | `videoB`、`jump`、`savedChat`、`reopen.requests` |
| 2、18 | QuickJS、网络、缓存与加密存储 | 通过 | 通过 | `methods.csv`、`default.log` |
| 18 | 受控局域网 HTTPS 直连与各服务请求 | 连接超时，提示通过 | 连接通过 | `lancheck/complete-net/` 的 `network.log`、`methods.csv` |
| 19 | 共享类型、双浏览器构建、权限及 AMO 源码边界 | 通过 | 通过 | 共用主机检查，见 `host/`、`host-complete/` |

### 首装与界面

以下为每版结果，见 `portrait/REPLAY.md` 和 `portrait/avd/` 下的 `summary.txt`。

- 字幕通过 15 项，读取与翻译各 1 次。手输 av42 后重启进程，从历史重开可见中日双语。API 37 的 PID 从 8481 变为 8910，API 36 从 11476 变为 11907。
- AI 与后台通过 68 项，含服务 20 项。5 次请求各带 2、2、4、6、8 条消息，重建和通知回跳未重复请求。API 36 首轮切回应用时仅草稿已显示，历史尚未加载，输入与发送两项未通过。等历史和草稿都出现后按原断言重跑通过，见 `portrait/36/checks-ready.tsv`、`portrait/36/ui-ready/`。API 37 见 `portrait/37/checks.tsv`、`portrait/37/ui/`。
- 窗口通过 55 项和 6 项可见热区检查。设置 `mUserRotation=ROTATION_90` 后主界面仍为 `mRotation=0`，WebView 为 1080 × 2274 物理像素。键盘上沿为 1517，API 37 / 36 发送按钮下沿为 1485 / 1487。复制回复、追加至笔记的可见热区分别为 118 × 118、119 × 118 物理像素。首发、追问均成功。
- AI 与窗口分别核查 24 页 560 个、47 页 705 个控件实例，均至少 44 × 44 CSS px，未见横向溢出。

API 36 模拟器在中间包 `7e74a2b3` 取证时曾五次退出，其中三次记录到 QEMU 退出码 `0xC0000005`。原因未确认，未取得应用崩溃或 ANR 证据。见 `217/REPLAY.md`。

### 覆盖与数据保留

两版各通过 6 次升级仪器执行和 24 个原版方法。先在旧包写入按 API 区分的两条历史和笔记，P1 含中文字幕、日语译文、概览、章节、金句与两轮问答，P2 为需登录状态。保存平台、模型、随机测试密钥和双语偏好。升级期间未卸载或清数据。冷启动记录为 `COLD`，appId、首次安装时间、数据目录和 `biliscript.db` 的 inode 各自不变。

| 检查时点 | 每版相同字段数 | 观察结果 |
|---|---|---|
| 覆盖后 | 65 | 按 clipKey 和 conversationId 读取，字幕、译文和概览未重新请求。旧密钥经原生解密后通过固定模型列表请求校验 |
| 片单退出并清除后 | 65 | `:bili_auth` 退出，网页目录独立，主进程和主 WebView 目录保留 |
| 删除 P1 后重开 | 9 | 删除时仅余 P2，重开恢复两条历史，笔记、会话一致 |
| 清理派生缓存后重开 | 20 | 缓存归零、历史清空。重开重新取字幕一次，译文和概览已清，笔记、会话、配置保留 |

### 网络与运行时

两版原版仪器均验证了 QuickJS 单线程串行执行、二进制与 UTF-8 分块、摘要和签名、流式读取与取消、代理失败回退、412 不重试、跨域 Cookie 隔离、脱敏、加密重开、缓存预算、活跃分 P 保护和浏览不更新淘汰顺序。

| 外部边界 | Android 17 | Android 16 | 证据与范围 |
|---|---|---|---|
| 匿名 B 站短链 | 通过 1 次 | 通过 1 次 | `8f43abd1` 的 `213/` 下 `public.log`，接受 ready 或 empty，无法确认真实字幕正文 |
| 匿名公网 HTTPS | 3 次 HTTP 200 | 3 次 HTTP 200 | `8f43abd1` 的 `213/` 下 `network.log`。AI、搜索、语音请求移除应用请求头和正文后发往回显服务，仅验证连接 |
| 终包公网回显 | 受阻 | 受阻 | 外发目标地址及请求内容未获批准，未执行 |
| 终包受控局域网 HTTPS | 5 次连接超时 | 5 次 HTTP 200 | 原生直连、AI、搜索、语音、模型列表，见 `lancheck/complete-net/` 的 `network.log`、`arrivals.txt` |
| 固定 `.local` 解析失败 | 两项通过 | 跳过 | 模型列表和搜索均显示提示，搜索失败后回答完成，提示保留。见 `lancheck/complete-ui/37/` 的 `models.png` 和 `stable.png` |

通过模拟器宿主回环映射访问同一本机 TLS 端点。API 36 服务端实收 5 次请求，API 37 在 2,001–2,011 ms 后超时，采样窗口内无请求到达。超时原因未确定。API 37 四个服务均提示服务名称、系统可能限制局域网访问及改用可信公网 HTTPS 地址的操作。已关闭本机服务，应用未新增 `ACCESS_LOCAL_NETWORK`。

### 后台任务与音频

两版各通过 44 项音频检查。原版 13 个音频方法覆盖字幕门禁、音源失败轮换、44.1/48 kHz 双声道 AAC 解码、抗混叠和 16 kHz 单声道 16 位输出，以及取消和失败时的请求、缓存锁释放。

- 601 秒音轨从前台启动，后台点通知取消，重试后点完成通知回到 12 段成稿，首尾起点为 0:00 和 9:48。临时音轨文件数依次为 0、1、0、1、0。界面流程中，API 37 主进程 PSS 采样 33 次，为 143,456–157,534 KiB。API 36 采样 39 次，为 137,672–156,057 KiB。见 `audio-memory.tsv`。
- 两版对固定服务各上传 61 次。按路径和序号比对，请求正文的字节数逐次一致。腾讯服务端时间戳路径 12 次，每次 399,084–1,843,564 字节。OpenRouter 客户端 VAD 路径 47 次，每次 523,069–528,529 字节。Groq 失败与重试各 102,912 字节。见 `216-extra/complete/granted/` 的 `comparison.txt` 和分系统 `uploads.csv`。

### 转写错误与重试

首次上传固定返回 401。旧包 `5d4c9086` 手动重试成功后，成稿与旧错误同时出现。API 37 / 36 保存成功后 22.923 / 22.944 秒仍可见旧错误，同进程从历史重开同片后提示消失、成稿保留。见 `216-extra/legacy-baseline/` 的 `compare.txt`。

`633ef504` 在共享阅读器的 `mount.ts` 记录当前错误来源。`subtitle-panel.ts` 启动转写时仅清除转写错误，按请求 ID 过滤迟到事件。`tests/reader/mobile-host.test.ts` 两个回归用例核对旧失败不影响新成稿，以及后出现的同文案概览错误在转写重试和成功后仍保留。

两版终包在通知已授权时均显示首个 401 错误。同片手动重试成功后，API 37 / 36 在 23.370 / 23.578 秒内各采样 6 次，均见成稿、无旧错误。同进程从历史重开和重开数据库均确认成稿保留，见 `216-extra/complete/granted/` 的 `compare.txt`。API 36 首轮通知授权弹窗遮住 401，返回后未见错误，采集超时，单列于 `216-extra/complete/36.md`。

### 仪器方法与桌面检查

[迁移前回归](regression-2026-12-13.md)默认 59 项通过、3 项条件跳过。新增 `MobileSettingsTest#localNameFailureIsScopedToItsProbeAndDoesNotExposeTheAddress`，检查局域网提示范围和脱敏，无删除。按 API、类和方法去重，以 `methods.csv` 状态 0 为通过、−4 为条件跳过。专项只计目标方法，重复执行和补充仪器不计入总数。

| readerService | ReaderTaskServiceTest 目标方法 | 检查内容 |
|---|---|---|
| denied | `deniedPermissionStillPersistsAfterActivityDestruction` | 通知拒绝，系统销毁 Activity 后对话保存 |
| granted | `cancellingAudioLeavesOtherChatRunningAndCompletionRestoresItsClip` | 通知授权，两视频任务隔离，完成后恢复原会话 |
| timeout | `systemTimeoutStopsDownloadAndService` | 通知授权，系统 5,000 ms 超时回调、下载中止和停服 |

原版仪器包含 13 个测试类，见 `complete/test-classes.txt`。两版逐方法结果一致。每版通过 20 项服务及环境检查，核实通知权限、活动销毁设置、前台启动、停服和唤醒锁释放，见 `service-checks.tsv`。

- 类型检查、TypeScript 与注释检查通过。共享阅读器定向测试 102 个文件、1,395 项通过。全量四并发首轮 `tests/reader/chat-tab.test.ts` 有 3 项失败。该文件单跑 77/77，两并发全量 633 个文件、8,277 项通过。见 `host/` 的 `vitest-complete.log`、`chat-tab-standalone.log` 和 `vitest-final-633ef504.log`。
- Chromium、Firefox 构建通过，Edge 冒烟 16/16，Firefox 17/17。web-ext 检查 0 错误、0 通知、137 警告。见 `host/*-complete.log`。
- 两扩展权限与基线一致，源码映射未含 Android 或 Capacitor 源码。AMO 源码包 814 项，无 Android 条目。相比迁移前，仅 `pnpm-lock.yaml` 和共享阅读器的 `mount.ts`、`subtitle-panel.ts` 内容变化，见 `host-complete/source.log`。

## 受阻与跳过

- **两版真机受阻**　缺少 ARM64、16 KiB 页设备，未实测原生库加载、实体解码器、厂商省电与锁屏、不同输入法。模拟器销毁 Activity 和任务完成后重开进程，不能证明在途进程被杀后续传或 WebView 渲染进程冻结后的恢复。
- **两版外部条件受阻**　未接入 B 站客户端和获授权账号，无法确认真实分享或划词菜单、外部播放器落点、登录片单选片与登录态清除。未测真实 AI、搜索、转写服务的授权、质量或计费。
- **跳过**　未扩展至 API 35 及更早系统，未加入原生登录、凭据导入、续期、登录态字幕或 #205，未发布。

## 复跑

1. 按 [Android README](README.md#仪器测试) 构建并归档三包。以 `aapt dump badging`、`aapt dump permissions`、`apksigner verify --print-certs`（Debug）和 `zipalign -c -P 16 -v 4` 检查 APK，另查 QuickJS ELF 加载段。核对专用 AVD 名称和当前序列号 `$serial`，用 `adb -s $serial shell pm path com.biliscript.android` 找到已装 APK，以 `sha256sum` 对照当轮本地主包。
2. 升级和首装复跑需独占无个人数据的 AVD，禁止使用登录联调设备 `medium_phone_37`。记录初始设置，先装旧包，在默认库写入上述数据，保存字段值，强停应用，再用 `adb -s $serial install -r` 覆盖。冷启动后依次检查覆盖、片单清除、删历史和清缓存。
3. 独立首装前，在专用 AVD 卸载旧应用和仪器包，安装新主包，走完引导。安装原版仪器包后，在仓库根目录执行 `pnpm --dir apps/android test:instrument`（默认 `test_phone_37`，其他专用设备追加 `-- --serial $serial`），再按 README 跑三个专项。补充界面测试后恢复原版仪器包、通知权限及标志、软键盘、旋转、挖孔、活动销毁和超时设置。关停并保留 AVD，再切换系统。
4. 仓库根运行 `pnpm typecheck`、`pnpm lint:ts`、`pnpm lint:comments`、`pnpm test --maxWorkers=2`、`pnpm build`、`pnpm build:firefox`、`pnpm harness:browser`、`pnpm smoke:firefox` 和 `pnpm dlx web-ext lint -s dist-firefox`。按 `scripts/build_release.py` 的 `build_source_zip` 生成源码包并比对条目与内容。

### 用本机归档包复跑设备验收

脚本校验本次归档 APK 的哈希和签名。升级和首装入口都会拒绝已有结果，部分输出由脚本自身所在目录决定。每轮只运行新副本。

1. 在空目录（如 `.scratch/replay/`）下保留原层次，复制 `issue-210/` 中的脚本、夹具源码及输入。包括 `baseline/`、`complete/` 的 APK、提交和哈希记录，`213/journey.apk`、`214/upgrade.apk`、`portrait/approved.sha256`，`214/`、`217/`、`accepted/` 的参考图和布局，以及转写、网络专项所需的仪器包与权限清单。另复制同级 `android-07f06c2f/` 下两版的 `tests.csv`。
2. 不复制旧结果目录，包括 `complete/upgrade/`、`portrait/avd/`、`portrait/` 和 `portrait/window/` 下的 `36/`、`37/`，以及专项采集、临时构建和端点状态。将副本 `env.ps1` 中的 `$out` 设为 `$PSScriptRoot`，将其余固定输入、输出根路径改到副本。保留本机 SDK、JDK 和项目路径。
3. 在仓库根目录用 PowerShell 7 加载 `. .scratch/replay/issue-210/env.ps1`，确认 `$out` 指向副本。先运行 `& "$out/complete-upgrade.ps1" 36`。同一 AVD 按副本的 `216-extra/complete/REPLAY.md`、`lancheck/complete-net/REPLAY.md` 做补充测试，再按 `portrait/REPLAY.md` 运行 `& "$out/portrait/accept.ps1" 36 -Attached`。各说明中的脚本和环境路径均用副本。关停后将 API 参数换成 37 重复。旧包对照见 `216-extra/COMPARE.md`。实站遇到 412、风控或二次验证立即停止。
