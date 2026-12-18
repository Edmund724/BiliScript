# 配置与排障指南

在 B 站或 YouTube 视频页打开右侧文摘面板，点击右上角齿轮按钮即可打开「设置」抽屉（所有改动即改即存；对话、概览与解释、字幕翻译可各自独立指定模型）。

> **全部功能均可纯免费使用**：字幕精读、双语翻译与联网搜索均内置免 Key 方案；AI 总结与对话、无字幕语音转写均可使用免费 API 平台，且配置页面的预设列表已将免费平台排在最前面。

## 字幕翻译（内置免 Key 开箱即用）

字幕翻译已支持内置免 Key 的 **Bilibili Index-Translate**，无需配置任何 API Key 即可直接在 B 站或 YouTube 视频页触发双语字幕翻译；其引擎与模型选择与「总结 / 对话 / 选区讲解」使用的通用 AI 平台完全解耦，不会互相覆盖：

- **默认免费源**：进入「设置 → 字幕翻译与导出」，「翻译来源」默认选中 `Index-Translate（免 Key）`，「翻译模型」默认 `Index-Translate-35B-A3B`，并可直接切换为 `Index-Translate-9B`（均衡）或 `Index-Translate-2B`（轻量）。
- **Chrome 内置本地翻译**：在支持 Built-in Translator API 的 Chrome 浏览器中，可选用浏览器端侧离线翻译模型，无需 API Key。
- **硅基流动 / 自定义 AI 平台**：支持使用硅基流动翻译模型（默认复用语音识别已填的硅基流动 Key），或将「翻译来源」切为 `自定义 AI 平台` 并选用已启用平台中的任意模型。

## AI 模型平台（总结、对话与可选翻译）

1. 进入「设置 → AI 模型平台 → + 添加平台」，选择内置预设或「自定义」。
2. 确认接口协议（**OpenAI 兼容 / Anthropic / Gemini 原生**，切换协议时预设 Base URL 会自动联动）。
3. 粘贴 API Key，点击模型名右侧箭头拉取可用模型（内置目录会自动标注上下文窗口及「思考」「图片」能力徽标），点击「测试」验证通过后自动保存。

