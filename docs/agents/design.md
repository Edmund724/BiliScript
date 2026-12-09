---
version: alpha
name: "BiliScript 前端界面与多宿主视觉规范"
description: "双站（B 站 / YouTube）Light DOM 右栏文摘面板、独立窗口、播放器叠层与扩展独立页的双色板（flyme 蓝雾玻璃 / editorial 数字刊物）设计总纲"
omitted:
  - "webgl.* / physics.*：本扩展为纯 DOM/CSS/SVG 界面，无 3D 或 WebGL 舞台"
  - "firefox.live：桌面端 Firefox 门控隐藏实时伴看入口（见 docs/adr/0009-firefox-desktop-compatibility.md）"
  - "youtube.live-companion / youtube.playback-rate-3x-4x：YouTube 暂缓暴露实时伴看与 3x/4x 扩展倍速（见 docs/adr/0012-multi-site-and-youtube-core.md）"
  - "mobile.*：仅面向桌面端 Chromium（≥120）与桌面端 Firefox（≥153），不设移动端窄屏抽屉壳层"
  - "docs-site.*：公开文档站（scripts/docs-site/docs.css）采用独立 --bs-* 展示页体系，仅复用底层色彩与圆角原语，不受窄工作区布局条款约束"
colors:
  flyme-light:
    canvas: "oklch(0.968 0.004 255)"
    surface: "oklch(0.946 0.005 255)"
    elevated: "oklch(0.992 0.002 255 / 0.96)"
    text-primary: "oklch(0.205 0.010 255)"
    text-secondary: "oklch(0.440 0.012 255)"
    border-subtle: "oklch(0.205 0.010 255 / 0.11)"
    accent: "oklch(0.6406 0.1974 252.97)"
  flyme-dark:
    canvas: "oklch(0.180 0.008 255)"
    surface: "oklch(0.222 0.009 255)"
    elevated: "oklch(0.256 0.010 255 / 0.96)"
    text-primary: "oklch(0.942 0.005 255)"
    text-secondary: "oklch(0.755 0.010 255)"
    border-subtle: "oklch(0.942 0.005 255 / 0.12)"
    accent: "oklch(0.6824 0.1717 252.91)"
  editorial-light:
    canvas: "oklch(0.974 0.009 78)"
    surface: "oklch(0.946 0.013 78)"
    elevated: "oklch(0.992 0.005 78)"
    text-primary: "oklch(0.230 0.012 58)"
    text-secondary: "oklch(0.440 0.016 58)"
    border-subtle: "oklch(0.230 0.012 58 / 0.13)"
    accent: "oklch(0.505 0.122 38)"
  editorial-dark:
    canvas: "oklch(0.195 0.007 58)"
    surface: "oklch(0.238 0.008 58)"
    elevated: "oklch(0.282 0.009 58)"
    text-primary: "oklch(0.930 0.010 72)"
    text-secondary: "oklch(0.750 0.015 68)"
    border-subtle: "oklch(0.930 0.010 72 / 0.13)"
    accent: "oklch(0.705 0.122 38)"
typography:
  sans: { token: "--biliscript-reader-font-sans", baseSize: "14px", scaleVar: "--biliscript-reader-font-scale (0.70–1.30)" }
  serif: { token: "--biliscript-reader-font-serif", usage: "editorial 色板标题、金句与长文阅读衬线层级" }
  mono: { token: "--biliscript-reader-font-mono", usage: "代码片段、Markdown、快捷键、模型 ID、配置值与既有等宽读数；新增计数与倍率优先在正文字体上用 tabular-nums" }
  ladder: { sm: "12px", base: "14px", md: "16px", lg: "18px", xl: "20px" }
rounded:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
  panel: "28px"
  panel-inner: "calc(var(--biliscript-radius-panel) - 7px)"
  pill: "999px"
  circle: "50%"
  corner-shape: "superellipse(1.25)"
spacing:
  grid-unit: "4px"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
  3xl: "28px"
  4xl: "32px"
