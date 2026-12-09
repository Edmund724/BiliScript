---
version: alpha
type: components-motion
name: "BiliScript 复用组件、图标与交互动效子规范"
description: "六大组件 Token 族、Lucide 单源矢量图标、条件显隐浮层、焦点圈禁与弹簧动效/减少动态回退契约"
omitted:
  - "hover-cascade-menu：禁止桌面端悬停触发的多级级联菜单，统一采用点击触发的单级弹层或设置抽屉子页导航"
rounded:
  panel: "28px"
  panel-inner: "21px (calc(28px - 7px))"
  chat-input-inner: "17px (max(0px, calc(28px - 11px)))"
  pill-item: "12px"
  capsule: "999px"
components:
  icon-svg: { viewBox: "0 0 24 24", strokeWidth: "1.75", lineCap: "round", lineJoin: "round", visualMin: "24x24px", hitMin: "32x32px", touchHitMin: "44x44px" }
  motion-tokens:
    ease-spring: "cubic-bezier(0.32, 0.72, 0, 1)"
    ease-out: "cubic-bezier(0, 0, 0.2, 1)"
    ease-bounce: "cubic-bezier(0.3, 1.2, 0.4, 1)"
    duration-fast: "150ms"
    duration-base: "250ms"
    press-scale: "0.97"
---

# 组件、图标与交互动效子规范（`@design/components-motion.md`）

返回总纲：[docs/agents/design.md](../design.md)

## 1. 核心复用组件与嵌套圆角契约

全部高频控件由 [reader-gate.css](../../../extension/entry/styles/reader-gate.css) 的组件层 Token 驱动（由 [tokens-component.test.ts](../../../tests/entry/tokens-component.test.ts) 守卫），组件级字号必须直接消费可随 `--biliscript-reader-font-scale` 缩放的 `--biliscript-font-size-*` 语义字阶：

- **操作按钮（`--btn-*`）与筛选胶囊（`--chip-*`）**：
  - 统一采用胶囊圆角 `--biliscript-radius-pill`（`999px`，豁免 `superellipse`），字号分别绑定 `base`（`14px` 基准）与 `sm`（`12px` 基准），按压态缩放 `--btn-active-scale`（`0.97`）。
  - 变体语义：主按钮（`--btn-primary-bg: accent` + `--btn-primary-text: on-fill`）、次要按钮（`surface-2` + `muted`）、危险按钮（`danger` 实底或 `danger-soft` 浅底）；筛选 Chip 激活态切换为 `accent-soft` 底 + `accent` 字（不靠加粗边框撑动几何）。
- **图标键与带框图标开关**：
  - **图标键**（`.biliscript-reading-icon-btn`、消息/金句复制键等）：静止态无边框透明底，悬停与 `:focus-visible` 统一切换 `--biliscript-reader-fill-hover`；视觉框 `≥ 24×24px`，桌面指针交互热区 `≥ 32×32px`（弹窗关闭键等独立热区 `34×34px`），触控环境（`@media (pointer: coarse)`）交互热区 `≥ 44×44px`。视觉框小于热区时统一通过 `position: relative` 配扩展伪元素（如 `::after { inset: -4px }`）或热区容器撑大，并避免相邻按钮热区重叠误触。
  - **带框图标开关**（`.chat-web-search-pill` 等）：开启与关闭两静止态使用**同一枚图标字形**，仅通过描边、底色（激活态 `accent-soft` 底 + `accent` 色）与 `aria-pressed` 表达状态，禁止靠换玄学图标让用户猜状态。
- **三标签分段控件（`--pill-*`）**：
  - 外轨消费 `--pill-track-bg` 与 `--pill-track-border`，内间距 `4px`（`--pill-pad-x / -y`），项间距 `8px`；选中滑块在 `flyme` 下启用 `--pill-indicator-glass-bg` 与多层内高光阴影，在 `editorial` 下自动降为纯色实底 + `1px` 细边无阴影。
- **对话输入卡片（`--chat-input-*`）**：
  - 外卡采用面板圆角 `28px` + `superellipse(1.25)`，内边距 `12px 12px 8px`，内部镶嵌块遵守同心圆角收敛 `--chat-input-inner-radius: max(0px, calc(var(--chat-input-radius) - 11px))`；`:focus-within` 切换 `accent` 描边与 `0 0 0 2px var(--biliscript-reader-accent-soft)` 焦点环；右下角发送/停止圆形主操作钮锁死 `32×32px`。
- **自定义下拉（`--select-*`，[custom-select.css](../../../extension/entry/styles/custom-select.css)）**：
  - 触发器与下拉弹层圆角均为 `--biliscript-radius-panel`（`28px` + `superellipse(1.25)`），内部选项遵循同心收敛 `--select-option-radius: calc(var(--biliscript-radius-panel) - 7px)`，内置搜索框采用 `999px` 胶囊圆角；右侧箭头锁 `14px` / `stroke-width: 1.75`。
