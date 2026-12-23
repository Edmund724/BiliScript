---
name: release
description: 执行 BiliScript 版本升级、文档同步、桌面三包与按需 Android 签名 APK 构建校验、发行说明审批门禁、GitHub Release、CNB Android Release 及 Chrome / Edge / Firefox AMO 商店提交流程。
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
2. 同步更新三处版本定义：`package.json`、`apps/extension/public/manifest.json`、`packages/core/src/settings/version.ts`（Android 的 `versionName` 与 `versionCode` 直接由根 `package.json` 单源自动派生，禁止手工写死），并运行 `pnpm version:check` 确认四源一致。
3. 视变更范围同步更新 `README.md`（及受影响的用户使用文档），仅记录已确认的用户可感知能力。

**完成条件**：`pnpm version:check` 四源校验通过且面向用户的文档已同步。

## 3. 校验、体积预算审计并打包发布归档

```powershell
pnpm run version:check && pnpm run typecheck && pnpm test && pnpm run build:release && pnpm dlx web-ext lint -s dist-firefox
```

若本次变更涉及 `@biliscript/core`、`@biliscript/reader`（富媒体块渲染闭包）或 `apps/android`（纯桌面浏览器扩展热修可跳过），追加构建并校验正式签名 Android APK（确保本机已通过 `node apps/android/scripts/init-signing.mjs` 或 `BILISCRIPT_ANDROID_KEYSTORE_*` 环境变量配置签名）：

```powershell
pnpm run build:android
```

发版前是字节级产物体积预算的统一校验闸口：`build:release` 会开启双端构建的严格字节预算校验（常驻壳、后台、`g-core`、跨分组重复字节、双端运行时总包体、ORT 资产及三份发布 ZIP）。若任一预算超限，先基于 `$lastTag` 运行 `pnpm run size:diff -- --base "$lastTag"`（需要排查 Firefox 时加 `--target firefox`）归因增量：优先消除意外拉入或跨包重复打包；确认属于合法功能增长后，按 `docs/rules/release.md` 统一上调对应预算阈值并重新执行上述命令。

**完成条件**：四源版本守卫、类型检查、全量测试、桌面发布打包（含全部字节级体积预算门禁）、Firefox 静态校验以及按需执行的 `pnpm build:android` 全部退出码为 `0`，产出三份桌面归档（及按需产出的 `release/BiliScript-v<version>-Android.apk`）。

### Chrome 商店权限理由预检

构建后自动读取 README 中 BiliScript 的 Chrome 商店详情页，用公开的 Version 匹配本地标签。记录查询来源、线上版本和权限基线。

```powershell
$chromeBase = $null
$storeUrl = [regex]::Match((Get-Content -Raw README.md), 'https://chromewebstore\.google\.com/detail/[a-p]{32}').Value
if (!$storeUrl -or ($env:CWS_ITEM_ID -and $storeUrl.Split('/')[-1] -cne $env:CWS_ITEM_ID)) {
  throw "请核对 README 的 Chrome 商店链接和 CWS_ITEM_ID"
}
try {
  $page = Invoke-WebRequest "${storeUrl}?hl=en" -UseBasicParsing -TimeoutSec 30 -ErrorAction Stop
  $versions = [regex]::Matches($page.Content, '>Version</div>\s*<div[^>]*>(\d+\.\d+\.\d+)</div>')
  if ($versions.Count -ne 1) { throw "未能唯一识别 Chrome 商店 Version 字段" }
  $online = $versions[0].Groups[1].Value
  "$storeUrl  线上版本 $online"
  if (git tag --list "v$online") { $chromeBase = "v$online" }
  else { Write-Warning "本地缺少线上版本标签 v$online" }
} catch { Write-Warning $_.Exception.Message }
```