components:
  button-primary: { backgroundColor: "var(--btn-primary-bg)", textColor: "var(--btn-primary-text)", rounded: "var(--btn-radius)", fontSize: "var(--btn-font-size)", activeScale: "0.97" }
  icon-button: { visualBox: ">=24x24px", hitTarget: ">=32x32px (coarse pointer >=44x44px)", restBg: "transparent", hoverBg: "var(--biliscript-reader-fill-hover)" }
  segmented-pill: { trackBg: "var(--pill-track-bg)", indicatorBg: "var(--pill-indicator-glass-bg)", rounded: "var(--pill-radius)" }
  chat-input-card: { backgroundColor: "var(--chat-input-bg)", rounded: "var(--chat-input-radius)", innerRadius: "max(0px, calc(var(--chat-input-radius) - 11px))", sendButton: "32px" }
  custom-select: { triggerRadius: "var(--select-trigger-radius)", optionRadius: "var(--select-option-radius)", arrowStroke: "1.75" }
  toggle-switch: { trackSize: "40x24px", thumbSize: "20.8px", trackRadius: "var(--toggle-track-radius)" }
---

# BiliScript 前端界面设计规范

## 1. 整体设计与全局规则

### 1.1 设计意图、冲突裁决与具名铁律

- **姿态与成熟度**：`adapt`（自有产品演进与多宿主表面扩展）· `verified`（与静态 Token 审计及真机场景双向锁定）。**文档即唯一设计事实源**：凡调整视觉风格、Token 阶梯、布局降级或交互状态，须**先更新本文档或对应 `@design/*` 子模板，再同步 CSS/TS 实现与回归单测**。
- **创意北极星**：紧贴视频播放器右侧的一册无遮挡伴读副页——`flyme` 如悬浮于冷灰底上的蓝雾半透磨砂玻璃卡片，`editorial` 如印在暖白棉纸与炭黑铅字上的纯平数字刊物；不侵占视频画面焦点，所有信息主次靠对齐与留白自解释。
- **拨盘与首屏契约**：`Variance 4` · `Motion 5` · `Density 7`；展开文摘面板首屏 3 秒内必须看清「字幕 / 概览 / AI 对话」分段标签、当前时间轴活动字幕行（或概览提要/对话输入框）及顶栏核心图标键，同时保持宿主 `<video>` 原位可播可控。
- **6 级冲突裁决顺序**（多目标冲突时严格按序保上弃下）：
  1. **事实准确与宿主视频原位可达**（不遮挡视频核心区、不打断播放与控制栏）
  2. **Light DOM 零碰撞隔离与无障碍可读性**（抵御宿主全局重置，四象限正文对比度满足 WCAG AA `≥ 4.5:1`）
  3. **空间几何三级降级、零横向溢出与跨文档零内存泄漏**
  4. **三层 Token 契约、4px 栅格与 `12px` 字号地板**
  5. **双色板材质边界**（`flyme` 蓝雾透镜 vs `editorial` 1px 纯平纸感）
  6. **局部微动效与输入框虹彩光晕**
