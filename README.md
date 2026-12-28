<div align="center">
  <img src="assets/biliscript-logo.svg" width="72" height="72" alt="BiliScript Logo" />
  <h1>BiliScript · B 站视频文摘</h1>
  <p><strong>浏览器扩展</strong> · 在 B 站与 YouTube 视频旁读双语字幕、看章节概览，与 AI 对话或实时伴看。</p>
  <p><strong>安卓端</strong> · 从 B 站分享视频，把带时间戳的字幕发给常用 AI，也可以在应用内读字幕、看总结、继续追问。</p>
  <p>
    <a href="https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh"><img src="https://img.shields.io/badge/Chrome-120%2B-4285F4?style=flat-square&logo=googlechrome&logoColor=white&labelColor=2B3245" alt="Chrome 应用商店立即安装" /></a>
    <a href="https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn"><img src="https://img.shields.io/badge/Edge-120%2B-0078D4?style=flat-square&logo=microsoftedge&logoColor=white&labelColor=2B3245" alt="Edge 应用市场立即安装" /></a>
    <a href="https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/"><img src="https://img.shields.io/badge/Firefox-153%2B-FF7139?style=flat-square&logo=firefox&logoColor=white&labelColor=2B3245" alt="Firefox AMO 立即安装" /></a>
    <a href="https://cnb.cool/Edmund724/BiliScript/-/releases"><img src="https://img.shields.io/badge/Android-10%2B-087F5B?style=flat-square&logo=android&logoColor=white&labelColor=2B3245" alt="Android 下载 APK（CNB）" /></a>
    <a href="apps/ios/README.md"><img src="https://img.shields.io/badge/iOS-18.5%2B%20(%E5%AE%9E%E9%AA%8C%E7%89%88)-475569?style=flat-square&logo=apple&logoColor=white&labelColor=2B3245" alt="iOS 实验版未签名包与源码编译说明" /></a>
  </p>
  <p>
    <a href="https://github.com/Edmund724/BiliScript/releases"><img src="https://img.shields.io/badge/GitHub%20Releases-%E4%B8%8B%E8%BD%BD%E5%AE%89%E8%A3%85%E5%8C%85-24292F?style=for-the-badge&logo=github&logoColor=white&labelColor=2B3245" alt="GitHub Releases 下载安装包" /></a>&emsp;<a href="https://cnb.cool/Edmund724/BiliScript/-/releases"><img src="https://img.shields.io/badge/CNB%20Releases-Android%20%2F%20iOS-087F5B?style=for-the-badge&labelColor=2B3245" alt="CNB Releases 下载移动端安装包" /></a>
  </p>
  <p><sub>Chrome / Edge / Firefox 商店直装 · Android arm64 APK · iOS 实验版未签名 IPA（需自签）或源码编译。</sub></p>
  <p><a href="https://www.bilibili.com/video/BV1zwWh61E8D">观看扩展演示</a> · <a href="docs/android.md">安卓端上手指南与截图</a> · <a href="apps/ios/README.md">iOS 实验版安装与编译</a></p>
  <img src="assets/demo-overview.png" width="49%" alt="浏览器扩展的章节概览与重点引用" />
  <a href="docs/android.md"><img src="assets/android/summary.png" width="45%" alt="安卓端的视频总结示例，点击查看完整指南" /></a>
</div>

## 核心能力

扩展内置的字幕精读、双语翻译和联网搜索无需 API Key。AI 总结、对话与无字幕语音转写可接入提供免费额度的平台。

