# ADR-0010：扩展三层存储架构：`sync` 配额护栏、`local` 密钥与模型目录、扩展源 IndexedDB v4

> 状态：有效

扩展持久化数据按跨端同步配额、明文密钥安全边界、用户资产保护级别与数据体量划分为三层，配合后台只读设置快照双通道失效与单写者原子 RPC 保障并发读写一致性。

## 已定决策

### 1. `sync` 配额护栏、`local` 密钥与模型目录分离、官方凭据单源引用

- **配置与密钥物理分域**：轻量服务商元数据与通用偏好存入 `chrome.storage.sync`；明文 `apiKey`（读出仅暴露脱敏存在态）、独立窗口本机尺寸记忆（`extension/core/detached-bounds-store.ts`）与本地标签位置严格隔离在 `chrome.storage.local`，防止明文密钥跨设备云同步扩散。
- **AI 模型目录双层拆分（`extension/core/ai-provider-store.ts`）**：受 `chrome.storage.sync` 单键 `8,192 B` 平台配额限制，`sync` 仅存按字节上限裁剪后的常用模型摘要（每平台至少保留 1 个主模型确保跨设备回退可用）；完整用户模型清单存 `chrome.storage.local`，读取时优先合并本地全量目录，新设备回落 `sync` 摘要。
- **长文本设置配额护栏**：系统提示词、自定义模板与术语表等长文本配置在校验与落盘层统一执行 UTF-8 字节截断，杜绝单键写爆 `sync` 配额。
- **跨族官方凭据单向引用（`extension/core/ai-credential-reference.ts`）**：语音识别 DeepSeek（`deepseek-asr`）与实时伴看 Gemini Live（`gemini-live`）不设独立 Key 存储，发请求时单向实时读取 AI 族中首个启用且通过严格官方 HTTPS 域名校验（强制 `https:`、默认端口与主机名全等）的记录密钥，消除双写腐化并防止官方 Key 误发往第三方反代。

### 2. 后台只读设置快照与强制双通道失效

- 高频只读配置入口统一消费 `extension/core/settings-snapshot.ts` 维护的后台内存归一化快照（热路径零存储 I/O），**不提供 write-through 写缓存入口**，避免并发 read-modify-write 交错覆盖丢键。
- 因 WebExtension `chrome.storage.onChanged` **不会向发起写入的同一上下文回发事件**，后台修改受辖键必须在落盘完成后**同步执行本进程内联失效**（保证写后即读立即可见），同时订阅 `onChanged` 兜底跨上下文与跨设备同步变更；AI 族失效时单向级联清除 Search 族快照以对齐凭据引用。

### 3. 后台扩展源 IndexedDB、SW 单写者原子 RPC 与单会话懒水合

大体积缓存与用户资产统一托管于后台持有的扩展源 IndexedDB（`extension/subtitle/idb-store.ts`，跨站存储键规则见 [ADR-0012](0012-multi-site-and-youtube-core.md)）；Content Script 与 Offscreen 一律经消息 RPC 访问，后台内部直调：

- **可淘汰视频缓存与受保护用户资产物理隔离**：
  - 视频缓存（字幕页头、按轨拆分正文、长视频派生缓存与增量字节账本）受容量上限约束，通过游标增量淘汰，避免全量扫描与单行大对象读写放大。
  - 用户资产（元/体分离的会话与伴看记录、以原生 `Blob` 存储的对话附图、按视频隔离的划词高亮）**严禁参与视频缓存字节 LRU 静默淘汰**；附图仅在单会话 IPC 边界做序列化转换并随会话删除原子回收。
- **单写者原子 RPC、单会话懒水合与轻量跨标签同步**：后台串行化会话原子写/删/裁剪与伴看记录合并；内容页列表仅持有轻量会话头，切换会话时按需懒水合单条正文；跨标签页通过 `chrome.storage.local` 广播轻量增量信号实现 `O(1)` 同步。
- **写后删幂等迁移**：历史 `chrome.storage.local` 缓存、会话与高亮迁移严格遵循「确认写入 IDB 成功后再置迁移标记或清理旧键」，IDB 失败时保留原数据不静默丢失。

## 考虑过的方案

- **将大体积缓存、对话全文或高亮留在 `chrome.storage.local` 或写入网页源 IndexedDB**：网页源 IDB 按站点隔离且跨上下文不可达；`storage.local` 混存数 MB 图片与全量会话正文会拖慢反序列化并放大多标签页内存占用。
- **在 `sync` 中完全剔除模型列表**：服务商配置以模型列表持久化，全量剔除会导致跨设备同步后非默认平台全部失活，故采用 `sync` 摘要 + `local` 全量分层。
- **后台设置快照仅依赖 `storage.onChanged` 失效或做 write-through**：前者在同进程写后即读必命中陈旧快照，后者存在并发覆盖竞态。

## 后果

- **审查红线**：
  - 明文 `apiKey` 与本机窗口尺寸不得写入 `chrome.storage.sync`。
  - 用户会话、附图与划词高亮表严禁接入视频缓存字节 LRU 自动淘汰。
  - 后台修改受快照管辖的存储键时，必须走统一内联失效写路径，不得裸写后仅依赖 `onChanged`。
- **重开条件**：浏览器平台大幅放宽 `storage.sync` 单键配额或新增跨端云同步后端时，重新评估模型目录与用户资产同步边界。
