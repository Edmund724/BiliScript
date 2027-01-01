# 发布通道与审批门禁

发布打包与商店提交脚本的内部实现以源码为准，本文件仅规定渠道边界、审批门禁与发行说明口径。

## 发布通道与归档边界

- **多通道分发**：每次桌面扩展正式发布面向 GitHub Release、Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）；Android 客户端通过 GitHub Release 附带正式签名 APK 分发，iOS 实验版通过 GitHub Release 按需附带未签名 IPA（`BiliScript-v<version>-iOS-unsigned.ipa`，需用户自签安装，不提供官方签名、App Store 或 TestFlight），HarmonyOS 端通过 GitHub Release 按需附带未签名 HAP（`BiliScript-v<version>-HarmonyOS-unsigned.hap`，需用户使用自有华为调试证书与 Profile 自签安装，不提供官方签名或华为应用市场正式上架包）。公开仓库 `https://cnb.cool/Edmund724/BiliScript` 的 Release 同步镜像 Android APK 及当次附带的 iOS 未签名 IPA、HarmonyOS 未签名 HAP，供中国大陆用户匿名直链下载。CNB 不同步桌面归档与源码包；CNB 附件与 GitHub Release 的对应文件必须为同一文件（SHA-256 一致）。
- **三份必选归档与按需移动端归档**：GitHub Release 必选附带 Chromium 扩展包（`BiliScript-v<version>-Chromium.zip`）、Firefox 扩展包（`BiliScript-v<version>-Firefox.zip`）与用于 AMO 审核复现的源码包（`BiliScript-v<version>-Source.zip`）；所有商店分发包不含源码映射文件。纯桌面浏览器扩展热修不强制构建或附带移动端包；涉及 `@biliscript/core`、`@biliscript/reader`（富媒体块渲染闭包）或 `apps/android` 改动发版时，附带已签名产物 `BiliScript-v<version>-Android.apk`（仅含 `arm64-v8a` 且启用 R8 压缩混淆，通过 `pnpm build:android` 产出并校验）；附带 iOS 实验版时，同时提供 `BiliScript-v<version>-iOS-unsigned.ipa` 并标明实验版与自签安装要求；涉及核心、共享渲染或 `apps/harmony` 改动并计划附带 HarmonyOS 包时，提供 `BiliScript-v<version>-HarmonyOS-unsigned.hap`（含 `arm64-v8a` 与 `x86_64`，通过 `assembleUnsignedHap` 产出并校验），纯桌面热修不强制附带，目标 Release 缺失时仅告警并将 artifact 保留 30 天供安全补挂。
- **AMO 多包源码归档范围与可复现要求**：仓库根目录的 `BUILD_AMO.md` 随源码归档分发，用于向 AMO 审核说明离线复现构建流程，不得移动或删除。源码归档（`BiliScript-v<version>-Source.zip`）收录根配置、构建脚本（含 `scripts/check-version-sync.mjs`）、`apps/extension/` 及扩展构建依赖的共享包（`packages/core/` 与 `packages/reader/`），明确排除 `packages/dsh-plugin/` 与 `apps/android/`，确保解压后 `pnpm install --frozen-lockfile && pnpm build:firefox` 离线可复现。

## 版本同步与体积门禁

- **六源单源版本守卫**：以根 `package.json` 为单一版本派发源，通过 `pnpm version:check` 强校验六源一致——根 `package.json`（严格三段 `X.Y.Z` 且 `minor`/`patch` 小于 `1000`）、`apps/extension/public/manifest.json`、`packages/core/src/settings/version.ts`、`apps/android/native/app/build.gradle.kts`（动态读取根 `package.json` 派生 `versionName` 与确定性整数 `versionCode = major * 1_000_000 + minor * 1_000 + patch`）、`apps/ios/iosApp/Deployment.xcconfig`（同步 `MARKETING_VERSION` 与 `CURRENT_PROJECT_VERSION`，且 `project.pbxproj` 禁止硬编码覆盖）与 `apps/harmony/arkui/AppScope/app.json5`（同步 `app.versionName` 与确定性整数 `app.versionCode`）。任一版本不一致或退化为手工硬编码即非零退出阻断构建；AMO 源码包离线复现环境在缺少移动端宿主目录时自动校验前三源。
- **体积预算守卫**：常驻壳、后台、共享分块、跨分组重复字节、双端运行时总包体与三份发布归档的字节级体积预算统一在发版打包（`build:release`）阶段强校验，日常功能构建仅报告当前体积不阻断；触达上限时先排查意外膨胀与跨包重复，仅当确认属于合法功能增长后方可小幅上调预算并重新校验，不得绕过守卫。

