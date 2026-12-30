# Monorepo 拓扑与移动端宿主架构

## Workspace 拓扑边界

仓库采用 pnpm workspace 管理多宿主应用与跨端共享包，按「宿主应用壳（`apps/*`）」与「可复用核心/视图包（`packages/*`）」两层组织，根目录不设 `src/`：

- **`apps/extension`（`@biliscript/extension`）**：桌面浏览器扩展宿主（Chromium / Firefox）。内部按职责拆分 `public/`（清单、HTML 壳页、图标、本地化消息、引导图与主题防闪烁脚本）、`src/`（TS 与 CSS 源码）及 `chrome-types.d.ts`（扩展全局类型声明）。构建产物仍统一输出至根 `dist/` 与 `dist-firefox/`，运行时相对路径保持不变。
- **`packages/core`（`@biliscript/core`）**：无头、无 DOM、无宿主 API 的纯 TypeScript 核心领域包，承载跨端共享的协议、字幕、AI/ASR 编排、原生互动组件数据解析与 Anki 导出、设置合并、LRU 缓存算法与显式宿主端口契约。
- **`packages/reader`（`@biliscript/reader`）**：跨端阅读器视图组件、Markdown 与富媒体渲染器（KaTeX MathML、Mermaid、SVG 清洗、原生微件渲染）、交互原语及桌面扩展共享样式。仅通过细粒度子路径（`./ui/*`、`./views/*`、`./chat/*`、`./notes/*`、`./subtitle/*`、`./state/*`、`./shared/*`、`./styles/*`）暴露模块，不设顶层 `"."` 入口，不承载独立整页 DOM 挂载层或宿主壳契约。
- **`apps/android`（`@biliscript/android`）**：Android 原生宿主。界面由 Kotlin + Jetpack Compose 驱动，Gradle 工程与原生源码位于 `native/`，`scripts/` 调用 [`packages/mobile-core`](../../packages/mobile-core/) 生成 QuickJS 核心包 `assets/biliscript-core.js`。
- [`packages/mobile-core`](../../packages/mobile-core/) 保存移动端非界面核心，无 `package.json` 与独立 Gradle 工程。`src/core-worker/` 承载 TypeScript worker。桌面、iOS 和鸿蒙用 `buildReplayWorker` 生成回放 worker。Android、iOS 和鸿蒙用 `prepareSettingsAssets` 按各自入口准备索引和资源。依赖与版本检查由各宿主构建及分发流程执行。
- 各宿主通过 Gradle 源集编译 `mobile-core/src/commonMain/kotlin`。个人库、历史页、弹幕分组和富媒体 JSON 只依赖纯数据模型与 Kotlin 序列化库；`mobile/reader/` 同时公开 `VideoArchive` 跨端契约（`ReadingArchive`、`TranslationArchive`、`TranscriptionChunks`、`GeneralChatArchive`、`VideoConversationArchive` 与 `LibraryItem`）、共享阅读流程 `ReadingFlow`、`TranslationCacheStore` 与纯 Kotlin `Sha256`。界面负责状态记忆、标签、颜色和字号转换。Android 仪器测试、iOS 原生测试、JVM 和鸿蒙样本共用 [协议样本](../../packages/mobile-core/src/protocolTest/kotlin/com/biliscript/mobile/core/ProtocolReplay.kt)，iOS、桌面预览和鸿蒙共用 [阅读流程回放](../../packages/mobile-core/src/replayMain/kotlin/com/biliscript/mobile/core/ReadingFlowReplay.kt)。CPF 的序列化库与编译插件只在鸿蒙工程解析。
- [`packages/mobile-ui`](../../packages/mobile-ui/) 保存共享 Compose 源码。每个宿主从自己的 Gradle 工程引入 `commonMain`，按目标添加 `materialMain`、`richMediaMain`、`skiaMain` 或 `sampleMain`。插件、编译器和原生依赖在各宿主内解析。
- [`apps/ios`](../../apps/ios/) 用 SwiftUI 和 UIKit 承载 `ComposeUIViewController`。主应用和分享扩展使用共享组件，通过 QuickJS 调用与 Android 同源的 TypeScript worker。Windows 的 JVM 回归与 Apple 目标共用离线测试数据和流式回放。
- [`apps/mobile-preview`](../../apps/mobile-preview/) 提供独立的 JVM 预览和回放测试。它与 iOS 的桌面目标共用 Compose 界面、QuickJS、阅读器协调器和离线数据，单独解析当前桌面平台的依赖。
- [`apps/harmony`](../../apps/harmony/) 用 ArkUI 与 N-API 承载共享 Compose 界面。`ReadingController` 在阅读线程上通过 `ReadingFlow` 协调分 P、字幕轨和阅读位置。[JSVM 适配器](../../apps/harmony/src/ohosMain/kotlin/com/biliscript/harmony/JsvmRuntime.kt)实现 `JsRuntimePort`，worker 通过宿主 RCP 匿名读取 B 站公开字幕。`ArkVideoArchive` 将正式书架保存到 `library.db`。离线样本只读包内字幕，固定响应的阅读回放使用独立的 `reader-replay.db`。JSVM 与 JVM QuickJS 共用[会话回放](../../packages/mobile-core/src/replayMain/kotlin/com/biliscript/mobile/core/EngineReplay.kt)和 worker 入口。CPF 编译器与依赖仅在鸿蒙工程解析。
- **独立分发**：`packages/dsh-plugin`、`agent-bridge/` 与 `skills/biliscript/` 保留独立分发契约。AMO 源码包仅收录扩展与所需的共享包，沿用根锁文件。Android 工作区仅依赖 `@biliscript/core`，原生依赖统一由 Gradle 管理。

