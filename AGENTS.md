# BiliScript

## 命令与测试

仅用 PATH 中的 pnpm 12.x，禁用 npm、npx 和 DSH 内置 pnpm 11。一次性 CLI 用 `pnpm dlx <pkg>`（仅非 npx 不可时加 `--force`）。

以下 pnpm 子命令免逐次授权：

- `install`、`version:check`、`typecheck`、`lint:ts`、`lint:comments`、`icons:check`、`catalog:check`、`build`、`build:firefox`、`build:android`、`build:agent-bridge`
- `exec vitest run <path>`、`test:unit`、`test:e2e`、`test`、`test:installer`（Windows 用 Git Bash，在沙箱外运行）
- `harness:browser`、`harness:scenario <name>`、`smoke:firefox`、`dlx web-ext lint -s dist-firefox`

Android 各会话与 worktree 均在仓库根用 `pnpm --dir apps/android build:instrument` 构建调试和仪器包，`pnpm --dir apps/android test:instrument -- --install` 安装跑测。同设备排队，禁绕锁安装、直调 `am instrument` 或 Gradle 连接测试。默认按名选 `test_phone_37`，禁按端口、顺序选机或回退到 `medium_phone_37`。仅明确指定其他设备时核实序列号传 `--serial`。诊断和收尾见 `android-testing`。

每轮测试前记录现有模拟器和相关进程。成功、失败或中断均只清理本轮独占资源，复查并报告遗留原因。保留已有、指定保留或归属不明资源，禁按进程名批量终止。设备关机须核实序列号、AVD、占用与排队，详见 `docs/rules/verification.md`。

## 审批

- 打或推版本标签、创建 GitHub 或 CNB Release、提交浏览器商店前，按 `docs/rules/release.md` 展示完整中文发行说明草稿并获显式批准。
- 跨模块结构调整、新运行依赖、放宽扩展权限、触碰架构红线，先核对 `docs/decisions/`，方案获确认再改。

## 专项规则

- `docs/rules/` 下按任务用 `architecture.md`、`verification.md`、`release.md`、`issues.md`、`ui-design.md`。需求与术语见 `docs/requirements/`。
- 界面用布局说明结构，省去不必要的次要标签和解释。
- 阅读器样式适用 `packages/reader/src/styles/AGENTS.md`，浮层和弹窗场景适用 `scripts/browser-harness/AGENTS.md`。
