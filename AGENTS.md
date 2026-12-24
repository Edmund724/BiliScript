# 协作与工程约束

## 免授权命令

仅用 PATH 上的 `pnpm`（12.x）；禁用 `npm`、`npx` 及 DSH 内置 pnpm 11。一次性 CLI 用 `pnpm dlx <pkg>`（仅非 npx 不可时加 `--force`）。

以下命令代理可直接执行，无需逐次请示：

- 检查与构建：`pnpm install`、`pnpm version:check`、`pnpm typecheck`、`pnpm lint:ts`、`pnpm lint:comments`、`pnpm icons:check`、`pnpm catalog:check`、`pnpm build`、`pnpm build:firefox`、`pnpm build:android`、`pnpm build:agent-bridge`
- 测试：`pnpm exec vitest run <path>`、`pnpm test:unit`、`pnpm test:e2e`、`pnpm test`、`pnpm test:installer`（Windows 依赖 Git Bash，需在沙箱外跑）
- 校验：`pnpm harness:browser`、`pnpm harness:scenario <name>`、`pnpm smoke:firefox`、`pnpm dlx web-ext lint -s dist-firefox`

## Android 仪器测试

所有会话和 worktree 统一在仓库根目录用 `pnpm --dir apps/android test:instrument -- --install`。默认按 AVD 名称复用或后台启动 `test_phone_37`，等待系统就绪和健康预检。同一设备自动排队，禁止绕过锁直接安装、调用 `am instrument` 或运行 Gradle 连接测试。禁止按端口或在线顺序选机，禁止自动回退到登录联调设备 `medium_phone_37`。仅在明确指定其他设备时核对当前序列号并传 `--serial`。详见 [Android 测试指南](apps/android/README.md#仪器测试)。

调试包和仪器测试包统一用 `pnpm --dir apps/android build:instrument` 构建。测试脚本自动关闭自己启动的模拟器，排队时由最后一个任务关闭。正常退出后无需重复关机。

## 测试收尾

每轮测试前记录已有的模拟器和相关后台进程。测试结束、失败或中断后，关闭本轮启动且无人共用的模拟器、测试浏览器和本地服务，检查本轮启动的 Gradle、Kotlin 编译守护进程，确认空闲且独占后停止。复查进程，报告仍在运行的本轮资源及原因。

关闭 Android 模拟器前，核对序列号、AVD 名称和设备占用情况，确认没有其他会话使用或排队后执行 `adb -s $serial emu kill`。保留测试前已运行、用户指定保留或归属不明的资源。禁止按进程名批量终止 Java、模拟器或浏览器进程。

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

## 规则与强制守卫

| 规则 | 强制守卫 |
| --- | --- |
| `#biliscript-reading-view` 下打开的 `<dialog>` 由 `packages/reader/src/styles/reader-gate.css` 的 `dialog[open]` 规则统一恢复 `pointer-events: auto`（禁止零散复制或加 `!important`） | `tests/entry/reader-dialog-pointer-events.test.ts`（CI `pnpm test`）与 `scripts/browser-harness/scenarios/markdown-table-display.mjs` |
| 表格查看器弹窗居中且按内容自适应高度，禁止 `.biliscript-md-table-dialog-card` 强设 `height: 100%` | `tests/entry/reader-dialog-pointer-events.test.ts` 与 `markdown-table-display.mjs` |
| 涉及浮层/弹窗交互的浏览器场景必须在真实 `body[data-biliscript-reader-mode="1"]` 宿主下用真实指针点击与 `elementFromPoint` 校验，不得仅以 `.click()` 替代 | `scripts/browser-harness/scenarios/markdown-table-display.mjs` |
