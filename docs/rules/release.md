# 发布通道与审批门禁

发布打包与商店提交脚本的内部实现以源码为准，本文件仅规定渠道边界、审批门禁与发行说明口径。

## 发布通道与归档边界

- **多通道分发**：每次桌面扩展正式发布面向 GitHub Release、Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）；引入移动端宿主后，GitHub Release 允许附带已签名 Android APK。
- **三份必选归档与可选第四份 APK 归档**：GitHub Release 必选附带 Chromium 扩展包、Firefox 扩展包与用于 AMO 审核复现的源码包；所有商店分发包不含源码映射文件。引入移动端宿主后，GitHub Release 可按发版内容附加第四份已签名 APK 归档；桌面扩展热修不强制构建或附带 APK。
- **AMO 多包源码归档范围与可复现要求**：仓库根目录的 `BUILD_AMO.md` 随源码归档分发，用于向 AMO 审核说明离线复现构建流程，不得移动或删除。源码归档（`BiliScript-v<version>-Source.zip`）收录根配置、构建脚本、`apps/extension/` 及扩展构建依赖的共享包（`packages/core/` 与后续 `packages/reader/`），明确排除 `packages/dsh-plugin/` 与移动端宿主目录（如 `apps/android/`）；`pnpm-workspace.yaml` 同步排除非归档包，确保解压后 `pnpm install --frozen-lockfile && pnpm build:firefox` 离线可复现。

## 版本同步与体积门禁

- **版本同步演进**：当前桌面扩展发版同步三源版本号——根 `package.json`、`apps/extension/public/manifest.json` 与 `packages/core/src/settings/version.ts`——并保持严格一致；引入移动端宿主后，演进为以根 `package.json` 为单一派发源的四源版本同步（同步校验移动端版本声明与版本码派生口径）。
- **体积预算守卫**：常驻壳、后台、共享分块、跨分组重复字节、双端运行时总包体与三份发布归档的字节级体积预算统一在发版打包（`build:release`）阶段强校验，日常功能构建仅报告当前体积不阻断；触达上限时先排查意外膨胀与跨包重复，仅当确认属于合法功能增长后方可小幅上调预算并重新校验，不得绕过守卫。

## 人工审批门禁

- 在打版本标签、推送标签、创建 GitHub Release 或向任意浏览器商店提交之前，必须先向维护者呈现完整中文发行说明草稿（明确列出本次附带的归档清单，含是否附带已签名 APK）并**停等显式批准**。
- 未获显式批准前，严禁执行打标签或对外发布操作。

## 发行说明与渠道口径

- **GitHub Release**：
  - 面向普通扩展用户的平实中文，基于上一版本标签以来的真实提交整理。
  - 将技术改进转译为用户可感知的变化（新增功能、使用入口与体验改善），禁止照抄提交日志或暴露内部工程术语。
  - 省略纯重构、测试、文档杂项与构建预算调整；底层性能与稳定性改进精简为简短条目。
  - 末尾固定包含「升级方式」四项：Chrome 应用商店、Edge 应用商店与 Firefox Add-ons（AMO）仅说明商店安装或自动更新，手动安装统一说明三份归档用途。
- **Firefox AMO**：
  - 在已批准的 GitHub 发行说明基础上自动派生，无需二次审批。
  - 必须移除升级方式区块、非 Firefox 商店或手动安装指引，并剔除仅限 Chromium/Edge 或在 Firefox 门控隐藏的功能描述。
  - 输出适配商店版本说明页的纯文本（去除 Markdown 标题、分隔线与原始加粗标记）。
- **商店提交回退**：若某商店凭据环境变量缺失，脚本跳过该通道并回报人工上传提醒，不阻断其余通道汇报。
