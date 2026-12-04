# ADR-0019：宿主富文本渲染与包体控制：KaTeX 纯 MathML 零字体与 Mermaid 构建期裁剪替身

> 状态：有效

文摘面板直接挂载于视频页 Light DOM（[ADR-0003](0003-light-dom-script-panel.md)），同时受宿主页面严格 CSP、`web_accessible_resources` 最小暴露面与双端运行时体积预算（[ADR-0004](0004-content-two-round-build-and-reader-gate.md)）约束。数学公式与 Mermaid 图表渲染采用**纯原生 MathML 零字体输出**与**构建期源码副本裁剪配最小替身**方案。

## 已定决策

### 1. KaTeX 纯 MathML 零 Webfont 输出与跨引擎等号对齐

- `extension/ui/markdown.ts` 先转义 HTML 防御 XSS 再做块级解析；`extension/ui/math-render.ts` 将 KaTeX 固定配置为纯 MathML 输出，**不打包 KaTeX CSS 样式表与任何 `@font-face` Webfont 文件**，规避宿主页面 `font-src` / `style-src` CSP 拦截与跨站扩展资源指纹暴露。
- 针对 Chromium（Blink）与 Firefox（Gecko）在原生块级 `<math>` 顶层等号换行缩进上的排版差异，对含顶层 `=` 的长块级公式拆分为 Flex 容器与分段 `<math display="block">`，外层保留完整 TeX 源码 `aria-label` 以维持双引擎视觉对齐与可访问性。

### 2. Mermaid 构建期副本裁剪与最小依赖替身

- **不污染 `node_modules` 的构建区副本裁剪**：`scripts/vendor-mermaid-slim.mjs` 将 Mermaid 产物复制到构建临时区，按源码锚点剥离未使用的重型图类、布局引擎与重复 `katex` 副本；构建阶段锁定版本与源码哈希，并通过 sourcemap 依赖守卫防止重型依赖回流或双实例。
- **构建期最小依赖替身**：打包期以最小替身替换图标、Markdown、工具库与 D3 等重型传递依赖。其中精简 D3 替身的过渡样式写入**必须同步立即落终态而非空操作**（否则初始透明的节点提示层将永久不可见），仅放行经审计的终态接口，对未支持过渡接口运行期抛错并配合构建期静态审计。
- **缓存 SVG 换 ID 必走 CSSOM**：`extension/ui/mermaid-render.ts` 复用缓存 SVG 换 ID 依赖「所有被引用内部 ID 与内嵌 `<style>` 规则选择器均以根 ID 为前缀」的契约；解析或重写 `<style>` 前缀必须经浏览器 CSSOM（`CSSStyleRule`），严禁纯文本或正则切分以免破坏 `@keyframes` 等 at-rule。

## 考虑过的方案

- **全量打包 KaTeX 字体并暴露至 `web_accessible_resources`**：显著增加字体包体、引入宿主 CSP 冲突并扩大扩展可被网页探测的资源面。
- **直接打包原始 `mermaid` 或用 patch 工具原地改写 `node_modules`**：前者单包膨胀击穿双端运行时体积预算，后者破坏依赖树幂等性且跨环境易漂移。

## 后果

- **审查红线**：
  - 不得将 KaTeX 字体或样式加入构建产物并暴露至 `web_accessible_resources`。
  - 不得原地修改 `node_modules` 中的第三方库源码，所有裁剪与替身必须隔离在构建临时区。
  - 缓存 SVG 内嵌 `<style>` 前缀重写必须走 CSSOM，严禁使用正则或字符串切分。
- **重开条件**：Mermaid 上游提供官方按图类 tree-shakeable 入口，或最低支持浏览器对原生 MathML 换行排版达成一致时，可精简对应构建替身与分段适配。
