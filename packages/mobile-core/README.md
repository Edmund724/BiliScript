# 移动端共享核心

[Android](../../apps/android/)、[iOS](../../apps/ios/)、[桌面预览](../../apps/mobile-preview/)和[鸿蒙样本](../../apps/harmony/)共用的非界面源码与构建脚本。目录不设 `package.json` 与独立 Gradle 工程，不进入桌面扩展构建依赖图与 AMO 源码归档。

## 目录结构

| 路径 | 职责 | 接入宿主 |
| --- | --- | --- |
| `src/core-worker/`、`src/settings-contract.ts` | 无 DOM 的核心 worker 源码、宿主契约与设置命令类型（`tsconfig.worker.json` 继承 `packages/core/tsconfig.json`） | QuickJS、鸿蒙 JSVM 回放 |
| `scripts/build-core-worker.mjs` | 打包 QuickJS 和 JSVM 共用的 TypeScript worker | Android、Apple、鸿蒙及桌面回放 |
| [prepare-assets.mjs](scripts/prepare-assets.mjs) | Android 保留完整索引和字体目录。iOS 按可定位入口生成索引及关于页。鸿蒙样本生成空索引、离线说明与双目标依赖清单 | Android、iOS、鸿蒙 |
| `src/commonMain/kotlin/com/biliscript/mobile/{me,reader,richmedia}/` | 个人库和历史页解析、`VideoArchive` 跨端契约（含 `ReadingArchive`、`TranslationArchive`、`TranscriptionChunks`、`GeneralChatArchive`、`VideoConversationArchive` 与 `LibraryItem`）、共享阅读流程 `ReadingFlow`、译文缓存 `TranslationCacheStore`、纯 Kotlin `Sha256`、合并弹幕分组与富媒体请求编码。UI 负责记忆状态、标签及主题转换 | 各宿主的 Kotlin 源集 |
| [ProtocolReplay.kt](src/protocolTest/kotlin/com/biliscript/mobile/core/ProtocolReplay.kt) | 同一组固定输入核对缺失字段、无效数据、数值边界、分组与 JSON 载荷 | Android 仪器测试、桌面测试、iOS 原生测试、鸿蒙离线样本 |
| [EngineReplay.kt](src/replayMain/kotlin/com/biliscript/mobile/core/EngineReplay.kt)、[离线场景](replay/scenario.mjs) | 通过 `JsRuntimePort` 执行 worker，对照双语字幕、取消重试、异常和双会话隔离 | JVM QuickJS、鸿蒙 JSVM |
| [MobileStorage.kt](src/commonMain/kotlin/com/biliscript/mobile/reader/MobileStorage.kt)、[ReadingHistory.kt](src/commonMain/kotlin/com/biliscript/mobile/reader/ReadingHistory.kt) | 管理缓存预算、活跃分 P、在途任务和对话数量上限。Android 通过 Kotlin 直接检索本机历史、保存概览、恢复高亮 | Android SQLite、iOS 和鸿蒙会话、桌面回放 |
| [ReadingFlowReplay.kt](src/replayMain/kotlin/com/biliscript/mobile/core/ReadingFlowReplay.kt) | 回放共享阅读会话、主应用与分享扩展分流、分 P 切换失败/取消/确认、按轨位置恢复、译文缓存失效与自动转写条件 | iOS、桌面预览、鸿蒙离线样本 |
| `src/commonMain/kotlin/com/biliscript/mobile/core/` | 双端共用的纯 Kotlin 协议、策略、解析与状态机（B 站登录与会话风控策略、二维码登录轮询状态机、官方片单路由、设置搜索索引严格解析、Sambert WebSocket 状态机、语音合成设置 JSON 映射、模型菜单选择与空态策略、Worker 事件帧与聊天附件编解码、ASR 流式预览解析与单调进度防回退、原生微件 JSON 编解码、播放时间戳链接、服务商 HTTPS 地址与腾讯云凭据编解码、UTF-8 流式尾字节计数） | Android、iOS（各自 Gradle `sourceSets` 引入） |

## 隔离与守卫

- [移动端会话与存储](../../docs/decisions/storage-and-state.md#移动端会话与存储)列出各宿主的持久化范围。`StoragePort` 由 Kotlin 绑定，TypeScript 仍负责设置校验、AI 处理和向宿主请求缓存读写。JSVM 与 QuickJS 使用同一份 Kotlin 会话存储回放，无需在脚本里维护书架表或缓存表。
- **TS 编译隔离**：`tsconfig.worker.json` 仅启用 `ES2022` 与 `packages/core/env/wintercg-minimal.d.ts`，严禁引入 DOM、扩展 API 或 `@biliscript/reader`（由 `tests/layer-deps.test.ts` 守卫）。
- **宿主边界**：Android 保留单例 `ReaderHost` + SQLite/Keystore `StoragePort` + 前台服务；iOS 保留会话级 `CoreReader` + 零明文密钥入 QuickJS 路由/HMAC 代理 + Swift `Library.swift` 与 Share Extension 隔离。
