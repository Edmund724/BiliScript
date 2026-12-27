# BiliScript

## 命令与测试

仅用 PATH 中的 pnpm 12.x，禁用 npm、npx 与 DSH 内置 pnpm 11。一次性 CLI 用 `pnpm dlx <pkg>`（确需 `npx` 时传 `npx --force`）。

免逐次授权的 pnpm 子命令：

- `install`、`version:check`、`typecheck`、`lint:ts`、`lint:comments`、`icons:check`、`catalog:check`、`build`、`build:firefox`、`build:android`、`build:agent-bridge`
- `exec vitest run <path>`、`test:unit`、`test:e2e`、`test`、`test:installer`（Windows 用 Git Bash，沙箱外运行）
- `harness:browser`、`harness:scenario <name>`、`smoke:firefox`、`dlx web-ext lint -s dist-firefox`

Android 在仓库根用 `pnpm --dir apps/android` 执行 `build:instrument` 构建与 `test:instrument -- --install` 测试。同设备排队，禁止绕锁安装、直调 `am instrument` 或运行 Gradle 连接测试。默认按名选用 `test_phone_37`（自启实例随队列自动关机），禁止按端口、顺序选机或回退 `medium_phone_37`；其他设备须核实序列号后传 `--serial`。排障见 `android-testing` 技能。

测试前记录已有模拟器与进程；结束或中断后仅清理本轮独占的模拟器、浏览器、服务及空闲编译守护进程，复查并报告遗留项与原因。保留原有、用户指定或归属不明的资源，禁止按进程名批量终止；手动关机前须核实序列号、AVD、占用与排队，详见 `docs/rules/verification.md`。

## 审批

- 创建或推送标签、发布 GitHub/CNB Release 或提交商店前，按 `docs/rules/release.md` 展示完整中文发行说明草稿并获显式批准。
- 调整跨模块结构、新增运行依赖、放宽扩展权限或触碰架构红线前，先核对 `docs/decisions/`，方案获批后再改。

## 专项规则

- 按需查阅 `docs/rules/`（`architecture.md`、`verification.md`、`release.md`、`issues.md`、`ui-design.md`）与 `docs/requirements/`。
- 界面靠布局说明结构，省去冗余次要标签与解释。
- 阅读器弹窗样式见 `packages/reader/src/styles/AGENTS.md`；浮层与弹窗场景见 `scripts/browser-harness/AGENTS.md`。