## 宿主维护优先级与同步边界

- **主力宿主**：桌面扩展（`apps/extension`）与 Android（`apps/android`）为一等宿主。新功能、跨端契约演进、日常验收与发版以两端为准，Android 正式界面继续作为移动端设计基准。
- **低优先级宿主**：iOS（`apps/ios`）与鸿蒙（`apps/harmony`）按低优先级维护，仅在显式安排同步或直接改动对应目录时跟进适配与验收，允许阶段性落后于主线。改动 `packages/core`、`packages/mobile-core` 或 `packages/mobile-ui` 时，不要求同步完成 iOS 与鸿蒙宿主接入，也不以两端的构建或设备验收阻塞主线合入与发版。
- **保留底线**：核心编译隔离边界不变（`@biliscript/core` 仍严禁引入 DOM、浏览器扩展 API 或宿主全局对象），移动端宿主与共享包仍严禁进入扩展构建依赖图或 AMO 源码归档；根版本号继续保留 `pnpm version:check` 六源单源版本守卫，发版升版本时同步维护 iOS 与鸿蒙版本配置。

## 阅读器源码分工

- `apps/extension/src/reader/` 负责扩展宿主的挂载、生命周期与播放器联动。对话、字幕、概览和窗口逻辑分别放在 `chat/`、`subtitle/`、`overview/` 和 `window/`。
- `packages/reader/src/views/` 负责阅读器视图。页面状态、标签页状态和转写状态分别从 `@biliscript/reader/state/page-state`、`@biliscript/reader/state/tab-state` 和 `@biliscript/reader/state/transcribing` 读取。DOM 标识由 `@biliscript/reader/shared/dom-ids` 提供。
- 测试通过包名子路径导入共享模块。读取源码或构建产物时使用文件路径。ASR 音频样本和服务商响应放在 `tests/fixtures/asr/`。

## 移动端界面边界

- `com.biliscript.mobile` 提供色板、排版、胶囊手势、主标签、书架、个人中心、设置、阅读器与对话组件。共享层接收只读状态、事件回调和内容插槽。Android 的 `SubtitleCue` 保留序列化和存储格式，直接实现 `ReaderCue`。
- `ReaderWorkspace` 根据当前窗口和折痕布局单栏或双栏。检索定位、滚动、选区、分栏比例和输入交互由界面协调。导航栈、视频任务、会话、原生字体、系统权限和平台特效归宿主。切页与窗口变化不重建 QuickJS。
- Android 正式界面是移动端设计基准。Android、iOS 和鸿蒙共用 Compose Markdown、公式布局和图表。Mermaid 从 [Maradona](../../vendor/maradona/) 共享源码编译。静态 SVG 经 Kotlin 白名单校验，Android 使用 AndroidSVG，iOS、鸿蒙与桌面预览使用 Skiko SVGDOM。未闭合、无法解析或超限的图表显示可复制源码。扩展继续使用 `packages/reader` 的 DOM 和 CSS。`scripts/sync-ui-icons.mjs` 从仓库矢量源生成共享图标并检查一致性。