- **[通用对话与网页共享](docs/guide.md#通用对话与网页共享)** · 在普通网页点击扩展图标，用原生侧边栏提问。可引用选中文字、框选截图，或用 `@` 从多个窗口选取最多 10 个标签页一起讨论。视频页仍打开文摘，可从「AI 对话 → 更多」进入通用对话。
- **[浏览器操作](docs/guide.md#浏览器操作)** · 在通用对话或视频问答的「+」菜单中按对话开启。让 AI 展开内容、滚动翻页、在站内搜索并附上来源。需要打开链接时使用后台标签页，切入该页即可接管。
- **字幕、双语翻译与播放器增强**：逐句时间戳跳播（支持跳转后自动播放开关）、划词区间复读与 `Alt+L` 当前句复读、自动跟随滚动与回位胶囊、搜索与导出（Markdown / SRT / WebVTT / TXT），支持 B 站与 YouTube 字幕采集、独立原始轨与阅读断句轨、B 站增强播放器字幕面板、增强倍速面板（最高 8x 且跨标签页记忆）与「稍后再看」播放器快捷移除按钮、播放器双语字幕叠层及原生视频画中画双语字幕跟随；支持内置免 Key `Index-Translate`、Chrome 浏览器内置本地翻译、硅基流动（默认复用 ASR Key）与自定义 AI 平台流式翻译（含转写语种自动收敛与同语种免自译短路），以及阿里云百炼 / 浏览器内置离线（SenseVoice · 免 Key）/ Groq（需国外网络）/ 腾讯云 ASR / OpenRouter（需国外网络 · 免费模型）/ 硅基流动（按量计费）/ DeepSeek / 必剪（免 Key · 实验性）/ 本地 Whisper 双站无字幕语音转写与边转边看流式预览（转写中即可高亮跟随、跳转、划词解释与搜索），以及 B 站直播字幕（默认本机 SenseVoice，可切换腾讯云实时、百炼实时或自定义流式端点）。
- **章节概览与视频笔记**：支持视频简介时间轴零 Token 章节骨架、AI 概览总开关、自动/按需手动生成与模块筛选（长视频状态卡接力与章节索引固化），可选将评论区与 B 站弹幕纳入总结与时间戳笔记（时间戳悬停可预览纳入总结的弹幕原文），YouTube 公开视频接入 Google Gemini 官方接口时可直接原生看视频生成概览；章节正文支持受限 Markdown 与带时间戳的原话引用卡片；内置站点感知视频笔记生成、全 Tab 常驻的笔记草稿抽屉（支持对话中增量整理沉淀）与模板化导出（支持关键帧抽帧 WebP 内嵌与可选 `downloads` 子目录自动落盘），以及命令面板与全量快捷键自定义。
- **多模态 AI 对话与交互工具**：支持 YouTube 公开视频 Gemini 原生看视频对话（报错可一键改用字幕重试）、长视频多步工具推理与区间逐字稿精读、多视频页并发总结与**批量总结模式**（AI 对话「更多」菜单进入，自动暂停播放并逐集总结，默认跳过已有总结，批量汇总清单支持跨视频原位导航与对话自动定位）、`@` 跨视频引用与记忆检索、`/` 技能指令与自定义模板、上文原气泡编辑重发、对话正文**划词引用追问**、划词悬浮胶囊解释（支持未授权就地一键授权自动重试）、页内截图提问（框选抓帧与标注/文字批注）、粘贴图片、上传本地纯文本附件与多时间点清晰度档位截帧；支持 `/generative_ui` 交互工具、原生图表与分步图解、静态 SVG 与三类视频原生交互微件（看点连播单 / 时间戳自测卡 / Anki 抽认卡），以及对话中控制播放器（含 AB 循环复读）、结合 B 站弹幕与评论区问答、检索 B 站稍后再看与收藏夹/合集、受控打开 B 站/YouTube 视频（支持同页无刷新跳播）、关联外链深读、外部 MCP 工具接入与内联审批确认；内置思考强度调节、按轮次折叠思维链、证据溯源时间戳、四家官方原生联网搜索优先（默认开启，免 Key 第三方搜索兜底）及语音朗读。
- **原生侧边栏、独立阅读窗口、页面适配与配置迁移**：Chrome / Edge 和桌面端 Firefox 支持**浏览器原生侧边栏模式**（与网页并排显示，保留推荐、收藏夹和选集列表），也支持将文摘面板弹出为**置顶画中画**或**普通窗口**（保留视频跳转与在途流式对话）；覆盖 B 站常规视频页、番剧、课堂、`/list/*` 与 `/medialist/play/*` 播单页、`/festival/*` 活动专题页及 YouTube 视频、Shorts 与直播回放页；内置纯本地 `.json` 配置备份与迁移（默认脱敏分享，可选含密钥迁移与新域名一键授权）。
- **实时音画伴看（Chrome / Edge）**：接入 MOSS Live 与 Gemini Live，支持语音控制播放器（倍速 / 进度 / 音量）、播放器控制栏入口开关、浮窗播报静音与打断、底部文字提问、视频原声压低与直播间双向音画互动。
- **[安卓端](docs/android.md)** · 复制或转发当前分 P 的字幕和摘要提示词，无需在 BiliScript 配置 API Key。也能在手机、平板与折叠屏上阅读字幕，配置 AI 平台后在应用内生成总结和追问；支持 B 站直播实时字幕（可拖动悬浮窗与近 30 秒回看）、语音朗读和按住说话输入。支持从桌面扩展扫码导入平台配置。
- **Agent 只需安装 `biliscript` Skill** 就能免登录读取 B 站普通投稿的公开字幕。通过 DSH 原生插件、Skill + CLI 或 MCP 连接扩展后，还能读取 B 站和 YouTube 视频的字幕、热评与关键帧、转写音频、检索 B 站片单、打开或跳播视频。详见 [Agent 接入指南](docs/agent-bridge.md)。

| 字幕精读与检索 | 交互式图解与微件 |
| :---: | :---: |
| ![BiliScript 字幕标签页](assets/demo-subtitle.png) | ![BiliScript AI 对话交互图解](assets/demo-generative-ui.png) |
| **多轮 AI 对话** | **模型与思考强度调节** |
| ![BiliScript AI 对话标签页](assets/demo-ai-chat.png) | ![BiliScript 模型与思考强度选择弹层](assets/demo-model-thinking.png) |

### 在对话中使用交互工具

桌面扩展的普通聊天和视频问答都能按需生成交互工具。直接描述要完成的事，或用 `/generative_ui` 明确要求交互界面。

- **做计划**。试着问「把这节课做成可勾选的训练计划，调整每组时长后重算总时间，播放视频时高亮当前动作」。
- **做实验**。试着问「做一个自行车传动模拟器，前盘 42 齿，轮周 2.1 米。让我切换后飞轮齿数、拖动踏频，观察后轮转速和车速」。
- **看数据**。试着问「用柱形显示周一到周三的请求量 28、43、36，用折线叠加上周同期的 24、35、39」。点选或拖动查看当天读数，点图例切换系列。折线、柱、散点、面积和水平参考线可混合，柱形支持分组和堆叠。
- **看流程**。试着问「用分步图解演示浏览器请求经过网关、缓存和数据库的过程」。逐步查看高亮路径，或拖动滑块观察预设参数下的变化。

工具生成后在本地沙箱运行，可放大操作。支持播放联动的工具能跟随原片进度更新，点击标出的时间戳才会跳转。工具若保存了参数，在当前页面重新加载同一微件时可恢复，重新打开历史对话时从初始状态开始。

点击「引用当前参数」可将工具参数带入追问，发送前可以移除引用。遇到运行错误或内容溢出时，点击「请 AI 修复」可在输入框检查并修改修复请求，再手动发送。

Android 的视频问答和普通聊天支持原生图表、分步图解与静态图，不运行自由编程的交互工具。

## 只用 Skill 读取 B 站公开字幕

- **ChatGPT 网页端**若有「添加 ZIP 文件」入口，下载 [biliscript.zip](plugins/biliscript.zip?raw=true)，在「插件」中直接[导入压缩包](docs/agent-bridge.md#在-chatgpt-中导入插件)。
- **支持本地 Skill 的 Agent** 可将 [SKILL.md](https://raw.githubusercontent.com/Edmund724/BiliScript/main/skills/biliscript/SKILL.md) 保存到个人技能目录下的 `biliscript/SKILL.md`。以 Codex 为例，路径是 `~/.agents/skills/biliscript/SKILL.md`。

只要 Agent 能直接访问 B 站接口并下载字幕，就能这样提问，无需登录 B 站、安装扩展或运行 CLI。

> 请用 biliscript 免登录读取 BV1FyHn6JE86 的中文字幕，总结前两分钟并标出时间点。

也可发送 av 号或带 `?p=2` 的视频链接。客户端无法安装 Skill 时，可[把读取步骤直接发给 Agent](docs/agent-bridge.md#无法安装-skill-时怎么办)。

## 快速开始

> [!NOTE]
> 扩展支持 Chrome / Edge 120+ 与桌面端 Firefox 153+（暂不支持移动端 Firefox，实时音画伴看仅在 Chrome / Edge 提供），首次安装提供内置交互式新手引导页。本项目无后端服务器，也不售卖或中转 API Key。扩展通过浏览器直连目标服务商，密钥与历史仅保存在本机（详见 [PRIVACY.md](PRIVACY.md)）。

> [!IMPORTANT]
> **Firefox 视频文摘**。在「设置 → 外观与阅读」开启浏览器侧边栏模式后，在支持的视频页点击工具栏中的 BiliScript 图标或按 `Alt+R` 打开文摘侧栏。侧栏收起时，点击网页上的「文摘」会打开页内浮层。通用对话无需开启此设置。

> **阅读字体**。扩展和 Android 默认使用系统字体。在「设置 → 外观与阅读 → 阅读字体」选择 MiSans 可离线预览。点击「下载并使用」从小米官网获取约 14.4 MB 的字体数据，安装后占用约 20.1 MB。启用后，中文阅读正文使用 MiSans，扩展设置页的中文标签和按钮也会立即切换。西文和数字沿用原字体。每台设备可独立切换和删除。

> **画面字幕（Chrome / Edge / 桌面端 Firefox）**。在 B 站普通投稿的字幕轨菜单或无字幕页点击「识别画面字幕」。首次开启后，在本机下载约 6.3 MB 的模型。扩展按需读取当前分 P 的视频流（最高 720p），找出画面里位置相对固定的中文对白。位置存疑时可换帧框选。识别可取消，换视频或分 P 会停止。整片完成后可切轨、搜索、导出、翻译或总结。识别画面留在本机，文字按现有 AI 设置处理。详见[数据用途与流量](PRIVACY.md#画面字幕识别)。
>
> **导入和校对字幕**。在 B 站或 YouTube 视频页的字幕轨菜单或无字幕页可导入 UTF-8 编码的 SRT（最多 5 MB）。每个视频保留一条本地 SRT 轨。悬停任意字幕轨的句子后点击「编辑」，可改字或删除句子，按 Ctrl / ⌘ + Enter 保存；编辑站点字幕、平台自动字幕或语音转写轨时会保存为「本地校对」轨并保留原轨。校对画面字幕时，点击「存疑」可单独框选该句重新识别。清空视频缓存和自动淘汰都会保留导入的 SRT 与手动校对的字幕。整片重识别或替换 SRT 前，请先导出要保留的校对结果。

> **无字幕语音转写默认采用「按需自动」**。从 v2.9.0 升级时，原来关闭自动转写的用户会切换到「按需自动」，原来开启的用户会切换到「全部自动」。按需模式下，仅打开视频不会转写，发起总结、对话、概览或使用 AI 字幕时可能触发转写。使用付费平台可能产生费用。如需每次手动启动，请在设置的「转写策略」中将「无字幕语音转写」改为「从不自动」。

### 1. 安装扩展

- **商店安装（推荐）**：[Chrome 应用商店](https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh) / [Edge 加载项商店](https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn) / [Firefox Add-ons（桌面端）](https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/)，支持自动更新。
- **离线包安装**：从 [Releases](https://github.com/Edmund724/BiliScript/releases) 下载对应压缩包并解压到**长期保留**的目录——Chrome / Edge 下载 `Chromium.zip`，打开 `chrome://extensions/`（或 `edge://extensions/`）开启「开发者模式」后点击「加载已解压的扩展程序」选择该目录；桌面端 Firefox 下载 `Firefox.zip`，打开 `about:debugging#/runtime/this-firefox` 点击「临时载入附加组件」选择目录中的 `manifest.json` 试用。

<details>
<summary>零命令行基础？展开复制提示词，让编程 Agent 引导安装</summary>

```text
请把这个项目下载或克隆到我选择的长期保留文件夹，告诉我准确的完整路径，并指导我在浏览器加载扩展：Chrome / Edge 打开扩展管理页开启「开发者模式」后「加载已解压的扩展程序」选择同一个文件夹；桌面端 Firefox 打开 about:debugging#/runtime/this-firefox 点击「临时载入附加组件」选择该文件夹中的 manifest.json。如果我在第一次安装时需要位置建议，可以推荐 macOS 或 Linux 上的 ~/Documents/biliscript，或 Windows 上的 %USERPROFILE%\Documents\biliscript，但不要假设我一定使用这些路径。请用简单易懂的语言一步一步指导我完成安装和配置。https://github.com/Edmund724/BiliScript
```

安装后请勿移动或删除该文件夹，且**不要把 API Key 发送给 Agent**，由你本人在扩展设置页粘贴。

</details>

### 2. 安装安卓端

在 Android 10 及以上的 `arm64-v8a` 设备上，从 [CNB Releases](https://cnb.cool/Edmund724/BiliScript/-/releases)（中国大陆优先）或 [GitHub Releases](https://github.com/Edmund724/BiliScript/releases) 下载并安装以 `-Android.apk` 结尾的文件，并核对发行说明中的 SHA-256 校验值。打开 B 站视频，点「分享」并选择 BiliScript。详见[安卓端上手指南与截图](docs/android.md)。

### 3. 浏览器扩展的内置功能与 API Key 配置

- **字幕翻译（免 Key 开箱即用）**：字幕翻译已支持内置免 Key 的 `Index-Translate`（默认 `Index-Translate-35B-A3B`，可在设置中切换 `9B` / `2B`、Chrome 浏览器内置本地翻译、硅基流动翻译或自定义 AI 平台），无需配置任何 API Key 即可直接在视频页使用。
- **联网搜索（默认开启，原生优先 + 免 Key 兜底）**：对话默认开启联网搜索（可在输入栏左下角「+」工具菜单切换）；使用 OpenAI、Anthropic、Gemini 或 DeepSeek 官方接口时优先走官方原生联网搜索，其余平台自动回退至免 Key 第三方搜索。

如需使用 AI 总结、多轮对话或无字幕语音转写，可通过首次安装引导页（内置 ModelScope / DeepSeek 图文教程与阿里云百炼 / Groq 申请指南），或打开任意 B 站 / YouTube 视频页右侧文摘面板，点击右上角齿轮进入「设置」：

1. **总结与对话（纯免费可选）**：内置预设已将免费平台置顶，可直接选用 [ModelScope](https://modelscope.cn/)（每日签到免费积分，创建 `ms-` Token）、[SenseNova 商汤](https://platform.sensenova.cn/console/keys) 或 [AMD Radeon Cloud](https://developer.amd.com.cn/radeon/tokenfactory)，亦支持任意 OpenAI / Anthropic / Gemini 协议平台。
2. **无字幕转写（免费/免 Key 可选）**：默认推荐 [阿里云百炼](https://bailian.console.aliyun.com/?tab=model#/api-key)（国内直连，每月 10h 免费，请使用华北2北京地域 Key 并开启「免费额度用完即停」）；也可选第 2 位预设 **浏览器内置离线（SenseVoice · 免 Key）**。首次使用时从 ModelScope 或 Hugging Face 下载约 230 MB 模型，之后在本机转写。Chrome / Edge 支持多线程，桌面端 Firefox 使用单线程；选择 **必剪（免 Key · 实验性）** 会将音频上传至必剪，连续转写可能触发风控。云端亦支持 [Groq](https://console.groq.com/keys)（需国外网络，每日 8h 免费）、[腾讯云 ASR](https://console.cloud.tencent.com/cam/capi)（国内直连，每月 10h 免费）、[OpenRouter](https://openrouter.ai/keys)（需国外网络，免费模型 `fish-audio/transcribe-2-pro:free`，音频接口预检需账户余额与 Key 额度 ≥ $0.50，免费模型本身不扣费）、硅基流动（`XingChenAGI/*` 已按量计费）、复用官方 DeepSeek AI Key 或接入本地 Whisper。B 站直播字幕默认使用本机 SenseVoice，也可在「直播字幕」中选择腾讯云实时语音识别、阿里云百炼实时语音识别或自定义流式端点（仅流式，支持 OpenAI Realtime transcription 与轻量 PCM+JSON 协议）。
3. **需要 Agent 连接本机扩展时**，按 [Agent 接入指南](docs/agent-bridge.md) 配置。仅读取 B 站公开字幕可跳过这一步。
   - **DeepSeek Harness（DSH 原生插件，免装 CLI）**：在 DSH「插件 → 添加插件」中填入 GitHub 安装地址 `github:Edmund724/BiliScript#path:/packages/dsh-plugin`（或下载仓库内 `packages/dsh-plugin` 目录本地安装），按提示输入 4 位配对码即可。
   - **其他编程 Agent（Skill + CLI）或 MCP 桌面客户端**：执行一键安装（需 Node.js 22.20+）：

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex
```

## 开发

开发和构建使用 Node.js 26 LTS 和 pnpm 12，具体版本见 [pnpm-lock.yaml](pnpm-lock.yaml)。

```bash
git clone https://github.com/Edmund724/BiliScript.git && cd BiliScript
pnpm install
pnpm run dev          # 监听构建 Chromium 产物到 dist/，在扩展管理页加载 dist/ 调试
pnpm build:firefox    # 构建桌面端 Firefox 153+ 产物到 dist-firefox/
```

编程 Agent 参与开发请遵循 [`AGENTS.md`](AGENTS.md)。

## 文档

在线文档站：[edmund724.github.io/BiliScript](https://edmund724.github.io/BiliScript/)

| 文档 | 内容归属 |
| :--- | :--- |
| [安卓端上手指南](docs/android.md) | 安装 APK、转发字幕给 AI、在应用内阅读和追问、从扩展导入配置 |
| [iOS 实验版安装与编译说明](apps/ios/README.md) | 未签名 IPA（实验版）自签安装限制、Xcode 自行编译签名、Bundle ID 配置与验收方法 |
| [配置与排障指南](docs/guide.md) | 支持平台清单与 ASR 模型对比，联网搜索、实时伴看配置及常见问题（FAQ） |
| [Agent 接入指南](docs/agent-bridge.md) | 只用 Skill 免登录读取 B 站公开字幕、免安装用法，以及通过 DSH、Skill + CLI 或 MCP 连接扩展 |
| [隐私政策](PRIVACY.md) | 扩展权限逐项说明、数据流向与本地存储隔离策略 |

## 帮助与反馈

反馈渠道按优先级排列：

1. [B 站宣传视频评论区](https://www.bilibili.com/video/BV1zwWh61E8D)：适合常规问题与功能建议，门槛最低。
2. [GitHub Issues](https://github.com/Edmund724/BiliScript/issues)：适合 Bug 排查与进度追踪。公开渠道请勿粘贴密钥或个人信息。
3. 邮件反馈：[biliscript@163.com](mailto:biliscript@163.com)。浏览器扩展和 Android 客户端可在「设置 → 帮助与反馈」生成带可选诊断摘要的邮件草稿，也可以单独导出、清空或关闭故障记录。涉及账号、密钥或隐私的问题请用邮件反馈，勿发送密钥原文。详见[隐私政策](PRIVACY.md)。

## 致谢与许可

基于 [haixiong1997/Bilibili-Obsidian-Clipper](https://github.com/haixiong1997/Bilibili-Obsidian-Clipper) 二次修改，UI 参考 [YouTube Digest](https://github.com/zarazhangrui/youtube-digest)，YouTube 播放器字幕叠层与无字幕音频采集（SABR/UMP）方案参考 [kiss-translator](https://github.com/fishjar/kiss-translator)，思考档位词表参考 [hana-model-catalog](https://github.com/liliMozi/hana-model-catalog) 与 models.dev。

弹幕合并的时间窗口与文本归一化思路参考了 [Pakku](https://github.com/xmcp/pakku.js)，感谢 xmcp 及项目贡献者。

感谢 [Kubai Icons](https://github.com/kubai087/kubai-icons) 为扩展界面提供 Line 系列图标（[MIT 许可](apps/extension/public/icons/kubai-icons.LICENSE.txt)、[Lucide 与 Feather 第三方声明](apps/extension/public/icons/kubai-icons.THIRD-PARTY-NOTICES.txt)），[Simple Icons](https://github.com/simple-icons/simple-icons) 提供大部分联网来源站点图标（[CC0-1.0 许可](vendor/notices/simple-icons.LICENSE.md)，品牌商标仍归原权利人所有），[@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons) 提供模型服务及部分站点图标（`openai`、`anthropic`、`bilibili`，[MIT 许可](apps/extension/public/icons/provider-icons.LICENSE.txt)）。

本项目源码公开，使用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)，其中包含针对特定主体的限制。上游项目和第三方组件各自适用原许可。在扩展和 Android 的「设置 → 关于 BiliScript → 项目许可与第三方声明」可离线查看随包声明。

## 免责声明

- **本地数据**：API Key、平台配置、笔记、对话与伴看历史及字幕缓存等保存在本地浏览器扩展存储中（其中 API Key 等敏感配置以明文形式存储在本地设备，本项目无后端服务器且不提供开发者云端同步服务；仅部分非敏感偏好设置可随浏览器账号同步）。请妥善保管您的设备、浏览器配置文件及导出的文件（详见 [PRIVACY.md](PRIVACY.md)）。
- **用户责任**：请仅访问有权查看的内容，需登录时先登录对应账号，遵守 B 站、YouTube 用户协议、第三方模型服务条款及相关法律法规。因使用本项目而产生的任何后果均由用户个人承担，与开发者无关。
- **版权声明**：「哔哩哔哩」及「Bilibili」名称、LOGO 及相关图形是上海幻电信息科技有限公司的注册商标或商标。本项目与哔哩哔哩及其关联公司无任何关联、合作、授权或背书关系。
