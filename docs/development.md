# 开发与架构指南

## 环境与构建

仓库通过 `package.json` 的 `devEngines` 锁定 **pnpm 12.x**（使用 `npm install` 会触发 `EBADDEVENGINES` 拒绝执行；一次性 CLI 工具请使用 `pnpm dlx <pkg>`）。

```bash
git clone https://github.com/Edmund724/BiliScript.git
cd BiliScript
pnpm install

pnpm run dev                # 监听模式，修改源码持续重建 Chromium 产物到 dist/
pnpm run build              # 单次构建 Chromium 产物到 dist/（含 sourcemap）
pnpm build:firefox          # 单次构建桌面端 Firefox 153+ 产物到 dist-firefox/（含 sourcemap）
pnpm run build:agent-bridge # 构建本地 Agent CLI（skills/biliscript）与 DSH 原生插件（packages/dsh-plugin）
pnpm run build:release      # 生成 Chromium / Firefox / Source 三份发布压缩包到 release/（不含 sourcemap）
```

日常开发调试：
- **Chrome / Edge**：运行 `pnpm run dev`，打开 `chrome://extensions/` 或 `edge://extensions/` 开启「开发者模式」，点击「加载已解压的扩展程序」选择 `dist/`。
- **桌面端 Firefox 153+**：运行 `pnpm build:firefox`，打开 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件」选择 `dist-firefox/manifest.json`（AMO 审核复现构建说明见 [`BUILD_AMO.md`](../BUILD_AMO.md)）。

## 二次开发与验证

你可以配合编程 Agent 按个人需求定制功能（如调整概览提示词、扩展导出格式或接入私有模型）。提交改动前请执行完整静态检查与测试，并在真实 B 站 / YouTube 视频页核验行为：

```bash
pnpm test
pnpm run typecheck
pnpm run build
pnpm build:firefox
```

涉及真实 DOM 几何、MV3 Service Worker 生命周期、Offscreen 文档或 CSP 边界的改动，可运行 Chromium 真机自检套件 `pnpm harness:browser`（场景编写说明见 `scripts/browser-harness/README.md`）。Firefox 构建还需额外执行静态清单校验与分叉点冒烟测试：

```bash
pnpm dlx web-ext lint -s dist-firefox
pnpm smoke:firefox
```

> 请始终保留在扩展设置界面填写 API Key 的机制，切勿将任何私钥硬编码进源码。

## 目录结构

```text
extension/
├── manifest.json          # MV3 扩展清单（Chromium 单一事实源；Firefox 版由构建期派生）
├── _locales/              # 多语言文案资源
├── entry/                 # 运行时入口（background、content、offscreen、onboarding、permission-grant 及样式）
├── agent-bridge/          # 本地 Agent WebSocket 桥接、多实例路由与视频采集
├── ai/                    # AI 客户端、多协议适配、长视频索引与混合召回、流式解析
├── asr/                   # 语音识别（音频分片、并发转写、WAV 编码）
├── bilibili/              # B 站 API 网关与视频 ID 解析
├── youtube/               # YouTube 站点适配器、字幕提取与主世界 SABR 采集
├── chat/                  # 对话运行时与本地会话存储
├── live/                  # 实时伴看（MOSS Live / Gemini Live 会话、音画同步与浮窗）
├── search/                # 联网搜索（多平台适配器、回退链与缓存执行器）
├── core/                  # 核心状态管理、运行时与消息分发
├── notes/                 # 导出渲染（Markdown、SRT、WebVTT、TXT）
├── subtitle/              # 字幕抓取、双语轨道事务、翻译与缓存
├── reader/                # 文摘面板视图生命周期、独立窗口与布局
├── ui/                    # 通用 UI 组件、Markdown / 公式 / 图表渲染与时间戳导航
├── shared/                # 跨模块基础工具（站点抽象、DOM、日志、字符串处理等）
├── assets/                # 引导页截图等静态资源
└── icons/                 # 扩展图标资源
```

- **本地 Agent 与插件目录**：宿主机桥接源码位于 `agent-bridge/`，打包产出 Skill + CLI（`skills/biliscript/`）与 DeepSeek Harness 原生插件（`packages/dsh-plugin/`，包名 `@edmund724/dsh-biliscript`，通过 GitHub 地址 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` 安装）。
- **构建产物边界**：`extension/entry/content-resident.iife.js` 与 `extension/entry/chunks/` 由构建脚本自动生成，请勿手动编辑。
- **运行时依赖**：生产依赖仅包含 `katex`（LaTeX 公式排版）与按需懒加载的 `mermaid`（流程图与时序图渲染），不影响常驻包体积。

## 评测基准与架构文档

- **Agent 协作规范**：编程 Agent 在本仓库工作时请遵循根目录 [`AGENTS.md`](../AGENTS.md) 中的工具链、测试与架构约束。
- **ASR 转写模型与并发评测**：可运行 `pnpm run eval:run` / `pnpm run eval:sweep` 复现 OpenAI 兼容端点的切片耗时与并发压测。当前生产分片为首片 15 秒 + 后续 60 秒（`deepseek-asr` 为 25 秒）；并发按平台分档限流：通用 OpenAI 兼容 / 本地 Whisper / DeepSeek 默认上限 10 片（源于早期并发压测），阿里云百炼限 3 并发，Groq（20 RPM）与腾讯云 ASR 限 2 并发。
- **领域模型与架构决策**：核心领域术语以根目录 [`GLOSSARY.md`](../GLOSSARY.md) 为准；历次架构裁决与审查红线索引见 [docs/adr/README.md](adr/README.md)。
