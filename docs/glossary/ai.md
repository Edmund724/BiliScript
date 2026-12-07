# AI 总结、检索、协议与对话域词表（AI & Chat）

返回根索引：[GLOSSARY.md](../../GLOSSARY.md) · 相关架构裁决：[ADR-0005](../adr/0005-provider-http-dual-relay.md)、[ADR-0006](../adr/0006-upstream-model-facts-snapshot.md)、[ADR-0007](../adr/0007-long-video-state-relay-and-hybrid-retrieval.md)、[ADR-0010](../adr/0010-layered-storage-and-extension-idb.md)。

## 总结阶梯、概览与长视频上下文

### 阶梯与素材预算

素材在单发预算内一次成稿；超出预算时，概览走滑动状态接力（`StateRelayCard`），对话走单跳混合召回，Map-Reduce 仅作冷兜底与单发溢出回落。触发上下文超长错误时执行三级回落：单发转分段 → 预算按 `0.5` 倍收紧整轮重跑（缓存键带 `_b50` 隔离）→ 提示换更大窗口模型。输出预算、会话内学习上限、空正文重试扩容与溢出分类单源收口于 `extension/ai/output-budget.ts`。

- 代码锚点：`extension/ai/ladder.ts`、`extension/ai/budgeter.ts`、`extension/ai/output-budget.ts`、`extension/ai/state-relay.ts`、`extension/ai/map-reduce.ts`、`extension/ai/cost-guard.ts`
- _Avoid_: 降级（阶梯不是报错降级）、窗口/配额（与模型窗口混淆）

### 概览、分章计划、成稿笔记与压缩摘要

- **概览**：全片简介 + 章节列表 + 金句；分章来源优先级为「简介/热评时间戳目录 > 站点官方章节 > AI 自由分章」，由**分章计划**（`extension/ai/chapter-plan.ts`）一次性推导提示词、给定章节与末章界 `graft` 闭包。
- **成稿笔记**：AI 总结阶梯产出的完整 Markdown 中间产物（非用户笔记库）；`extension/notes/` 负责字幕与模板化 Markdown / Obsidian 导出（支持 `{{videoId}}` / `{{site}}` 与兼容别名 `{{bvid}}`）。
- **分段小结**与**压缩摘要**：超预算分段压缩的中间产物，缓存于 SW 托管的 `ai_artifacts`，作为长视频追问的常驻有界上下文。
- **YouTube 原生看片运行契约**：`extension/ai/youtube-native-video.ts` 统一收口官方 Gemini 端点与站点准入、`STATIC` / `AGENTIC` 计划推导及静态回落，供概览与对话共享。

- 代码锚点：`extension/ai/analysis.ts`、`extension/ai/analysis-orchestrate.ts`、`extension/ai/chapter-plan.ts`、`extension/ai/youtube-native-video.ts`、`extension/ai/segment-cache.ts`、`extension/notes/render.ts`
- _Avoid_: 总览、小总结、在编排层二次判断 `chapterSource.kind`

## AI v4 缓存与单跳检索架构

### KV 前缀缓存锁

多轮对话中保持顶层 `system` 与静态 `tools` 定义不可变，最大化跨轮 Prompt Cache 命中率：

- **静态顶层前缀**：`extension/ai/context.ts` 仅将固定系统提示词、视频元数据与静态目录/摘要放于顶层 `system`；每轮动态召回的字幕窗口与帧提示附于当轮 `user` 消息，不改写前缀。
- **静态工具表与软拦截**：`extension/ai/tool-loop.ts` 在循环全程保持 `tools` 稳定，超限通过 `role: "tool"` 软拦截，严禁中途追加 `role: "system"` 击穿缓存；Anthropic 适配器在系统块、工具表与历史尾部挂 `ephemeral` 滚动缓存断点（`extension/ai/adapters/anthropic.ts`）。

### 意图分流与 25s Contextual BM25 + RRF 单跳混合召回

