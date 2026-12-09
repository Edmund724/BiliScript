---
version: alpha
type: palette
name: "BiliScript 双色板与四象限材质子规范"
description: "正交双轴（readerPalette: flyme | editorial × readerTheme: light | dark）的 OKLCH 表面阶梯、语义映射、对比度与透明降级契约"
omitted:
  - "custom-user-theme.*：不开放任意自定义色盘输入，仅提供封闭四象限与字体/行距排版微调"
colors:
  primitive-source: "extension/entry/styles/tokens-primitive.css"
  semantic-hub: "extension/entry/styles/reader-gate.css"
  quadrants:
    flyme-light: { surface: "gray-50", panel: "gray-100", pill: "gray-200", text: "gray-950", accent: "blue-500", onFill: "white" }
    flyme-dark: { surface: "dark-gray-950", panel: "dark-gray-900", pill: "dark-gray-800", text: "dark-gray-100", accent: "blue-400", onFill: "dark-gray-950" }
    editorial-light: { surface: "paper-50", panel: "paper-100", pill: "paper-200", text: "paper-950", accent: "terracotta-500", onFill: "white" }
    editorial-dark: { surface: "charcoal-950", panel: "charcoal-900", pill: "charcoal-800", text: "charcoal-100", accent: "terracotta-400", onFill: "charcoal-950" }
---

# 色板与材质子规范（`@design/palette.md`）

返回总纲：[docs/agents/design.md](../design.md)

## 1. 正交双轴与全局色彩铁律

- **正交双轴模型与单一强调色**：**明暗模式**（`readerTheme`：`bilibili | system | light | dark`，最终解析为 `light | dark` 并显式声明 `color-scheme`）与**外观色板**（`readerPalette`：`flyme | editorial`）完全正交，组合出四个独立完整的语义象限，切换任一轴不得覆盖另一轴的状态。每个象限仅使用单一主强调色（`flyme` 蓝 / `editorial` 陶土红），其余彩色仅限成功、警告、危险等语义状态。
- **OKLCH 单源与 `-rgb` 通道法则**：[tokens-primitive.css](../../../extension/entry/styles/tokens-primitive.css) 以 sRGB 色域内的 `oklch(L C H)` 声明全部色彩原语（零裸 HEX），并成对提供 `*-rgb` 通道变量；[reader-gate.css](../../../extension/entry/styles/reader-gate.css) 及全量业务样式表中的半透明描边、悬停底与阴影必须写为 `rgba(var(--biliscript-primitive-color-*-rgb), <alpha>)`，严禁裸写 `#HEX` 或数值型 `rgba(255, 255, 255, ...)`。
- **双色板材质分界**：
  - `flyme`（蓝雾玻璃，默认色板）：冷色相（`H ≈ 240–258`），允许顶栏蓝雾背景漫射斑（`--biliscript-reader-mist-blobs` + `blur(24px) saturate(1.2)`）、半透渐变卡片底（`--biliscript-reader-card`）、内折射高光（`--biliscript-reader-card-highlight`）以及对话输入卡片的 Gemini 四色虹彩光晕（`--biliscript-gemini-*`）。
  - `editorial`（数字刊物）：暖纸/炭墨色相（`H ≈ 58–78`，陶土强调色 `H = 38`，鼠尾草成功色 `H = 150`），执行**纯平零滤镜铁律**——`--biliscript-reader-mist-blobs`、`--biliscript-reader-mist-filter`、`--biliscript-reader-card-highlight` 与 `--pill-indicator-shadow` 必须显式置为 `none`，令牌块与专属规则内严禁出现任何 `gradient(...)` 或 `blur(...)`，并自动关闭输入框外部光晕；AI 活跃态改用强调色描边反馈，仅浮层与下拉弹层保留克制的功能性投影（`--biliscript-reader-shadow` / `--select-dropdown-shadow`）。

## 2. 四象限表面阶梯与核心语义映射

每个象限均由 4 层表面原语驱动：`bg`（主画布 `--biliscript-reader-surface` / `--biliscript-surface-bg`）→ `panel`（分组底 `--biliscript-reader-surface-2` / `--biliscript-surface-panel`）→ `surface-3`（胶囊槽/关态轨道 `--biliscript-reader-surface-3`）→ `elevated`（弹层底 `--biliscript-reader-popover-bg` / `--biliscript-surface-elevated`）。

