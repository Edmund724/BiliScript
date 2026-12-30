---
name: release
description: 执行 BiliScript 版本升级、文档同步、桌面三端归档与按需 Android 签名 APK / HarmonyOS 未签名 HAP 构建校验、发行说明审批门禁、GitHub 与 CNB Release 发布及 Chrome / Edge / Firefox AMO 商店提交。
disable-model-invocation: true
---

# BiliScript 发布流程

按顺序执行以下阶段；发版渠道边界、发行说明口径与审批规则遵循 `docs/rules/release.md`。在**审批门禁**前必须暂停，未获显式批准严禁打标签或对外发布。

## 1. 核对基线与提交历史

在仓库根目录执行：

```powershell
git status
$lastTag = git describe --tags --abbrev=0
git log "$lastTag..HEAD" --oneline --no-merges
gh release view $lastTag
```

对照 `$lastTag..HEAD` 区分用户可感知的新增功能/修复与内部重构，并以 `$lastTag` 的既有发行说明为格式参考。对用户可感知的重点新增功能与行为变更，不得仅凭 `--oneline` 标题猜测场景，须查阅完整提交说明（或关联 PR/需求）核实真实动机、具体解决的痛点及外部公告链接。

**完成条件**：已收集工作区状态、上一版本标签、核实过动机与痛点的关键变更清单及参考发行说明结构。

## 2. 升级版本号并同步文档

1. 确认目标版本号：仅含修复或小幅改进且未特别指定时默认递增补丁位（`+0.0.1`）；若包含多项用户可感知的新增主功能或重大交互改动，先向维护者确认升级次版本号（`+0.1.0`）还是补丁位。
2. 同步更新三处版本定义：`package.json`、`apps/extension/public/manifest.json`、`packages/core/src/settings/version.ts`（Android `versionName`/`versionCode` 由根 `package.json` 单源派生；iOS 与 HarmonyOS `app.json5` 按 `pnpm version:check` 六源校验保持同步），并运行 `pnpm version:check` 确认六源一致。
3. 视变更范围同步更新 `README.md`（及受影响的用户使用文档），仅记录已确认的用户可感知能力。

**完成条件**：`pnpm version:check` 六源校验通过且面向用户的文档已同步。

## 3. 校验、体积预算审计并打包发布归档

```powershell
pnpm run version:check && pnpm run typecheck && pnpm test && pnpm run build:release && pnpm dlx web-ext lint -s dist-firefox
```

若本次变更涉及 `@biliscript/core`、`@biliscript/reader`（富媒体块渲染闭包）或 `apps/android`（纯桌面浏览器扩展热修可跳过），追加构建并校验正式签名 Android APK（确保本机已通过 `node apps/android/scripts/init-signing.mjs` 或 `BILISCRIPT_ANDROID_KEYSTORE_*` 环境变量配置签名）：

```powershell
pnpm run build:android
```

若本次同时附带 HarmonyOS 实验版未签名 HAP（涉及 `@biliscript/core`、`@biliscript/reader` 或 `apps/harmony`，纯桌面浏览器扩展热修可跳过，且本机已按 `apps/harmony/README.md` 配置 `local.properties`），追加执行：

```powershell
pnpm run build:harmony
```

发版前是字节级产物体积预算的统一校验闸口：`build:release` 会开启双端构建的严格字节预算校验（常驻壳、后台、`g-core`、跨分组重复字节、双端运行时总包体、ORT 资产及三份发布 ZIP）。若任一预算超限，先基于 `$lastTag` 运行 `pnpm run size:diff -- --base "$lastTag"`（需要排查 Firefox 时加 `--target firefox`）归因增量：优先消除意外拉入或跨包重复打包；确认属于合法功能增长后，按 `docs/rules/release.md` 统一上调对应预算阈值并重新执行上述命令。

