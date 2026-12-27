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