- **思考强度调节**：点击对话发送框底部的模型胶囊，可通过滑轨切换思考档位（`Default` / `Off` / `Minimal` 至 `Max`），扩展会自动转换为目标平台对应的请求参数。
- **免费方案（预设列表已置顶）**：
  - **ModelScope（魔搭）**：前往 [ModelScope 官网](https://modelscope.cn/) 注册登录，在用户页或 API 管理页创建 `ms-` 开头的 SDK Token（详见 [ModelScope API 文档](https://modelscope.cn/docs/intro/model-service)），每日签到赠送的免费积分即可满足日常总结与对话。
  - **SenseNova 商汤（免费）** / **AMD Radeon Cloud（免费）** / **Intern 书生·端砚（免费）**：均提供免费 API 额度，其中书生·端砚可在 [TokenPlan 控制台](https://discovery.intern-ai.org.cn/token-plan/home?tabIndex=0) 创建 API Key 并调用 `Sage-A1.5`、`Sage-S2.1-Flash`、`intern-s2` 等模型。

### 兼容性状态词表

本文档中的 AI 模型平台与语音识别（ASR）支持清单统一采用以下 4 级状态词表，区分「已实测推荐」与「仅协议跑通」：

| 状态 | 含义 | 使用建议 |
| :--- | :--- | :--- |
| `verified` | **已实测稳定推荐**：核心链路（流式输出、工具调用、思考控制或句级时间戳）经实测验证 | 日常首选，优先推荐 |
| `compatible` | **接口/协议已通，未做全量质量基准**：协议与内置目录已适配，具体稳定性与能力以目标模型为准 | 可正常接入，按模型目录徽标选型 |
| `limited` | **仅部分能力可用**：存在明确能力或配额边界（如不支持视觉、无原生联网、无句级时间戳或免费额度受限） | 适合特定场景，需注意对应能力限制 |
| `experimental` | **实验性支持**：强依赖本地部署环境、自定义端点或上游实现差异 | 仅建议进阶用户按需自测 |

### 平台兼容性清单（15 家内置预设 + 自定义，免费平台置顶）

| 平台 | 状态 | 支持协议（默认加粗） | 能力边界与说明 |
| :--- | :--- | :--- | :--- |
| **ModelScope（免费）** | `limited` | **OpenAI** / Anthropic | 每日签到免费积分；内置目录模型以纯文本为主（不支持视觉），无原生联网且受每日积分上限约束 |
| **SenseNova 商汤（免费）** | `limited` | **OpenAI** / Anthropic | 免费通道；无原生联网，模型范围与限流受平台策略约束 |
| **AMD Radeon Cloud（免费）** | `limited` | **OpenAI** / Anthropic | 免费算力通道；Anthropic 通道支持思考强度参数，无原生联网且可用模型与限流随平台波动 |
| **Intern 书生·端砚（免费）** | `limited` | **OpenAI** / Anthropic | 上海人工智能实验室 [TokenPlan](https://discovery.intern-ai.org.cn/token-plan/home?tabIndex=0) 免费科研模型通道（支持 `Sage-A1.5`、`Sage-S2.1-Flash`、`intern-s2` 等）；无原生联网，可用模型与限流受平台策略约束 |
| **DeepSeek** | `verified` | **Anthropic** / OpenAI | 支持思考强度调节与官方端点原生联网搜索；纯文本模型不支持图片输入（以目录「图片」徽标为准） |
| **Google Gemini** | `verified` | **Gemini 原生** / OpenAI | 支持思考档位、视觉输入、原生 Google 搜索、YouTube 公开视频原生看视频（仅官方端点，不支持 Vertex AI）与 Gemini Live 凭据复用 |
| **阿里通义千问（Qwen）** | `compatible` | **OpenAI** / Anthropic | 已适配内置目录与思考开关；视觉与上下文能力随所选具体模型而异 |
| **智谱 GLM** | `compatible` | **OpenAI** / Anthropic | 已适配内置目录与思考开关；视觉能力仅限 GLM-V / 新版多模态模型 |
| **月之暗面 Kimi** | `compatible` | **OpenAI** / Anthropic | 已适配内置目录与思考开关；联网搜索需搭配内置免 Key 第三方搜索链 |
| **MiniMax** | `compatible` | **Anthropic** / OpenAI | 已适配内置目录与思考模式；M2 系列仅文本，M3 系列支持视觉 |
| **Mimo** | `compatible` | **OpenAI** / Anthropic | 已适配内置目录与思考开关，未做全量质量基准 |
| **Opencode Go** | `compatible` | **OpenAI** / Anthropic | 已适配会话头与目录，能力随上游路由模型而异 |
| **OpenRouter** | `compatible` | **OpenAI** / Anthropic | 多厂商聚合网关；思考参数、视觉与工具调用稳定性取决于上游路由模型 |
| **阶跃星辰（Stepfun）** | `compatible` | **OpenAI** / Anthropic | 已适配 Anthropic 思考强度参数，未做全量质量基准 |
| **llama.cpp（本地）** | `experimental` | **OpenAI** / Anthropic | 本地免 Key 部署；无内置上游目录元数据，工具调用、视觉与思考参数高度依赖本地模型与 llama.cpp 版本 |
| **自定义端点** | `experimental` | OpenAI / Anthropic / Gemini 原生 | 直连兼容端点；无内置目录元数据（仅已知官方域名可识别原生能力），流式工具调用与视觉行为以服务端为准 |

## 语音识别（无字幕视频转写）

无字幕语音转写优先推荐以下免 Key 或带免费额度的内置预设：

- **阿里云百炼（默认推荐 · 国内直连）**：前往 [阿里云百炼 API-KEY 页](https://bailian.console.aliyun.com/?tab=model#/api-key) 创建**华北2（北京）地域**通用 API Key，享每月 10 小时免费额度（`paraformer-v2`）。请在百炼控制台主动开启默认关闭的 **「免费额度用完即停」** 开关，避免超额扣费。
- **浏览器内置离线（SenseVoice · 免 Key，预设第 2 位，仅 Chrome / Edge）**：无需注册账号、无需 API Key，也不需要自建后端进程。首次转写前按需下载约 230 MB 的量化模型（`sensevoice-small-int8`，优先走 ModelScope 国内直连源，支持切换 HuggingFace 备用源）并缓存于浏览器本地；基于多线程 WASM CPU 推理并在空闲 3 分钟后自动释放内存；支持中/粤/英/日/韩与句级时间戳，永久离线免费。**仅限 Chromium 浏览器（Chrome / Edge）**，桌面端 Firefox 隐藏该预设，请继续使用云端平台或自建服务。
- **Groq（推荐 · 需国外网络）**：前往 [Groq Console](https://console.groq.com/keys) 创建 `gsk_` API Key，需国外网络环境，享每日 8 小时免费额度 / 20 RPM，支持 `whisper-large-v3-turbo` 与 `whisper-large-v3`。
- **腾讯云 ASR（国内直连）**：前往 [腾讯云 API 密钥管理](https://console.cloud.tencent.com/cam/capi) 创建子账号 `SecretId` / `SecretKey` 并开通语音识别服务（详见 [腾讯云 ASR 图文配置教程](./tencent-asr.md)），享每月 10 小时标准版免费通用引擎（`16k_zh` / `16k_zh-PY` / `16k_en`），可选填 `AppID` 额外开启每月 5 小时极速版免费额度，无需自备 COS。
- **OpenRouter（需国外网络 · 免费模型）**：前往 [OpenRouter Keys](https://openrouter.ai/keys) 创建 `sk-or-v1-` API Key，需国外网络环境，内置 `fish-audio/transcribe-2-pro:free` 免费语音转写模型（受平台限流约束；OpenRouter 音频接口预检要求账户余额与 Key 额度至少 $0.50，免费模型本身不扣费）。

**选型建议**：
- **追求速度与低本地占用**：优先选云端免费平台——国内网络首选 **阿里云百炼** 或 **腾讯云 ASR**（均每月 10h 免费），具备国外网络环境且高频转写长视频首选 **Groq**（每日 8h 免费）。
- **不想注册 Key / 注重音频纯本地不出网 / 离线使用（Chrome / Edge）**：首选第 2 位预设 **浏览器内置离线（SenseVoice · 免 Key）**；若本机已有 GPU 且需要更大参数量模型（如 `whisper-large-v3`），再考虑自建「本地 Whisper 服务」。

浏览器扩展和 Android 均可在语音识别平台中选择 **必剪（免 Key · 实验性）**。音频会上传至必剪云端，无需提供 API Key 或 B 站登录凭据。浏览器首次使用时请授权必剪接口和音频上传域名。长音频按 5 分钟分段串行转写，连续使用可能触发风控。遇到 412 会停止转写，请稍后重试或手动切换平台。

此外仍支持硅基流动（`XingChenAGI/*` 系列模型已转为按量计费）、复用官方 DeepSeek AI Key 或接入本地兼容 Whisper 接口的服务（状态含义同上方兼容性状态词表）：

| 平台 / 模型 | 状态 | 计费 / 额度 | 时间戳与特性 |
| :--- | :--- | :--- | :--- |
| **阿里云百炼** `paraformer-v2` | `verified` | 每月 10h 免费 | **默认推荐**，国内直连，带句级时间戳（3 并发）；需北京地域 Key 并建议开启「用完即停」 |
| **必剪** | `experimental` | 免 Key | 云端识别，提供句级时间戳，连续使用可能触发风控 |
| **浏览器内置离线** `sensevoice-small-int8` | `verified` | 永久离线免费（免 Key） | **仅 Chrome / Edge**；首次按需下载约 230 MB，多线程 WASM CPU 推理，空闲 3 分钟释放内存，支持中/粤/英/日/韩与句级时间戳 |
| **Groq** `whisper-large-v3-turbo` / `whisper-large-v3` | `verified` | 每日 8h 免费 | **推荐（需国外网络）**，带句级时间戳，20 RPM |
| **腾讯云 ASR** `16k_zh` / `16k_zh-PY` / `16k_en` | `verified` | 每月 10h 免费（可选填 AppID + 极速版 5h） | 国内直连，带句级时间戳，`SecretId` + `SecretKey` 鉴权，无需自备 COS |
| **OpenRouter** `fish-audio/transcribe-2-pro:free` | `compatible` | 免费模型（需 ≥ $0.50 余额预检，不扣费） | 需国外网络，受平台限流约束；账户余额与 Key 额度均需 ≥ $0.50 |
| 硅基流动 `XingChenAGI/XingChenASR-V3.2` 等 `XingChenAGI/*` | `verified` | 按量计费（¥0.000168/秒） | 已转为按量计费，带句级时间戳 |
| 硅基流动 `FunAudioLLM/SenseVoiceSmall` | `limited` | 以平台当前定价为准 | 无句级时间戳，仅按分片粗定位 |
| 硅基流动 `Qwen/Qwen3-ASR-1.7B` | `compatible` | 按量计费 | 收费模型（见 [硅基流动定价](https://siliconflow.cn/pricing)） |
| DeepSeek 语音转写 | `compatible` | 按秒计费（$0.116/小时） | 复用 AI 平台官方 DeepSeek Key，自动识别语言，无原生时间戳（按分段估算） |
| 本地 Whisper 服务 | `experimental` | 本地免费 | 免 Key 本地部署，时间戳与速度取决于本地模型与服务端实现 |

## 联网搜索（原生优先 + 免 Key 兜底）

点击对话输入栏左下角「+」工具菜单勾选「联网搜索」即可开启（首次开启会提示数据流向）。回答附带可展开的搜索时间线、来源链接与 `[n]` 内联引用。

- **官方原生联网搜索优先**：当当前对话平台使用 **OpenAI**（带搜索能力的模型）、**Anthropic**、**Google Gemini** 或 **DeepSeek** 官方接口时，优先直接调用对应厂商的原生联网搜索，无需额外配置搜索 Key。
- **第三方搜索兜底**：其余平台（或原生搜索不可用时）自动走第三方搜索链：

| 平台 | 接入形态 | 免费额度 / 计费说明 |
| :--- | :--- | :--- |
| **Tavily（默认链首）** | 内置免 Key | 开箱直连，无须注册账号；填入自有 Key 后享每月 1,000 credits |
| Exa | 自备 Key | 每月 10 美元赠送额度（新号另赠 10 美元），7 美元 / 1,000 次 |
| Firecrawl | 内置免 Key | 开箱直连，无须注册账号；亦支持填入自有 Key |

**排序与回退机制**：「设置 → 联网搜索」支持拖拽调整第三方平台优先级，单轮搜索上限默认 5 次（可调 1–20）：
- **智能回退（默认）**：按列表顺序逐家回退，总预算 30 秒；单引擎连续失败 3 次自动进入 5–60 分钟指数退避冷却，5 分钟内相同查询命中本地缓存直接复用。
- **单选平台**：仅请求指定第三方搜索引擎，失败不回退。

## 实时音画伴看（多模态互动）

在「设置 → 实时伴看」添加伴看平台，即可在 B 站视频页通过播放器控制栏清晰度旁的伴看按钮（或进入 B 站直播间）启动双向语音互动（该功能目前仅在 Chromium 浏览器的 B 站页面提供）：

- **MOSS Live**：填入 MOSS Live 官方 API Key（默认 Base URL `https://api.mosi.cn`，模型 `moss-live-1.0`）。
- **Gemini Live**：支持 Google Gemini 原生多模态实时协议（如 `gemini-3.8-live`）。若已在「AI 模型平台」配置 Google Gemini，可直接一键复用凭据，并支持开启原生 Google 搜索查证。

## 配置备份与迁移（纯本地 `.json`）

在「设置 → 快捷键、数据与外部连接 → 配置备份与迁移」中，可将个人工作流（AI / 语音转写 / 实时伴看 / 联网搜索平台与模型路由、自定义 `/` 技能、笔记导出模板、快捷键与偏好设置）导出为纯本地 `.json` 备份包：

- **默认脱敏分享**：不勾选「包含 API Key 密钥」时，导出的 `biliscript-config-YYYY-MM-DD.json` 会将所有平台的 API Key 置为空字符串，适合公开分享工作流。
- **本人跨浏览器迁移**：勾选「包含 API Key 密钥」后，导出的文件会标记为 `biliscript-config-with-keys-YYYY-MM-DD.json` 并保留明文密钥，请妥善保管，切勿发至公开群聊或代码仓库。
- **双模式导入与新域名一键授权**：导入时默认采用「合并配置（推荐）」，自动保留本机已配平台的非空 API Key 与独有平台，同名 `/` 技能更新、新技能追加；也可切换「完全覆盖」用于整机还原。若导入了当前浏览器尚未授权的自定义接口域名，导入成功后点击「一键授权新域名」即可批量完成授权。
- **不包含的内容**：视频历史/字幕缓存、本地 Agent 桥接配对令牌及宿主机外部 MCP 配置均不会写入备份包。

## 常见问题（FAQ）

### 为什么有些视频没有字幕？

播放器无原生字幕轨时，配置语音识别平台并开启「无字幕自动语音识别」后会自动提取音频转写（B 站与 YouTube 均支持）；已有原生字幕或平台自动字幕的视频不会触发自动转写。YouTube 视频若遇原生字幕临时无法提取，可在字幕区空态手动点击「使用语音转写」。

### 模型下拉列表为空或点击「测试」报错怎么办？

依次检查：
1. 首次点击拉取箭头时，是否在浏览器弹窗中授予了该域名访问权限；
2. API Base URL、API Key 与模型名称是否正确且网络可达；
3. 若第三方平台未实现 `/v1/models` 接口，直接在模型框手动输入模型名称即可。

### 支持哪些浏览器？

支持 **Chrome / Edge 120 及以上** 与 **桌面端 Firefox 153 及以上**（不支持移动端 Firefox）。

Firefox 版支持核心文摘阅读、双轨翻译、概览、AI 对话、批量总结、语音朗读、金句导出、本地 Agent 桥接与云端/自建无字幕语音转写；浏览器原生侧边栏、浏览器内置离线语音识别、实时音画伴看与原生视频画中画（Video PiP）双语字幕动态跟随目前仅在 Chrome / Edge 等 Chromium 浏览器提供。

### 开启代理软件时，语音转写提示「音轨下载或解码失败」怎么办？

B 站音轨 CDN 依赖本地运营商 Local DNS 进行机房调度与防盗链鉴权，代理客户端接管 DNS 易因节点错位被拒连：
1. **推荐解法（无 DNS 泄漏）**：在代理软件的 DNS 设置中，将 **Direct Nameserver（直连 DNS）** 设为 `system`（或路由器 IP `192.168.1.1`），让国内直连流媒体走本地解析；
2. **快捷解法**：开启代理软件的「追加系统 DNS」，或在转写期间临时暂停系统代理。

### ModelScope 提示积分不足或语音转写失败怎么办？

ModelScope 请先前往官网完成当日签到领取免费积分；语音转写失败请查看面板报错提示（已区分 Key 无效、额度不足、限流、防盗链或网络异常），在对应平台核对地域、网络或额度设置，或切换至阿里云百炼（国内直连，每月 10h 免费）、Groq（需国外网络，每日 8h 免费）、腾讯云 ASR（国内直连，每月 10h 免费）或 OpenRouter（需国外网络，免费模型 `fish-audio/transcribe-2-pro:free`，音频接口预检需账户余额与 Key 额度 ≥ $0.50）。硅基流动 `XingChenAGI/*` 系列模型已转为按量计费，如需避免扣费请在设置中切换其他免费额度平台。

### 联网搜索没生效怎么排查？

1. 确认对话输入栏左下角「+」工具菜单中已勾选「联网搜索」，且当前所选对话模型支持工具调用（Function Calling）或处于官方原生联网搜索白名单；
2. 查看提示属于「未配置」还是「全部在冷却中」（后者等待几分钟自动恢复）；
3. 检查搜索模式是否误设为「单选」某一家，切回「智能回退」即可自动按序兜底。