## 跨端算法边界

跨 P 字幕检索（#311）、dHash 去重与拼图（#312）的纯算法在移动端由共享 Kotlin 实现，在桌面扩展由 TypeScript 实现。两端用同一套离线输入与预期输出核对行为。音视频和图像解码调用宿主原生能力，不引入 Rust 工具链。站点抓取、WBI 签名、模型协议和 AI、ASR、TTS 编排由 TypeScript 核心负责。

## Android 运行时边界

- **原生 UI 与状态协调**：Kotlin + Jetpack Compose 直接消费 `ReaderStore` 与 `ReaderHost` 状态流。`ReaderHost` 独立于 Activity 生命周期，按 [移动端核心契约](../../packages/mobile-core/src/core-worker/host-contracts.ts) 交换可序列化的命令参数、结果和事件；`MainActivity` 与 `ShareActivity` 共享同一宿主门面，切换视频或重建界面时重新订阅 `clipKey`。
- **QuickJS 核心线程**：Kotlin 在专用线程上串行访问 QuickJS，上下文内运行 `@biliscript/core`。宿主提供 `wintercg-minimal` 原语，通过 `NativeStorage` 将共享 Kotlin 存储接入 Keystore 和 SQLite，以 OkHttp 实现 `HttpStreamPort`。UI 层不持有 JS 上下文或原生资源句柄。
- **Android 数学公式**由 Compose LaTeX 直接绘制。行内公式使用 Compose 文本占位符，块级公式按容器宽度排版，解析失败保留源码。扩展继续使用 KaTeX MathML。
- `RichMediaBlockCard` 在卡片和全屏视口绘制同一份图表。图表只使用原生画布，登录和个人库网页保持独立的宿主会话。
- **资产构建与版本派生**：在仓库根运行 `pnpm --dir apps/android build` 可独立执行类型检查、打包 QuickJS worker 并检查依赖。Gradle 的 `preBuild` 通过 `bundleAndroidAssets` 同步生成 `apps/android/native/app/src/main/assets/biliscript-core.js`。APK 的版本名取自根 `package.json`，版本码按 `major × 1,000,000 + minor × 1,000 + patch` 派生。

## iOS 运行时边界

- [构建脚本](../../apps/ios/build.gradle)按目标生成静态 `BiliScriptKit`。Xcode 主应用与分享扩展都包含 [prepare.mjs](../../apps/ios/prepare.mjs) 生成的 worker、离线样本、设置索引和许可声明，并复制公式字体。部署版本由 [Deployment.xcconfig](../../apps/ios/iosApp/Deployment.xcconfig) 统一提供。
- `VideoFlow` 复用共享 `ReadingFlow`、`TranslationCacheStore` 与 `VideoArchive` 契约协调公开视频、字幕、分 P 切换、转写、直接分享和阅读。`AppleChatSession` 管理普通对话。每个会话在自己的线程串行访问 QuickJS。窗口、系统分享、网络、音频、朗读、钥匙串和 SQLite 留在宿主连接。共用 `@biliscript/core` 中的字幕处理、模型协议与转写调度。
- `CoreReader` 和宿主绑定使用 [JsRuntimePort](../../packages/mobile-core/src/commonMain/kotlin/com/biliscript/mobile/core/JsRuntimePort.kt)。JVM 和 Apple 复用 [QuickJS 适配器](../../apps/ios/src/commonMain/kotlin/com/biliscript/reader/QuickJsRuntime.kt)。宿主传 `ByteArray`，JS 传 `Uint8Array`，跨堆只复制视图内的字节。同步函数直接返回，异步函数在会话线程恢复并完成 Promise。脚本加载成功后才复用引擎，加载失败立即关闭。执行失败将异常交回当前调用。
- 计时器由 worker 排序，会话只为当前调度编号唤醒一次。停止任务通过 `__aiWaitStop` 通知 worker 取消请求。同一块内的译文在交付进度前检查停止状态。关闭会话先停止任务，等待本次执行退出，再在会话线程取消计时器并释放引擎。
- iOS 和鸿蒙通过 [`VideoReader`](../../packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/reader/VideoReader.kt) 组合共享的工作区、顶栏、检索和字幕列表。鸿蒙在伴读区域显示选段摘录和草稿。`sampleMain` 中的 `BilingualReader` 复用同一组件展示双语样本。

