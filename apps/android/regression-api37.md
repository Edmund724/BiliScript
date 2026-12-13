# Android 目标 API 37 迁移回归

2026-12-13，[#210](https://github.com/Edmund724/BiliScript/issues/210) 从 `main` 的 `5d4c9086` 迁移至 `7e74a2b3`。Android 17 可继续作为主力模拟器，Android 16 兼容本次验证的阅读、分享和后台任务。两版各通过全部 63 个原版仪器方法，同签名升级保留阅读记录、个人内容和服务配置。

Android 17 在目标 API 37 中间包的受控局域网测试中直连超时。两版系统均复现转写重试成功后仍显示上次失败提示的问题，迁移前已存在。Android 16 模拟器取证期间五次异常退出，首装回归分段完成。

## 包与设备

| 产物 | 提交 | SHA-256 |
|---|---|---|
| 旧 Debug | `5d4c9086` | `b43935d08e4d1a65b543baff03be5a166cc05512ef4ad1381a13846b639c3798` |
| 最终 Debug | `7e74a2b3` | `cf0257725b1f97ed307b69e36a8993640da86e674b085452dc9569b24b2b3c26` |
| 最终原版仪器包 | `7e74a2b3` | `65134a800d72a3b80139b4adaceae3e315e9bd5f3af0b0289412c028f2a4a3e1` |
| 未签名 Release | `7e74a2b3` | `73a36f478b62fca6fd3fbfb86ff597dd56cc315eaca67d1e9f52bcbeae811c5e` |

应用 ID `com.biliscript.android`、版本 2.9.0（2009000）和 minSdk 29 不变。compileSdk / targetSdk 从 36 / 35 升至 37 / 37。仅用同一 Android Debug 证书覆盖，SHA-256 为 `fbefd41989a7bfe1c2e43ef7f7c76de8e7d633d715601d5e224817593d594143`。

| 环境与安装 | Android 17（API 37） | Android 16（API 36） |
|---|---|---|
| Google Play x86_64 AVD | medium_phone_37 | medium_phone |
| 系统构建 | CE2A.260420.051.A2 / 16418371 | BE2A.250530.026.D1 / 13818094 |
| WebView | 145.0.7632.218 | 133.0.6943.137 |
| 全新安装及覆盖前后设备包哈希 | 均匹配 | 均匹配 |
| 原版默认套件 | 60 通过，3 条件跳过 | 60 通过，3 条件跳过 |
| denied / granted / timeout | 各通过 1 项 | 各通过 1 项 |

每个系统复用一份镜像、一台 AVD，串行、只读、无快照。均为 1080 × 2400、420 dpi、4 KiB 页、手势导航、自由旋转。初始通知权限未授予，硬键盘显示输入法为 0，不保留活动和服务超时设置为 null。两版验证后均恢复设置，确认无任务服务或任务唤醒锁残留，关停并保留 AVD。

本机工件在 `.scratch/issue-210/`，打开 `index.html` 查看截图和记录。构建见 `baseline/`、`final/`，首装见 `217/`，覆盖见 `217/upgrade/`，窗口见 `217/window/`，音频见 `216/` 和 `216-extra/run/`。各目录下按 `37/`、`36/` 分系统。

## 构建与迁移

构建机为 Windows 11，Node.js 25.8.0、PATH pnpm 12.5.1、JDK 21.0.13.1、SDK Platform 37、Build Tools 36.0.0、Gradle 9.8.2。见 `final/tools.txt`。AGP 9.4.1 使用内置 Kotlin，Java 与 Kotlin 字节码 major 均为 65。Capacitor Core / Android 9.2.0、AppCompat 1.8.0、Runner 1.7.0、ext.junit 1.3.0。QuickJS 1.0.5 的 Kotlin 元数据为 2.3.0，解析到 stdlib 2.3.20。

- **#211**　`f829b611` 升至 compileSdk 37，保留 targetSdk 35。逐版核对 Capacitor 7–9 的 JDK、`density` 和 SDK 要求，沿用 Gradle 直接加载、根版本派生和 `preBuild`。两版各通过 20 个运行时和宿主方法，实测引导、跳过、粘贴、无密钥阅读、重建订阅及双语。见 `211/build-verification.md`、`core.log`、`intro-trace.txt`。
- **#212**　`f3483f6f` 显式目标 36。API 36 挖孔横屏键盘展开时，视口仅高 127 CSS px，输入和发送底边为 137、181。侧排导航后，输入框失焦仍会触发重排，点击未发送。改按视口高度保持紧凑布局，由原生层统一处理边距。两版横屏发送后可竖屏追问。目标 36 的 API 36 复验限 13 个界面，早期全流程另见 `212/RESULTS.md`。
- **#213–215**　`8f43abd1` 显式目标 37，修复局域网服务失败提示。两版完成第一轮覆盖和 AI 验证。升级恢复深色主题后，深灰状态栏出现深色图标。见 `213/red/37/network.log`、`214/` 的新旧首页和 `215/REPLAY.md`。
- **#216–217**　`7e74a2b3` 设定 System Bars 深色背景样式。API 37 / 36 同一时钟区域的亮像素从中间包的 0 恢复到 413 / 405，与当轮旧包相同。见 `status-bars.csv`。对照 `8f43abd1` 的集成包，两份主 APK 仅 `assets/capacitor.config.json` 内容变化，仪器包条目未变。见 `final/diff-8f43abd1.txt`。

锁文件安装及三包构建通过。WebView 检查 2,278 个模块、113 个产物。两主包权限与旧包一致，仅含 arm64-v8a、x86_64。QuickJS ELF 加载段及 APK 均通过 16 KiB 对齐检查。Release 仅静态核查，使用 D8，未启用 R8 压缩或混淆。ZIP 中 318 项 Deflate（含 JS）、216 项直接存储（含 DEX 和原生库）。见 `final/` 的构建日志、权限、对齐和压缩记录。

## 故事与验收矩阵

序号对应 #210 用户故事。除单独标明的项目，均使用最终 Debug，外部服务返回固定 HTTP 响应。原生插件、ReaderHost、QuickJS、WebView、系统编解码器和存储运行在模拟器上。补充界面测试只替换仪器包，使用独立数据库。覆盖安装使用应用默认库。

| 故事 | 验收范围 | Android 17 | Android 16 | 证据 |
|---|---|---|---|---|
| 1、2 | 首启跳过与重开、三步引导、首页粘贴、无密钥阅读及模型提示 | 通过 | 通过 | `first-trace.txt`、`intro-trace.txt`、`captions/nokey.png` |
| 2、3 | 手输 av42、双语阅读，重启应用进程后从历史重开原文和译文 | 通过 | 通过 | `217/37/typed/`、`217/36/typed-frame/` 的 `restored.txt` |
| 3、4 | 覆盖后按分 P 还原历史和阅读数据，删单条历史、清缓存后找回笔记及多轮对话 | 通过 | 通过 | `differences.csv`、`after-delete.json`、`after-clear.json` |
| 5、6 | 旧凭据可用，模型、深色主题及阅读偏好保留 | 通过 | 通过 | `before.json`、`after.json`、`new-home.png` |
| 7 | 四主题、系统栏、模拟挖孔、横竖屏、键盘收放及实际发送 | 通过 | 通过 | `controls.tsv`、`ime.tsv`、`landscapeIme.png` |
| 8、9 | 桌面逐级返回，取消侧滑保留草稿，注入连续分享和划词 Intent 后返回来源应用 | 通过 | 通过 | `cancelled`、`sendBack.top`、`selectedBack.top`、`rebuild.log` |
| 10 | 普通视频、分 P 页码与毫秒进度、番剧及课堂深链、无客户端提示 | 通过 | 通过 | BiliActionsTest、`p2Fallback`、`seasonFallback`、`courseFallback` |
| 11 | 匿名打开稍后再看和收藏与订阅，关闭与清除后主界面保留，仪器验证只返回公开编号 | 通过 | 通过 | BiliLibraryTest、`library.log`、`retained` |
| 12 | 短链、BV、av、分 P、番剧、课堂、检索、章节、切轨、双语与四种空状态 | 通过 | 通过 | ReaderHostTest、`captions/summary.txt`、`counters.log` |
| 13 | 流式概览、追问上下文、思考、公式、图表、追加笔记、切应用保留草稿 | 通过 | 通过 | ReaderGenerationsTest、`answer`、`draftBack`、`savedNote` |
| 14 | 停止对话、取消底层请求并保存部分回答 | 通过 | 通过 | `stopped.requests`、`savedChat` |
| 14 | 停止概览，收到取消事件、请求中止且未保存未完成概览 | 通过 | 通过 | `8f43abd1` 的 `213/` 宿主命令 Probes#stopOverview，见 `probe.log` |
| 14、15 | 601 秒音轨后台转写，取消后重试，预览、成稿重读与文件清理 | 通过 | 通过 | NativeAudioTest、AsrTaskTest、`216/` 的 `checks.tsv`、`ui/transcript` |
| 15 | 首次上传返回 401，同片手动重试后保存成稿 | 通过 | 通过 | `216-extra/run/` 的 `retry.log` |
| 15 | 重试成功后清除上次失败提示 | 失败 | 失败 | `216-extra/run/` 的 `failed.png`、`saved.png` |
| 15、16 | 拒绝通知、系统销毁 Activity 后完成保存，dataSync 超时中止并停服 | 通过 | 通过 | `216/` 的 `denied.events`、`timeout.system` 和 `*.power` |
| 14、17 | 转写 A 与对话 B 并行，取消 A 后 B 完成并恢复对应会话 | 通过 | 通过 | `216/` 的 `granted.log`，仪器触发通知 PendingIntent |
| 13、15、17 | 对话 A 在途时打开 B，点击 A 完成通知，进程重开核对结果 | 通过 | 通过 | `videoB`、`jump`、`savedChat`、`reopen.requests` |
| 2、18 | QuickJS、网络、缓存与加密存储 | 通过 | 通过 | `methods.csv`、`default.log` |
| 18 | 公网连接、局域网实测、协议与错误提示 | 内网直连失败，提示通过 | 通过 | `8f43abd1`，见 `213/` 的 `network.log`、`tests.csv` |
| 19 | 共享类型、双浏览器构建、权限及 AMO 源码边界 | 通过 | 通过 | 共用主机检查，见 `host/` |

### 首装与界面

- 两版字幕各通过 15 项。登录、充电专属、加载失败和无字幕分别展示。字幕与译文重读后请求计数仍各为 1。API 36 首轮模拟器退出，按同一包重跑，取 `217/replay/36/captions/` 和 `217/37/captions/`。
- 窗口各通过 53 项。每版采样 50 个界面、777 个控件实例，均至少 44 × 44 CSS px，未见横向溢出。API 37 / 36 挖孔横屏视口为 862 × 126 / 863 × 127 CSS px，输入和发送底边为 383 / 385 物理 px，键盘上沿为 394。竖屏发送底边为 1485 / 1487，键盘上沿为 1517。两版实点发送及追问成功。
- 以系统设置为来源注入 `ACTION_SEND` 和 `ACTION_PROCESS_TEXT`，用触屏事件提交或取消侧滑。选到 P2 后重建仍在 P2，连续分享番剧和课堂复用外部入口。实际打开匿名官方网页，登录选片另列受阻。
- 两版 AI 与后台各通过 68 项，见 `217/37/verified/`、`217/36/ui/` 和各自上层的 `checks.tsv`。API 37 首次采集误读上次测量，改为等当前进程的新记录后重跑。固定 SSE 共 5 次请求，消息数依次为 2、2、4、6、8，后三次含首轮回答。停止后部分回答标记为已停止。重建、重复分享、通知回跳和另起进程重开均未增加请求。

API 36 首装回归分六次启动同一只读 AVD，每次独立安装。前五次分别在字幕采集、三次历史重开和一次首次打开视频时退出。其中三次记录到 Windows QEMU 退出码 `0xC0000005`，另两次无可靠退出码。原因未确认，未取得 Android 应用崩溃或 ANR 证据。

第六次恢复默认图形后端，先用 adb 取帧确认画面，再核对布局与文字。手输、翻译、换进程和重开在同一次启动内完成，原文、译文均可见。见 `217/36/typed-frame/frame.log`、`restored.txt` 和 `217/REPLAY.md`。这次通过不能确定此前退出与采集时序或图形后端的关系。

### 覆盖与数据保留

两版各通过 6 次升级仪器执行和 24 个原版方法。先在旧包写入按 API 区分的两条历史和笔记，P1 含中文字幕、日语译文、概览、章节、金句与两轮问答，P2 为需登录状态。保存平台、模型、随机测试密钥和双语偏好。升级期间未卸载或清数据。冷启动记录为 `COLD`，appId、首次安装时间、数据目录和 `biliscript.db` 的 inode 各自不变。

| 检查时点 | API 37 / 36 各自相同的字段数 | 观察结果 |
|---|---|---|
| 覆盖后 | 65 / 65 | 按 clipKey 和 conversationId 读取，字幕、译文和概览未重新请求。旧密钥经原生解密后通过固定模型列表请求校验 |
| 片单退出并清除后 | 65 / 65 | `:bili_auth` 退出，网页目录独立，主进程和主 WebView 目录保留 |
| 删除 P1 后重开 | 9 / 9 | 删除时仅余 P2，重开恢复两条历史，笔记、会话一致 |
| 清理派生缓存后重开 | 20 / 20 | 缓存归零、历史清空。重开重新取字幕一次，译文和概览已清，笔记、会话、配置保留 |

### 网络与运行时

原版仪器验证 QuickJS 单线程串行执行、二进制与 UTF-8 分块、摘要和签名、流式读取与取消、代理失败回退、412 不重试、跨域 Cookie 隔离、脱敏、加密重开、缓存预算、活跃分 P 保护和浏览不更新淘汰顺序。

下表使用目标 37 的 `8f43abd1`，最终包未重复这些外部探测。

| 外部边界 | Android 17 | Android 16 | 判断依据 |
|---|---|---|---|
| 匿名 B 站短链 | 通过 1 次 | 通过 1 次 | `public.log` 验证解析和元信息，接受 ready 或 empty，无法确认有真实字幕正文 |
| 匿名公网 HTTPS | 3 次 HTTP 200 | 3 次 HTTP 200 | AI、搜索、语音请求发往回显服务，传输前移除应用请求头和正文，仅证明可连接 |
| 受控局域网 HTTPS | 5 次建连超时 | 5 次 HTTP 200 | 原生直连、AI、搜索、语音、模型列表。API 37 端点未收到请求，4 项服务提示均给出对象、可能原因和可执行动作 |
| 固定 HTTP | 4 项通过 | 4 项通过 | `probe.log` 核对 AI、搜索、语音协议及概览取消 |

API 37 的 2 秒建连超时无法单独证明系统拦截。原先 4 项均提示排查配置或密钥。`8f43abd1` 在局域网直连超时或 `.local` 解析失败时提示改用可信公网 HTTPS，排除普通读超时、回环和取消。未新增 `ACCESS_LOCAL_NETWORK`，直连仍受限。

### 后台任务与音频

两版各通过 13 个原版音频及转写方法、44 项系统和界面复核。覆盖字幕门禁、音源轮换、44.1 / 48 kHz 双声道 AAC 解码、抗混叠、16 kHz 单声道 16 位输出。系统解码器为 `c2.android.aac.decoder`。长音轨核对递增预览、时间顺序、缓存保护和成稿重读。

前台发起、后台点击通知取消，重试后点完成通知回到 12 段成稿，首尾起点为 0:00 和 9:48。取消和完成后均无音轨临时文件。仪器另验下载、上传中止及失败释放。主进程 PSS 采样见 `216/` 的 `memory.tsv`。

| 场景 | API 37，KiB（采样次数） | API 36，KiB（采样次数） |
|---|---|---|
| 服务端时间戳 | 58,240–73,651（27） | 69,585–85,621（30） |
| 客户端 VAD | 72,238–91,560（29） | 82,702–108,130（33） |
| 通知取消后重试 | 140,872–154,316（34） | 121,425–139,218（40） |

两版各 61 次固定服务上传，按路径和序号比对，请求体字节数逐次一致，不含 HTTP 头。腾讯服务端时间戳路径 12 次 WAV，每次 399,084–1,843,564 字节。OpenRouter 客户端 VAD 路径 47 次 JSON，每次 523,069–528,529 字节。Groq 两次各 102,912 字节。见 `216-extra/run/` 的 `uploads.csv`。

### 转写重试后仍显示旧错误

Groq 首次固定返回 401，资源释放且无成稿。两版手动重试均发起新请求、保存成稿，新 ReaderHost 重开同库后内容一致。原阅读页同时显示新字幕和旧错误。`subtitle-panel.ts` 在失败时调用 `mount.ts` 的 `report`，成功后切轨未清除原提示。

| 保存成功后仍可见错误的最后观测点 | Android 17 | Android 16 | 本机证据 |
|---|---|---|---|
| 旧包 `5d4c9086` | 22.923 秒 | 22.944 秒 | `216-extra/legacy-baseline/` 下的 `compare.txt` |
| 最终包 `7e74a2b3` | 仅核对保存时截图 | 22.939 秒 | `216-extra/run/37/saved.png`、`216-extra/alert-final/36/compare.txt` |

三组延时观察各 6 次采样均见旧错误。在同一进程回首页、从历史重开同片，提示消失、成稿保留。Android 17 最终包未做延时及同进程重开。旧包对照按原 Kotlin 接口重编补充仪器，沿用原主包和业务断言。首次仪器接口不匹配，未进入业务流程，不计入结果。

### 仪器方法与桌面检查

[迁移前回归](regression-2026-12-13.md)默认 59 项通过、3 项条件跳过。新增 `MobileSettingsTest#localNameFailureIsScopedToItsProbeAndDoesNotExposeTheAddress`，检查局域网提示范围和脱敏，无删除。按 API、类和方法去重，以 `methods.csv` 中状态 0 为通过、−4 为条件跳过。每个专项只取下列目标，另两项条件跳过。重复执行和补充仪器不计入总数。

| readerService | ReaderTaskServiceTest 目标方法 | 证据 |
|---|---|---|
| denied | `deniedPermissionStillPersistsAfterActivityDestruction` | 通知拒绝，系统销毁后对话保存 |
| granted | `cancellingAudioLeavesOtherChatRunningAndCompletionRestoresItsClip` | 通知授权，两视频任务隔离，完成后恢复原会话 |
| timeout | `systemTimeoutStopsDownloadAndService` | 通知授权，系统 5,000 ms 超时回调、下载中止和停服 |

各专项核对 `mAlwaysFinishActivities=true`、`always-finish`、`performDestroy`、前台启动时的 TOP 状态、通知权限及结束时服务和唤醒锁释放。增量构建曾在仪器包混入补充测试类。强制重建后核对最终原版 13 个测试类，主包和仪器包均无临时夹具。见 `final/contents.log`、`test-classes.txt`。

主机类型检查、TS 与注释检查、Chromium 和 Firefox 构建通过。Edge 冒烟 16/16，Firefox 17/17。两版扩展权限清单沿用原配置，产物和源码映射未引入 Android 或 Capacitor 源码。AMO 源码包 814 项，Android 路径 0 项，与旧包相比仅锁文件内容变化。web-ext 检查 0 错误、137 警告。见 `host/source.log`、`amo.log` 和两份 `*-smoke.log`。

首次 `pnpm test` 在 `tests/entry/offscreen-asr.test.ts` 失败 2 项，原因未确认。单跑 9/9，未改断言。最终提交限制 4 个 worker 后 633 文件、8,270 项通过，见 `host/vitest-7e74a2b3.log`。

## 受阻与跳过

- **两版真机受阻**　缺少 ARM64、16 KiB 页设备，未实测原生库加载、实体解码器、厂商省电与锁屏、不同输入法。模拟器销毁 Activity 和任务完成后重开进程，不能证明在途进程被杀后续传或 WebView 渲染进程冻结后的恢复。
- **两版外部条件受阻**　未接入 B 站客户端和获授权账号，无法确认真实分享或划词菜单、外部播放器落点、登录片单选片与登录态清除。未测真实 AI、搜索、转写服务的授权、质量或计费。
- **跳过**　未扩展至 API 35 及更早系统，未加入原生登录、凭据导入、续期、登录态字幕或 #205，未发布。

## 复跑

1. 按 [Android README](README.md) 构建并归档三包。以 `aapt dump badging`、`aapt dump permissions`、`apksigner verify --print-certs`（Debug）和 `zipalign -c -P 16 -v 4` 检查 APK，另查 QuickJS ELF 加载段。用 `adb shell pm path com.biliscript.android` 找到已装 APK，以 `sha256sum` 对照当轮本地主包。
2. 每轮只连一台无个人数据的 AVD，记录初始设置。先装旧包，在默认库写入上述数据，留存快照，强停，`adb install -r` 覆盖。冷启动后依次检查覆盖、片单清除、删历史和清缓存。
3. 独立首装时清除旧测试包，安装新包，走完引导。安装原版仪器包，执行 `adb shell am instrument -w -r com.biliscript.android.test/androidx.test.runner.AndroidJUnitRunner`，再按 README 跑三个专项。补充界面测试后恢复原版仪器包、通知权限及标志、软键盘、旋转、挖孔、活动销毁和超时设置。关停并保留 AVD，再切换系统。
4. 补充脚本与仪器源仅在本机。另建结果目录，覆盖用 `214/run.ps1` 选择 `final`。首装、手输与分段记录见 `217/REPLAY.md`。音频和上传见 `216/REPLAY.md`、`216-extra/REPLAY.md`，失败重试对照见 `216-extra/COMPARE.md`。网络见 `213/REPLAY.md`，实站遇到 412、风控或二次验证立即停止。
5. 仓库根运行 `pnpm typecheck`、`pnpm lint:ts`、`pnpm lint:comments`、`pnpm test --maxWorkers=4`、`pnpm build`、`pnpm build:firefox`、`pnpm harness:browser`、`pnpm smoke:firefox` 和 `pnpm dlx web-ext lint -s dist-firefox`。按 `scripts/build_release.py` 的 `build_source_zip` 生成源码包并比对条目与内容。
