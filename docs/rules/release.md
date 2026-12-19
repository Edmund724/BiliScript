# 发布通道与审批门禁

发布打包与商店提交脚本的内部实现以源码为准，本文件仅规定渠道边界、审批门禁与发行说明口径。

## 发布通道与归档边界

- **多通道分发**：每次桌面扩展正式发布面向 GitHub Release、Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）；含 Android APK 的版本同时发布到 GitHub Release 和 Gitee Release。Gitee 仅上传同一份正式签名 APK。
- **三份必选归档与按需第四份 APK 归档**：GitHub Release 必选附带 Chromium 扩展包（`BiliScript-v<version>-Chromium.zip`）、Firefox 扩展包（`BiliScript-v<version>-Firefox.zip`）与用于 AMO 审核复现的源码包（`BiliScript-v<version>-Source.zip`）；所有商店分发包不含源码映射文件。纯桌面浏览器扩展热修不强制构建或附带 Android APK；涉及 `@biliscript/core`、`@biliscript/reader`（富媒体块渲染闭包）或 `apps/android` 改动发版时，在同一 GitHub Release 下附带第四份已签名产物 `BiliScript-v<version>-Android.apk`（仅含 `arm64-v8a` 且启用 R8 压缩混淆，通过 `pnpm build:android` 产出并校验）。
- **AMO 多包源码归档范围与可复现要求**：仓库根目录的 `BUILD_AMO.md` 随源码归档分发，用于向 AMO 审核说明离线复现构建流程，不得移动或删除。源码归档（`BiliScript-v<version>-Source.zip`）收录根配置、构建脚本（含 `scripts/check-version-sync.mjs`）、`apps/extension/` 及扩展构建依赖的共享包（`packages/core/` 与 `packages/reader/`），明确排除 `packages/dsh-plugin/` 与 `apps/android/`，确保解压后 `pnpm install --frozen-lockfile && pnpm build:firefox` 离线可复现。

## 版本同步与体积门禁

- **四源单源版本守卫**：以根 `package.json` 为单一版本派发源，通过 `pnpm version:check` 强校验四源一致——根 `package.json`（严格三段 `X.Y.Z` 且 `minor`/`patch` 小于 `1000`）、`apps/extension/public/manifest.json`、`packages/core/src/settings/version.ts` 与 `apps/android/native/app/build.gradle.kts`（动态读取根 `package.json` 派生 `versionName` 与确定性整数 `versionCode = major * 1_000_000 + minor * 1_000 + patch`）。任一版本不一致或退化为手工硬编码即非零退出阻断构建；AMO 源码包离线复现环境在缺少 `apps/android/` 时自动校验前三源。
- **体积预算守卫**：常驻壳、后台、共享分块、跨分组重复字节、双端运行时总包体与三份发布归档的字节级体积预算统一在发版打包（`build:release`）阶段强校验，日常功能构建仅报告当前体积不阻断；触达上限时先排查意外膨胀与跨包重复，仅当确认属于合法功能增长后方可小幅上调预算并重新校验，不得绕过守卫。

## 人工审批门禁

- 在打版本标签、推送标签、创建 GitHub Release、创建 Gitee Release 或向任意浏览器商店提交之前，必须先向维护者呈现完整中文发行说明草稿（明确列出本次附带的归档清单，含是否附带已签名 APK）并**停等显式批准**。包含 Android APK 时，一并呈现 Gitee 发行说明和附件清单。
- 未获显式批准前，严禁执行打标签或对外发布操作。

## 发行说明与渠道口径

- **GitHub Release**：
  - 面向普通扩展用户的平实中文，基于上一版本标签以来的真实提交整理。
  - 将技术改进转译为用户可感知的变化（新增功能、使用入口与体验改善），禁止照抄提交日志或暴露内部工程术语。
  - 省略纯重构、测试、文档杂项与构建预算调整；底层性能与稳定性改进精简为简短条目。
  - 末尾固定包含「升级方式」区块：Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）仅说明商店安装或自动更新；手动安装统一说明桌面三份归档用途，本次附带 Android 安装包时补充说明 `BiliScript-v<version>-Android.apk` 下载与同签名覆盖安装方式。
- **Firefox AMO**：
  - 在已批准的 GitHub 发行说明基础上自动派生，无需二次审批。
  - 必须移除升级方式区块、非 Firefox 商店、Android APK 或手动安装指引，并剔除仅限 Chromium/Edge、Android 端或在 Firefox 门控隐藏的功能描述。
  - 输出适配商店版本说明页的纯文本（去除 Markdown 标题、分隔线与原始加粗标记）。
- **Gitee Release**：
  - 使用同一版本标签。发行说明仅保留 Android 适用的变更和覆盖安装说明。
  - 已获批准且 GitHub Release 的签名 APK 已上传后，从仓库根目录在原生 Windows 下运行 `pwsh -NoProfile -File scripts/publish-gitee-android.ps1 -Tag "v<version>" -Title "<Gitee Release Title>" -NotesFile "<gitee-notes-file>"`。脚本使用 `%LOCALAPPDATA%\BiliScript\gitee-release-token.dpapi` 中的 Gitee 私人令牌，令牌需要 `projects` 权限和目标仓库写权限。
  - 脚本核对 GitHub 和 Gitee 标签，通过 GitHub 附件摘要核对本地 APK，必要时推送同一个标签并创建发行版，上传后匿名下载并校验 APK。可追加 `-WhatIf` 只读检查发布前提。失败后用同一份获批说明和 APK 重跑。若同名附件已存在，脚本校验文件并保留现有附件。按实际发布结果单独汇报 Gitee 通道。
- **商店提交回退**：若某商店凭据环境变量缺失，脚本跳过该通道并回报人工上传提醒，不阻断其余通道汇报。
