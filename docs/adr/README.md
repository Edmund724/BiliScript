# ADR 索引与体例

`docs/adr/` 收录本仓现行有效的跨模块架构裁决（逆转成本高、无上下文易被误改、存在真实权衡的硬边界）。索引表提供全部决策入口，「审查红线」集中列出架构评审与 AI 代理严禁重提的已否决方向。

## 索引表

| 编号 | 标题 | 核心边界 |
| --- | --- | --- |
| [0001](0001-background-no-runtime-lazy.md) | background 禁运行时惰性加载与静态图体积守卫 | 后台全静态打包，体积靠 minify 与静态拆链配构建期守卫；动态 `import()` 仅限页面环境 |
| [0002](0002-state-bag-write-discipline.md) | 状态袋维持页面单例与 `Readonly` 写门禁 | `core/state` 与 `chat-state` 不按目录拆碎、不改构造注入（DI），写门禁由 `tsc` 兜底 |
| [0003](0003-light-dom-script-panel.md) | Light DOM 右栏文摘面板、几何降级链与宿主碰撞边界 | 不迁 Shadow DOM、不搬宿主节点；右栏锚点三级降级；禁宿主高频 DOM 监听；壳层/按需样式隔离 |
| [0004](0004-content-two-round-build-and-reader-gate.md) | Content 经典脚本粗粒度分组、ISOLATED 注册表与懒域宽类型门面 | 全经典 IIFE 零页面 ESM 请求、自动求交共享层与后台白名单 `executeScript`；共享可变态挂 `globalThis`；`ReaderDomain` 维持宽类型双通道 |
| [0005](0005-provider-http-dual-relay.md) | 跨上下文 AI 请求双代发通道与宿主权限代查 | 禁页面源直发；SW 短非流式代发 vs Offscreen 流式长代发（配活性确认重连）；权限统一经后台真门预检 |
| [0006](0006-upstream-model-facts-snapshot.md) | 上游模型事实以 `models.dev` 构建期快照为源 | UI 目录与思考值集共用构建期零依赖快照；不嵌入第三方 LLM SDK 运行时；`protocol` 不参与目录查表 |
| [0007](0007-long-video-state-relay-and-hybrid-retrieval.md) | 长视频阶梯预算、KV 前缀缓存锁、滑动状态接力总结与单跳混合召回 | 阶梯预算与溢出回落；静态前缀与静态工具表守 KV 缓存；零向量/分词依赖；滑动状态接力 + 单跳混合召回，Map-Reduce 仅作冷兜底 |
| [0008](0008-live-websocket-offscreen-dnr.md) | 实时伴看 Offscreen WebSocket 承载与 DNR 握手头注入 | WS 固定在 `["BLOBS"]` Offscreen 发起；SW 以 DNR 覆写鉴权头与 `Origin`；`http(s)` 与 `ws(s)` 权限成对覆盖 |
| [0009](0009-firefox-desktop-compatibility.md) | 桌面端 Firefox（153+）兼容架构与双目标发布边界 | 单源清单派生 Event Page、预设派生常驻域、清空 WAR 与显式 CSP（防本机连接强升 HTTPS）；隐藏 `iframe` 承载 Offscreen；禁裸写标准滚动条 |
| [0010](0010-layered-storage-and-extension-idb.md) | 扩展三层存储架构：`sync` 配额护栏、`local` 密钥与模型目录、扩展源 IndexedDB v4 | `sync` 轻配置 / `local` 密钥与全量目录 / IDB 大数据；SW 快照双通道失效；可淘汰缓存与零淘汰用户资产分表；原生 `Blob` + 单写者原子 RPC 与懒水合 |
| [0011](0011-detached-reader-window.md) | 文摘面板独立窗口双模式承载与跨文档 DOM 搬移边界 | 同源跨文档搬移整棵面板；Document PiP 与普通窗口双模式；关闭统一归位；尺寸记本机 `local`；禁跨进程扩展页与搬移 `<video>` |
| [0012](0012-multi-site-and-youtube-core.md) | 多站点抽象边界、YouTube 能力门控与跨站存储键兼容策略 | 显式 `site` + 转义安全键零迁移兼容；站点适配器归入按需经典 IIFE；YouTube 同源主世界三级采集；能力显式门控 |
| [0013](0013-youtube-sabr-asr-pipeline.md) | YouTube 主世界 SABR/UMP 采集、离屏推流解码与 ASR 门控边界 | 极薄静态主世界嗅探 + 按需 SABR/UMP 拉流（零新增 `googlevideo` 权限）；优先 `itag 140` 音轨与广告三重门禁；离屏复用 WAV 管线；真无字幕自动回退与手动触发分离 |

## 审查红线

