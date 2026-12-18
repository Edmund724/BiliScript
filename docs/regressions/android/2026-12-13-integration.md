# BiliScript Android 17 / 16 集成回归

2026-12-13，Windows 本地 `main`。起点 `07f06c2f`，修复 `d302cc6b`。按 [#199](https://github.com/Edmund724/BiliScript/issues/199) 和子议题正文、结项评论、实际提交核定范围。#200、#201 随集成路径覆盖，#205 完全排除。

**使用判断**　Android 17 可作为现有功能的主要开发与模拟器回归环境，Android 16 在本次配置下兼容。个人日常主力使用仍需真机和实际账号、服务验证。需要登录才能取得的字幕仍无法在伴读中读取。

| 项目 | Android 17 | Android 16 |
|---|---|---|
| AVD / API | medium_phone_37 / 37 | medium_phone / 36 |
| Google Play x86_64 镜像构建 | CE2A.260420.051.A2 | BE2A.250530.026.D1 |
| WebView | 145.0.7632.218 | 133.0.6943.137 |
| 仓库默认仪器测试 | 59 通过、3 条件跳过，90.856 s | 59 通过、3 条件跳过，78.368 s |
| denied / granted / timeout | 各命中 1 项，均通过 | 各命中 1 项，均通过 |
| 匿名公网短链 / 补充固定响应 | 1 / 4 通过 | 1 / 4 通过 |

两台均为 1080 × 2400、420 dpi、4 KiB 内存页，串行运行。主包 2.9.0 Debug，min/target/compile 为 29/35/36。安装后分别对设备 `base.apk` 求 SHA-256，与本地 `app-debug.apk` 一致。

```text
b43935d08e4d1a65b543baff03be5a166cc05512ef4ad1381a13846b639c3798
```

**计数口径**　每版仓库 62 个不同方法均执行成功。AndroidJUnitRunner 在默认运行中会把 3 个假设不满足的方法也计入 OK。按原始状态码 0 和 −4 区分，三个专项各自另有 2 个非目标跳过。公网短链复用已有方法，补充检查单列。流程截图、主机测试和重复执行不叠加到 62 项。

## 验收矩阵

序号中的小数点后数字对应 Issue 验收条件的顺序。通过仅指表内列出的取证范围。除明确标为公网的场景，服务端使用固定响应。界面操作使用 Android CLI 读取布局，用 adb 触摸、侧滑、输入和点击通知。测试侧将隔离 SQLite 库、固定 OkHttp 响应接到实际 ReaderHost，保留 QuickJS、WebView、Keystore、系统编解码器与服务。宿主命令、系统 Intent 和真实跨应用菜单分别标明。

本机工件在仓库根目录 `.scratch/android-07f06c2f/`。下表类名对应各版本 `tests.csv` 和 `default.log`，文件前缀对应 `37/`、`36/` 下的 PNG、布局 JSON、测量记录或同名日志。主机日志放在工件根目录。

| 条件 | 功能 | Android 17 | Android 16 | 证据与覆盖范围 |
|---|---|---|---|---|
| [#202.1](https://github.com/Edmund724/BiliScript/issues/202) | Gradle、双 ABI、WebView 依赖检查和桌面隔离 | 通过 | 通过 | final-build.log、chromium.log、firefox.log、source.log。AMO 源码包 814 项，Android 路径 0 项 |
| [#202.2](https://github.com/Edmund724/BiliScript/issues/202) | QuickJS 串行调度、URL、UTF-8、分词、摘要、HMAC、流、取消 | 通过 | 通过 | CoreRuntimeTest 8 项、HttpPortTest 3 项 |
| [#202.3](https://github.com/Edmund724/BiliScript/issues/202) | 凭据清洗、Keystore 加密、重开解密、密文异常、偏好隔离 | 通过 | 通过 | NativeStorageTest、MobileSettingsTest，使用测试数据 |
| [#202.3](https://github.com/Edmund724/BiliScript/issues/202) | 100 MiB 预算、顺序淘汰、分 P 锁、只读不刷新、统计和清理 | 通过 | 通过 | NativeStorageTest、HomeHistoryTest。预算按记录字节数构造，另有 3 MiB 实际资产 |
| [#202.4](https://github.com/Edmund724/BiliScript/issues/202) | IPv4 优先、IPv6 保留、代理解析失败回退、412 不重试、逐跳隔离及脱敏 | 通过 | 通过 | HttpNetworkTest 5 项、HttpPortTest。代理及异常由固定传输条件触发 |
| [#202.4](https://github.com/Edmund724/BiliScript/issues/202) | 双域短链、BV、av、分 P、番剧和课堂、元信息、章节、字幕、错误快照 | 通过 | 通过 | ReaderHostTest 12 项，固定响应。见 season、course、second、rejected |
| [#202.4](https://github.com/Edmund724/BiliScript/issues/202) | 真实匿名 b23.tv 短链 | 通过 | 通过 | public.log。断言标题、cid、BV 和字幕状态为 ready 或 empty，不证明有正文 |
| [#203.1–3](https://github.com/Edmund724/BiliScript/issues/203) | 客户端授权、独立授权回传、手动凭据、登录态字幕、续期 | 跳过 | 跳过 | 未实现的原生账号链路，不计失败 |
| [#203.4](https://github.com/Edmund724/BiliScript/issues/203) | 首页输入、主动粘贴、无推荐流 | 通过 | 通过 | home、reader、cold、reopened。测试剪贴板由夹具写入 |
| [#203.4](https://github.com/Edmund724/BiliScript/issues/203) | 历史筛选、重入、单条删除、资产保留 | 通过 | 通过 | filtered、historyOpen、preserved、deleted、savedNote、savedChat 和 HomeHistoryTest |
| [#203.4](https://github.com/Edmund724/BiliScript/issues/203) | 稍后再看、收藏与订阅、独立网页进程、关闭、退出并清除 | 通过 | 通过 | watchlater、space、confirmLib、library.log、afterLibrary。真实匿名网页 |
| [#203.4](https://github.com/Edmund724/BiliScript/issues/203) | 官方页面、选片手势、只返回 BV/av、拒绝无效链接 | 通过 | 通过 | BiliLibraryTest，固定 URI 与手势标记，不含实际账号选片 |
| [#203.4](https://github.com/Edmund724/BiliScript/issues/203) | 真实账号片单中点选、清除已有登录态 | 受阻 | 受阻 | 无获授权的测试账号。匿名页面的退出流程不能证明登录态已清除 |
| [#204.1](https://github.com/Edmund724/BiliScript/issues/204) | 转写门禁、30216 优选、403 和截断后换源、活跃锁 | 通过 | 通过 | AsrTaskTest、NativeAudioTest。固定音轨和 CDN 响应 |
| [#204.2](https://github.com/Edmund724/BiliScript/issues/204) | 44.1/48 kHz 双声道 AAC 解码、混音、抗混叠和 16 kHz 单声道 WAV | 通过 | 通过 | NativeAudioTest 的帧数、频谱及 AsrTaskTest 的 16 位 WAV 头断言 |
| [#204.3](https://github.com/Edmund724/BiliScript/issues/204) | 601.6 秒腾讯云时间戳、OpenRouter VAD、Groq 短音轨、请求大小、预览及成稿重读 | 通过 | 通过 | AsrTaskTest，腾讯云 5 MiB、Groq 25 MiB 模拟限额，时间轴和预览计数断言 |
| [#204.3](https://github.com/Edmund724/BiliScript/issues/204) | 下载、上传中止，失败清理，重试及后台成稿回跳 | 通过 | 通过 | AsrTaskTest、audioCancel、audioDone、transcript、audioIdle.service |
| [#204.3](https://github.com/Edmund724/BiliScript/issues/204) | 真实付费云端、真实 CDN 连续断流与实体设备硬解 | 受阻 | 受阻 | 未使用凭据、未产生付费调用。仅模拟器系统编解码器和固定服务 |
| [#206.1](https://github.com/Edmund724/BiliScript/issues/206) | Capacitor 纯视图、按帧合并、解绑、重订阅 | 通过 | 通过 | 构建检查 2,278 个模块和 113 个产物，ReaderHostTest、ReaderFrames 40 ms 调度、jump |
| [#206.2](https://github.com/Edmund724/BiliScript/issues/206) | 三步引导、上一步与跳过、零密钥、章节定位和分 P | 通过 | 通过 | onboard、models、shareguide、prev、chapters、located、second |
| [#206.3](https://github.com/Edmund724/BiliScript/issues/206) | 原文检索、切轨、Index-Translate 双语、无密钥引导 | 通过 | 通过 | english、searched、bilingual、historyOpen、nokey、setup。翻译为固定 SSE |
| [#206.3](https://github.com/Edmund724/BiliScript/issues/206) | 字幕受限、加载失败和无字幕的区分 | 通过 | 通过 | loginFixed、errorFixed、eligible，基线误报已修复。充电专属另见 green.log |
| [#206.3](https://github.com/Edmund724/BiliScript/issues/206) | 真实公开字幕正文与在线翻译质量 | 受阻 | 受阻 | 公网短链测试不要求非空正文，未取得可核验的真实字幕样本。翻译只验证固定响应 |
| [#206.4](https://github.com/Edmund724/BiliScript/issues/206) | 四主题、竖屏安全区、可见控件热区与缓存 | 通过 | 通过 | prefs、light、paper、dark、controls.csv、cache、cleared。只涵盖采样页面 |
| [#206.4](https://github.com/Edmund724/BiliScript/issues/206) | 进程重开后主题、历史、字幕和译文 | 通过 | 通过 | cold、reopened、ReaderHostTest。重开测试进程并复用同一隔离库 |
| [#207.1](https://github.com/Edmund724/BiliScript/issues/207) | 文案短链 SEND、划词 PROCESS_TEXT、不同视频类型 | 通过 | 通过 | send、process、season、course、BiliActionsTest，系统 Intent 注入 |
| [#207.2](https://github.com/Edmund724/BiliScript/issues/207) | 桌面侧滑回首页、外部侧滑回来源、分享分 P 重建 | 通过 | 通过 | homeagain、sendBack、processBack、nav.txt。分 P 重建另有主机 android-launch 用例 |
| [#207.3](https://github.com/Edmund724/BiliScript/issues/207) | 页码减一、毫秒、番剧/课堂 ep、无客户端降级、时间链接操作 | 通过 | 通过 | BiliActionsTest、fallback、cue、copied。复制操作经界面触发，未读取私人剪贴板 |
| [#207.3](https://github.com/Edmund724/BiliScript/issues/207) | B 站分享菜单、外部真实选区菜单和三版客户端实际起播 | 受阻 | 受阻 | 无对应客户端。Intent 及 URI 断言无法证明外部播放器落点 |
| [#208.1](https://github.com/Edmund724/BiliScript/issues/208) | 配置导入、密钥重开、模型列表、AI/ASR/搜索连通和无站点 Cookie | 通过 | 通过 | MobileSettingsTest、probe.log，三类固定 POST |
| [#208.2](https://github.com/Edmund724/BiliScript/issues/208) | 概览、章节、金句缓存、长文接力与检索 | 通过 | 通过 | generated、ReaderGenerationsTest 验证概览和缓存。长文接力与检索仅主机测试，见 context.log、green.log |
| [#208.2](https://github.com/Edmund724/BiliScript/issues/208) | 多轮 SSE、思考、公式、图表、追加笔记与恢复 | 通过 | 通过 | answer、follow、note、savedChat、chat.log。请求含上一轮内容，KaTeX/Mermaid 各 1 |
| [#208.2](https://github.com/Edmund724/BiliScript/issues/208) | 真实模型、联网搜索、弹幕和热评的端到端效果 | 受阻 | 受阻 | 缺少授权服务。社区上下文开关和数据路径另按源码与主机测试核对 |
| [#208.3](https://github.com/Edmund724/BiliScript/issues/208) | 对话停止、概览取消、底层中止与部分回答保存 | 通过 | 通过 | streaming、stopped、chat.log、beforeCancel/afterCancel.service、probe.log。概览取消通过宿主命令 |
| [#208.4](https://github.com/Edmund724/BiliScript/issues/208) | 软键盘升降、消息与导航、跨应用恢复未发送草稿 | 通过 | 通过 | imehello、imefollowup、draft、switched.top、draftBack、controls.csv |
| [#209.1](https://github.com/Edmund724/BiliScript/issues/209) | 拒绝通知、系统销毁 Activity 后继续保存 | 通过 | 通过 | denied.log、denied.state。系统选项和进程状态双重核对 |
| [#209.1](https://github.com/Edmund724/BiliScript/issues/209) | dataSync 超时取消并停服 | 通过 | 通过 | timeout.log、timeout.state。临时 5,000 ms，核对系统回调、取消和无残留 |
| [#209.2](https://github.com/Edmund724/BiliScript/issues/209) | 授权、进度通知、点击取消、完成回跳、恢复指定会话 | 通过 | 通过 | granted.log、progress、complete、jump、audioCancel、audioDone |
| [#209.3](https://github.com/Edmund724/BiliScript/issues/209) | 双任务隔离、跨视频分享、回到 A、空闲停服 | 通过 | 通过 | granted.log、crossPending、crossB、crossReturn、crossActive/crossIdle.service |
| [#209.3](https://github.com/Edmund724/BiliScript/issues/209) | 音轨下载 A 与对话 B 并行，取消 A、B 完成后恢复 | 通过 | 通过 | ReaderTaskServiceTest.cancellingAudioLeavesOtherChatRunningAndCompletionRestoresItsClip。并行用例由仪器驱动 |
| [#209.1–3](https://github.com/Edmund724/BiliScript/issues/209) | 真实 B 站切换、厂商省电、强制冻结 WebView 和长时间后台 | 受阻 | 受阻 | 无真机。系统销毁 Activity 与强制冻结渲染进程是不同场景 |

## 实测记录

- 两版各 41 行，34 行在标明范围内通过，6 行受阻，1 行跳过，复验后无失败行。每版另用 `verify.mjs` 复核 87 个证据点，含包哈希、布局文字、取消事件、任务状态、设置恢复。构建与主机测试为共用证据。
- 取证顺序为三步引导、粘贴短链、双语和切轨、章节与分 P、历史筛选、外部分享、退出重开、生成概览和多轮追问、保存笔记、停止与切后台、通知回跳、片单进程、清缓存和删除历史、重开检查用户资产。独立长音轨场景从进度通知取消后重新发起，切回桌面，完成通知返回 12 段字幕。跨视频场景在 A 对话生成时分享课堂 B，再点 A 的通知，B 无 A 回答，A 无 B 课堂标题。
- 两版各采样 61 个界面状态，Android 17 / 16 分别记录 920 / 922 个有尺寸的控件实例，未见宽高小于 44 CSS px 或文档横向溢出。引导第二步“下一步”底部在初始视口下方 7 / 6 px，页面可滚动，点击成功。键盘弹出后视口高度分别从 866 / 867 降到 554 px，发送按钮底边在 541 / 542 px。见 `models`、`chat`、`imehello`、`imefollowup` 与 `controls.csv`。
- 在后台转写完成前用 `dumpsys meminfo` 取样，主进程 TOTAL PSS 分别为 139,648–149,296 KiB（35 次）、148,788–159,952 KiB（40 次）。见 `audio-memory.txt`。样本未显示持续激增。未单独追踪 QuickJS 分配或做长时间泄漏检测。音频字节留在原生处理路径的判断来自源码与桥接数据类型，没有独立抓取 WebView 堆。
- Android 16 首轮音频界面操作时 AVD 离线，见 `36/audio-disconnected.log`。重启同一 AVD 后重跑音频和跨视频流程，`audio.log`、`cross.log` 均成功。未确定首次离线原因。Android 17 首次引导以修复后 `finalIntro.log` 为准，`intro.log` 为基线。
- Android 17 初始状态见 `37/baseline/env.txt`，`37/env.txt` 为复验中间状态。Android 16 见 `36/env.txt`。两版结束时 `restore.txt` 显示硬键盘显示 IME 为 0、不保留活动和服务时限为 null，通知未授权，无前台服务残留。恢复仓库原版仪器包，保留应用调试包。测试剪贴板使用公开短链。两台 AVD 已关停，各留一份镜像和一个 AVD，见 `devices.txt`。

## #203 的实际边界

- `bec09b35` 接入主动粘贴与本地历史，`home.ts`、`home-history.ts` 和 `core-worker/history.ts` 负责导航、筛选、回看与删除。浏览不更新 LRU。历史索引与概览保存在缓存，笔记与对话保存在 user-asset。清缓存使历史列表变空，再输入同一视频可取回笔记和对话，单条删除后同样验证。
- `8336892b`、`75dce239`、`0c3b072b` 接入独立选片进程及退出逻辑。`BiliLibraryActivity` 使用 `:bili_auth` 进程和独立 WebView 目录。稍后再看和个人空间由 B 站网页提供，主进程只接收用户点选的公开编号。关闭与清除后复查进程及主界面。网页登录仅对该网页有效。
- 原生二维码或扫码授权、网页登录结果写回原生凭据、手动导入登录凭据、原生登录态字幕、自动续期和原生个人片单分页检索均未纳入成功或失败计数。未实现部分没有新增代码。

## 缺陷与复验

基线在 Android 17 上打开固定 P2 以及 `av43`。前者为需要登录，后者为字幕接口拒绝。两者都显示“当前视频无字幕”。见 `37/baseline/second.png`、`37/baseline/rejected.png`、`red.log`。

`public-reader.ts` 原本已区分访问限制和加载失败。`subtitle-panel.ts` 只按字幕列表长度渲染空状态，丢失上游原因。`d302cc6b` 改为优先展示登录、充电专属或加载失败原因，真实空轨保留原提示。未改变授权、网络请求或转写门禁。两版分别核对 `loginFixed`、`errorFixed`、`eligible`，充电专属分支另由主机测试覆盖。回归用例见 `tests/reader/android-launch.test.ts`。后续排查空列表需同时核对宿主状态和实际显示。

## 证据边界与复跑

- 从工件目录阅读 `REPLAY.md`。保留原版 APK、测试 APK、补充测试源文件、Gradle init 脚本、操作脚本、逐方法 CSV、设备状态、截图与原始仪器日志。两版没有复用彼此的通过记录。执行 `node verify.mjs 37 36` 可重查已采集的证据，结果在各自的 `checks.tsv`。界面采样不能证明每一帧都无闪烁。
- 主机检查另计。Android 相关 21 项、AI 上下文与检索 130 项、AMO 边界 3 项通过，见 `green.log`、`context.log`、`amo.log`。类型检查、TypeScript 规范和注释检查通过。未发布、推送或修改远端议题。
- 模拟器未登录个人账号，未调用付费服务。外部返回以系统设置作为来源应用，测试注入 ACTION_SEND 与 ACTION_PROCESS_TEXT。后台测试使用系统销毁 Activity、切应用、通知回跳及进程重开。应用进程被强杀后的在途任务续传不在已证实能力内。

## SDK 与真机建议

保留 `minSdk 29 / targetSdk 35 / compileSdk 36`。本次只证明该目标版本在 API 37 与 36 系统的运行结果。工程使用 AGP 8.13.2，[AGP 8.13 支持至 API 36.1](https://developer.android.com/build/releases/agp-8-13-0-release-notes)，[API 37.0 最低要求 AGP 9.1.1](https://developer.android.com/studio/releases#api-level-support)。没有发现必须立即升级才能解决的系统兼容缺陷。

若计划迁移，先单独验证 target 36 的[预测性返回与全面屏行为](https://developer.android.com/about/versions/16/behavior-changes-16)，再评估 AGP、Gradle、Kotlin 和 Capacitor 组合后升 compile 37。target 37 需复测[本地网络访问限制](https://developer.android.com/about/versions/17/behavior-changes-17)，尤其是自定义局域网服务地址。此次未增加权限。

两个 ABI 的 QuickJS 库通过 APK 对齐检查，ELF 各 LOAD 段对齐值均为 16,384，见 `zipalign.log` 和 `elf.txt`。按 [Android 16 KiB 页面检查方法](https://developer.android.com/guide/practices/page-sizes)，仍需在对应页大小的设备上运行。

真机重点补测 ARM64 与 16 KiB 内存页的 QuickJS 加载、不同输入法与边缘手势、真实音轨和厂商解码器、锁屏省电与进程回收、B 站三种客户端的分享和分 P 起播。账号与收费服务另用获授权测试环境验证。
