# 文摘面板、独立窗口与高亮域词表（Reader & Notes）

返回根索引：[GLOSSARY.md](../../GLOSSARY.md) · 相关架构裁决：[ADR-0003](../adr/0003-light-dom-script-panel.md)、[ADR-0009](../adr/0009-firefox-desktop-compatibility.md)、[ADR-0010](../adr/0010-layered-storage-and-extension-idb.md)、[ADR-0011](../adr/0011-detached-reader-window.md)。

## 文摘面板与阅读壳生命周期

### 文摘面板与右栏锚点

- **文摘面板**：阅读模式承载主体，含「字幕 / 概览 / AI 对话」三标签与全部子浮层；页内采用 Light DOM 右栏固定定位，不搬宿主 `<video>`。当前激活标签唯一状态位在 `extension/reader/state.ts`，写手单点在 `extension/reader/script-tab-activation.ts`。
- **右栏锚点**：按站点路由的贴栏候选链（B 站 `.right-container-inner` 至 `#reco_list`，YouTube `#secondary` 且剧场模式与下沉布局跳过），有效判据为存在、宽度 `>= 280`、未下沉至播放器下方且左缘在视口内可见宽 `>= 120`；失效或窄视口时依次回落至贴播放器右缘、播放器下方停靠（静止剩余高度 `>= 260`）与右贴边窄抽屉。
- **阅读壳**：进入/退出唯一四态状态机（`closed / entering / open / exiting`，单源 `extension/core/state.ts`），退出时不拆壳根以保持域叶子节点引用有效。
- **播放器快捷按钮**：挂于 B 站（`.bpx-player-container`）与 YouTube `/watch`（`#movie_player`）右侧居中位并走自愈重挂；SW 侧图标/快捷键入口编排收口于 `extension/core/background-content-orchestration.ts`。

- 代码锚点：`extension/reader/shell.ts`、`extension/reader/script-host.ts`、`extension/reader/script-tab-activation.ts`、`extension/reader/lifecycle.ts`、`extension/reader/state.ts`、`extension/core/background-content-orchestration.ts`
- _Avoid_: 整页接管、反解 DOM class 取当前标签、手抄进入/退出序列

### 独立窗口跨文档宿主与零泄漏清理

- **双模式搬移与归位**：通过同源跨文档 `adoptNode` 将文摘面板搬移至**置顶画中画**（`pip`）或**普通窗口**（`popup`）；独立窗口隐藏退出键且系统 `×` / `pagehide` 统一归位回页面。模式偏好存 `sync`，窗口像素宽高仅存本机 `local`（`extension/core/detached-bounds-store.ts`）。跨文档挂载、迁移与拆毁事务单源收口于 `extension/reader/detached-window.ts`，状态变更通过回调同步而不静态依赖 `extension/core/state.ts`。
- **跨文档零泄漏边界**：活跃宿主句柄集中于 `extension/shared/active-host.ts`，镜像样式表由 `extension/shared/style-injector.ts` 的 `WeakMap<Document, ...>` 托管并在拆毁时清除。跨文档控件须通过 `registerDetachedDocumentCleanup` 释放子文档观察者与集合；文本测宽优先 `OffscreenCanvas` 避免持有子文档 `<canvas>`；Mermaid 离屏容器在 `finally` 移除。

- 代码锚点：`extension/reader/detached-window.ts`、`extension/shared/active-host.ts`、`extension/shared/style-injector.ts`、`extension/ui/mermaid-render.ts`
- _Avoid_: 跨进程扩展页镜像同步、把宿主 `<video>` 搬入独立窗口、在模块级静态集合中长期强引用子文档节点或 `<canvas>`

## 视觉主题、排版与离屏渲染隔离

### 明暗模式、外观色板与文摘排版

- **明暗模式（`readerTheme`）**与**外观色板（`readerPalette`）**：正交双轴，`flyme`（蓝雾玻璃）与 `editorial`（暖纸衬线数字刊物）各自独立令牌，切换互不覆盖。
- **文摘排版**：`readerFontSizeScale` 全局作用于三标签与设置抽屉正文；`chatLineHeight` 与 `chatParagraphSpacing` 仅作用于 AI 对话消息区，配独立重置键（`extension/reader/chat-display-settings.ts`）。
- **输入框光晕**：`.chat-input-card` 外部虹彩漫射层，受 `chatInputGlow` 门控且在 `editorial` 色板下关闭。

### 对话离屏渲染隔离与字幕连续 DOM 边界

- **字幕列表容器不隔离**：`extension/entry/styles/reader.css` 的字幕容器 `.biliscript-reading-subtitle` 不得启用容器级 `content-visibility` 离屏隐藏，保障跨屏鼠标拖拽划词批注、复制与页内查找连贯（行级 `.biliscript-reading-item` 使用条目级 `content-visibility: auto`）。
- **对话区离屏隔离**：`extension/entry/styles/reader-chat.css` 对非流式消息、已完成 Mermaid 与折叠思考块启用 `content-visibility: auto` 配合 `contain-intrinsic-size` 记忆首帧高度，对活跃流式消息及展开浮层显式保持 `visible` 防抖动与裁剪。

## 面板控件、待解释意图与高亮资产

### 面板控件词表

- **图标键**：无框纯图标按钮，静止透明，悬停与焦点统一走 `--biliscript-reader-fill-hover`（**悬停反馈**）；复制/重置图标单源见 `extension/ui/reading-icons.ts`。
- **带框图标开关**：有边框纯图标选中开关（`.chat-web-search-pill`），两静止态字形一致，靠描边/底色区分状态。
- **面板模态壳与焦点域**：文摘面板内模态宿主统一经 `extension/ui/focus-scope.ts` 挂载，共享焦点圈禁、Esc/外点退场与跨文档监听清理。
- **平台设置宿主与凭据引用**：`extension/ui/provider-settings-host.ts`、`extension/ui/provider-editor.ts` 与 `extension/ui/ai-credential-link.ts` 承载多消费族凭据状态与草稿联动。
- **待解释意图**：从字幕或选区解释卡发起、等待对话受理的一次解释请求，受理前可取消、受理后清除（`extension/reader/explain-intent.ts`）。
- **原生看片**（亦称「原生看视频」）：面向 YouTube 公开视频与官方 Gemini 端点的直传视频开关，状态同步收口于 `extension/reader/native-video-state.ts`，准入与回落收口于 `extension/ai/youtube-native-video.ts`。

### 用户高亮批注（`note_highlights`）

用户在字幕区或概览区创建的划词高亮与批注，以 `videoKey` 为键独立持久化于 IDB v4 `note_highlights` 表，由历史 `chrome.storage.local` 幂等迁移。`note_highlights` 属于用户主动资产，**严禁参与视频缓存字节 LRU 淘汰**，且未确认 IDB 落盘前不得删除旧 `local` 键。

- 代码锚点：`extension/notes/highlights-store.ts`、`extension/reader/subtitle-highlights-ui.ts`、`extension/subtitle/idb-store.ts`
- _Avoid_: 把用户高亮混入可淘汰视频缓存、未确认 IDB 落盘前删除旧 local 键