## TypeScript 编译隔离边界

各工作区通过独立的 `tsconfig` 隔离平台能力，防止核心意外依赖浏览器或扩展宿主 API。

- **内环 `@biliscript/core`**：`packages/core/tsconfig.json` 仅启用 `"lib": ["ES2022"]`、`"types": []` 并引入最小非 DOM 运行时声明 `packages/core/env/wintercg-minimal.d.ts`（仅含 `URL`、`URLSearchParams`、`TextEncoder`/`TextDecoder`、`AbortSignal`/`AbortController`、`crypto.subtle`、`atob`/`btoa`、`structuredClone`、`setTimeout`/`clearTimeout`、`queueMicrotask`、`performance.now` 与最小 `Console`）。编译期严格禁止出现 `window`、`document`、`chrome`、`fetch`、`Request`、`Response`、`WebSocket`、`XMLHttpRequest`、`navigator`、`location`、`localStorage`、`indexedDB`、`HTMLElement`、`DOMParser` 等宿主全局符号。
- **中环 `@biliscript/reader`**：`"lib": ["ES2022", "DOM", "DOM.Iterable"]`，允许消费标准 DOM/CSSOM API 与 `@biliscript/core` 子路径，严禁引入 `chrome.*` 扩展 API 与宿主页面脚本抓取逻辑。
- **外环 `apps/extension`**：`apps/extension/tsconfig.json` 继承根编译选项并显式引入 `apps/extension/chrome-types.d.ts`，消费 `@biliscript/core` 与 `@biliscript/reader` 子路径，负责扩展清单、Service Worker、离屏文档、经典内容脚本注入、权限网关以及桌面端 `PlayerBridge` / `RuntimeCapabilities` 契约。
- **移动端 worker**：`packages/mobile-core/tsconfig.worker.json` 继承 `packages/core/tsconfig.json` 与最小运行时声明，禁用 DOM、扩展及 Node.js 全局类型，不依赖 `@biliscript/reader`。打包工具运行在构建机，独立于 worker 编译范围。

## 子路径导出与打包体积保护

- **子路径导出禁大桶**：`@biliscript/core` 与 `@biliscript/reader` 仅在 `package.json` 的 `exports` 中暴露细粒度子路径，严禁开设顶层 `"."` barrel 入口，确保静态依赖图可精确裁剪。`@biliscript/core` 同时声明 `"sideEffects": false`。
- **SW 360 KB 与静态禁区延续**：`scripts/build.js` 的 Service Worker 360 KB 预算、零动态 `import()` 守卫与 `BACKGROUND_FORBIDDEN_STATIC_SOURCES` 禁区校验通过 `sourcesFromMap` 同时识别 `apps/extension/src/*` 与 `@biliscript/core/*` 规范化模块 ID，核心模块迁入 `@biliscript/core` 后仍受同一静态禁区保护。
- **B2 跨包共享闭包与双实例纪律**：`scripts/build-guards.js`、`scripts/b2-shared-closure.js` 与 `scripts/build-content.js` 共同维护跨包规范化模块 ID（扩展源码维持相对路径，共享包分别使用 `@biliscript/core/` 与 `@biliscript/reader/` 前缀）。跨包导入必须走包名子路径（相对路径仍禁越出所属源码根）；`g-core` / `g-shared` / `g-subtitle` 共享闭包去重、`CORE_FORBIDDEN_PATTERNS` 禁区、跨分组重复字节上限与双实例纪律白名单对跨包模块同样生效。

## 与《状态管理与分层存储》的连续性

本决策完全承袭 [docs/decisions/storage-and-state.md](storage-and-state.md) 的既有红线，并补充移动端原生宿主适配规则：

