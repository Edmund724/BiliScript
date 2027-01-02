<div align="center">
  <img src="assets/biliscript-logo.svg" width="72" height="72" alt="BiliScript Logo" />
  <h1>BiliScript · B 站视频文摘</h1>
  <p><strong>浏览器扩展</strong> · 在 B 站与 YouTube 视频旁读双语字幕、看章节概览，与 AI 对话或实时伴看。</p>
  <p><strong>安卓端</strong> · 从 B 站分享视频，把带时间戳的字幕发给常用 AI，也可以在应用内读字幕、看总结、继续追问。</p>
  <p><strong>iOS / 鸿蒙端（实验版）</strong> · 共用移动端界面，在 iPhone、iPad（iOS 18.5+）与 HarmonyOS 5.0.5+ 设备上阅读字幕、生成概览与对话，提供未签名包供自签安装。</p>
  <p>
    <a href="https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh"><img src="https://img.shields.io/badge/Chrome-120%2B-4285F4?style=flat-square&logo=googlechrome&logoColor=white&labelColor=2B3245" alt="Chrome 应用商店立即安装" /></a>
    <a href="https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn"><img src="https://img.shields.io/badge/Edge-120%2B-0078D4?style=flat-square&logo=microsoftedge&logoColor=white&labelColor=2B3245" alt="Edge 应用市场立即安装" /></a>
    <a href="https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/"><img src="https://img.shields.io/badge/Firefox-153%2B-FF7139?style=flat-square&logo=firefox&logoColor=white&labelColor=2B3245" alt="Firefox AMO 立即安装" /></a>
    <a href="https://cnb.cool/Edmund724/BiliScript/-/releases"><img src="https://img.shields.io/badge/Android-10%2B-087F5B?style=flat-square&logo=android&logoColor=white&labelColor=2B3245" alt="Android 下载 APK（CNB）" /></a>
    <a href="apps/ios/README.md"><img src="https://img.shields.io/badge/iOS-18.5%2B%20(%E5%AE%9E%E9%AA%8C%E7%89%88)-475569?style=flat-square&logo=apple&logoColor=white&labelColor=2B3245" alt="iOS 实验版未签名包与源码编译说明" /></a>
    <a href="apps/harmony/README.md"><img src="https://img.shields.io/badge/HarmonyOS-5.0.5%2B%20(%E5%AE%9E%E9%AA%8C%E7%89%88)-475569?style=flat-square&logo=harmonyos&logoColor=white&labelColor=2B3245" alt="鸿蒙实验版未签名包与源码编译说明" /></a>
  </p>
  <p>
    <a href="https://github.com/Edmund724/BiliScript/releases"><img src="https://img.shields.io/badge/GitHub%20Releases-%E4%B8%8B%E8%BD%BD%E5%AE%89%E8%A3%85%E5%8C%85-24292F?style=for-the-badge&logo=github&logoColor=white&labelColor=2B3245" alt="GitHub Releases 下载安装包" /></a>&emsp;<a href="https://cnb.cool/Edmund724/BiliScript/-/releases"><img src="https://img.shields.io/badge/CNB%20Releases-%E7%A7%BB%E5%8A%A8%E7%AB%AF-087F5B?style=for-the-badge&labelColor=2B3245" alt="CNB Releases 下载移动端安装包" /></a>
  </p>
  <p><sub>Chrome / Edge / Firefox 商店直装 · Android arm64 APK · iOS 实验版未签名 IPA（需自签） · 鸿蒙实验版未签名 HAP（需自签）或源码编译。</sub></p>
  <p><a href="https://www.bilibili.com/video/BV1zwWh61E8D">观看扩展演示</a> · <a href="docs/android.md">安卓端上手指南与截图</a> · <a href="apps/ios/README.md">iOS 实验版安装与编译</a> · <a href="apps/harmony/README.md">鸿蒙实验版签名安装与编译</a></p>
  <img src="assets/demo-overview.png" width="49%" alt="浏览器扩展的章节概览与重点引用" />
  <a href="docs/android.md"><img src="assets/android/summary.png" width="45%" alt="安卓端的视频总结示例，点击查看完整指南" /></a>
</div>

## 核心能力

字幕精读、双语翻译与联网搜索内置免 Key 方案；总结、对话与无字幕转写可接免费额度平台。