- **三大具名铁律**：
  - **【单层分组与静默排版法则】**：工作区打开即进入实时内容与核心控件，不加营销式占位横幅，顶栏保持紧凑单行；**禁止卡片嵌套卡片**——一级面板容器内仅允许单层分组卡片，二级分组改用留白、`1px` 细分割线或浅底色区分，不叠加边框卡片与冗余分割线。禁止常驻宣传标语、段前眉标（eyebrow/kicker）、非真实顺序的装饰编号与非交互装饰胶囊/徽章；仅允许保留动态错误/回退提示、安全知情说明（如 [permission-grant.html](../../extension/entry/permission-grant.html) 域名用途与设置页高风险配置项）、首次安装引导页 [onboarding.html](../../extension/onboarding.html) 及真实状态标识（如 AI 生成、字幕源、模型能力），并压缩为单句直述。模式、筛选与配置切换优先使用分段控制、标签页、开关或下拉选择，不堆叠成排独立描边按钮。
  - **【三层 Token 与零裸值法则】**：严格遵循 `Primitive`（[tokens-primitive.css](../../extension/entry/styles/tokens-primitive.css)）→ `Semantic`（[reader-gate.css](../../extension/entry/styles/reader-gate.css)）→ `Component`（[reader-gate.css](../../extension/entry/styles/reader-gate.css)）单向消费；业务样式表严禁裸写 `#HEX`、数值 `rgba(r,g,b,a)`、裸 `font-family`、裸 `font-size` 或未消费令牌的 `border-radius`。
  - **【4px 栅格、12px 地板与连续圆角法则】**：间距统一采用 `4px` 整数倍（仅焦点环偏移、滑块轨道与光学对齐微调允许 `1–2px`），最小字号锁死 `12px`（禁用 `10px / 11px`）；所有非直角（`0`）、非胶囊（`999px`）、非正圆（`50%`）圆角规则块必须同步声明 `corner-shape: var(--biliscript-corner-shape, superellipse(1.25))`（`inherit` 圆角配 `corner-shape: inherit`）。`corner-shape`、`@starting-style` 等前沿特性作为渐进增强允许在低支持度浏览器自然回退（双端差异遵循 [ADR-0009](../adr/0009-firefox-desktop-compatibility.md)）。

| 演进边界 | 具体范围（新增面板子视图、播放器浮层或独立扩展页时遵循） |
| --- | --- |
| **Keep（保留）** | 正交四象限 `oklch` 语义令牌、`4px` 间距阶梯、`--biliscript-reader-font-scale` 语义字阶缩放、`superellipse(1.25)` 连续圆角、意图显隐次要按钮与模态焦点圈禁 |
| **Change（替换）** | 按宿主形态切换承载容器（页内固定贴栏 / 居中浮层 / 独立窗口 `adoptNode` / 独立 HTML 页版心）及站点门控能力集（`bilibili` vs `youtube`） |
| **Do Not Copy（禁入）** | 宿主站点自有业务色硬编码、Shadow DOM 迁移、整页接管搬移 `<video>`、卡片嵌套卡片、悬停多级级联菜单、紫蓝霓虹大字渐变与无降级的裸写 `backdrop-filter: blur(...)` |

### 1.2 全局技术基线与专项子模板挂载

- **证据与术语基准**：所有领域概念严格对齐 [GLOSSARY.md](../../GLOSSARY.md) 与 [docs/glossary/reader.md](../glossary/reader.md)；跨模块架构红线以 [docs/adr/README.md](../adr/README.md) 为准。
- **样式级联顺序**：文摘面板基础样式由 [style-injector.ts](../../extension/shared/style-injector.ts) 按固定顺序注入 `tokens-primitive.css → reader.css → reader-gate.css`；对话标签按需追加 `github-markdown.css → github-markdown-theme.css → reader-chat.css`，禁止将对话重样式回流至常驻壳层。
- **字体与排版纪律**：日常界面以 `sans` 为主，`serif` 仅用于 `editorial` 标题、长文阅读与金句场景，`mono` 仅限代码、Markdown、快捷键、模型 ID 与配置值；时刻文本采用不补零格式（如 `2:30`，单源 [clock-text.ts](../../extension/shared/clock-text.ts)），新增计数、倍率等对齐数字优先在正文字体上使用 `font-variant-numeric: tabular-nums`（不为此额外引入等宽字体）。正文缩放由 `--biliscript-reader-font-scale`（`70%–130%`）全局驱动；单个视图正文区收敛在 `3` 档字阶内，优先靠字重与明度（`text` / `muted` / `faint`）拉开层级，同级正文段落与列表保持一致字号，`12px`（`--biliscript-font-size-sm`）仅用于次要元信息不作主体正文或主按钮文案；长文阅读区行宽控制在 `≤ 65ch`，对话行高（`1.2–2.0`）与段距（`4–20px`）仅作用于对话消息区。
- **按需挂载专项子模板**（常规 UI 微调读主文档即可；涉及具体子域时按表挂载对应模块）：

