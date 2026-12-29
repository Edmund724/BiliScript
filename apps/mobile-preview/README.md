# 移动端桌面预览

共享界面的桌面验收在 Windows x64 上执行，使用 JDK 21、Node.js 26、pnpm 12 和仓库的 Gradle 9.8.2 Wrapper。安装中文字体后再对照截图。[桌面构建](desktop.gradle)按 JDK 所在系统和架构选择 Compose Desktop，QuickJS 使用对应的本机库。Linux 和 macOS 支持 x64 或 ARM64，可按需运行预览。

在仓库根执行以下命令。Linux 和 macOS 将 `.\apps\ios\gradlew.bat` 替换为 `sh apps/ios/gradlew`。

```powershell
pnpm install --frozen-lockfile
.\apps\ios\gradlew.bat -p apps/mobile-preview desktopTest
.\apps\ios\gradlew.bat -p apps/mobile-preview previewReader
```

`desktopTest` 在无窗口环境回放，失败返回非零退出码。`previewReader` 打开交互窗口。首次解析依赖后可给 Gradle 加 `--offline`。测试和预览只读合成样本，由内存中的宿主提供 HTTP 响应和存储，使用独立的 JVM 用户目录，不访问正式书架。

## 回放范围

- [准备脚本](../../packages/mobile-core/scripts/prepare-replay.mjs)调用正式 worker 打包函数，把脚本和[双语样本](../../tests/fixtures/bilibili/bilingual-walkthrough/)写入本工程的 `sample/`。中文 197 条原始字幕生成 69 段，英文 188 条生成 51 段，中文搜索 AI 命中 20 段。
- [流式样本](../../tests/fixtures/mobile-replay/stream.json)的 `request` 固定问题、字幕轨、模型和接口。`response.cuts` 是 `response.sse` 按 UTF-8 编码后的绝对字节偏移。第一个切点位于四字节字符中间，第二个切点结束首个完整事件。QuickJS 和 JSVM 可分别对照 `expected.cancelled` 和 `expected.retry`。首个事件抵达后取消，在途的下一块等 HTTP 层收到取消再返回。重试必须得到完整应答。
- [JVM 和 Apple 共用的回放](../ios/src/commonTest/kotlin/com/biliscript/reader/WorkerReplay.kt)通过 `JsRuntimePort` 绑定同步与异步函数，核对字节所有权、计时器取消、异常传播与失败后再次执行。JVM 还验证阻塞读取时关闭、加载失败后重试和同一块内停止翻译。快速复测可运行 `.\apps\ios\gradlew.bat -p apps/mobile-preview desktopTest --tests '*WorkerReplayTest' --tests '*EngineTest.translationConsentStopAndAccountChanges*'`。
- [交互测试](src/desktopTest/kotlin/com/biliscript/reader/)覆盖首页、双栏与分轨草稿、普通对话重开、设置检索、Markdown 和登录引导。使用共享 Compose 控件，复用 [Reader 协调器](../ios/src/commonMain/kotlin/com/biliscript/reader/)和两个 [JVM 适配](../ios/src/desktopMain/kotlin/com/biliscript/reader/)。桌面工程不配置 Apple 原生目标。iOS 自己的 `desktopTest` 同时执行这些场景和宿主专属用例。

## 结果与对照

`WorkerReplayTest` 在两个独立的 QuickJS 环境执行[跨引擎回放](../../packages/mobile-core/src/replayMain/kotlin/com/biliscript/mobile/core/EngineReplay.kt)。`build/reports/engine-replay.txt` 保存视频和普通对话的两轮执行结果，供[鸿蒙设备回放](../harmony/README.md#本地模拟器)逐轮对照。

Windows x64 的迁移基线取自 `4438e6db1` 的 [iOS desktopTest](../ios/README.md#在-windows-上构建和复测)，共 382 例通过、0 例跳过。在同一提交、JDK 和字体环境下跑完独立预览后，执行 `.\apps\ios\gradlew.bat -p apps/ios desktopTest`。分别保存两个工程的 `build/reports/`，按 `replay.json` 的 `cases` 对照共享用例，iOS 专属用例单独统计。`untested` 只列本次 JVM 运行未覆盖的平台。失败详情见 `tests/desktopTest/index.html`。使用 `--tests` 时，清单只包含选中的用例，截图目录可能保留上次运行的文件。

| 共享场景 | 相对 `build/reports/` 的截图 | 对照内容 |
| --- | --- | --- |
| 首页 | `home-screenshots/grouped-390-flyme-light.png` | 链接输入、最近与收藏、分组条目 |
| 双栏 | `reader-screenshots/split-search.png` | 600 dp 时保留第 2 处命中、0:24 选段和草稿 |
| 设置 | `settings-screenshots/settings-600-flyme-light.png` | 左侧分区与右侧 130% 字号控件 |
| 普通对话 | `chat-screenshots/general-320-editorial-light.png` | 320 dp 输入栏、模型名和发送按钮 |
| Markdown | `markdown-screenshots/streamed-reply.png` | 时间链接、表格、代码块和任务列表 |

按 [Apple 验收](../ios/README.md#在-apple-silicon-mac-上验收)分别记录 KLIB 编译、Apple 框架链接、主应用与分享扩展打包、Kotlin/Native 测试、iPhone 和 iPad 模拟器及真机结果。模拟器的测试摘要、附件和日志与 JVM 报告分开保存。鸿蒙的 JSVM、系统接口和 HAP 运行结果按 [鸿蒙验收](../harmony/README.md)单独记录。