- **[工作台](docs/guide.md#工作台)** · 右键点击扩展图标，选择「打开工作台」。在独立标签页里对话、搜索本机资料、按专题整理和引用，也能查看任务进度。
- **[通用对话与网页共享](docs/guide.md#通用对话与网页共享)** · 普通网页点扩展图标打开侧栏提问，可引用选区、框选截图或 `@` 共享最多 10 个标签页。
- **[浏览器操作](docs/guide.md#浏览器操作)** · 按对话在「+」菜单开启，让 AI 展开、翻页、搜索并附来源；打开链接走后台标签页。
- **字幕、翻译与播放器**：时间戳跳播、划词朗读、当前句（`Alt+L`）复读、检索与多格式导出（Markdown / SRT / WebVTT / TXT），双语字幕叠层与画中画跟随，最高 8x 倍速面板。内置免 Key `Index-Translate`、Chrome 端侧翻译与自定义 AI 翻译；支持云端（阿里云百炼 / Groq / 腾讯云 / OpenRouter 等）与本机离线 SenseVoice 语音转写及流式预览。
- **概览与笔记**：简介时间轴章节、自动/手动概览、可选纳入评论与弹幕、Gemini 原生看 YouTube 视频；全标签常驻笔记草稿抽屉、模板化导出（可嵌 WebP 关键帧）与自定义快捷键。
- **多模态对话与微件**：支持长视频多步检索、批量总结、跨视频 `@` 引用、`/` 技能指令、划词解释、截图批注与附件上传；支持 `/generative_ui` 交互微件、原生图表与分步图解、播放器控制、外部 MCP、思考强度滑轨、原生联网搜索与朗读。
- **窗口与备份**：支持浏览器原生侧边栏、置顶画中画/独立窗口与本地 `.json` 配置备份（默认脱敏，可选含密钥迁移）。覆盖 B 站投稿/番剧/课堂/播单/活动页与 YouTube 视频/Shorts/回放。
- **实时音画伴看（Chrome / Edge）**：MOSS Live / Gemini Live 双向语音互动，支持语音控播、静音打断、文字提问与直播间互动。
- **[安卓端](docs/android.md)** · 免配 Key 转发带时间戳字幕与提示词；配平台后支持手机/平板/折叠屏阅读、总结、追问、直播悬浮字幕、朗读与语音输入，可从扩展扫码迁移配置。
- **[iOS 端（实验版）](apps/ios/README.md)** · 支持 iPhone 与 iPad（iOS 18.5+），共用移动端界面，支持双语字幕阅读、跨 P 与合集检索、概览与章节跳转、图文伴读、视频与普通对话、系统朗读、按需转写、字幕导出与金句卡分享；提供未签名 IPA 供自签安装，不上架 App Store 或 TestFlight。
- **[鸿蒙端（实验版）](apps/harmony/README.md)** · 共用移动端界面，支持字幕阅读与翻译、视频概览、图文伴读、视频与普通对话、朗读、按需转写与听写、系统分享与字幕导出；需用 AGC 调试证书自行签名安装。
- **Agent 接入**：仅装 `biliscript` Skill 即可免登录读 B 站公开字幕；通过 DSH 插件、Skill + CLI 或 MCP 连扩展后可读写双站视频能力。详见 [Agent 接入指南](docs/agent-bridge.md)。

| 字幕精读与检索 | 交互式图解与微件 |
| :---: | :---: |
| ![BiliScript 字幕标签页](assets/demo-subtitle.png) | ![BiliScript AI 对话交互图解](assets/demo-generative-ui.png) |
| **多轮 AI 对话** | **模型与思考强度调节** |
| ![BiliScript AI 对话标签页](assets/demo-ai-chat.png) | ![BiliScript 模型与思考强度选择弹层](assets/demo-model-thinking.png) |

### 交互工具

扩展端聊天支持按需生成沙箱交互工具（直接描述需求或用 `/generative_ui`）：可做训练计划、参数模拟器、混合图表与分步图解。工具可跟随播放进度更新，支持引用参数追问或一键让 AI 修复。Android 端支持原生图表、分步图解与静态图。

## 只用 Skill 读取 B 站公开字幕

- **ChatGPT 网页端**若有「添加 ZIP 文件」入口，下载 [biliscript.zip](plugins/biliscript.zip?raw=true)，在「插件」中直接[导入压缩包](docs/agent-bridge.md#在-chatgpt-中导入插件)。
- **支持本地 Skill 的 Agent** 可将 [SKILL.md](https://raw.githubusercontent.com/Edmund724/BiliScript/main/skills/biliscript/SKILL.md) 保存到个人技能目录下的 `biliscript/SKILL.md`。以 Codex 为例，路径是 `~/.agents/skills/biliscript/SKILL.md`。

只要 Agent 能直接访问 B 站接口并下载字幕，就能这样提问，无需登录 B 站、安装扩展或运行 CLI。

> 请用 biliscript 免登录读取 BV1FyHn6JE86 的中文字幕，总结前两分钟并标出时间点。

也可发送 av 号或带 `?p=2` 的视频链接。客户端无法安装 Skill 时，可[把读取步骤直接发给 Agent](docs/agent-bridge.md#无法安装-skill-时怎么办)。

## 快速开始

> [!NOTE]
> 支持 Chrome / Edge 120+ 与桌面端 Firefox 153+（实时伴看仅 Chromium）。无后端服务器，不售卖或中转 API Key；扩展直连服务商，密钥与历史仅存本机（详见 [PRIVACY.md](PRIVACY.md)）。

> [!IMPORTANT]
> **Firefox 视频文摘**：在「设置 → 外观与阅读」开启浏览器侧边栏模式后，视频页点工具栏图标或按 `Alt+R` 打开侧栏；侧栏收起时点网页「文摘」开浮层。

> **常用开关**：
> - **阅读字体**：在「设置 → 外观与阅读 → 阅读字体」按需下载 MiSans（约 14.4 MB，安装约 20.1 MB）。
> - **画面字幕与 SRT**：B 站普通投稿可本机识别画面字幕（首次下载约 6.3 MB 模型，详见[数据用途与流量](PRIVACY.md#画面字幕识别)）；双站均支持导入 UTF-8 SRT（≤ 5 MB）并校对保存为「本地校对」轨，清缓存与自动淘汰均保留。
> - **转写策略**：默认「按需自动」（发起总结/对话/概览或 AI 字幕时触发，付费平台可能计费）；可在设置改为「从不自动」。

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

### 3. 安装 iOS 端（实验版）

在 iOS 18.5 及以上的 iPhone / iPad 上，从 [GitHub Releases](https://github.com/Edmund724/BiliScript/releases) 或 [CNB Releases](https://cnb.cool/Edmund724/BiliScript/-/releases) 下载以 `-iOS-unsigned.ipa` 结尾的文件，并核对发行说明中的 SHA-256 校验值。未签名 IPA 需通过 AltStore、SideStore、Sideloadly、轻松签、爱思助手或 Xcode 等工具自行签名安装（免费个人 Apple ID 通常有 7 天有效期限制）；不提供 App Store、TestFlight 或应用内更新。步骤与分享扩展限制见 [iOS 实验版说明](apps/ios/README.md)。

### 4. 安装鸿蒙端（实验版）

在 HarmonyOS 5.0.5（API 17）及以上设备上，从 [GitHub Releases](https://github.com/Edmund724/BiliScript/releases) 或 [CNB Releases](https://cnb.cool/Edmund724/BiliScript/-/releases) 下载以 `-HarmonyOS-unsigned.hap` 结尾的文件，并核对发行说明中的 SHA-256 校验值。未签名 HAP 不能直接安装，需按[鸿蒙端说明](apps/harmony/README.md#未签名-hap-自签安装与限制)在华为 AGC 申请调试证书与绑定设备的调试 Profile，在本机用 `hap-sign-tool.jar` 签名后通过 HDC 安装。

### 5. API Key 与外部连接

字幕翻译（默认免 Key `Index-Translate`）与联网搜索（默认开启，官方原生优先、免 Key 第三方兜底）开箱即用。

1. **总结与对话**：预设置顶免费平台 [ModelScope](https://modelscope.cn/)（每日签到积分）、[SenseNova 商汤](https://platform.sensenova.cn/console/keys)、[AMD Radeon Cloud](https://developer.amd.com.cn/radeon/tokenfactory)，也支持任意 OpenAI / Anthropic / Gemini 协议端点。
2. **无字幕转写**：默认推荐 [阿里云百炼](https://bailian.console.aliyun.com/?tab=model#/api-key)（北京地域，每月 10h 免费，建议开启「用完即停」），或选免 Key 的本机离线 SenseVoice（首次下载约 230 MiB）；亦支持 Groq、腾讯云 ASR、OpenRouter、硅基流动、DeepSeek、必剪（实验性）、本地 Whisper 与 Magpie WorkBuddy 转写。各平台额度与直播字幕细节见 [配置与排障指南](docs/guide.md#语音识别无字幕视频转写)。
3. **Agent 桥接**（详见 [Agent 接入指南](docs/agent-bridge.md)）：
   - **DSH 插件（免 CLI）**：在 DSH「插件 → 添加插件」填 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` 并完成 4 位码配对。
   - **Skill + CLI / MCP**（需 Node.js 22.20+）：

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
| [鸿蒙端安装与编译说明](apps/harmony/README.md) | 未签名 HAP（实验版）自签安装限制、AGC 调试证书与 Profile、使用方式、源码编译与验收方法 |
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

本项目源码公开，使用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)，其中包含针对特定主体的限制。上游项目和第三方组件各自适用原许可。在扩展、Android、iOS 与鸿蒙端的「设置 → 关于 BiliScript → 项目许可与第三方声明」可离线查看随包声明。

## 免责声明

- **本地数据**：API Key、平台配置、笔记、对话与伴看历史及字幕缓存等保存在本地浏览器扩展存储中（其中 API Key 等敏感配置以明文形式存储在本地设备，本项目无后端服务器且不提供开发者云端同步服务；仅部分非敏感偏好设置可随浏览器账号同步）。请妥善保管您的设备、浏览器配置文件及导出的文件（详见 [PRIVACY.md](PRIVACY.md)）。
- **用户责任**：请仅访问有权查看的内容，需登录时先登录对应账号，遵守 B 站、YouTube 用户协议、第三方模型服务条款及相关法律法规。因使用本项目而产生的任何后果均由用户个人承担，与开发者无关。
- **版权声明**：「哔哩哔哩」及「Bilibili」名称、LOGO 及相关图形是上海幻电信息科技有限公司的注册商标或商标。本项目与哔哩哔哩及其关联公司无任何关联、合作、授权或背书关系。