- **自绘开关（`--toggle-*`，[toggle-switch.css](../../../extension/entry/styles/toggle-switch.css)）与双端滑块**：
  - Toggle 轨道 `40×24px`（`999px` 胶囊），关态 `surface-3`、开态 `accent`，圆形滑块 `20.8px` 纯白实底配微阴影，键盘聚焦环 `2px accent-soft`。
  - 所有 `<input type="range">` 样式表（设置行、对话排版、播放器倍速与音量）必须同时提供 WebKit 伪元素与 Firefox `::-moz-range-track` / `::-moz-range-thumb` 声明。

## 2. 条件显隐浮层与状态交互矩阵

### 2.1 高频组件交互状态矩阵

| 组件 / 起始态 | 触发输入 | 目标态可见变化 | 可访问性与副作用契约 |
| --- | --- | --- | --- |
| 图标键 · `rest` | `:hover` / `:focus-visible` / `:active` | 底色由 `transparent` 切 `--biliscript-reader-fill-hover`；按压 `scale(0.97)` | 复制成功后切 `check` 图标与 `accent` 字色（无额外铺底色块），延时自动复位 |
| 行内次要操作组（字幕/金句/对话消息） | 仅 `@media (hover: hover) and (pointer: fine)` 下父行 `:hover` / `:focus-within` / 菜单打开态 | 由透明弱化/隐藏显形为可点图标组（触控环境默认可见或随行点击显现） | 严禁使用 `display: none` 或 `visibility: hidden` 隐藏可聚焦控件阻断键盘 Tab 进入 |
| 字幕列表跟随悬浮钮 | 用户滚轮/手动滚动脱离播放游标（`follow="manual"`） | 顶栏显示「手动浏览中」，底部浮现跟随胶囊（`flyme` 为 `blur(20px)` 液态玻璃，`editorial` 为 `1px` 细边实底） | 悬停切 `accent-soft` 底 + `accent` 字；点击立即滚回当前活动字幕行并恢复 `auto` 跟随（不改动视频播放进度） |
| 忙碌 / 禁用动作钮 | 请求在途或前置条件未就绪 | `opacity: 0.45`（或对应禁用令牌），抑制 `:active` 按压缩放与重复点击 | 保持明确禁用语义（`disabled` / `aria-disabled`），配置缺失时点击直接引导就地首配续跑而非死锁 |

### 2.2 冷加载隐藏浮层与模态登记表

| 隐藏浮层 / 子视图 | 承载与挂载机制 | 展开规格与内部布局 | 关闭路径与焦点归还 |
| --- | --- | --- | --- |
| 设置抽屉与平台凭据子页 | 面板内覆盖层 · [reader-settings-shell.css](../../../extension/entry/styles/reader-settings-shell.css) | 吸顶导航头 + 单层分组设置行；未保存脏草稿退场弹出二次确认 | 顶栏返回/关闭键、`Escape` 逐层退回（模型子视图 → 平台编辑器 → 设置主列表 → 面板），焦点归还触发键 |
| 主/副字幕双列选轨弹层 | 点击顶栏语言胶囊触发 · [bilingual-subtitles.css](../../../extension/entry/styles/bilingual-subtitles.css) | 桌面双列独立滚动列表（紧凑触发器仅显裸语言名，列表内标 `（B 站 AI）` / `（YouTube 自动）`） | 选轨即生效或外点/`Escape` 关闭，焦点归还选轨触发钮 |
| AI 模型选择面板与自定义下拉 | 点击输入卡模型胶囊或 `CustomSelect` 触发 | 带实时过滤搜索框与分组列表，支持跨过滤键盘上下键导航，宽上限自适应防溢出 | `Escape` / 外点 / 回车选定关闭，经 `registerDetachedDocumentCleanup` 保障独立窗口零残留 |
| 划词悬浮胶囊与解释卡 | 字幕/概览文本选区非空时挂于滚动外固定壳层 | 悬浮操作胶囊 → 点击展开解释卡或写入「待解释意图」转交 AI 对话 | 清除选区、`Escape` 或取消意图即收起，解释卡引用仅取主轨原文防双语混杂 |
| 金句分享卡片弹窗 | 点击概览金句分享键 · `mountPanelModalShell` | `28px` 连续圆角弹窗 + `mask-bg` 暗纱；预览为白边相纸包裹 `16:9` 内卡（`20px` 圆角，卡面无视频标题与时间戳）；操作钮 `32px` 高 | 关闭键（`34×34px` / SVG `18px`）、遮罩点击或 `Escape` 三路径均可关闭并重开；复制写 `image/png`，下载落盘固定 `1261×806` PNG |
| 实时伴看浮窗与音频弹层 | [fullscreen-live-overlay.ts](../../../extension/live/fullscreen-live-overlay.ts)（仅 Chromium） | 首次连接或报错默认展开，可收起为状态胶囊；播放器内拖拽松手按 `16px` 安全边距就近吸附左右边缘 | 音频弹层支持视口边缘自动翻转、全屏宿主迁移及 `Escape`/外点回焦；关文摘面板不销毁伴看会话 |