| 挂载标识 | 专项子模板 | 适用对象 | 核心管控重点 |
| --- | --- | --- | --- |
| `@design/palette.md` | [design/palette.md](design/palette.md) | 双色板与四象限材质系统 | `flyme` 蓝雾玻璃与 `editorial` 纯平刊物的 `oklch` 四层表面、透明/光晕降级与 WCAG AA 对比度 |
| `@design/layout.md` | [design/layout.md](design/layout.md) | 多宿主空间壳层与版式 | 右栏三级几何降级、宿主 Z 轴防碰撞、独立窗口 `pip/popup`、容器查询 `@container` 与离屏渲染隔离 |
| `@design/components-motion.md` | [design/components-motion.md](design/components-motion.md) | 复用组件、图标与交互动效 | 六大组件 Token 族、Lucide 单源图标与热区、隐藏浮层/模态焦点域、弹簧过渡曲线与减少动态回退 |

## 2. 页面结构与逐区块说明

BiliScript 不采用单页瀑布流，而是在五个异构宿主表面上复用同一套视觉语言（详细几何阈值、Z 轴让位选择器与容器查询断点挂载 `@design/layout.md`）：

| 宿主表面 | 根选择器 / 入口 | 定位与层级策略 | 几何与自适应骨架 |
| --- | --- | --- | --- |
| 页内文摘面板 | `#biliscript-reading-view` | `position: fixed` · Light DOM 常驻壳根（`z-index: 1000–1003` 动态让位宿主浮层） | 视口 `≥ 1000px` 且右栏锚点 `≥ 280px` 时贴栏；否则按 **贴右栏 → 贴播放器右缘 → 居中浮层**（`min(760px, 100vw - 32px) × min(76vh, 860px)`）三级降级；自定义宽度 `400–960px`（默认 `540px`） |
| 独立窗口文摘面板 | `#biliscript-reading-view[data-biliscript-detached="1"]` | 同源跨文档 `adoptNode` 搬移（`pip` Document PiP / `popup` 普通窗口） | 最小 `360×420px`、默认高 `760px`，充满子窗口视口并隐藏退出键与左侧调宽手柄；关闭窗口统一归位回原页面 |
| 播放器内生控件与浮层 | `#biliscript-script-button` / `.biliscript-live-overlay` / 实时字幕叠层 | 注入站点播放器容器内部，受控避让原生控制栏与字幕层 | 播放器右侧快捷按钮自愈挂载；伴看浮窗支持拖拽与 `16px` 左右边缘吸附，全屏下保持中央 `50%` 画面无遮挡 |
| 独立扩展页 | [onboarding.html](../../extension/onboarding.html) / [permission-grant.html](../../extension/entry/permission-grant.html) | 扩展自有同源页面（`:root[data-biliscript-onboarding="1"]`） | 居中版心布局，`@media (max-width: 860px)` 单列收敛；首帧由 [theme-init.js](../../extension/entry/theme-init.js) 同步用户 `readerTheme` 与 `readerPalette` |
| 沙盒小组件页 | [widget-sandbox.html](../../extension/entry/widget-sandbox.html) | 严格 CSP `sandbox` iframe（`connect-src 'none'`） | 承载受隔离的可视化渲染内容，仅经受控消息桥通信，零外部网络请求 |

- **文摘面板内部区块流**：顶栏（站点/状态标题 + 主题、独立窗口、设置、关闭图标键 + 「字幕 / 概览 / AI 对话」分段胶囊）→ 主内容滚动区（三标签互斥显隐，滚底按钮与划词胶囊挂于滚动容器外的固定壳层）→ 底部输入/状态区（AI 对话输入卡片、待解释意图条、实时伴看状态条）。
- **默认冷加载隐藏浮层**：设置抽屉（含平台凭据与模型子视图）、主/副字幕双列选轨弹层、AI 模型选择面板、划词解释卡、金句分享卡片弹窗（固定导出设计尺寸 `1261×806`）、伴看音频弹层均在冷加载时隐藏，触发、尺寸与关闭归焦契约见 `@design/components-motion.md` 第 2.2 节。

