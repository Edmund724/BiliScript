# Android 阅读器

需要 Node.js 22.18 或更高版本、PATH 上的 pnpm 12、JDK 17、Android SDK Platform 36。配置 `JAVA_HOME` 和 `ANDROID_HOME`。在仓库根目录运行以下 PowerShell 命令。

```powershell
pnpm install --frozen-lockfile
pnpm --dir apps/android build
Set-Location apps/android/android
.\gradlew.bat :app:assembleDebug :app:compileDebugAndroidTestKotlin
```

Gradle 的 `preBuild` 自动执行 `pnpm build`。仅构建 APK 时可省略单独的 pnpm 构建步骤。调试 APK 位于 `app/build/outputs/apk/debug/app-debug.apk`，包含 `arm64-v8a` 和 `x86_64`。

- QuickJS 使用 `tsconfig.json`，输出 `app/src/main/assets/biliscript-core.js`。
- Capacitor 使用 `tsconfig.webview.json`，从 `src/main.ts` 启动，页面和分块脚本写入 `app/src/main/assets/public/`。原生插件在 Activity 中注册，打包脚本直接生成 Capacitor 配置和空插件清单。
- `scripts/check-webview.mjs` 检查所有静态和动态导入，仅允许阅读器使用的核心工具和数据类型进入视图包，并检查页面和产物中的 `chrome` 引用。新增网络、AI 或 ASR 调用应由原生宿主执行。

凭据由本机 Android Keystore 密钥加密。SQLite 数据库不参与系统云备份或设备间迁移，同库的笔记和会话历史也仅保留在本机。

## 仪器测试

连接 Android 10（API 29）或更高版本的设备或模拟器，在 `apps/android/android` 下运行。默认使用固定 HTTP 响应，覆盖原生运行时、存储、重定向、公开字幕、章节和登录限制。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest
```

显式传入 `publicVideo` 可用真实 B 站短链检查稿件元信息和字幕列表。仅传入公开链接或 BV 号。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest '-Pandroid.testInstrumentationRunnerArguments.class=com.biliscript.android.ReaderHostTest#publicShortLink' '-Pandroid.testInstrumentationRunnerArguments.publicVideo=https://b23.tv/BV1mAam6tEL8'
```

短链解析只跟随 `b23.tv` 和 `bili2233.cn` 之间的 HTTPS 跳转。收到官方视频地址后，核心直接读取公开元信息接口，无需下载网页。普通 HTTP 请求仍按网络端口规则处理重定向。匿名访问使用站点下发的标识和 Cookie，公开视频可能需要登录才能读取字幕。

## ReaderHost

应用层持有 `ReaderHost(context)`。调用 `open(input)` 打开视频，使用返回事件的 `clipKey` 订阅 `subscribe(clipKey)`。切换视图时取消前台订阅，释放宿主时调用 `close()`。

- `state` 保存当前视频快照，`events` 分发事件。`subscribe` 先提供匹配的已有快照，再按 `clipKey` 接收更新。`ReaderEvent.json` 对齐[阅读器事件契约](../../packages/reader/src/host/contracts.ts)。
- `dispatch("loadSubtitles", args)` 接收 JSON 数组 `[clipKey, trackId?]`，返回序列化的 `ReaderSubtitles`。轨道下载地址留在 worker 内。原生模块通过 `register` 注册命令，通过 `publish` 发布增量事件。只有 `open` 可以设置当前视频快照。
- `snapshot.clip.subtitleFetchState` 为 `ready` 时可读取 `subtitleBody`。空轨为 `empty`，需要登录时 `noSubtitleReason` 为 `bili-login-required`。请求失败为 `error`，保留已有元信息和可解析的简介章节。
