# 协作与工程约束

## 免授权命令

仅用 PATH 上的 `pnpm`（12.x）；禁用 `npm`、`npx` 及 DSH 内置 pnpm 11。一次性 CLI 用 `pnpm dlx <pkg>`（仅非 npx 不可时加 `--force`）。

以下命令代理可直接执行，无需逐次请示：

- 检查与构建：`pnpm install`、`pnpm version:check`、`pnpm typecheck`、`pnpm lint:ts`、`pnpm lint:comments`、`pnpm icons:check`、`pnpm catalog:check`、`pnpm build`、`pnpm build:firefox`、`pnpm build:android`、`pnpm build:agent-bridge`
- 测试：`pnpm exec vitest run <path>`、`pnpm test:unit`、`pnpm test:e2e`、`pnpm test`、`pnpm test:installer`（Windows 依赖 Git Bash，需在沙箱外跑）
- 校验：`pnpm harness:browser`、`pnpm harness:scenario <name>`、`pnpm smoke:firefox`、`pnpm dlx web-ext lint -s dist-firefox`

## 人工授权门禁

- **对外发布**：打版本标签、推送标签、创建 GitHub Release 或向任意浏览器商店提交前，必须先呈现完整发行说明草稿并获显式批准（见 [docs/rules/release.md](docs/rules/release.md)）。
- **高风险架构变更**：跨模块结构调整、引入新运行依赖、放宽扩展权限或触碰既有架构红线前，须先核对 [docs/decisions/](docs/decisions/) 并提出方案获确认。

## 规则与决策索引

- **架构不变式**：[docs/rules/architecture.md](docs/rules/architecture.md)
- **验证、真机与依赖处置**：[docs/rules/verification.md](docs/rules/verification.md)
- **发布通道与审批门禁**：[docs/rules/release.md](docs/rules/release.md)
- **议题跟踪与分诊标签**：[docs/rules/issues.md](docs/rules/issues.md)
- **界面与交互设计规范**：[docs/rules/ui-design.md](docs/rules/ui-design.md)
- **架构决策与审查红线**：[docs/decisions/](docs/decisions/)
- **产品需求与领域术语**：[docs/requirements/](docs/requirements/)

## 界面精简原则

避免不必要的次要标签与解释性文案，让布局本身说明结构。