## 3. 复用组件与交互

详细状态矩阵、嵌套圆角计算与动画曲线挂载 `@design/components-motion.md`，全局交互遵循四项核心契约：

- **热区与图标尺寸**：通用图标键静止态无框透明，悬停与 `:focus-visible` 统一填充 `--biliscript-reader-fill-hover`；图标视觉框 `≥ 24×24px`，桌面指针交互热区 `≥ 32×32px`，触控环境（`@media (pointer: coarse)`）交互热区 `≥ 44×44px`。视觉框小于热区时统一通过 `position: relative` 配扩展伪元素（如 `::after { inset: -4px }`）或热区容器撑大，避免相邻按钮热区重叠误触。带框图标开关（如 `.chat-web-search-pill`）两态保持同一字形，仅以描边与底色区分激活态。
- **按意图显隐次要操作**：字幕行复制/解释、概览金句复制/分享、对话消息复制/朗读/重试等次要行内按钮仅在 `@media (hover: hover) and (pointer: fine)` 下默认视觉弱化或隐藏，悬停、`:focus-within` 或交互态显现（触控环境默认可见或随行点击显现）；严禁对可聚焦按钮使用 `display: none` 或 `visibility: hidden` 隐藏。
- **单级弹层与模态焦点圈禁**：仅使用点击触发的单级 Popover 或设置抽屉子页导航，禁止桌面端悬停触发的多级级联菜单。面板内所有模态层统一经 [focus-scope.ts](../../extension/ui/focus-scope.ts)（`mountPanelModalShell` / `createFocusScope`）挂载，支持 Tab 环绕圈禁、`Escape` / 外部点击逐层退场及跨文档清理，关闭后焦点精确归还触发器。
- **动效纪律与无障碍回退**：常规交互过渡控制在 `140–240ms`（消费 `--biliscript-reader-duration-fast` `150ms` / `base` `250ms`）并采用 `ease-out` / `--biliscript-reader-ease-spring` 曲线（交互响应禁用 `ease-in` 与 `transition: all`），优先动画 `transform`、`opacity`、`clip-path`，避免无意义常驻循环晃动；严禁移除可见键盘焦点环（统一采用 `:focus-visible`），并维持 `@media (forced-colors: active)` 下的边界可辨。在 `prefers-reduced-motion: reduce`（或跨文档 `prefersActiveReducedMotion`）下关闭位移/弹簧缩放并回落瞬切或纯透明度变化；面板拖拽调宽期间（`[data-biliscript-script-resizing="1"]`）强制 `transition: none !important` 零延迟跟手。

## 4. 素材与实现说明