长视频或超预算对话严格遵守单跳（Single-Hop）上限，不引入本地或远程向量引擎（[ADR-0007](../adr/0007-long-video-state-relay-and-hybrid-retrieval.md)）：

- **意图分流与模式锁**：区分宏观全片总结与局部细节问答，结合 `transcriptMode`（`"full" | "hybrid"`）在会话级锁定模式，防止中途切换击穿前缀缓存。
- **交互锚点直通**：划词解释、显式时间戳或当前播放进度指代提问跳过路由模型，零额外首字延迟抽取局部窗口。
- **25s Contextual BM25 + RRF**：`extension/ai/l0-bm25.ts` 将字幕按语义窗切分并附上下文标题前缀，以 `Intl.Segmenter` 词级 + 中文二元组双通道打分（Offscreen 内存按槽缓存并随字幕槽联动淘汰）；`extension/ai/chat-hybrid-retrieval.ts` 并发本地 BM25 与极简 L1 路由（高置信 BM25 可免路由直出）后做 RRF 融合并按字符预算截断。

- 代码锚点：`extension/ai/chat-hybrid-retrieval.ts`、`extension/ai/l0-bm25.ts`、`extension/ai/l1-directory.ts`、`extension/ai/ladder.ts`
- _Avoid_: 多轮 Agent 自主检索循环、引入本地或远程 Float32 向量块 / Embedding 引擎、第三方中文分词词典

### 滚动摘要锚点与工具结果折叠

超长多轮会话通过持久化于 `conversation_meta` / `conversation_messages` 的 `summaryAnchor` 记录已压缩历史边界，并在后续装配时折叠过期轮次的大体积工具返回，兼顾上下文容量与前缀稳定。

- 代码锚点：`extension/ai/context.ts`、`extension/ai/conversation.ts`、`extension/chat/conversation-types.ts`、`extension/subtitle/idb-store.ts`

## 平台、协议、思考档位与存储边界

### 激活平台、平台协议与思考三层边界

- **激活平台**：概览、选区解释与对话共用单趟 `resolve-ai-provider` 解析「当前平台 + API Key」（`extension/ai/active-provider.ts`）。
- **平台协议**：封闭词表 `AiProtocol`（`"openai" | "anthropic" | "gemini"`，叶模块 `extension/ai/protocol-vocab.ts`），经 `extension/ai/protocol-adapter.ts` 单点分派至对应适配器。
- **三层思考事实与只读模型目录**：
  1. 名词层：`extension/ai/compat-vocab.ts` 与 `extension/ai/platform-identity.ts`（平台怪癖与身份解析）。
  2. 档位事实层：构建期快照 `extension/ai/catalog/models-dev-thinking.generated.ts` + `extension/ai/thinking-profiles.ts`（封闭中转词 `ThinkingVocabulary`）。
  3. 线格式与装配层：`extension/ai/thinking-wire-map.ts` 与唯一装配入口 `extension/ai/plan-thinking.ts`。
  4. 只读模型目录（`extension/ai/model-catalog.ts`、`extension/ui/lazy-model-catalog.ts`）仅用于设置 UI 展示，永不进请求链或 SW 静态图。

- _Avoid_: 在 adapter 内回抄线格式映射、在 Messages 通道发 `budget_tokens`、让 `protocol` 参与目录查表、将目录产物拖入 SW 静态图

### Provider 模型目录双层存储与 `sync` 配额护栏

为防 `chrome.storage.sync` 单键 `8,192 B` 溢出，`extension/core/ai-provider-store.ts` 将模型目录拆为两层：`sync` 仅存轻量摘要（按软上限动态裁剪并**保证每平台至少保留 1 个主模型**供跨设备回退），`local` 存用户完整勾选清单并优先合并；长文本偏好在 `extension/core/validators.ts` 按 UTF-8 字节上限截断。

### 平台请求代发、联网搜索、设置快照与 Agent Bridge