公开页不可用或结果有疑问时，使用已配置的 Chrome 商店凭据只读查询 [fetchStatus](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus)。从 `publishedItemRevisionStatus.distributionChannels[].crxVersion` 取已发布版本，待审版本只用于防止重复提交。确认唯一线上版本及对应标签后设置 `$chromeBase`。多版本并存、来源冲突或标签缺失时将 `$chromeBase` 置为 `$null`。

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$chromeBaseVerified = [bool]$chromeBase
if (!$chromeBaseVerified) {
  Write-Warning "Chrome 基线未核实，$lastTag 仅供参考，需核对全部权限理由"
  $chromeBase = $lastTag
}
"Chrome 权限对比标签 $chromeBase"
$manifestPath = git ls-tree -r --name-only $chromeBase -- apps/extension/public/manifest.json extension/manifest.json
if (@($manifestPath).Count -ne 1) { throw "请核对 Chrome 基线标签及 manifest 路径" }
$previous = (git show "${chromeBase}:$manifestPath" | Out-String) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$previous) { throw "无法读取 Chrome 权限基线，请核对标签和 manifest 路径" }
$current = Get-Content -Raw -Encoding UTF8 dist/manifest.json -ErrorAction Stop | ConvertFrom-Json
if (!$current) { throw "无法读取 Chromium 构建结果，请检查 dist/manifest.json" }
$addedCapabilities = @()
$addedHosts = @()
foreach ($field in 'permissions','optional_permissions','host_permissions','optional_host_permissions') {
  foreach ($item in $current.$field) {
    if ($item -cnotin $previous.$field) {
      "新增 $field  $item"
      if ($field -in 'permissions','optional_permissions') { $addedCapabilities += "$field $item" }
      else { $addedHosts += "$field $item" }
    }
  }
}
$broadHostExpansion = @($addedHosts | Where-Object {
  $_ -match '<all_urls>|\*://\*/\*' -or
  ($previous.host_permissions.Count -eq 0 -and $current.host_permissions.Count -gt 0)
}).Count -gt 0
$chromeRequiresJustification = !$chromeBaseVerified -or $addedCapabilities.Count -gt 0 -or $broadHostExpansion
"Chrome 需补填理由: $chromeRequiresJustification"
```

按预检结果区分处理：

- 在已有 `host_permissions` 上仅追加若干具体域名（含既有主机清单内的子域或镜像域名）时，不重填 Chrome 后台权限理由，也不阻断自动上传；在审批消息中简报新增域名清单即可。
- 出现新增或重新引入的能力权限（`permissions`、`optional_permissions`）、可选转必需、首次引入 `host_permissions`，或主机范围扩大到 `<all_urls>` / `*://*/*` 等全站范围时，逐项核对实际调用点；基线未核实或上次有未补填项时同样核对全部现有权限，不能凭差异为空推断后台已保存。此时在第 5 步审批消息中单列 Chrome 后台填写清单，与公开发行说明分开。按后台字段生成可粘贴的中文理由，每项不超过 1000 字，写清触发条件、访问范围、具体功能及必要性；主机权限合并说明各域名用途。

## 4. 提交并推送 `main`

核对 `git status` 并仅提交本次发版改动路径，推送至 `origin/main` 后记录提交哈希。

**完成条件**：发版准备提交已推送到 `origin/main`。

## 5. 审批门禁：起草发行说明并等待批准

按 `docs/rules/release.md` 的 GitHub Release 口径起草完整中文发行说明（包含标签 `v<version>`、标题、核心摘要、主题变更条目、本次附带归档清单及「升级方式」区块；附带 Android 安装包时明确列出 `BiliScript-v<version>-Android.apk`、同签名覆盖安装说明及 APK SHA-256 校验值），呈现给维护者并**在此停止**。APK SHA-256 使用小写十六进制，可用 `(Get-FileHash -Algorithm SHA256 "release/BiliScript-v<version>-Android.apk").Hash.ToLowerInvariant()` 取得。涉及计费变更、默认行为调整或需要用户手动迁移的高影响变更，须在摘要与正文首节置顶并给出明确行动提醒，其余主题按用户感知优先级排序。若维护者要求修改，应用修改（涉及代码/文档改动时推送至 `main`）后再次确认。

包含 Android APK 时，将 CNB 的标题、Android 发行说明和 APK 文件名一并交维护者审批；Android 发行说明使用与 GitHub 发行说明相同的 APK SHA-256 校验值。说明包含 Android 适用的变更、安装方式和同签名覆盖安装提示。

**完成条件**：维护者显式批准发行说明。

## 6. 打标签并发布 GitHub 与 CNB Release

仅在获显式批准后，将批准后的发行说明写入仓库外临时文件 `<github-notes-file>`，先创建 Release 页面再逐个上传归档（避免单文件超时导致整次创建回滚）：

```powershell
git tag -a "v<version>" -m "<Release Title>"
git push origin "v<version>"
gh release create "v<version>" --title "<Release Title>" --notes-file "<github-notes-file>"
gh release upload "v<version>" "release/BiliScript-v<version>-Chromium.zip" --clobber
gh release upload "v<version>" "release/BiliScript-v<version>-Firefox.zip" --clobber
gh release upload "v<version>" "release/BiliScript-v<version>-Source.zip" --clobber
# 本次发版包含 Android 安装包时追加上传：
gh release upload "v<version>" "release/BiliScript-v<version>-Android.apk" --clobber
```