| 资产类别 | 单一事实源路径 | 派生/消费入口 | 规格与校验守卫 |
| --- | --- | --- | --- |
| 字体栈原语 | [extension/shared/font-tokens.ts](../../extension/shared/font-tokens.ts) | [tokens-primitive.css](../../extension/entry/styles/tokens-primitive.css) → [reader-gate.css](../../extension/entry/styles/reader-gate.css) | `sans / serif / mono` 双端严格全等，禁止残留已废弃的 `sans-medium`（`design-tokens-audit.test.ts`） |
| 通用 UI 矢量图标 | `lucide-static` + [scripts/sync-ui-icons.mjs](../../scripts/sync-ui-icons.mjs) | [ui-icons.generated.ts](../../extension/ui/ui-icons.generated.ts) → [icon-registry.ts](../../extension/ui/icon-registry.ts) | `viewBox="0 0 24 24"`、`stroke="currentColor"`、`stroke-width="1.75"`、圆角端帽；由 `pnpm icons:check` 校验同步 |
| 定制品牌与动效图标 | [extension/ui/icons.ts](../../extension/ui/icons.ts) · [reading-icons.ts](../../extension/ui/reading-icons.ts) | 播放器 AI 快捷入口（`orbit/badge/sparkles/nodes/chip`）、复制/重置共享图标 | 豁免 Lucide 统一同步（含品牌 Logo、引导页插画、加载旋转环与动态地球图标） |
| 引导页静态截图 | `extension/assets/onboarding` | [extension/onboarding.html](../../extension/onboarding.html) | WebP 压缩（`deepseek-keys`、`modelscope-menu`、`modelscope-token`、`siliconflow-keys`），构建期由 `assertHtmlReferences` 核验 |
| 扩展应用图标 | `extension/icons/icon16.png` · `extension/icons/icon32.png` · `extension/icons/icon48.png` · `extension/icons/icon128.png` | [extension/manifest.json](../../extension/manifest.json) | `16 / 32 / 48 / 128px` 标准四档 PNG |

## 5. 验收与使用原则

### 5.1 五级分层验收矩阵

完整构建与测试命令清单以 [AGENTS.md](../../AGENTS.md) 为准（仓库 `devEngines` 锁定 `pnpm` 12.x）：

| 验收层 | 核对要点与执行命令 | 结论边界 |
| --- | --- | --- |
| 1. 文档与挂载契约 | 主文档九项 YAML 键与五章结构完整，`@design/*` 子模板链接与源码锚点路径 100% 真实存在，术语对齐 `GLOSSARY.md` | 文档合规 ≠ 样式已同步 |
| 2. 静态代码与图标守卫 | `pnpm lint:comments`（零违规注释）、`pnpm icons:check`（Lucide 生成产物同步）、`pnpm typecheck`、`pnpm exec vitest run tests/entry/design-tokens-audit.test.ts tests/entry/firefox-css-guard.test.ts` | 静态零裸值 ≠ 真实几何无遮挡 |
| 3. 语义对比度与构建守卫 | `pnpm exec vitest run tests/entry/tokens-semantic.test.ts tests/entry/tokens-component.test.ts`（四象限 sRGB 色域、WCAG AA 对比度与 `editorial` 纯平断言）+ `pnpm build` / `pnpm build:firefox` | 单测全绿 ≠ 宿主联调通过 |
| 4. 真机几何与跨端渲染 | 以真实浏览器渲染为准：`pnpm harness:browser` 及对应 `pnpm harness:scenario <name>`（覆盖四象限主题切换、窄侧边栏约 `420px` / 独立阅读窗 / 独立页窄屏无横向溢出、贴栏降级与 `elementFromPoint` 命中、`--biliscript-reader-font-scale` 放大边界无裁切错位、降透明与降动效态、宿主顶栏弹层与全屏播放器层叠共存、金句导出 `1261×806` 及 Document PiP 零泄漏）与 `pnpm smoke:firefox` | 仅覆盖已执行场景与视口区间 |
| 5. Doc-First 闭环同步 | 走查发现新宿主碰撞、降级阈值调整或新增组件变体时，**先回写 `docs/agents/design.md` 或 `@design/*.md`，再合入样式与单测** | 杜绝口头改码导致规范腐化 |

### 5.2 Do's & Don'ts

- **Do**：
  - 所有颜色、圆角、字号、字体栈与阴影描边一律消费语义或组件级 Token；半透明叠色统一写 `rgba(var(--biliscript-primitive-color-*-rgb), <alpha>)`。
  - 非胶囊/非正圆/非直角圆角同步写 `corner-shape: var(--biliscript-corner-shape, superellipse(1.25))`；嵌套卡片按 `R_inner = max(0px, R_outer - gap)` 收敛内层圆角。
  - 新增样式或弹层同时覆盖 `flyme / editorial` × `light / dark` 四象限，并验证 `prefers-reduced-transparency`、`[data-chat-input-glow="0"]` 与 `prefers-reduced-motion` 三条降级链路。
  - 定制滚动条将 `scrollbar-width` / `scrollbar-color` 严格包裹在 `@supports (-moz-appearance: none)` 内，range 滑块同步补齐 `::-moz-range-track` 与 `::-moz-range-thumb`。
