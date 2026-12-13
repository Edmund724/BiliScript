# Android 阅读器

需要 Node.js 24 或更高版本、PATH 上的 pnpm 12、JDK 21、Android SDK Platform 37 和 Build Tools 36.0.0。配置 `JAVA_HOME` 和 `ANDROID_HOME`。在仓库根目录运行以下 PowerShell 命令。

```powershell
pnpm install --frozen-lockfile
pnpm --dir apps/android build
Set-Location apps/android/android
.\gradlew.bat :app:assembleDebug :app:assembleDebugAndroidTest :app:assembleRelease
```

Gradle Wrapper 9.8.2 使用 AGP 9.4.1 内置的 Kotlin 编译器。Java 和 Kotlin 均以 JVM 21 为目标。Gradle 直接从工作区加载 Capacitor Android 9.2.0，与 Core 同版，无需生成原生工程或同步插件。AppCompat 为 1.8.0，`compileSdk` 和 `targetSdk` 均为 37，`minSdk` 保持 29。

`preBuild` 自动执行 `pnpm build`。仅构建 APK 时可省略单独的 pnpm 构建步骤。版本来自仓库根 `package.json`。以下产物均位于 `app/build/outputs/apk/`。

- `debug/app-debug.apk` 和 `release/app-release-unsigned.apk` 均包含 `arm64-v8a` 和 `x86_64`。Release 默认未签名。
- `androidTest/debug/app-debug-androidTest.apk` 为原版仪器包。若曾临时加入其他测试源，移除后用 `.\gradlew.bat :app:assembleDebugAndroidTest --rerun-tasks --no-build-cache` 重建并核对测试类。

## 宿主与资源

- QuickJS 使用 `tsconfig.json`，输出 `app/src/main/assets/biliscript-core.js`。
- Capacitor 使用 `tsconfig.webview.json`，从 `src/main.ts` 启动，页面和分块脚本写入 `app/src/main/assets/public/`。原生插件在 Activity 中注册，打包脚本直接生成 Capacitor 配置和空插件清单。
- 普通手机上的主界面、分享与划词入口、官方片单均请求竖屏。`MainActivity` 和 `ShareActivity` 由原生层统一处理系统栏、挖孔和软键盘边距，`BiliLibraryActivity` 独立处理。Capacitor System Bars 的 `insetsHandling` 设为 `disable`，`style` 设为 `DARK`，深色系统栏使用浅色图标。
- `scripts/check-webview.mjs` 检查所有静态和动态导入，仅允许阅读器使用的核心工具和数据类型进入视图包，并检查页面和产物中的 `chrome` 引用。新增网络、AI 或 ASR 调用应由原生宿主执行。

凭据由本机 Android Keystore 密钥加密。SQLite 数据库不参与系统云备份或设备间迁移，同库的笔记和会话历史也仅保留在本机。

## 升级到目标 API 37

用相同应用 ID 和签名覆盖安装，保留原数据库、Keystore 别名及片单网页目录。升级期间不要卸载或清除应用数据。清理派生缓存会移除历史、字幕、译文和概览，重新打开同一视频及分 P 可取回笔记和会话。

Android 17 可能限制局域网访问。当前应用未申请 `ACCESS_LOCAL_NETWORK`。自定义 AI、搜索、语音转写或模型列表服务使用局域网地址时，若建连超时或 `.local` 解析失败，请核对服务地址和网络，或在平台设置中改用可信的公网 HTTPS 地址。超时本身无法判定系统是否拦截了请求。

## 设备验证

**Android 17（API 37）用于日常开发和完整验收。** 已合入的功能用当前集成版本统一回归，后续功能在同一环境验收。完整验收包括以下三部分。