## 3. 动效节奏、曲线与减少动态回退

| 动效目标 | 初终态与属性（禁 `transition: all`） | 时长与缓动曲线 | 中断与 `prefers-reduced-motion: reduce` 回退 |
| --- | --- | --- | --- |
| 居中浮层面板进退场 | 进场 `@starting-style` `scale: 0.94 → 1`、`opacity: 0 → 1`（`transform-origin` 锚定触发源）；退场 `.closing` `scale: 1 → 0.94`、`opacity: 1 → 0` | 进场 `scale 320ms var(--biliscript-reader-ease-spring)` + `opacity 180ms ease-out`；退场 `scale 280ms` + `opacity 160ms cubic-bezier(0.4, 0, 1, 1)` | 减少动态下跳过缩放位移（`prefersActiveReducedMotion`），仅保留瞬切或无位移透明度过渡 |
| 常规按钮、图标键与胶囊悬停/按压 | `background-color`、`border-color`、`color`、`transform: scale(0.97)`（金句卡微交互 `scale(0.91)`） | 颜色/透明度 `150ms`（`--biliscript-reader-duration-fast`）`ease-out`；状态切换 `250ms`（`duration-base`） | 减少动态下 `transition / animation / :active transform` 全部置 `none` |
| 伴看浮窗松手边缘吸附 | `left / top` 或 `transform` 向最近左右安全边（`16px`）收敛 | 弹簧/减速平滑吸附 | 减少动态下松手直接落定目标吸附坐标，零吸附过渡动画 |
| 面板左缘拖拽调宽 | 指针拖拽 `.biliscript-reading-resize-handle` 实时写 `--biliscript-script-width` | 拖拽态打标 `[data-biliscript-script-resizing="1"]` 强制 `transition: none !important` | 全程 `html[data-biliscript-panel-resizing="1"]` 锁 `ew-resize` 光标与 `user-select: none`，松手立即解除 |

- **动效、焦点与高对比度底线**：
  - 常规交互过渡控制在 `140–240ms`（消费 `duration-fast` / `duration-base`）并采用 `ease-out` / 弹簧类曲线（交互响应禁用 `ease-in` 与 `transition: all`，仅退场渐隐允许加速淡出），优先动画 `transform`、`opacity`、`clip-path`，避免无意义的常驻循环晃动。
  - 严禁移除可见键盘焦点环（统一采用 `:focus-visible`），并维持 `@media (forced-colors: active)` 下的边界可辨性；`corner-shape`、`@starting-style` 等前沿特性作为渐进增强允许在低支持度浏览器自然回退。

## 4. 矢量图标基因与单源管线

- **统一线条基因**：通用 UI 图标一律取自 `lucide-static`（白名单定义于 [scripts/sync-ui-icons.mjs](../../../scripts/sync-ui-icons.mjs)，生成 [ui-icons.generated.ts](../../../extension/ui/ui-icons.generated.ts)，经 [icon-registry.ts](../../../extension/ui/icon-registry.ts) 的 `renderUiIcon` 输出）：
  - 画布与描边：`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、默认线宽 `UI_ICON_STROKE_WIDTH = 1.75`、`stroke-linecap="round"`、`stroke-linejoin="round"`、`focusable="false"`、`aria-hidden="true"`。
  - 无障碍命名：纯图标按钮必须在宿主 `<button>` 上提供准确的 `aria-label` 或 `title`，严禁留空裸 `<svg>` 按钮。
- **新增图标流程**：在 `scripts/sync-ui-icons.mjs` 的 `ICON_SOURCE_MAP` 注册语义键名 → 运行 `pnpm icons:sync` 更新生成文件 → 提交前由 `pnpm icons:check` 校验零手改漂移。严禁在业务 TS/HTML 中手抄零散第三方 SVG 路径（[icons.ts](../../../extension/ui/icons.ts) 中的五款播放器定制 AI 入口图标、品牌 Logo、引导页插画、加载旋转环及动态地球图标除外）。

## 5. 组件与交互专项验收

- **必跑静态与组件单测**：
  - `pnpm icons:check`（校验图标生成表零漂移）
  - `pnpm exec vitest run tests/entry/tokens-component.test.ts tests/entry/design-tokens-audit.test.ts`
- **必跑真机交互场景**（改动对应控件时执行）：
  - 跟随胶囊与双色板玻璃/纯平切换：`pnpm harness:scenario reader-follow-button`
  - 金句弹窗圆角、按压缩放、剪贴板 PNG、`1261×806` 下载与减少动态抑制：`pnpm harness:scenario reader-quote-share`
  - 伴看浮窗折叠、拖拽 `16px` 吸附、音频弹层回焦与减少动态：`pnpm harness:scenario live-companion-panel-chat`
  - 凭据编辑器多层 `Escape`、脏表单确认、Tab 环绕与 `400×360` 窄窗可达：`pnpm harness:scenario provider-credential-editor-acceptance`