架构评审（含 AI 代理）不得再提议下列已裁死事项；重开仅在对应正文列明的前提成立时有效：

- **ADR-0001：不得提议后台运行时惰性化**（动态 `import()` 仅限页面环境；重开条件：`crbug/40760920` 落地）。
- **ADR-0002：不得提议 `reader` / `clip` / `ui` 或 `chat` 散字段的归属搬迁、全域收敛或模块级单例改构造注入（DI）**。
- **ADR-0004：不得引入页面侧 ESM `import()`/`modulepreload`、动态路径或代码文本下发、`requestIdleCallback` 空闲预注入或脚本分块通配 `web_accessible_resources`，不得移除常驻壳 `globalThis` 注册表或拆分成多文件常驻，亦不得收窄 `ReaderDomain`、统一 reader 域双访问通道或改用字符串分发**。
- **ADR-0006：不得把原始上游数据或第三方 LLM SDK 接进请求链或运行时，不得用 UI 目录产物回填 `thinking-profiles.ts`，也不得让 `protocol` 参与目录查表**。
- **ADR-0007：不得引入本地或远程向量引擎、Embedding 模型或第三方分词词典依赖，也不得将长视频字幕召回构建为多轮自主检索或翻页循环**。
- **ADR-0008：不得将实时伴看 WebSocket 客户端迁回 Service Worker 或 Content Script**（SW WebSocket 握手绕过 DNR `modifyHeaders`，见 `crbug/40815149`）。
- **ADR-0009：不得将 `<all_urls>` 或 `https://*/*` 移入任一端常驻 `host_permissions`；不得在未包裹 `@supports (-moz-appearance: none)` 时裸写 `scrollbar-width` / `scrollbar-color`；二期立项前不得在 Firefox 暴露未验收的 `live` 入口**。
- **ADR-0011：不得为文摘面板独立窗口引入跨进程扩展页（`chrome.windows.create` 独立文档 + 状态镜像同步）或将宿主 `<video>` 节点搬入独立窗口；独立窗口像素宽高记忆不得写入 `chrome.storage.sync`**。
- **ADR-0012：不得将未编码的原始 YouTube 视频 ID（含 `_`）直接拼入以下划线/冒号切分的存储键或将内部转义键泄漏至 UI/导出；不得将 YouTube `kind: "asr"` 平台自动字幕归入本扩展 `asr` 伪轨；不得伪装 `ANDROID` / `IOS` 客户端绕过 YouTube `timedtext` PO Token 校验；二期立项前不得在 YouTube 暴露未验收的实时伴看或 3x/4x 扩展倍速入口**。
- **ADR-0013：不得在清单新增 `https://*.googlevideo.com/*` 常驻权限或伪装 `ANDROID` / `IOS` 客户端绕过 SABR 校验；不得在 `youtube-captions-unavailable` 或存在 YouTube 官方 `kind=asr` 时静默自动触发付费 ASR；不得将完整 SABR 协议逻辑打入常驻内容包或后台包**。

红线只覆盖已被否决过的方向，未裁决事项按常规架构评审走。

## 体例规则

1. **只记高逆转成本、反直觉权衡的架构边界**：聚焦「外部/平台根因（Why）→ 架构决策 → 否决方案与理由 → 审查红线/重开条件」。局部 UI 样式参数、常规组件封装以及已由 TypeScript 类型或测试自解释的实现细节不立 ADR。一篇 ADR 聚焦单一架构域，不拼凑无关主题。
2. **禁抄代码与测试可直接看到的易腐细节**：不得在正文或索引表重复硬编码易调优数值（超时、配额、字节/字符阈值、计数）、内部符号（槽名、事件/字段/函数名、缓存键格式、DNR 规则号）或源码级结构清单（表字段/索引、分组表、路径列表）；需锚定时仅指向单一事实源模块或测试，外部真实平台约束（如浏览器 Bug、协议/编解码差异、最低版本基线）除外。
3. **仅描述当前状态，直接覆盖维护**：策略演进、模块改名或边界调整时直接就地更新正文，**禁止追加文末 `## 修订` / `## 补注` 历史块、工单流水账或过时方案对比**；被彻底推翻的 ADR 直接删除并同步更新索引与引用。
4. **证据引用必须仓库内可解析**：引用真实源码路径、构建守卫或实测结论，严禁指向被 `.gitignore` 忽略的 `.scratch/` 路径。
5. **统一篇首状态行**：每篇标题后首条非空行固定写 `> 状态：有效`。

机械可判定的体例约束（连续编号与索引双向对齐、无 `.scratch/` 引用、篇首状态行一致、零历史修订/补注块）由 `tests/docs/adr-index.test.ts` 自动守卫。
