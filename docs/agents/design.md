# 前端界面设计规范

## 1. 适用范围与事实源

- **适用范围**：宿主页面轻 DOM 侧边阅读器与独立阅读窗、播放器内嵌控件，以及独立扩展页（[onboarding.html](../../extension/onboarding.html)、[permission-grant.html](../../extension/entry/permission-grant.html)，须同步跟随用户的 `readerTheme` 与 `readerPalette`）。
- **非适用边界**：公开文档站（[docs.css](../../scripts/docs-site/docs.css)）采用独立 `--bs-*` 展示页体系，仅复用底层色彩与圆角原语，不受窄工作区布局条款约束。
- **Token 事实源**：原语与四象限语义/组件 token 统一定义于 [tokens-primitive.css](../../extension/entry/styles/tokens-primitive.css) 与 [reader-gate.css](../../extension/entry/styles/reader-gate.css)，由 [design-tokens-audit.test.ts](../../tests/entry/design-tokens-audit.test.ts) 与 [tokens-semantic.test.ts](../../tests/entry/tokens-semantic.test.ts) 机械守卫（禁止业务样式裸写色值、字号、字体族与未配连续圆角的矩形圆角）。
- **图标事实源**：通用 UI 图标单一来源为 `lucide-static`，经 [sync-ui-icons.mjs](../../scripts/sync-ui-icons.mjs) 同步并由 [icon-registry.ts](../../extension/ui/icon-registry.ts) 输出；品牌 Logo、播放器定制入口、引导页插画及加载动效除外。

## 2. 布局与信息层级

- 工作区打开即进入实时内容与核心控件，不加营销式占位横幅；面板顶栏保持紧凑单行，不堆叠多行工具栏。
- **禁止卡片嵌套卡片**：一级面板容器内仅允许单层分组卡片；二级分组使用留白、`1px` 细分割线或浅底色区分，不叠加边框卡片与冗余分割线。
- **消除装饰性信息**：禁止常驻宣传标语、段前眉标（eyebrow/kicker）、非真实顺序的装饰编号以及非交互装饰胶囊/徽章；用排版对齐、字重与间距区分层级。
- **保留必要语义与决策提示**：动态错误/回退提示、安全知情说明（如权限授权页与高风险配置项）、首次安装引导页以及真实状态标识（如 AI 生成、字幕源、模型能力）允许保留，但压缩为单句直述。
- 模式、筛选与配置切换优先使用分段控制、标签页、开关或下拉选择，不堆叠成排独立描边按钮。

## 3. 四象限双主题气质

- 覆盖 `editorial` / `flyme` × `light` / `dark` 四个视觉象限，文字与强调按钮均须满足 WCAG AA（≥ `4.5:1`）；每个象限仅使用单一主强调色，其余彩色只用于成功、警告、危险等语义状态。
- `editorial`（数字刊物）：暖纸/炭黑中性底配陶土红强调色的纯平极简基准。以 `1px` 细边框与纯色底区分层级，不使用装饰性渐变、毛玻璃、发光光晕与卡片内高光阴影；AI 活跃态改用强调色描边反馈，仅浮层弹层保留克制的功能性投影。
- `flyme`（蓝雾玻璃）：冷灰蓝雾底配蓝色强调色，允许蓝雾背景渐变、毛玻璃、玻璃卡片内高光与 AI 态光晕；须保持 `@media (prefers-reduced-transparency: reduce)` 与 `[data-chat-input-glow="0"]` 降级路径可用。
- **豁免项**：列表滚动边缘功能性渐隐（`mask-image`）与金句分享导出海报预设。

## 4. 排版、间距与热区

- **字体职责**：日常界面以 `sans` 为主，`serif` 仅用于长文阅读与金句场景，`mono` 仅限代码、Markdown 与配置值；时间戳、计数、倍率等对齐数字在正文字体上使用 `font-variant-numeric: tabular-nums`，不为此引入等宽字体。
- **字阶与行宽**：所有字号消费挂接 `--biliscript-reader-font-scale` 的语义字阶 token。单个视图正文区收敛在 3 档字阶内，优先靠字重与明度（`text` / `muted` / `faint`）拉开层级；同级正文段落与列表保持一致字号；`12px`（`--biliscript-font-size-sm`）仅用于次要元信息，不作主体正文或主按钮文案；长文阅读区行宽控制在 `≤ 65ch`。
- **间距栅格**：外边距、内边距与元素间距采用 `4px` 整数倍；仅焦点环偏移、滑块轨道与光学对齐微调允许 `1–2px`。
- **图标按钮尺寸与热区**：视觉框 ≥ `24×24px`，桌面指针交互热区 ≥ `32×32px`，触控环境（`@media (pointer: coarse)`）交互热区 ≥ `44×44px`。当视觉框小于热区时，统一通过 `position: relative` 配扩展伪元素（如 `::after { inset: -4px }`）或热区容器撑大，并避免相邻按钮热区重叠误触。

## 5. 交互、动效与无障碍

- **按意图显隐次要行内按钮**：仅在 `@media (hover: hover) and (pointer: fine)` 下默认视觉弱化或隐藏，悬停或 `:focus-within` 显现（触控环境默认可见或随行点击显现）；严禁对可聚焦按钮使用 `display: none` 或 `visibility: hidden` 隐藏。
- **弹层与导航**：仅使用点击触发的单级弹层或子页导航，禁止桌面端悬停触发的多级级联菜单。
- **动效纪律**：交互过渡控制在 `140–240ms`、`ease-out` 类曲线（禁用 `ease-in` 与 `transition: all`），优先动画 `transform`、`opacity`、`clip-path`，避免无意义的常驻循环晃动；所有过渡与光晕动画须响应 `@media (prefers-reduced-motion: reduce)`。
- **焦点与双端兼容**：严禁移除可见键盘焦点环（统一采用 `:focus-visible`），并维持 `@media (forced-colors: active)` 下的边界可辨；前沿 CSS（如 `corner-shape`、`@starting-style`）作为渐进增强允许自然回退，双端浏览器差异与滚动条隔离遵循 [ADR-0009](../adr/0009-firefox-desktop-compatibility.md)。

## 6. 渲染验收

- 样式与图标改动以真实浏览器渲染为准，验收命令见 [AGENTS.md](../../AGENTS.md)。
- 渲染抽检须覆盖：四象限主题（`editorial`/`flyme` × 浅/深）、典型尺寸（窄侧边栏约 `420px`、独立阅读窗、独立页窄屏无横向溢出）、`--biliscript-reader-font-scale` 放大边界（无文字裁切或错位）、降透明与降动效态，以及与宿主页面顶栏弹层和全屏播放器的层叠共存。