- **Don't**：
  - **禁卡片套卡片与装饰性废话**：严禁卡片嵌套卡片、冗余分割线、营销式占位横幅、常驻宣传标语、段前眉标（eyebrow/kicker）、非真实顺序装饰编号或非交互装饰徽章（必要语义状态与安全知情说明除外，须单句直述）。
  - **禁裸值与模板味套路**：严禁业务 CSS 裸写 `#HEX`、裸数字 `rgba()`、`10px / 11px` 微字号、`6px / 10px / 14px` 非 4px 栅格间距令牌、大标题渐变字、悬停多级级联菜单、成排独立描边按钮堆叠筛选或 `transition: all`。
  - **禁跨色板材质污染**：严禁在 `editorial` 色板引入任何 `linear-gradient`、`radial-gradient`、`backdrop-filter: blur()`、蓝雾色斑或输入框虹彩光晕（AI 活跃态改用强调色描边，仅浮层保留克制的功能性投影）。
  - **禁破坏可访问性**：严禁对可聚焦按钮使用 `display: none` / `visibility: hidden` 做悬停隐藏，严禁移除 `:focus-visible` 可见焦点环或破坏 `@media (forced-colors: active)` 边界可辨性。
  - **禁污染宿主与高频监听**：严禁搬移宿主 `<video>`、迁入 Shadow DOM、向 B 站控制栏无条件注入负 `margin-left`，或对宿主页面挂高频 `MutationObserver`。
  - **禁破坏字幕拖选与跨文档回收**：严禁在字幕列表容器 `.biliscript-reading-subtitle` 上开启容器级 `content-visibility` 隐藏，严禁在模块静态集合中强引用独立窗口子文档节点或 `<canvas>`。
- **症状自检**：切换到 `editorial` 色板后若仍能看到任何毛玻璃发光或渐变底，或遮住正文后发现卡片内套了边框卡片、段前装饰眉标或无业务意义的灰字副标题，即判定违反本规范。

### 5.3 Agent 速查卡

- **核心色值与材质**：四象限语义单源 `reader-gate.css`（每象限单一主强调色，`--biliscript-reader-surface / -2 / -3`、`--biliscript-reader-text / -muted / -faint`、`--biliscript-reader-accent`、`--biliscript-reader-border`）；`flyme` 启用蓝雾透镜与高光阴影，`editorial` 强制纯平暖纸/炭黑实底 + 1px 细边（AI 态用强调色描边，仅浮层留功能投影）。
- **字阶、栅格与壳层**：字阶 `12 / 14 / 16 / 18 / 20px × --biliscript-reader-font-scale`（底线 `12px` 仅用于元信息，单视图正文 `≤ 3` 档，长文 `≤ 65ch`）· 间距 `4px` 整数倍 · 面板圆角 `28px` + `superellipse(1.25)` · 图标视框 `≥24px` / 桌面热区 `≥32px` / 触控热区 `≥44px` · 右栏贴栏 `≥1000px` 视口（锚点 `≥280px`、面板 `400–960px` 默认 `540px`）。
- **构建与改版提示词**：`在 Light DOM 作用域内仅消费 tokens-primitive.css 与 reader-gate.css 的语义/组件令牌实现界面，严格遵守禁卡片嵌套卡片、去装饰眉标/副标题、单视图正文 ≤3 档字阶、4px 栅格与 superellipse(1.25) 连续圆角；同步适配 flyme/editorial × light/dark 四象限及透明/动效/强制配色降级，完成后执行 pnpm typecheck、design-tokens-audit 单测与真机渲染校验。`
