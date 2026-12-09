---
version: alpha
type: layout
name: "BiliScript 多宿主空间壳层与版式子规范"
description: "Light DOM 右栏三级几何降级、宿主 Z 轴防碰撞、独立窗口跨文档搬移、容器查询自适应与离屏渲染隔离契约"
omitted:
  - "mobile-viewport (<600px 整页重排)：扩展仅面向桌面浏览器；窄视口下由三级降级切入居中浮层或独立窗口承载"
spacing:
  pinned-viewport-min-width: "1000px"
  anchor-min-width: "280px"
  panel-min-width: "300px"
  pinned-min-height: "240px"
  min-pinned-viewport-gutter: "320px"
  player-gap: "12px"
  festival-header-gap: "8px"
  custom-panel-width: "400px–960px (default 540px)"
  float-panel-bounds: "min(760px, calc(100vw - 32px)) × min(76vh, 860px)"
  detached-window-bounds: "min 360×420px · default height 760px"
---

# 空间壳层与版式子规范（`@design/layout.md`）

返回总纲：[docs/agents/design.md](../design.md)

## 1. 宿主隔离基线与三级几何降级链

页内文摘面板常驻于宿主视频页 **Light DOM**（[ADR-0003](../../adr/0003-light-dom-script-panel.md)），不搬移宿主 `<video>`、不给宿主页面加遮挡或挤压让位规则、不迁入 Shadow DOM。定位计算单源收口于 [script-host.ts](../../../extension/reader/script-host.ts)：

| 几何形态（按优先级降级） | 准入判据 | 尺寸与定位计算（写入 `--biliscript-script-*`） | 交互特征 |
| --- | --- | --- | --- |
| **1. 贴右栏（Pinned Anchor）** | 视口宽 `≥ 1000px`，且站点右栏候选锚点（B 站 `.right-container-inner` 至 `#reco_list`；YouTube `#secondary` 且非剧场模式）存在、宽 `≥ 280px`、未滚出视口、可用高 `≥ 240px` | 顶缘对齐宿主吸顶栏下沿（B 站活动页留 `8px` 间距）；宽取锚点宽或用户自定义宽 `400–960px`（默认 `540px`），上限钳制为 `viewportRight - 320px`（保证左侧视频区至少留 `320px`） | 左缘挂载 `10px` 宽调宽手柄（`left: -4px`、`cursor: ew-resize`），原页视频与评论区可原位滚动 |
| **2. 贴播放器右缘（Pinned Player）** | 视口宽 `≥ 1000px`，右栏锚点失效（如 YouTube 剧场模式或无右栏活动页），但播放器右侧剩余宽度 `≥ 300px` | `left` 取播放器右缘 `+ 12px` 间距，高度对齐视口可用区，宽度同受 `320px` 视口余量钳制 | 保留左缘调宽手柄，不遮挡播放器画面 |
| **3. 居中浮层（Centered Float）** | 视口宽 `< 1000px` 或右侧空间不足以贴靠（打标 `data-biliscript-script-float="1"`） | `left: 50%; top: 50%; translate: -50% -50%`；宽 `min(var(--biliscript-script-float-width, 760px), calc(100vw - 32px))`，高 `min(76vh, 860px)` | 启用 `28px` 面板圆角与漫射浮层阴影，自动隐藏调宽手柄 |

- **低开销重排守卫**：几何重算仅走 `requestAnimationFrame` 合帧、锚点/播放器 `ResizeObserver`、YouTube `ytd-watch-flexy` 指定属性监听及 `2000ms` 低频重锚自查，**严禁对宿主 `document.body` 挂高频子树 `MutationObserver`**（防弹幕刷屏拖垮主线程）。
- **常驻壳根与全屏退避**：退出阅读壳（`closed / entering / open / exiting` 四态机，[shell.ts](../../../extension/reader/shell.ts)）时拆除样式表但不销毁 `#biliscript-reading-view` 根节点，防止域模块持有的子节点引用失效。宿主进入网页全屏或系统全屏时，非独立窗口面板通过 `:has(.bpx-state-fullscreen)` 等纯 CSS 门控立即 `display: none !important; pointer-events: none !important`。

## 2. Z 轴图层栈与宿主碰撞让位

在共享 Light DOM 作用域内，面板与宿主原生弹层通过精确的 `:has(...)` 动态让位，避免互遮或撑塌宿主布局：

| 层级角色 | 选择器 / 宿主 | `z-index` | 滚动归属与碰撞让位规则 |
| --- | --- | --- | --- |
| 页内文摘面板（常规态） | `body[data-biliscript-reader-mode="1"] #biliscript-reading-view` | 默认贴栏层 / 让位时 `1000–1001` | 壳根 `pointer-events: none`，内层 `.biliscript-reading-script-panel` 恢复 `pointer-events: auto` |
| B 站顶栏与原生笔记让位 | `:has(.bili-header__bar .v-popover-wrap:hover, .center-search__bar:focus-within)` / `.video-note-sidebar-panel` | 宿主原生笔记/工具栏 `1001 !important`，面板降为 `1000` | 用户悬停顶栏头像/收藏/搜索框、展开 B 站原生笔记或播放器右下角更多菜单时，宿主浮层压过贴栏面板 |
| 图片灯箱之上 | `body:has(.pswp.pswp--open) #biliscript-reading-view` | `1003` | 确保面板内大图查看或关联灯箱层级不被宿主中层遮罩吞没 |
| 面板内部粘性栏与手柄 | 顶栏 / 设置吸顶头 / `.biliscript-reading-resize-handle` | `10–30` | 滚底按钮与划词悬浮胶囊挂在滚动容器外的固定壳层，严禁放入 `overflow-y: auto` 容器内 |
| 面板内下拉、弹层与模态壳 | `CustomSelect` 下拉（`30`）/ 选轨与解释浮层（`40–60`）/ `[data-panel-modal-host="1"]` | `30–60`（极端顶层提示 `2147483000+`） | `overscroll-behavior: contain` 锁定内部滚动，不穿透带动宿主页面滚动 |
| 播放器控制栏注入控件 | 双语字幕按钮 / 实时伴看开关 / 倍速弹层 | 宿主控制栏同级（叠层 `45–60`） | **防塌陷红线**：B 站 `bpx-player` 在相邻控件几何越界时会折叠整条控制栏，严禁无条件写负 `margin-left`；同时须显式防御宿主全局 `[hidden] !important` 重置 |