- **保留页面单例状态袋**：内容脚本侧核心状态袋、单写者内聚切片与对话会话状态袋继续保持模块级单例、编译期只读公开字段与意图级写入口，不做散字段跨目录拆碎，也不改为构造依赖注入。
- 桌面端的前台状态按标签页存活。Android 通过 `ReaderStore` 解绑并订阅目标 `clipKey`，由 `ReaderHost` 管理长任务、前台保活和持久化。
- iOS 在当前窗口保留视频和普通对话会话。换视频、删除、扩展退出和应用被系统终止的边界见[移动端会话与存储](storage-and-state.md#移动端会话与存储)。

## 显式宿主端口与能力分层

核心层通过 `@biliscript/core/ports` 定义跨端契约，宿主在调用边界注入所需能力。核心模块不得隐式读取宿主全局对象。

1. **桌面 `StoragePort`**：分层持久化与缓存预算契约，区分 `sync`、`local`、`cache` 与 `user-asset` 四类作用域。可淘汰缓存默认启用 100 MB（`DEFAULT_CACHE_LRU_MAX_BYTES`）LRU 字节预算；支持按 `clipKey` 持有活跃免淘汰保护锁（active eviction lock），防止在途或正在阅读的视频缓存被误淘汰；只读查询（`get`、`getMany`、`listKeys`、`listCacheEntries`、`getCacheTotalBytes`）严禁刷新 `lastUsedAtMs`，仅由显式写入或前台触达调用 `touchCacheEntry` 更新访问时间；`user-asset` 永不参与缓存自动淘汰。
2. **`HttpStreamPort`**：核心层唯一受控网络传输端口，支持普通请求与分块字节流（`AsyncIterable<Uint8Array>`）、请求中止（`AbortSignal`）、自定义头与凭证模式；桌面端由后台受控代发/离屏通道实现，移动端由原生网络栈实现。
3. **`AudioDecodePort`**：音频源读取与 16 kHz 单声道 PCM（`Float32Array`）解码端口，对齐扩展离屏 ASR 会话的音源与解码器契约；移动端由原生解码器实现。

扩展在现有宿主模块内适配端口。AI 短请求通过后台代发，长请求通过离屏端口传递字节流，离屏任务直接使用浏览器网络适配器。保留各通道的权限检查、取消与超时策略。扩展的 IndexedDB、音频解码、登录态、导出与任务保活由各自的业务模块直接管理。

在此之上，各端宿主按自身边界持有独立交互契约：

- **Android `ReaderHost`**：原生宿主门面，协调 QuickJS 核心与共享 Kotlin 存储及原生模块，承接设置读写、任务提交与取消、状态快照分发、导出及前台保活；命令与事件类型由 `packages/mobile-core/src/core-worker/host-contracts.ts` 声明。
- iOS 的 `VideoEntry` 提供入口、模型凭据和音频能力。主应用另传共享 `VideoArchive` 契约的宿主实现接入阅读记录、译文缓存、转写分片与普通对话资产。分享扩展不接入书架。
- **桌面扩展 `PlayerBridge` 与 `RuntimeCapabilities`**：位于 `apps/extension/src/shared/`，分别封装网页 `<video>` 跳播、倍速、截帧与切集控制，以及 Chromium / Firefox / 原生侧边栏的能力门控快照。

## 权衡与否决方案

- **仅分目录而不设独立 `tsconfig` 编译环**：无法在编译期拦截核心层误用 `window`、`fetch` 或 `chrome.*`，问题会延迟到移动端集成阶段暴露。
- **为 `@biliscript/core` 或 `@biliscript/reader` 提供顶层 `"."` barrel 入口**：会导致模块图合并，破坏 SW 360 KB 静态禁区、B2 `g-core` 跨组精准去重与富媒体沙箱白名单收敛。
- **将页面单例状态袋重构为全域依赖注入容器**：违背既有状态架构决策，造成内容脚本全链路参数膨胀；桌面端以页面为边界，移动端以宿主订阅和独立会话隔离状态。
- **将 `packages/dsh-plugin` 纳入根 workspace**：会导致 AMO 源码包排除 DSH 插件后 `pnpm install --frozen-lockfile` 因 lockfile importers 缺失报错。
- **强制所有发版绑定移动端 APK 构建**：会拖慢桌面扩展紧急热修发版节奏，且增加无关产物回归面。

## 边界与重开条件

- `@biliscript/core` 严禁引入 DOM、浏览器扩展 API、全局网络对象或顶层 `"."` 导出。
- `apps/android/`、`apps/ios/`、`apps/harmony/`、`apps/mobile-preview/`、`packages/mobile-core/`、`packages/mobile-ui/`、`packages/dsh-plugin`、`agent-bridge/` 与 `skills/biliscript/` 严禁进入扩展构建依赖图或 AMO 源码归档。
- 仅当核心业务逻辑改由非 TypeScript 跨端语言重写（如 Rust/Kotlin 共享内核），或移动端持久化模型出现无法通过共享 Kotlin 契约及原生适配器表达的语义冲突时，重开评估本架构。