通过 `gh release view "v<version>"` 核验发布链接与本次计划附件完整。上传超时先按下文「上传异常排查」检查代理。若仍无法完成，可终止卡住的上传并提示维护者在 Release 编辑页手动拖拽补传，不阻断下一阶段。

**完成条件**：标签已推送，GitHub Release 页面已创建，且本次计划的全部归档附件已核验完整（或已向维护者明确列出待手动补传的归档路径）。

### 发布 CNB Android Release

仅在包含 Android APK 且维护者已显式批准 CNB 发行说明后执行。发布目标为公开仓库 `https://cnb.cool/Edmund724/BiliScript`，附件为同一个 `release/BiliScript-v<version>-Android.apk`。将审批时确认的 CNB 标题与 Android 发行说明（包含 APK 文件名与 SHA-256）写入仓库外临时文件 `<cnb-notes-file>`，然后执行：

```powershell
pnpm run publish:cnb -- --tag "v<version>" --title "<CNB 标题>" --notes-file "<cnb-notes-file>"
```

脚本默认通过 `gh api` 核对 GitHub Release APK 附件的 `digest` 与本地 SHA-256；若维护者明确批准在 CNB 单独发布预览版，追加 `--prerelease --skip-github-check`，使用审批时核验的本地 APK SHA-256。脚本从 `CNB_TOKEN` 环境变量或 `%LOCALAPPDATA%\BiliScript\cnb-release-token.dpapi` 读取访问令牌（创建 Release 和上传附件需 `repo-release:rw`，补齐 CNB 标签需 `repo-code:rw`），核对并补齐标签，幂等创建或复用内容一致的发行版，上传并确认附件，公开后以 Android 浏览器 User-Agent 无凭据下载校验直链。脚本不输出令牌与预签名地址，并拒绝缺少 APK 文件名或 SHA-256 的发行说明。

**完成条件**：回报脚本输出的 CNB 发布页 `https://cnb.cool/Edmund724/BiliScript/-/releases/tag/<tag>` 和已通过匿名下载校验的 APK 直链；若缺令牌、标签推送权限或发布校验失败，单独报告 CNB 待办和原因，继续其他商店提交流程。

## 7. 提交至三大浏览器商店

GitHub Release 页面创建后（三大商店提交仅依赖本地 `release/` 归档，无需等待 GitHub 附件补传完成），按 `docs/rules/release.md` 的 Firefox AMO 口径从 `<github-notes-file>` 自动派生纯文本 `<amo-notes-file>`（无需二次审批），随后依次执行：

```powershell
pnpm run publish:amo -- --notes-file "<amo-notes-file>"
pnpm run publish:edge -- --notes-file "<github-notes-file>"
```

Chrome 单独处理：

- `$chromeBaseVerified` 为真且 `$chromeRequiresJustification` 为假时，直接执行 `pnpm run publish:chrome`。仅在既有 `host_permissions` 上追加具体域名不触发补填，也不阻断自动上传。
- `$chromeRequiresJustification` 为真时，提醒维护者在 Chrome 开发者后台核对隐私权页面并补填理由。若需上传新包才能看到字段，使用本次 Chromium ZIP 手动上传草稿，补齐理由并保存，然后在后台提审。自动脚本上传后立即提审，不会填写理由，已手动上传时勿重复运行。若维护者确认理由已保存且尚未上传本次包，可执行 `pnpm run publish:chrome`。

### 上传异常排查

归档或商店上传返回 HTTP 503、超时、`fetch failed` 或连接重置时，先排查代理节点。

1. 核对失败命令实际使用的代理。浏览器商店脚本的代理选择见 `scripts/publish-proxy-bootstrap.mjs`。记录失败阶段、耗时、已发送字节数与总量、速率和状态码，隐藏凭据及预签名地址。公开接口可读只说明查询成功，单次 503 不足以判定商店故障。
2. 若上传缓慢、未发完就断开或多个渠道同时异常，提示维护者切换上传稳定的节点。切换后新建连接。
3. 每次重试前确认原请求已结束，回查目标版本的附件、草稿和审核状态。Chrome 核对 `submittedItemRevisionStatus` 和后台草稿，AMO 用认证接口核对版本、源码与中文说明。已上传的包只补缺失步骤，已提审的版本不重复提交。状态不明时暂停该渠道并说明待核实项。
4. 仅对确认未完成的上传使用同一份已核验归档串行重试，比较耗时与结果。若仍失败，结合响应头和错误正文定位失败环节，避免在同一条件下反复上传。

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