- 运行全套仪器测试，覆盖原生运行时、存储、网络、音频解码、转写和流式对话。
- 单独运行前台服务与通知专项，验证拒绝通知权限、Activity 销毁后保存、并发取消、通知回跳和 `dataSync` 超时停服。
- 在普通手机上检查首次引导、字幕阅读、分享与划词返回、分 P 跳播、旋转设备后保持竖屏、软键盘与草稿恢复。涉及 B 站客户端、登录态或系统分享目标的功能，使用具备对应条件的设备验收。

最小宽度至少 600 dp 的大屏上，系统可能忽略应用的方向请求。本次竖屏验收限普通手机，详见 [Android 17 目标行为变化](https://developer.android.com/about/versions/17/behavior-changes-17)。

**Android 16（API 36）用于兼容性验证。** 日常用同一 APK 抽查启动、WebView 阅读、分享返回和后台任务。更早版本不纳入常规验收，遇到具体问题再评估。

本次迁移在两版系统分别验证全新安装和同签名覆盖安装，详见 [API 37 迁移回归与复跑步骤](regression-api37.md)和[迁移前回归档案](regression-2026-12-13.md)。

本机只按需保留 Android 17 和 16 的系统镜像和虚拟设备（AVD），每个版本最多一份镜像、一台 AVD。创建前用 `android emulator list` 和 `android sdk list` 核对已有资源。各任务和 worktree 复用同一套设备，串行运行设备测试。

### B 站账号与网络

- 日常回归使用模拟器和固定 HTTP 响应。真机先在未登录状态下验证公开链接、分享、选片入口和应用生命周期。
- 仅在验收确实依赖登录态时，手动使用符合平台规则的独立测试账号。不要使用日常主账号。片单网页的登录态仅在该网页内生效，测试后点「退出并清除」清理本机网页数据。
- 遇到 HTTP 412、站点风控提示或二次验证时，停止当前在线测试。不要切换网络重试、自动反复登录或续期，也不要批量拉取数据。重复验证使用固定响应。

### 仪器测试

仅连接本次验证的设备或模拟器，在 `apps/android/android` 下运行。默认使用固定 HTTP 响应。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest
```

以下命令仅验证音频解码和云端转写。测试在 OkHttp 层拦截请求并返回固定响应，无需密钥，不产生转写费用。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest '-Pandroid.testInstrumentationRunnerArguments.class=com.biliscript.android.NativeAudioTest,com.biliscript.android.AsrTaskTest'
```

`NativeAudioTest` 通过系统解码器读取 44.1 和 48 kHz 双声道 AAC，核对混音、抗混叠和 16 kHz 单声道 PCM 帧数。`AsrTaskTest` 使用 601.6 秒音轨验证腾讯云极速版的服务端时间戳和 OpenRouter 的客户端 VAD 时间轴，另用短音轨验证 Groq 的 multipart 上传。测试还检查 WAV 格式和请求体大小、字幕预览和重读、取消与失败后的缓存清理。

显式传入 `publicVideo` 可用真实 B 站短链检查稿件元信息和字幕列表。仅传入公开链接或 BV 号。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest '-Pandroid.testInstrumentationRunnerArguments.class=com.biliscript.android.ReaderHostTest#publicShortLink' '-Pandroid.testInstrumentationRunnerArguments.publicVideo=https://b23.tv/BV1mAam6tEL8'
```

短链解析只跟随 `b23.tv` 和 `bili2233.cn` 之间的 HTTPS 跳转。收到官方视频地址后，核心直接读取公开元信息接口，无需下载网页。普通 HTTP 请求仍按网络端口规则处理重定向。匿名访问使用站点下发的标识和 Cookie，公开视频可能需要登录才能读取字幕。

### 前台服务与通知

默认仪器测试未传入 `readerService`，会跳过以下三种场景。将 `adb` 加入 PATH，一次仅连接一台专用测试模拟器。以下命令会更改调试应用的通知权限，测试前记下原授权状态，全部完成后恢复。

`ReaderTaskServiceTest` 让原生插件和 WebView 共用接入独立数据库、固定 HTTP 响应的 `ReaderHost`。未授权时验证 Activity 销毁后对话仍能保存。授权后并行执行两个视频的任务，通过通知的 `PendingIntent` 取消音轨下载，核对文件清理、对话续写和停服。打开完成通知后，测试读取 WebView 中的视频标题和当前对话页的完整回答。

默认由测试结束 Activity。要验证系统自动销毁，在开发者选项中打开“不保留活动”，确认 `adb shell dumpsys activity processes | Select-String mAlwaysFinishActivities` 显示 `true`。此时测试将应用移至后台，等系统销毁 Activity 后再发送后续回答。仅用 `adb shell settings put global always_finish_activities 1` 写入设置时，需重启模拟器并确认开关生效。验证后恢复原设置。

```powershell
.\gradlew.bat :app:assembleDebug :app:assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
$app = "com.biliscript.android"
$runner = "$app.test/androidx.test.runner.AndroidJUnitRunner"
$test = "$app.ReaderTaskServiceTest"
adb shell pm revoke $app android.permission.POST_NOTIFICATIONS
adb shell am instrument -w -e class $test -e readerService denied $runner
adb shell pm grant $app android.permission.POST_NOTIFICATIONS
adb shell am instrument -w -e class $test -e readerService granted $runner
```

保持通知已授权，临时缩短系统的 `dataSync` 超时，验证 `Service.onTimeout()` 中断请求并停服。此设置对整台模拟器生效。

```powershell
$key = "data_sync_fgs_timeout_duration"
$previous = (adb shell device_config get activity_manager $key).Trim()
try {
    adb shell device_config put activity_manager $key 5000
    adb shell am instrument -w -e class $test -e readerService timeout $runner
} finally {
    if ($previous -eq "null") { adb shell device_config delete activity_manager $key }
    else { adb shell device_config put activity_manager $key $previous }
}
```

## ReaderHost

`ReaderApplication` 持有 `ReaderHost`。调用 `open(input)` 打开视频，使用返回事件的 `clipKey` 订阅 `subscribe(clipKey)`。切换视图时取消前台订阅，释放宿主时调用 `close()`。转写、概览和对话仅在界面可见时启动，最后一项任务结束即停止前台服务。

- `state` 保存当前视频快照，`events` 分发事件。`subscribe` 先提供匹配的已有快照，再按 `clipKey` 接收更新。`ReaderEvent.json` 对齐[阅读器事件契约](../../packages/reader/src/host/contracts.ts)。
- `dispatch("loadSubtitles", args)` 接收 JSON 数组 `[clipKey, trackId?]`，返回序列化的 `ReaderSubtitles`。轨道下载地址留在 worker 内。原生模块通过 `register` 注册命令，通过 `publish` 发布增量事件。只有 `open` 可以设置当前视频快照。
- `snapshot.clip.subtitleFetchState` 为 `ready` 时可读取 `subtitleBody`。空轨为 `empty`，需要登录时 `noSubtitleReason` 为 `bili-login-required`。请求失败为 `error`，保留已有元信息和可解析的简介章节。
- 字幕接口明确返回空列表、视频可完整访问且没有缓存成稿时，调用 `dispatch("startTask", args)` 启动云端转写。参数形如 `[{"kind":"asr","clipKey":"…","requestId":"…","providerId":"…","language":"zh"}]`。`providerId` 和 `language` 可省略，默认读取当前配置。
- `snapshot.activeTasks` 列出进行中的任务。`progress` 事件的 `preview.islands` 提供已转写的字幕片段。`asr-ready` 表示成稿已保存，可调用 `loadSubtitles(clipKey, "asr")` 重读。调用 `dispatch("cancelTask", args)` 时传入 `[{"clipKey":"…","requestId":"…"}]`，两个标识都匹配才能取消。取消和失败分别发送 `cancelled` 和 `failed`。
- 同一阅读页重试语音转写时，仅清除上一次转写错误。其他任务当前显示的错误会保留，即使提示文字相同。旧请求迟到的失败事件按 `requestId` 过滤。