**完成条件**：六源版本守卫、类型检查、全量测试、桌面发布打包（含全部字节级体积预算门禁）、Firefox 静态校验以及按需执行的 `pnpm build:android` / `pnpm build:harmony` 全部退出码为 `0`，产出三份桌面归档（及按需产出的 `release/BiliScript-v<version>-Android.apk`、`release/BiliScript-v<version>-HarmonyOS-unsigned.hap` 及其 `.sha256`）。

### Chrome 商店权限理由预检

构建后按 [Chrome 权限理由预检](references/chrome-permissions.md) 核实线上版本基线与权限差异，记录 `$chromeBaseVerified` 与 `$chromeRequiresJustification`。基线未核实或上次有未补填项时须核对全部现有权限；需补填理由时，在第 5 步审批消息中单列 Chrome 后台填写清单，与公开发行说明分开呈现。

## 4. 提交并推送 `main`

核对 `git status` 并仅提交本次发版改动路径，推送至 `origin/main` 后记录提交哈希。

**完成条件**：发版准备提交已推送到 `origin/main`。

## 5. 审批门禁：起草发行说明并等待批准

按 `docs/rules/release.md` 的 GitHub Release 口径起草完整中文发行说明（包含标签 `v<version>`、标题、核心摘要、主题变更条目、本次附带归档清单及「升级方式」区块；附带 Android 安装包时明确列出 `BiliScript-v<version>-Android.apk`、同签名覆盖安装说明及 APK SHA-256 校验值），呈现给维护者并**在此停止**。APK SHA-256 使用小写十六进制，可用 `(Get-FileHash -Algorithm SHA256 "release/BiliScript-v<version>-Android.apk").Hash.ToLowerInvariant()` 取得。涉及计费变更、默认行为调整或需要用户手动迁移的高影响变更，须在摘要与正文首节置顶并给出明确行动提醒，其余主题按用户感知优先级排序。若维护者要求修改，应用修改（涉及代码/文档改动时推送至 `main`）后再次确认。

包含 Android APK 或 HarmonyOS 未签名 HAP 时，将 CNB 的标题、移动端发行说明和对应文件名一并交维护者审批；CNB 说明使用与 GitHub 发行说明相同的校验值。附带 HarmonyOS 未签名 HAP 时标明实验版、`com.biliscript.app`、需用户自签安装、不上架华为应用市场及未在 ARM64 真机验证（如适用）。

**完成条件**：维护者显式批准发行说明。

## 6. 打标签并发布 GitHub 与 CNB Release

- 获显式批准后，按 [GitHub Release 发布步骤](references/github.md) 打标签、先建发布页再逐件上传归档，最后核验附件完整或列明待手动补传的路径。
- 本次包含 Android APK 且 CNB 发行说明已获批时，按 [CNB Android Release 发布步骤](references/cnb.md) 上传同一份 APK，核验 SHA-256 与匿名下载直链；若 CNB 失败，单列待办与原因并继续其余商店提交流程。

## 7. 商店提交与收尾

GitHub Release 页面创建后（无需等待附件补传完成），按 [浏览器商店提交步骤](references/stores.md) 依次提交 Firefox AMO、Edge 与 Chrome。Chrome 需补填权限理由时禁止直接运行自动提审脚本；已手动上传草稿后禁止重复运行脚本。

遇到上传超时或报错时，按 [上传异常排查](references/upload.md) 核实代理节点与后台远端状态；远端状态不明时暂停该渠道，已提审版本严禁重复提交。

全部命令结束后删除 GitHub、AMO 与 CNB 的临时说明文件，按以下固定表格逐渠道回报目标版本、后台状态和未完成项，不省略任何渠道：

| 渠道 | 状态 | 版本/链接 | 未完成项与原因 |
| --- | --- | --- | --- |
| GitHub Release |  |  |  |
| CNB Android Release |  |  |  |
| Chrome 应用商店 |  |  |  |
| Edge 应用商店 |  |  |  |
| Firefox AMO |  |  |  |

状态使用「已完成」「待处理」「跳过」；Chrome 待补填或待手动提审时明确列出未完成项，不影响其他渠道。

**完成条件**：临时文件已清理，逐渠道汇报结果。