## 3. 独立窗口跨文档宿主与自适应断点

- **独立窗口双模式（[ADR-0011](../../adr/0011-detached-reader-window.md)）**：
  - 通过同源 `adoptNode` 在页内与**置顶画中画**（`pip`，Document PiP API，不支持时自动回落 `popup`）或**普通窗口**（`popup`，`window.open`）间无损搬移整棵文摘面板（[detached-window.ts](../../../extension/reader/detached-window.ts)），不搬移宿主 `<video>`。
  - 独立窗口下打标 `data-biliscript-detached="1"`，面板 `100% × 100%` 铺满子视口，隐藏面板关闭键与调宽手柄；点击系统窗口 `×` 或触发 `pagehide` 统一归位回原视频页。
  - 窗口尺寸下限钳制 `360×420px`（默认高 `760px` 或可用屏幕高 `80%` 取小），像素宽高记忆**仅存本机 `chrome.storage.local`**（[detached-bounds-store.ts](../../../extension/core/detached-bounds-store.ts)），严禁写入 `sync`。
- **容器自感知重排（`@container` 优先于视口 `@media`）**：
  - 文摘面板宽度可由用户在 `400–960px` 连续拖拽（独立窗口最低 `360px`），内部布局必须以容器宽度为准，禁止依赖桌面端 `window.innerWidth` 判断面板内部折行：
    - `@container (width < 640px)`（[reader-chat.css](../../../extension/entry/styles/reader-chat.css)）：对话消息表格自动切换为纵向键值卡片堆叠（保持文档流保底并同时约束长表头与单元格宽度，禁止用 `position: absolute` 挂载左侧表头标签导致多行表头重叠）。
    - `@container (max-width: 560px)` / `@container (max-width: 460px)`（[reader-gate.css](../../../extension/entry/styles/reader-gate.css)、[reader.css](../../../extension/entry/styles/reader.css)、[reader-settings-shell.css](../../../extension/entry/styles/reader-settings-shell.css)）：顶栏工具组、设置导航与表单行紧凑折行，严禁出现水平滚动条（`min-width: 0` 防长模型名或 URL 撑破 Flex/Grid 轨道）。
  - 独立引导页（[onboarding.css](../../../extension/entry/styles/onboarding.css)）：以 `@media (max-width: 860px)` 将双栏配置与截图引导收敛为单列流式版心。

## 4. 离屏渲染隔离、滚动条与跨文档清理

- **字幕连续 DOM vs 对话离屏隔离**：
  - 字幕列表容器 `.biliscript-reading-subtitle` **严禁启用容器级 `content-visibility` 隐藏**，保证跨屏拖拽划词高亮、复制与浏览器页内查找连续不断裂（仅单条 `.biliscript-reading-item` 使用行级 `content-visibility: auto`）。
  - 对话区（[reader-chat.css](../../../extension/entry/styles/reader-chat.css)）对已完成非流式消息、已渲染 Mermaid 图表与折叠思考链启用 `content-visibility: auto` + `contain-intrinsic-size` 记忆首帧高度；对**活跃流式消息**及**含展开下拉/浮层的消息**必须显式置回 `content-visibility: visible`，防止流式高度抖动或弹出菜单被裁切。
- **双端滚动条隔离（[ADR-0009](../../adr/0009-firefox-desktop-compatibility.md)）**：所有 `scrollbar-width` 与 `scrollbar-color` 声明**必须且只能**写在 `@supports (-moz-appearance: none)` 块内（由 [firefox-css-guard.test.ts](../../../tests/entry/firefox-css-guard.test.ts) 守卫），防止 Chrome 121+ 因命中标准滚动条属性而废弃精致的 `::-webkit-scrollbar` 定制样式。
- **跨文档零泄漏边界**：镜像样式表由 [style-injector.ts](../../../extension/shared/style-injector.ts) 的 `WeakMap<Document, ...>` 托管；跨文档组件须经 `registerDetachedDocumentCleanup` 释放子文档观察者，文本测宽优先 `OffscreenCanvas`，Mermaid 离屏测量节点在 `finally` 中立即移除。

## 5. 版式与空间验收重点

- **几何与碰撞核验**：在 `1000px` 临界视口、窄侧边栏（约 `420px`）、B 站常规/宽屏/网页全屏与顶栏弹层共存、YouTube 默认/剧场模式、`360×420` 最小独立窗口、独立扩展页窄屏（`≤ 860px`）以及 `--biliscript-reader-font-scale` 放大边界下，均无横向溢出、无文字裁切错位、无 `0×0` 被压扁节点，`document.elementFromPoint` 在核心控件中心 100% 命中自身。
- **关联回归场景**：`pnpm exec vitest run tests/entry/firefox-css-guard.test.ts`；真机场景 `pnpm harness:scenario subtitle-spacing`（活动行时间胶囊与正文间距 `≥ 12px` 且左缘对齐）、`pnpm harness:scenario reading-audio-preferences`（吸顶导航下深链滚动不遮标题）、`pnpm harness:scenario detached-window-leak`（Document PiP 往返 GC 零残留）。
