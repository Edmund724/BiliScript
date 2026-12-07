## Commands (agents may run these without asking)

仅用 PATH 上的 `pnpm`（12.x）；禁用 `npm`、`npx` 及 DSH 内置 pnpm 11。一次性 CLI 用 `pnpm dlx <pkg>`（仅非 npx 不可时加 `--force`）。

- 检查与构建：`pnpm install`、`pnpm typecheck`、`pnpm lint:ts`、`pnpm lint:comments`、`pnpm icons:check`、`pnpm catalog:check`、`pnpm build`、`pnpm build:firefox`
- 测试：`pnpm exec vitest run <path>`、`pnpm test:unit`、`pnpm test:e2e`、`pnpm test`、`pnpm test:installer`（Windows 依赖 Git Bash，需在沙箱外跑）
- 校验：`pnpm harness:browser`、`pnpm smoke:firefox`、`pnpm dlx web-ext lint -s dist-firefox`

## 测试与验证

- **验证节奏**：高频迭代用 `pnpm typecheck` + 单文件 `vitest run <path>`（禁用 `vitest related`，模块耦合会拉起近似全量）；里程碑跑 `pnpm test:unit`；合入前跑 `pnpm test` + `pnpm build` + 真机验证。改动 `scripts/install-agent.sh` 或 bridge `status` 输出时，在沙箱外补跑 `pnpm test:installer`。
- **用例归属**：非 UI/Reader/E2E 单测仅真实依赖 DOM/`window`/`history`/`location` 时在首行加 `// @vitest-environment jsdom`；同模块用例用 `describe` 收拢，组合矩阵放 `tests/e2e/`。
- **真机边界**：jsdom 测不到的（真实 DOM 几何 / B 站真实接口 / MV3 SW 与 Firefox Event Page 生命周期 / offscreen / CSP）走真机（见 `scripts/browser-harness/README.md`），其余留在 `tests/`。

## 浏览器兼容

桌面端双目标兼容边界与功能门控见 `docs/adr/0009-firefox-desktop-compatibility.md`。

## Agent docs

- **Issue tracker**: GitHub Issues on `Edmund724/BiliScript` via `gh` CLI (`docs/agents/issue-tracker.md`)
- **Triage labels**: Default five-role vocabulary (`docs/agents/triage-labels.md`)
- **Domain docs**: Single-context (`docs/agents/domain.md`)
- **UI design**: 双主题、视觉 token 与交互规范 (`docs/agents/design.md`)
- **Transitive deps**: 只处理进产物或随产物分发的传递依赖公告；够不着的记理由，不静默 (`docs/agents/transitive-deps.md`)

## 设计与 UI

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