- **平台请求代发**：短请求走 SW（`extension/core/provider-http.ts`），流式/长请求走 Offscreen 分块端口（`extension/core/provider-http-offscreen.ts`），详见 [ADR-0005](../adr/0005-provider-http-dual-relay.md)。
- **联网搜索**：三家内置预设（`tavily`、`exa`、`firecrawl`，按 `keyless | free-quota | paid` 分类，`extension/core/presets.ts`）；单选无回退，智能模式按 `searchProviderOrder` 回退（付费档受 `allowPaidSearchProviders` 门控）。运行态装配、搜索缓存 IPC 与模型原生联网回落统一收口于 `extension/search/search-runtime.ts`。跨族**凭据引用**（`extension/core/ai-credential-reference.ts`）单向服务 `deepseek-asr` 与 `gemini-live`，不再包含已下线的 DeepSeek Search。
- **设置快照与消息守卫**：`extension/core/settings-snapshot.ts` 为 SW 热路径提供无 write-through 只读快照（内联失效 + `storage.onChanged` 保鲜）；`extension/core/message-router.ts` 与 `extension/shared/messaging-protocol.ts` 在派发前统一校验 `offscreen` 来源标签与最小 schema。
- **Agent Bridge**：SW 侧经 `ws://127.0.0.1` 连接本地守护进程的配对与命令分发栈，收口于 `extension/agent-bridge/auth.ts` 与 `extension/agent-bridge/background.ts`。

## AI 对话存储与回合控制

### IDB v4 会话懒水合、SW 原子 RPC 与跨标签同步

- **无限制历史默认值**：`chatHistoryMaxCount = 0` 表示**无限制不裁剪**（仅 `> 0` 时按最近 N 条裁剪，`extension/core/defaults.ts`）。
- **元/体分离与单会话懒水合**：IDB v4 将普通会话与 `"live-text-tool"` 伴看记录拆为 `conversation_meta`（轻量列表头）与 `conversation_messages`（正文与 `summaryAnchor`）。内容页仅持头列表，切换时按单会话 `id` 异步水合；附图以原生 `Blob` 存于 `chat_images`，仅在 IPC 边界按 DataURL 互转。
- **SW 单写者与 `O(1)` 增量同步**：SW 侧串行化原子写/删/裁剪 RPC；跨标签通过轻量信号键（`extension/chat/conversation-storage.ts`）广播 `upsert / delete / clear`，不读写整份历史数组。

- 代码锚点：`extension/chat/conversation-types.ts`、`extension/chat/conversation-storage.ts`、`extension/chat/conversation-store.ts`、`extension/chat/chat-state.ts`

### 图片输入、工具循环与会话并发控制

- **图片输入**：剪贴板图片挂于 `ChatMessage.images`，仅由发送受理时消费；上下文跟随带 `preserveInput` 不误清草稿（`extension/chat/image-compress.ts`、`extension/chat/chat-input-images.ts`）。
- **工具循环与 Offscreen 对话端口**：`extension/ai/tool-loop.ts` 统一承载联网搜索、热评拉取与当前/历史帧抽取（隐藏 `<video>` 空闲自动释放，`extension/chat/historical-video-frame.ts`）；回合状态机与权限预检收口于 `extension/entry/offscreen-chat-port.ts`。
- **拆除会话 / 上下文装载 / 发送闸 / 历史回放**：严格遵循单向等待 DAG（`settled <- switch`、`replay <- sendGate`、`replay` 零等待）；上下文装载优先级固定为 `no-tab -> skip-unchanged -> error -> apply-pinned -> blocked-streaming -> apply-live`；回放按世代号分片让出主线程。

- 代码锚点：`extension/chat/context-load.ts`、`extension/chat/send-gate.ts`、`extension/chat/replay.ts`、`extension/chat/chat-runtime.ts`、`extension/core/context-assembly.ts`
- _Avoid_: 手抄拆除序列、让回放等待在途回合、把工具全文直接写入持久化历史