## 人工审批门禁

- 在打版本标签、推送标签、创建 GitHub Release 或 CNB Release、或向任意浏览器商店提交之前，必须先向维护者呈现完整中文发行说明草稿（明确列出本次附带的归档清单，含是否附带已签名 APK、未签名实验版 iOS IPA 与未签名 HarmonyOS HAP）并**停等显式批准**。
- 本次附带 Android APK、iOS 未签名 IPA 或 HarmonyOS 未签名 HAP 时，CNB 的发行标题、说明与附件文件名须随 GitHub 发行说明一并提交审批，不单独二次审批；若维护者明确批准在 CNB 单独发布预览版，按获批的预览标记发布。
- 未获显式批准前，严禁执行打标签或对外发布操作。

## 发行说明与渠道口径

- **GitHub Release**：
  - 面向普通扩展用户的平实中文，基于上一版本标签以来的真实提交整理。
  - 将技术改进转译为用户可感知的变化（新增功能、使用入口与体验改善），禁止照抄提交日志或暴露内部工程术语。
  - 省略纯重构、测试、文档杂项与构建预算调整；底层性能与稳定性改进精简为简短条目。
  - 末尾固定包含「升级方式」区块：Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）仅说明商店安装或自动更新；手动安装统一说明桌面三份归档用途，本次附带 Android 安装包时补充说明 `BiliScript-v<version>-Android.apk` 下载、同签名覆盖安装方式与 APK SHA-256 校验值；附带 iOS 实验版时补充说明 `BiliScript-v<version>-iOS-unsigned.ipa` 未签名、需自签安装（可使用 AltStore / SideStore / Sideloadly 或 Xcode，步骤与分享扩展限制见 `apps/ios/README.md`）、iOS 18.5+ 限制、不提供 App Store / TestFlight 及 IPA SHA-256 校验值；附带 HarmonyOS 安装包时补充说明 `BiliScript-v<version>-HarmonyOS-unsigned.hap` 未签名、需自签安装、HarmonyOS 5.0.5(17)+ 兼容限制、不提供官方签名或华为应用市场正式上架包及 HAP SHA-256 校验值。CNB 说明使用同一校验值。
- **CNB 移动端 Release**：
  - 面向移动端用户，从已批准的 GitHub 发行说明派生：保留移动端适用变更、对应下载、安装说明与同一 SHA-256 校验值，移除桌面扩展商店、桌面归档等内容。
  - 标题、说明与附件文件名使用审批时确认的内容；附件为已核验的同一份 `BiliScript-v<version>-Android.apk`（及当次附带的 `BiliScript-v<version>-iOS-unsigned.ipa`、`BiliScript-v<version>-HarmonyOS-unsigned.hap`），以公开仓库无凭据直链可正常下载并通过校验为完成标准。
- **Firefox AMO**：
  - 在已批准的 GitHub 发行说明基础上自动派生，无需二次审批。
  - 必须移除升级方式区块、非 Firefox 商店、Android APK 或手动安装指引，并剔除仅限 Chromium/Edge、Android 端或在 Firefox 门控隐藏的功能描述。
  - 输出适配商店版本说明页的纯文本（去除 Markdown 标题、分隔线与原始加粗标记）。
- **渠道失败回退与状态汇报**：若某商店凭据环境变量缺失，脚本跳过该通道并回报人工上传提醒，不阻断其余通道汇报；CNB 通道缺少令牌、标签推送权限或发布校验失败时，单独报告 CNB 待办与原因，继续其余渠道流程。发布结束须按 GitHub Release、CNB Android Release、Chrome 应用商店、Edge 应用商店、Firefox AMO 固定表格逐渠道汇报状态、版本/链接与未完成项。
