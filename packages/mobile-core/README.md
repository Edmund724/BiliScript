# 移动端共享核心

[Android](../../apps/android/) 与 [iOS](../../apps/ios/) 共用的非界面核心源码与构建脚本目录。目录不设 `package.json` 与独立 Gradle 工程，不进入桌面扩展构建依赖图与 AMO 源码归档，也不接入[鸿蒙样本](../../apps/harmony/)。

## 目录结构

| 路径 | 职责 | 接入宿主 |
| --- | --- | --- |
| `src/core-worker/`、`src/settings-contract.ts` | 无 DOM QuickJS 核心 worker 源码、宿主契约与设置命令类型（`tsconfig.worker.json` 继承 `packages/core/tsconfig.json`） | Android、iOS |
| `src/rich-media/` | 块级局部富媒体渲染沙箱（Mermaid 与清洗后的 SVG，`tsconfig.rich-media.json` 继承 `packages/reader/tsconfig.json`） | Android、iOS |
| `scripts/build-core-worker.mjs`、`build-rich-media.mjs`、`check-rich-media.mjs` | 共享 worker 与富媒体沙箱打包函数及最小白名单/CSP 静态守卫 | `apps/android/scripts/*`、`apps/ios/prepare.mjs` |
| `src/commonMain/kotlin/com/biliscript/mobile/core/` | 双端共用的纯 Kotlin 协议、策略、解析与状态机（B 站登录与会话风控策略、二维码登录轮询状态机、官方片单路由、设置搜索索引严格解析、Sambert WebSocket 状态机、语音合成设置 JSON 映射、模型菜单选择与空态策略、Worker 事件帧与聊天附件编解码、ASR 流式预览解析与单调进度防回退、原生微件 JSON 编解码、播放时间戳链接、服务商 HTTPS 地址与腾讯云凭据编解码、UTF-8 流式尾字节计数） | Android、iOS（各自 Gradle `sourceSets` 引入） |

## 隔离与守卫

- **TS 编译隔离**：`tsconfig.worker.json` 仅启用 `ES2022` 与 `packages/core/env/wintercg-minimal.d.ts`，严禁引入 DOM、扩展 API 或 `@biliscript/reader`（由 `tests/layer-deps.test.ts` 守卫）。
- **富媒体白名单与严格 CSP**：`scripts/check-rich-media.mjs` 校验 esbuild 完整模块图，仅放行 Mermaid 渲染与 SVG 清洗最小子集，禁止 `chrome`、业务核心符号、动态求值与外部 URL。
- **宿主边界**：Android 保留单例 `ReaderHost` + SQLite/Keystore `StoragePort` + 前台服务；iOS 保留会话级 `CoreReader` + 零明文密钥入 QuickJS 路由/HMAC 代理 + Swift `Library.swift` 与 Share Extension 隔离。
