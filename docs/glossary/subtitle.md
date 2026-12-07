# 字幕与缓存域词表（Subtitle & IDB v4）

返回根索引：[GLOSSARY.md](../../GLOSSARY.md) · 相关架构裁决：[ADR-0010](../adr/0010-layered-storage-and-extension-idb.md)、[ADR-0012](../adr/0012-multi-site-and-youtube-core.md)、[ADR-0013](../adr/0013-youtube-sabr-asr-pipeline.md)。

## 字幕轨道与双语

### 字幕与双语副轨

一条时间轴字幕轨由归一化条目 `{from, to, content}` 构成；无原生字幕时在支持站点可经 ASR 生成。同视频可并列展示主/副轨（双语），上下行顺序由 `bilingualDisplayOrder`（`original-first` / `translation-first`）统一驱动面板、叠层与导出。

按来源分为原生人工轨（`manual-cc`）、**平台自动字幕**（B 站 `bili-ai` 标 `（B 站 AI）`，YouTube `youtube-auto` 标 `（YouTube 自动）`，紧凑 trigger 保持裸语言名）与扩展转写伪轨（`asr`）。语种族经 `getLangFamily` 归一：跨语种原生多轨默认零 Token 配对原生真轨（支持手动切 AI 精翻）；单语种与 ASR 伪轨开启双语时走 AI 译文副轨并过滤同语种族目标语。双语纯策略单源收口于 `extension/subtitle/bilingual-policy.ts`，供文摘面板与播放器实时字幕翻译共用。B 站轨道身份取 `id_str` 避免 `> 2^53` 精度丢失。

- 代码锚点：`extension/subtitle/bilingual-policy.ts`、`extension/subtitle/fetcher.ts`、`extension/subtitle/translated-track-session.ts`、`extension/reader/secondary-subtitle.ts`
- _Avoid_: 转录、transcript、把同语种族繁简轨配成假双语、把副轨与主轨混入同一份正文或装载态

### 平台自动字幕

站点自身机器轨（B 站 `ai-*` 与 YouTube `kind: "asr"`），与扩展自配 `asr` 伪轨严格隔离：不得写入 `id_asr:` 缓存命名空间或触发扩展 ASR 孤儿清理；无标点断句与双语 AI 精翻走 `extension/subtitle/segmentation.ts` 与 `extension/subtitle/boundary-protocol.ts`（`boundary-v3`）。

- _Avoid_: 把 YouTube `kind: "asr"` 归入扩展 `asr` 伪轨、在 YouTube 标注 `（B 站 AI）`

### 字幕接受事务

字幕成为当前视频生效字幕的唯一事务：按 `from` 稳定排序 → 写状态与 `fetchState = "ready"` → 清无字幕原因 → 触发热评与 `subtitle-ready`（派生导出文本惰性构建，换片清空）。URL 变化编排须在 `reset` 前同步递增 `fetchRunId`，旧抓取落盘前比对失败即抛 `STALE_RUN` 让位。

双语副轨走并列事务 `acceptSecondarySubtitle` 与 `secondary-subtitle-ready`，不污染主轨态或热评。跨站社区信号账本（热评/弹幕）与页面元数据提取单源收口于 `extension/subtitle/site-content-gateway.ts`（站点 DOM 适配见 `extension/bilibili/host-adapter.ts`、`extension/youtube/host-adapter.ts`）。

- 代码锚点：`extension/subtitle/commit.ts`、`extension/subtitle/core.ts`、`extension/subtitle/site-content-gateway.ts`
- _Avoid_: 手抄字幕落账序列、把主副两条接受事务合并、在 `reset` 内部迟到递增 `fetchRunId`

### 字幕轨身份

字幕轨在缓存键里的六态封闭判别联合（`track` / `url` / `lang` / `asr` / `translated` / `track-translated`），优先级 `id > url > lang` 与变体前缀判据单源收口于 `extension/subtitle/source-key.ts`。

- 代码锚点：`extension/subtitle/source-key.ts`、`extension/subtitle/cache.ts`
- _Avoid_: 在调用点手拼 `id_asr:` 前缀或复制第二份 URL 归一逻辑

### 字幕预抓取

进视频页或 SPA 换片即起跑原生字幕抓取，复用「字幕接受」事务链，由 `extension/subtitle/subtitle-in-hand.ts` 防重跑，失败 `error` 态由发送闸重试一次。**付费 ASR 护栏**：仅在确认视频真无原生字幕（非页面提取失败）、`asrAutoFallback === true` 且已配置 ASR 时自动回退；已有原生或平台自动字幕时严禁静默触发付费 ASR。

- 代码锚点：`extension/entry/message-handler.ts`、`extension/subtitle/subtitle-in-hand.ts`、`extension/subtitle/kick-subtitle-fetch.ts`
- _Avoid_: 预热（已被快捷提问占用）、给预抓取单开开关

## ASR 音频分片与失败摘要

### 音频分片与片级失败摘要

长音频按固定时长切出的上传单元（YouTube SABR 音轨经离屏分段推流解码），与 AI 总结的「分段小结」互不相干。多站点 ASR 目标装配收口于 `extension/asr/site-session.ts`，fMP4→ADTS 解复用收口于 `extension/asr/adts.ts`。片级失败摘要中 `kind` 是唯一存在判据；面向用户的病因与补救文案由 `extension/core/asr-failure-notice.ts` 单源组装。

- 代码锚点：`extension/asr/site-session.ts`、`extension/asr/adts.ts`、`extension/asr/chunker.ts`、`extension/asr/pipeline.ts`、`extension/core/asr-failure-notice.ts`、`extension/youtube/sabr-session.ts`
- _Avoid_: 与「分段小结」混称、把片级失败与管线整体失败混为一谈

## 扩展源 IndexedDB v4 与缓存宿主

### IDB v4 字幕与产物存储契约

后台单点持有扩展源 IndexedDB（`biliscript-subtitle-store`），托管大体积字幕与派生 AI 产物（Content 经 `extension/subtitle/store-client.ts`、Offscreen 经 `extension/ai/segment-cache-proxy.ts` 走消息 RPC，SW 直调）：

- **缓存表分层**：`subtitle_pages` 仅存轻页头与 `trackIndex`；`subtitle_tracks` 按需分表存 `raw / segmented / translated` 正文并级联删除；`ai_artifacts` 托管 L1 目录、概览与分段小结；`store_meta` 维护增量字节账本与幂等迁移标记。
- **配额与淘汰**：按 `store_meta` 增量账本与 `by_lastUsed` 游标逐条回收，同步 `videoCacheMaxMb` 配额上限。
- **用户资产隔离（防数据丢失）**：`conversation_meta`、`conversation_messages`、`chat_images`（原生 `Blob`）与 `note_highlights` 独立存储，**严禁参与视频缓存字节 LRU 淘汰**。

- 代码锚点：`extension/subtitle/idb-store.ts`、`extension/subtitle/subtitle-cache-handler.ts`、`extension/subtitle/store-client.ts`、`extension/core/cache-lru.ts`
- _Avoid_: 在网页源 IDB 写缓存、在 Offscreen 侧引入 `chrome.storage` 垫片、用 `getAll()` 扫全表算容量