| 语义令牌 | `flyme` Light | `flyme` Dark | `editorial` Light | `editorial` Dark |
| --- | --- | --- | --- | --- |
| `--biliscript-reader-surface` | `gray-50` (`L 0.968`) | `dark-gray-950` (`L 0.180`) | `paper-50` (`L 0.974`) | `charcoal-950` (`L 0.195`) |
| `--biliscript-reader-surface-2` | `gray-100` (`L 0.946`) | `dark-gray-900` (`L 0.222`) | `paper-100` (`L 0.946`) | `charcoal-900` (`L 0.238`) |
| `--biliscript-reader-surface-3` | `gray-200` (`L 0.922`) | `dark-gray-800` (`L 0.268`) | `paper-200` (`L 0.916`) | `charcoal-800` (`L 0.282`) |
| `--biliscript-reader-popover-bg` | `surface-elevated-light` | `surface-elevated-dark` | `surface-paper-elevated` | `surface-charcoal-elevated` |
| `--biliscript-reader-border` | `gray-300` (`0.11` 透明) | `dark-gray-700` (`0.12` 透明) | `paper-300` (`0.13` 透明) | `charcoal-700` (`0.13` 透明) |
| `--biliscript-reader-text` | `gray-950` (`L 0.205`) | `dark-gray-100` (`L 0.942`) | `paper-950` (`L 0.230`) | `charcoal-100` (`L 0.930`) |
| `--biliscript-reader-muted` | `gray-600` (`L 0.440`) | `dark-gray-400` (`L 0.755`) | `paper-600` (`L 0.440`) | `charcoal-400` (`L 0.750`) |
| `--biliscript-reader-faint` | `gray-500` (`L 0.502`) | `dark-gray-500` (`L 0.675`) | `paper-500` (`L 0.498`) | `charcoal-500` (`L 0.675`) |
| `--biliscript-reader-accent` | `blue-500` (`rgb 0,140,255`) | `blue-400` (`rgb 61,155,255`) | `terracotta-500` (`rgb 157,71,44`) | `terracotta-400` (`rgb 224,131,103`) |
| `--biliscript-reader-on-fill` | `white` | `dark-gray-950` | `white` | `charcoal-950` |
| `--biliscript-reader-time-color` | `blue-600` | `blue-600` / 语义继承 | `terracotta-600` | 陶土语义继承 |
| `--biliscript-reader-success / -danger` | `green-500 / red-500` | `green-400 / red-400` | `sage-600 / red-500` | `sage-400 / red-400` |

## 3. 透明降级、光晕门控与跨页面主题同步

- **减少透明度回退**：[reader-gate.css](../../../extension/entry/styles/reader-gate.css) 必须保留 `@media (prefers-reduced-transparency: reduce)` 块（及用户 `reduceTransparency` 属性态），将 `--biliscript-reader-glass-filter`、`--biliscript-reader-mist-filter` 与 `--biliscript-reader-mist-blobs` 统一重置为 `none` 并回落不透明实底；任何在独立样式表中声明非变量 `backdrop-filter: blur(...)` 的文件，必须在同文件内配套本地 `@media (prefers-reduced-transparency: reduce)` 降级。
- **输入框光晕门控**：对话输入卡片外部漫射光晕受 `chatInputGlow`（`[data-chat-input-glow="0"]`）控制关闭，且在 `[data-palette="editorial"]` 下无条件静默关闭。
- **多宿主同步覆盖**：
  - 页内与独立窗口：通过 [host-theme.ts](../../../extension/shared/host-theme.ts)（`applyPrePaintReaderTheme`）在首帧绘制前同步 `data-theme` 与 `data-palette`，消除亮暗闪烁；`bilibili` 模式下自动探测宿主页面深浅色。
  - 独立扩展页：[onboarding.html](../../../extension/onboarding.html) 与 [permission-grant.html](../../../extension/entry/permission-grant.html) 通过 `:root[data-biliscript-onboarding="1"]` 共享同一套四象限选择器，并由 [theme-init.js](../../../extension/entry/theme-init.js) 在首屏同步用户偏好（未落盘时回落 `@media (prefers-color-scheme: dark)`）。

## 4. 受控豁免边界

静态裸色审计仅允许以下三类受控特例（由 [design-tokens-audit.test.ts](../../../tests/entry/design-tokens-audit.test.ts) 精确行级豁免，严禁扩大范围）：

1. **滚动边缘功能性遮罩**：`mask-image` 渐变中用于 Alpha 通道裁切的 `#000` / `transparent`（非视觉着色，允许在 `editorial` 下保留）。
2. **金句分享海报预设**：[reader.css](../../../extension/entry/styles/reader.css) 中 `.biliscript-quote-card[data-preset="..."]` 规则块内的导出卡面固定配色预设。
3. **局部径向光源**：[reader-chat.css](../../../extension/entry/styles/reader-chat.css) 中受光晕门控约束的局部虹彩光斑定义。

## 5. 对比度与静态守卫验收

- **WCAG AA 数学校验**（[tokens-semantic.test.ts](../../../tests/entry/tokens-semantic.test.ts)）：
  - 四象限全部三档文本（`text / muted / faint`）在全部三层基础表面（`surface / surface-2 / surface-3`）上的相对亮度对比度必须 **`≥ 4.5:1`**，且全部 `oklch` 原语必须严格落在 sRGB 色域内（无色域裁切偏色）。
  - 主强调色 `--biliscript-reader-accent` 对主画布、以及 `--biliscript-reader-on-fill` 对主强调色实底按钮：Neutral Light `≥ 3.0:1`，Neutral Dark / Editorial Light / Editorial Dark 均 **`≥ 4.5:1`**（注意深色象限主按钮文字必须用深底色 `dark-gray-950 / charcoal-950`，严禁在亮蓝/亮陶土上放纯白字导致对比度跌破阈值）。
- **改动必跑单测**：`pnpm exec vitest run tests/entry/tokens-semantic.test.ts tests/entry/design-tokens-audit.test.ts`。
